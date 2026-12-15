/** What each account may do with each instance. The only module that reads or writes instance_grants; the users table is auth-service's. */
import {
  accessAllows,
  type AuthUser,
  type InstanceAccess,
  type InstanceAccessLevel,
  type InstanceGrant,
  type InstancePermission,
} from '@mystry/shared';
import { getDb, type InstanceGrantRow } from '../db.js';
import { nowIso } from '../utils/path.js';
import { PanelError } from '../utils/errors.js';
import { getInstanceRow } from './instance-service.js';
import { revokeUserSessions } from './session-revocation-service.js';

type Account = Pick<AuthUser, 'id' | 'role'>;

export interface InstanceScope {
  /** What the account may do with the instance, or null when it may not see it at all. */
  accessTo(instanceId: string): InstanceAccess | null;
  /** The instances where the account has `permission`; null for an administrator, who has it on every instance. */
  instancesWith(permission: InstancePermission): string[] | null;
}

const ADMINISTRATOR_SCOPE: InstanceScope = { accessTo: () => 'admin', instancesWith: () => null };

/** Administrators may do everything; a member only what their grants allow, read from the database on every call. */
export function instanceScope(account: Account): InstanceScope {
  if (account.role === 'admin') return ADMINISTRATOR_SCOPE;
  const grants = new Map(listUserGrants(account.id).map((grant) => [grant.instanceId, grant.level]));
  return {
    accessTo: (instanceId) => grants.get(instanceId) ?? null,
    instancesWith: (permission) => [...grants].filter(([, granted]) => accessAllows(granted, permission)).map(([id]) => id),
  };
}

/** Grants are kept for administrators too, and apply once the account becomes a member. */
export function listUserGrants(userId: string): InstanceGrant[] {
  const rows = getDb().prepare('SELECT instance_id, level FROM instance_grants WHERE user_id = ? ORDER BY instance_id')
    .all(userId) as Pick<InstanceGrantRow, 'instance_id' | 'level'>[];
  return rows.map((row) => ({ instanceId: row.instance_id, level: row.level }));
}

export function grantCounts(): ReadonlyMap<string, number> {
  const rows = getDb().prepare('SELECT user_id, COUNT(*) AS c FROM instance_grants GROUP BY user_id')
    .all() as { user_id: string; c: number }[];
  return new Map(rows.map((row) => [row.user_id, Number(row.c)]));
}

/**
 * Replaces every grant of the account with `grants`. The caller has checked that the account exists. When anything changed, the
 * account's tickets and open consoles are revoked, since they outlive the per-request check.
 */
export function replaceUserGrants(userId: string, grants: readonly InstanceGrant[]): InstanceGrant[] {
  const levels = new Map<string, InstanceAccessLevel>();
  for (const { instanceId, level } of grants) {
    if (levels.has(instanceId)) {
      throw new PanelError('server.common.invalidRequest', { detail: `instance ${instanceId} is listed more than once` }, { statusCode: 400 });
    }
    if (!getInstanceRow(instanceId)) throw new PanelError('server.users.grantInstanceNotFound', { instanceId }, { statusCode: 400 });
    levels.set(instanceId, level);
  }
  const before = listUserGrants(userId);
  const unchanged = before.length === levels.size && before.every((grant) => levels.get(grant.instanceId) === grant.level);
  if (unchanged) return before;

  const db = getDb();
  const now = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM instance_grants WHERE user_id = ? AND instance_id NOT IN (SELECT value FROM json_each(?))')
      .run(userId, JSON.stringify([...levels.keys()]));
    // A grant whose level stays keeps its timestamps.
    const upsert = db.prepare(`INSERT INTO instance_grants (user_id, instance_id, level, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, instance_id) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at
      WHERE level <> excluded.level`);
    for (const [instanceId, level] of levels) upsert.run(userId, instanceId, level, now, now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  revokeUserSessions(userId);
  return listUserGrants(userId);
}
