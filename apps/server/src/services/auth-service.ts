import type { AuthUser } from '@mystry/shared';
import { nanoid } from 'nanoid';
import { getDb, type UserRow } from '../db.js';
import { nowIso } from '../utils/path.js';
import { PanelError } from '../utils/errors.js';
import { hashPassword, verifyPassword } from './password-hash.js';
import { isWithinSessionDuration } from './session-duration-service.js';
import { revokeUserSessions } from './session-revocation-service.js';

const USERNAME_MIN_LENGTH = 2;
const USERNAME_MAX_LENGTH = 64;
const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;

/** bcrypt uses only the first 72 bytes, and silently truncating the rest would let different passwords sign in as each other; overlong passwords are rejected at setup already. */
const BCRYPT_MAX_BYTES = 72;

/** Precomputed cost-10 bcrypt hash compared against when the user does not exist, to even out timing without running synchronous bcrypt at startup. */
const DUMMY_PASSWORD_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

/** User info needed to issue a JWT; tokenVersion is written into the token and compared with the database on verification. */
export type SessionUser = AuthUser & { tokenVersion: number };

type AccountRow = Pick<UserRow, 'id' | 'username' | 'role' | 'must_change_password' | 'token_version'>;
const ACCOUNT_COLUMNS = 'id, username, role, must_change_password, token_version';

function authUser(row: AccountRow): AuthUser {
  return { id: row.id, username: row.username, role: row.role, mustChangePassword: Boolean(row.must_change_password) };
}

function sessionUser(row: AccountRow): SessionUser {
  return { ...authUser(row), tokenVersion: row.token_version };
}

export function needsSetup(): boolean {
  const row = getDb().prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
  return row.c === 0;
}

function assertValidPassword(password: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new PanelError('server.auth.passwordTooShort', { min: PASSWORD_MIN_LENGTH });
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new PanelError('server.auth.passwordTooLong', { max: PASSWORD_MAX_LENGTH });
  }
  if (Buffer.byteLength(password, 'utf8') > BCRYPT_MAX_BYTES) {
    throw new PanelError('server.auth.passwordTooManyBytes', { max: BCRYPT_MAX_BYTES });
  }
}

export async function setupAdmin(username: string, password: string): Promise<SessionUser> {
  const normalizedUsername = username.trim();
  if (normalizedUsername.length < USERNAME_MIN_LENGTH) {
    throw new PanelError('server.auth.usernameTooShort', { min: USERNAME_MIN_LENGTH });
  }
  if (normalizedUsername.length > USERNAME_MAX_LENGTH) {
    throw new PanelError('server.auth.usernameTooLong', { max: USERNAME_MAX_LENGTH });
  }
  assertValidPassword(password);

  const id = nanoid(12);
  const hash = await hashPassword(password, 10);
  const result = getDb()
    .prepare(
      `INSERT INTO users (id, username, password_hash, created_at, role)
       SELECT ?, ?, ?, ?, 'admin'
       WHERE NOT EXISTS (SELECT 1 FROM users)`,
    )
    .run(id, normalizedUsername, hash, nowIso());
  if (Number(result.changes) === 0) {
    throw new PanelError('server.auth.alreadyInitialized', undefined, { statusCode: 409 });
  }
  return { id, username: normalizedUsername, role: 'admin', mustChangePassword: false, tokenVersion: 0 };
}

export async function verifyLogin(username: string, password: string): Promise<SessionUser | null> {
  // A password over 72 bytes can never match a valid hash, and rejecting it outright avoids a false match from truncation.
  if (Buffer.byteLength(password, 'utf8') > BCRYPT_MAX_BYTES) return null;
  const db = getDb();
  const row = db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(username.trim()) as
    | Pick<UserRow, 'id' | 'password_hash'>
    | undefined;
  // Run one bcrypt comparison off the event loop even when the user does not exist, so usernames cannot be enumerated through
  // response time. The account is read again after the worker returns, since it may have changed meanwhile.
  if (!(await verifyPassword(password, row?.password_hash ?? DUMMY_PASSWORD_HASH)) || !row) return null;
  const account = db.prepare(`SELECT ${ACCOUNT_COLUMNS}, disabled_at FROM users WHERE id = ? AND password_hash = ?`)
    .get(row.id, row.password_hash) as (AccountRow & Pick<UserRow, 'disabled_at'>) | undefined;
  if (!account) return null;
  if (account.disabled_at !== null) throw new PanelError('server.auth.accountDisabled', undefined, { statusCode: 403 });
  return sessionUser(account);
}

