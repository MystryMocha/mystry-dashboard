import type { SQLInputValue } from 'node:sqlite';
import type { AuthUser, CreateUserInput, InstanceAccess, UpdateUserInput, UserSummary } from '@mystry/shared';
import { nanoid } from 'nanoid';
import { getDb, type UserRow } from '../db.js';
import { nowIso } from '../utils/path.js';
import { PanelError } from '../utils/errors.js';
import { grantCounts, instanceScope } from './access-service.js';
import { hashPassword, verifyPassword } from './password-hash.js';
import { isWithinSessionDuration } from './session-duration-service.js';
import { revokeUserSessions } from './session-revocation-service.js';
import { recordPanelEvent } from './event-service.js';

const USERNAME_MIN_LENGTH = 2;
const USERNAME_MAX_LENGTH = 64;
const PASSWORD_MAX_LENGTH = 128;

/** bcrypt uses only the first 72 bytes, and silently truncating the rest would let different passwords sign in as each other; overlong passwords are rejected whenever a password is set. */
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

/** 'self' also lets through an account that must change its password, 'signedIn' lets through any role, 'admin' only administrators. */
export type AccountAccess = 'admin' | 'signedIn' | 'self';

/** The one access rule for an enabled account: why it is refused, or null when it may go on. */
export function accessDenial(
  account: AuthUser,
  access: AccountAccess,
): 'server.auth.passwordChangeRequired' | 'server.common.forbidden' | null {
  if (access === 'self') return null;
  if (account.mustChangePassword) return 'server.auth.passwordChangeRequired';
  return access === 'admin' && account.role !== 'admin' ? 'server.common.forbidden' : null;
}

export function needsSetup(): boolean {
  const row = getDb().prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
  return row.c === 0;
}

function validUsername(username: string): string {
  const trimmed = username.trim();
  if (trimmed.length < USERNAME_MIN_LENGTH) {
    throw new PanelError('server.auth.usernameTooShort', { min: USERNAME_MIN_LENGTH }, { statusCode: 400 });
  }
  if (trimmed.length > USERNAME_MAX_LENGTH) {
    throw new PanelError('server.auth.usernameTooLong', { max: USERNAME_MAX_LENGTH }, { statusCode: 400 });
  }
  return trimmed;
}

function assertValidPassword(password: string): void {
  if (password.length === 0) {
    throw new PanelError('server.auth.passwordRequired', undefined, { statusCode: 400 });
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new PanelError('server.auth.passwordTooLong', { max: PASSWORD_MAX_LENGTH }, { statusCode: 400 });
  }
  if (Buffer.byteLength(password, 'utf8') > BCRYPT_MAX_BYTES) {
    throw new PanelError('server.auth.passwordTooManyBytes', { max: BCRYPT_MAX_BYTES }, { statusCode: 400 });
  }
}

export async function setupAdmin(username: string, password: string): Promise<SessionUser> {
  const normalizedUsername = validUsername(username);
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
  // response time. The account is re-read by id and hash because it may change while bcrypt runs.
  if (!(await verifyPassword(password, row?.password_hash ?? DUMMY_PASSWORD_HASH)) || !row) return null;
  const account = db.prepare(`SELECT ${ACCOUNT_COLUMNS}, disabled_at FROM users WHERE id = ? AND password_hash = ?`)
    .get(row.id, row.password_hash) as (AccountRow & Pick<UserRow, 'disabled_at'>) | undefined;
  if (!account) return null;
  if (account.disabled_at !== null) throw new PanelError('server.auth.accountDisabled', undefined, { statusCode: 403 });
  return sessionUser(account);
}

/**
 * Every password change after setup goes through here. The version bump invalidates the account's JWTs; tickets and open
 * consoles outlive that check, so they are revoked as well.
 */
function storePassword<Row extends { id: string }>(
  hash: string,
  mustChangePassword: boolean,
  clauses: string,
  ...params: SQLInputValue[]
): Row | undefined {
  const row = getDb()
    .prepare(`UPDATE users SET password_hash = ?, must_change_password = ?, token_version = token_version + 1${clauses}`)
    .get(hash, mustChangePassword ? 1 : 0, ...params) as Row | undefined;
  if (row) revokeUserSessions(row.id);
  return row;
}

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
  // Hashing yields the event loop, so the write re-checks the old hash, disabled_at and must_change_password: a concurrent
  // change wins over this one.
  const updated = storePassword<AccountRow>(hash, false, ` WHERE id = ? AND password_hash = ? AND disabled_at IS NULL
    AND NOT (must_change_password AND ?) RETURNING ${ACCOUNT_COLUMNS}`, userId, row.password_hash, unchanged ? 1 : 0);
  if (!updated) {
    const required = db.prepare('SELECT 1 FROM users WHERE id = ? AND password_hash = ? AND disabled_at IS NULL AND must_change_password')
      .get(userId, row.password_hash);
    if (required && unchanged) throw new PanelError('server.auth.passwordUnchanged');
    throw new PanelError('server.common.unauthorized', undefined, { statusCode: 401 });
  }
  recordPanelEvent({
    category: 'action',
    tone: 'success',
    eventType: 'auth.passwordChanged',
    actor: { id: updated.id, username: updated.username },
    minAccess: 'self',
    message: { key: 'server.events.auth.passwordChanged' },
  });
  return sessionUser(updated);
}

