/** Levels a member can be granted on one instance, lowest first; each includes everything below it. */
export const INSTANCE_ACCESS_LEVELS = ['view', 'operate', 'manage'] as const;
export type InstanceAccessLevel = (typeof INSTANCE_ACCESS_LEVELS)[number];

/** What the signed-in account may do with one instance. */
export type InstanceAccess = InstanceAccessLevel | 'admin';

export interface InstanceGrant {
  instanceId: string;
  level: InstanceAccessLevel;
}

/** PUT /api/users/:id/grants: the account's complete set of grants, which replaces the previous one. */
export interface SetUserGrantsInput {
  grants: InstanceGrant[];
}

/**
 * The only place that says which level each kind of instance operation needs. The server's routes name a key from here, and the
 * web UI reads the same table to hide what the account cannot use.
 */
export const INSTANCE_PERMISSION_LEVELS = {
  /** Details, status, run history, and the addresses players on the same network use. */
  'instance.view': 'view',
  'console.read': 'view',
  /** Tunnel and virtual LAN status. */
  'multiplayer.read': 'view',
  /** Start, stop, restart, and clearing a detached process or a pending restart. */
  power: 'operate',
  'console.command': 'operate',
  /** The backup list and the backup schedule. */
  'backup.read': 'operate',
  'backup.create': 'operate',
  /** The instance's backup and restore tasks in the task list. */
  'task.read': 'operate',
  /** Uploading, downloading, restoring and deleting backups, and changing the schedule. */
  'backup.manage': 'manage',
  /** The file manager and server.properties. */
  files: 'manage',
  /** Name, JVM arguments, Java runtime and EULA. */
  settings: 'manage',
  /** Instructions for players to join through the tunnel or the virtual LAN; they carry the secrets. */
  'multiplayer.friend': 'manage',
} as const satisfies Record<string, InstanceAccessLevel>;

export type InstancePermission = keyof typeof INSTANCE_PERMISSION_LEVELS;

function rank(access: InstanceAccess): number {
  return access === 'admin' ? INSTANCE_ACCESS_LEVELS.length : INSTANCE_ACCESS_LEVELS.indexOf(access);
}

/** Whether `access` reaches the level `permission` needs; every check of an instance operation asks this. */
export function accessAllows(access: InstanceAccess, permission: InstancePermission): boolean {
  return rank(access) >= rank(INSTANCE_PERMISSION_LEVELS[permission]);
}