/** Incrementing the version invalidates JWTs. Tickets and open consoles are revoked separately. */
const SET_PASSWORD = 'UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1';

export async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<SessionUser> {
  const db = getDb();
  const row = db.prepare('SELECT password_hash, must_change_password FROM users WHERE id = ? AND disabled_at IS NULL')
    .get(userId) as Pick<UserRow, 'password_hash' | 'must_change_password'> | undefined;
  if (!row || Buffer.byteLength(currentPassword, 'utf8') > BCRYPT_MAX_BYTES || !(await verifyPassword(currentPassword, row.password_hash))) {
    throw new PanelError('server.auth.currentPasswordIncorrect');
  }
  assertValidPassword(newPassword);
  const unchanged = currentPassword === newPassword;
  if (row.must_change_password && unchanged) throw new PanelError('server.auth.passwordUnchanged');

  const hash = await hashPassword(newPassword, 10);
  // A concurrent reset or disable must win over a change authorized with the old password, and a password change required
  // meanwhile must not be cleared by keeping the same password. Both are checked in the write itself.
  const updated = db.prepare(`${SET_PASSWORD} WHERE id = ? AND password_hash = ? AND disabled_at IS NULL
    AND NOT (must_change_password AND ?) RETURNING ${ACCOUNT_COLUMNS}`)
    .get(hash, userId, row.password_hash, unchanged ? 1 : 0) as AccountRow | undefined;
  if (!updated) {
    const required = db.prepare('SELECT 1 FROM users WHERE id = ? AND password_hash = ? AND disabled_at IS NULL AND must_change_password')
      .get(userId, row.password_hash);
    if (required && unchanged) throw new PanelError('server.auth.passwordUnchanged');
    throw new PanelError('server.common.unauthorized', undefined, { statusCode: 401 });
  }
  revokeUserSessions(updated.id);
  return sessionUser(updated);
}

/**
 * The launcher recovers the oldest enabled administrator, selected at the time of the write. Without one, it makes the best
 * remaining account a working administrator: a disabled administrator before a member, enabled before disabled, oldest first.
 * The launcher is the only way back in, and whoever runs it already controls this machine. Only a panel without accounts,
 * which still needs its first-time setup, has nothing to recover.
 */
export async function resetAdminPassword(password: string): Promise<{ username: string }> {
  assertValidPassword(password);
  const hash = await hashPassword(password, 10);
  const row = getDb().prepare(`${SET_PASSWORD}, role = 'admin', disabled_at = NULL WHERE id = (
    SELECT id FROM users ORDER BY role <> 'admin', disabled_at IS NOT NULL, created_at, id LIMIT 1
  ) RETURNING id, username`).get(hash) as Pick<UserRow, 'id' | 'username'> | undefined;
  if (!row) throw new PanelError('server.auth.noAdministrator', undefined, { statusCode: 409 });
  revokeUserSessions(row.id);
  return { username: row.username };
}

/**
 * Resolve a verified JWT to the current account. Every request checks it, and an upload, whose body is read inside the
 * handler, checks it again before its change takes effect, since the session may end while the body arrives.
 */
export function getSignedInAccount(
  user: { id: string; tv?: unknown; iat?: unknown; exp?: unknown },
  now = Date.now(),
): AuthUser | null {
  // Signature verification also rejects an expired token, but only at the moment it runs. Same boundary as that check: the
  // token still stands during the millisecond of exp itself.
  if (typeof user.exp === 'number' && user.exp * 1000 < now) return null;
  // A valid signature is not enough: a password change or reset increments the version, and older tokens must be rejected
  // before they expire too. Tokens without a version predate it and count as version zero. Role and account flags always
  // come from the database, never from the token.
  const version = user.tv === undefined ? 0 : user.tv;
  if (typeof version !== 'number' || typeof user.id !== 'string') return null;
  const row = getDb().prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ? AND token_version = ? AND disabled_at IS NULL`)
    .get(user.id, version) as AccountRow | undefined;
  // After the session duration is shortened, tokens that have timed out by their issue time (including ones issued as
  // "never expire" without exp) must be rejected too.
  return row && isWithinSessionDuration(user.iat, now) ? authUser(row) : null;
}

/**
 * Console and download tickets outlive the request that issued them, and so does an open console, so redeeming a ticket and
 * sending a console command check the account again. Only routes that require an administrator issue tickets, and using
 * one requires the same.
 */
export function hasAdministratorAccess(userId: string): boolean {
  const row = getDb().prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ? AND disabled_at IS NULL`)
    .get(userId) as AccountRow | undefined;
  return row !== undefined && row.role === 'admin' && !row.must_change_password;
}