/**
 * May re-enable or promote an account when no enabled administrator is left: the launcher is the only way back in, and whoever
 * runs it already controls this machine.
 */
export async function resetAdminPassword(password: string): Promise<{ username: string }> {
  assertValidPassword(password);
  const hash = await hashPassword(password, 10);
  const row = storePassword<Pick<UserRow, 'id' | 'username'>>(hash, false, `, role = 'admin', disabled_at = NULL WHERE id = (
    SELECT id FROM users ORDER BY role <> 'admin', disabled_at IS NOT NULL, created_at, id LIMIT 1
  ) RETURNING id, username`);
  if (!row) throw new PanelError('server.auth.noAdministrator', undefined, { statusCode: 409 });
  return { username: row.username };
}

export function getSignedInAccount(
  user: { id: string; tv?: unknown; iat?: unknown; exp?: unknown },
  now = Date.now(),
): AuthUser | null {
  // Signature verification also rejects an expired token, but only at the moment it runs. Same boundary as that check: the
  // token still stands during the millisecond of exp itself.
  if (typeof user.exp === 'number' && user.exp * 1000 < now) return null;
  // Older token versions are rejected before they expire; tokens without tv predate versioning and count as 0. Role and
  // account flags come only from the database.
  const version = user.tv === undefined ? 0 : user.tv;
  if (typeof version !== 'number' || typeof user.id !== 'string') return null;
  const row = getDb().prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ? AND token_version = ? AND disabled_at IS NULL`)
    .get(user.id, version) as AccountRow | undefined;
  // After the session duration is shortened, tokens that have timed out by their issue time (including ones issued as
  // "never expire" without exp) must be rejected too.
  return row && isWithinSessionDuration(user.iat, now) ? authUser(row) : null;
}

/**
 * What the account behind a ticket may do with the instance now. A ticket outlives the request that issued it, so this is read
 * again on every use: null once the account is disabled or deleted, must change its password, or holds no grant there.
 */
export function ticketHolderAccess(userId: string, instanceId: string): InstanceAccess | null {
  const row = getDb().prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ? AND disabled_at IS NULL`)
    .get(userId) as AccountRow | undefined;
  const account = row && authUser(row);
  if (!account || accessDenial(account, 'signedIn') !== null) return null;
  return instanceScope(account).accessTo(instanceId);
}

type SummaryRow = Pick<UserRow, 'id' | 'username' | 'role' | 'disabled_at' | 'must_change_password' | 'created_at'>;
const SUMMARY_COLUMNS = 'id, username, role, disabled_at, must_change_password, created_at';

function userSummary(row: SummaryRow, counts = grantCounts()): UserSummary {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    disabled: row.disabled_at !== null,
    mustChangePassword: Boolean(row.must_change_password),
    createdAt: row.created_at,
    grantCount: counts.get(row.id) ?? 0,
  };
}

export function listUsers(): UserSummary[] {
  const rows = getDb().prepare(`SELECT ${SUMMARY_COLUMNS} FROM users ORDER BY created_at, id`).all() as SummaryRow[];
  const counts = grantCounts();
  return rows.map((row) => userSummary(row, counts));
}

export function getUserSummary(userId: string): UserSummary | null {
  const row = getDb().prepare(`SELECT ${SUMMARY_COLUMNS} FROM users WHERE id = ?`).get(userId) as SummaryRow | undefined;
  return row ? userSummary(row) : null;
}

/** The 404 every account route answers for an id that names no account. */
export function assertAccountExists(userId: string): void {
  if (!getDb().prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) {
    throw new PanelError('server.users.notFound', undefined, { statusCode: 404 });
  }
}

/**
 * Two names that look the same in the list must not both exist: compatibility forms, composed and decomposed accents,
 * invisible format characters such as U+200B and letter case all fold away.
 */
function foldUsername(name: string): string {
  // Format characters go first so they cannot keep an accent from composing, and the second NFKC recomposes what
  // lowercasing leaves apart (J with a combining caron lowercases to j with the caron, which composes to \u01F0).
  return name.replace(/\p{Cf}/gu, '').normalize('NFKC').toLowerCase().normalize('NFKC');
}

/** `beforeCommit` runs once the password is hashed, right before the account is written. */
export async function createUser(input: CreateUserInput, options: { beforeCommit?: () => void } = {}): Promise<UserSummary> {
  const username = validUsername(input.username);
  assertValidPassword(input.password);
  const hash = await hashPassword(input.password, 10);
  options.beforeCommit?.();
  // Nothing awaits from here to the insert, so two creates cannot both pass the check. The comparison runs in JavaScript
  // because SQLite's lower() and NOCASE leave letters outside ASCII as they are.
  const db = getDb();
  const folded = foldUsername(username);
  const names = db.prepare('SELECT username FROM users').all() as Pick<UserRow, 'username'>[];
  if (names.some(row => foldUsername(row.username) === folded)) {
    throw new PanelError('server.users.usernameTaken', undefined, { statusCode: 409 });
  }
  const user: UserSummary = {
    id: nanoid(12), username, role: input.role, disabled: false, mustChangePassword: true, createdAt: nowIso(), grantCount: 0,
  };
  db.prepare('INSERT INTO users (id, username, password_hash, created_at, role, must_change_password) VALUES (?, ?, ?, ?, ?, 1)')
    .run(user.id, username, hash, user.createdAt, user.role);
  return user;
}

/**
 * Condition of every write to another account, inside the write itself: two administrators disabling each other at the same
 * moment cannot both succeed and leave no enabled administrator.
 */
const ANOTHER_ADMINISTRATOR_REMAINS = `EXISTS (SELECT 1 FROM users AS other
  WHERE other.role = 'admin' AND other.disabled_at IS NULL AND other.id <> users.id)`;

/** An administrator changes their own account through POST /api/auth/password, or asks another administrator. */
export function assertOtherAccount(actorId: string, userId: string): void {
  if (actorId === userId) throw new PanelError('server.users.cannotChangeSelf', undefined, { statusCode: 409 });
}

/** A guarded write that changed nothing either missed the account or would have left no enabled administrator. */
function changedAccount<Row>(row: Row | undefined, userId: string): Row {
  if (row) return row;
  assertAccountExists(userId);
  throw new PanelError('server.users.lastAdministrator', undefined, { statusCode: 409 });
}

export function updateUser(actorId: string, userId: string, input: UpdateUserInput): UserSummary {
  assertOtherAccount(actorId, userId);
  const db = getDb();
  const before = db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as Pick<UserRow, 'role'> | undefined;
  const disabled = input.disabled === undefined ? null : Number(input.disabled);
  // Disabling also bumps the token version: disabled_at alone blocks the account's JWTs only until it is enabled again.
  const row = changedAccount(db.prepare(`UPDATE users SET role = COALESCE(?, role),
      disabled_at = CASE ? WHEN 1 THEN COALESCE(disabled_at, ?) WHEN 0 THEN NULL ELSE disabled_at END,
      token_version = token_version + ?
    WHERE id = ? AND ${ANOTHER_ADMINISTRATOR_REMAINS} RETURNING ${SUMMARY_COLUMNS}`)
    .get(input.role ?? null, disabled, nowIso(), input.disabled ? 1 : 0, userId) as SummaryRow | undefined, userId);
  // A new role applies from the next request on; tickets and open consoles outlive that check.
  if (input.disabled || row.role !== before?.role) revokeUserSessions(userId);
  return userSummary(row);
}

/** The account has to choose a new password at its next sign-in. `beforeCommit` runs once the password is hashed. */
export async function resetUserPassword(
  actorId: string,
  userId: string,
  password: string,
  options: { beforeCommit?: () => void } = {},
): Promise<void> {
  assertOtherAccount(actorId, userId);
  assertValidPassword(password);
  const hash = await hashPassword(password, 10);
  options.beforeCommit?.();
  changedAccount(storePassword(hash, true, ` WHERE id = ? AND ${ANOTHER_ADMINISTRATOR_REMAINS} RETURNING id`, userId), userId);
}

export function deleteUser(actorId: string, userId: string): void {
  assertOtherAccount(actorId, userId);
  changedAccount(getDb().prepare(`DELETE FROM users WHERE id = ? AND ${ANOTHER_ADMINISTRATOR_REMAINS} RETURNING id`).get(userId), userId);
  revokeUserSessions(userId);
}
