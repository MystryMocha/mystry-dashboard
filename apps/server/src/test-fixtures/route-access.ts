/**
 * Who may call each route, written out by hand from the Instance Access tables in docs/api.md rather than read from the
 * routes, so that a test comparing the two catches a route that drifts. Not used by the panel itself.
 */
import type { InstanceAccessLevel, InstancePermission } from '@mystry/shared';

/** The level each permission needs. */
export const EXPECTED_PERMISSION_LEVELS: Record<InstancePermission, InstanceAccessLevel> = {
  'instance.view': 'view',
  'console.read': 'view',
  'multiplayer.read': 'view',
  power: 'operate',
  'console.command': 'operate',
  'backup.read': 'operate',
  'backup.create': 'operate',
  'task.read': 'operate',
  'backup.manage': 'manage',
  files: 'manage',
  settings: 'manage',
  'multiplayer.friend': 'manage',
};

export type InstanceRouteAccess = { permission: InstancePermission; level: InstanceAccessLevel; ticket?: true };

const view = (permission: InstancePermission): InstanceRouteAccess => ({ permission, level: 'view' });
const operate = (permission: InstancePermission): InstanceRouteAccess => ({ permission, level: 'operate' });
const manage = (permission: InstancePermission, ticket?: true): InstanceRouteAccess =>
  ({ permission, level: 'manage', ...(ticket ? { ticket } : {}) });

/** Routes on the instance in `:id` that a member reaches through a grant on it. Every other instance route is for administrators. */
export const INSTANCE_ROUTES: ReadonlyMap<string, InstanceRouteAccess> = new Map([
  ['GET /api/instances/:id', view('instance.view')],
  ['GET /api/instances/:id/local-network', view('instance.view')],
  ['POST /api/instances/:id/console-ticket', view('console.read')],
  ['GET /api/instances/:id/tunnel', view('multiplayer.read')],
  ['GET /api/instances/:id/lan', view('multiplayer.read')],
  ['POST /api/instances/:id/start', operate('power')],
  ['POST /api/instances/:id/stop', operate('power')],
  ['POST /api/instances/:id/restart', operate('power')],
  ['POST /api/instances/:id/detached-process/dismiss', operate('power')],
  ['DELETE /api/instances/:id/pending-restart', operate('power')],
  ['POST /api/instances/:id/command', operate('console.command')],
  ['GET /api/instances/:id/backups', operate('backup.read')],
  ['POST /api/instances/:id/backups', operate('backup.create')],
  ['GET /api/instances/:id/backup-schedule', operate('backup.read')],
  ['PATCH /api/instances/:id', manage('settings')],
  ['GET /api/instances/:id/files', manage('files')],
  ['DELETE /api/instances/:id/files', manage('files')],
  ['GET /api/instances/:id/files/content', manage('files')],
  ['PUT /api/instances/:id/files/content', manage('files')],
  ['POST /api/instances/:id/files/mkdir', manage('files')],
  ['POST /api/instances/:id/files/rename', manage('files')],
  ['POST /api/instances/:id/files/upload', manage('files')],
  ['POST /api/instances/:id/files/download-ticket', manage('files')],
  ['GET /api/instances/:id/files/download-ticket/:ticket/status', manage('files')],
  ['DELETE /api/instances/:id/files/download-ticket/:ticket', manage('files')],
  ['GET /api/instances/:id/files/download', manage('files', true)],
  ['GET /api/instances/:id/config/server.properties', manage('files')],
  ['PUT /api/instances/:id/config/server.properties', manage('files')],
  ['POST /api/instances/:id/backups/upload', manage('backup.manage')],
  ['POST /api/instances/:id/backups/:backupId/restore', manage('backup.manage')],
  ['DELETE /api/instances/:id/backups/:backupId', manage('backup.manage')],
  ['PUT /api/instances/:id/backup-schedule', manage('backup.manage')],
  ['POST /api/instances/:id/backups/:backupId/download-ticket', manage('backup.manage')],
  ['GET /api/instances/:id/backups/:backupId/download', manage('backup.manage', true)],
  ['GET /api/instances/:id/tunnel/friend-config', manage('multiplayer.friend')],
  ['GET /api/instances/:id/lan/friend', manage('multiplayer.friend')],
]);

/** Every other /api route open to more than administrators, with the access it declares. */
export const OTHER_OPEN_ROUTES: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ['GET /api/health', 'public'],
  ['GET /api/auth/status', 'public'],
  ['POST /api/auth/setup', 'public'],
  ['POST /api/auth/login', 'public'],
  ['GET /api/auth/me', 'self'],
  ['POST /api/auth/password', 'self'],
  ['GET /api/auth/session-duration', 'signedIn'],
  ['GET /api/instances', 'signedIn'],
  ['GET /api/tasks', 'signedIn'],
  ['GET /api/tasks/:id', 'signedIn'],
  ['GET /api/events', 'signedIn'],
  ['POST /api/events/read', 'signedIn'],
  ['GET /api/stats/overview', 'signedIn'],
  ['GET /api/system/metrics', 'signedIn'],
  ['GET /api/system/java', { anyInstance: 'settings' }],
  ['GET /api/system/java-runtimes', { anyInstance: 'settings' }],
  ['POST /api/launcher/shutdown', 'launcher'],
  ['POST /api/launcher/reset-password', 'launcher'],
  ['GET /api/launcher/remote-access', 'launcher'],
  ['PUT /api/launcher/remote-access/direct', 'launcher'],
  ['POST /api/launcher/remote-access/certificate', 'launcher'],
]);

/** Every route for administrators only. These declare nothing, so that a route left out of these tables is refused to members. */
export const ADMIN_ROUTES: ReadonlySet<string> = new Set([
  'PUT /api/auth/session-duration',
  'GET /api/users',
  'POST /api/users',
  'PATCH /api/users/:id',
  'POST /api/users/:id/password',
  'DELETE /api/users/:id',
  'GET /api/users/:id/grants',
  'PUT /api/users/:id/grants',
  'POST /api/instances',
  'POST /api/instances/:id/adopt-managed-directory',
  'DELETE /api/instances/:id',
  'PUT /api/instances/:id/tunnel',
  'PUT /api/instances/:id/lan',
  'GET /api/cores/:type/versions',
  'GET /api/cores/paper/:version/builds',
  'GET /api/cores/fabric/:version/loaders',
  'GET /api/cores/forge/:version/loaders',
  'GET /api/cores/neoforge/:version/loaders',
  'POST /api/cores/deploy',
  'GET /api/import/sources',
  'POST /api/import/existing',
  'POST /api/import/previews',
  'GET /api/import/previews/:id',
  'POST /api/import/previews/:id/confirm',
  'DELETE /api/import/previews/:id',
  'POST /api/import/folder-uploads',
  'POST /api/import/folder-uploads/:id/files',
  'POST /api/import/folder-uploads/:id/complete',
  'GET /api/import/folder-uploads/:id',
  'POST /api/import/folder-uploads/:id/confirm',
  'DELETE /api/import/folder-uploads/:id',
  'GET /api/system/panel-info',
  'GET /api/system/download-source',
  'PUT /api/system/download-source',
  'GET /api/system/auto-restart',
  'PUT /api/system/auto-restart',
  'GET /api/system/remote-access',
  'PUT /api/system/remote-access/direct',
  'PUT /api/system/remote-access/overlay',
  'POST /api/system/remote-access/certificate',
  'PUT /api/system/remote-access/panel-network',
  'GET /api/system/remote-access/panel-network/join',
  'POST /api/system/remote-access/panel-network/reset-secret',
  'GET /api/system/public-host',
  'PUT /api/system/public-host',
  'POST /api/system/java-runtimes/install',
  'POST /api/system/java-runtimes/install/:taskId/cancel',
  'GET /api/nodes',
  'GET /api/nodes/:id',
  'POST /api/nodes',
  'PATCH /api/nodes/:id',
  'DELETE /api/nodes/:id',
  'POST /api/nodes/:id/secret/reset',
  'GET /api/frp/runtime',
  'POST /api/frp/runtime',
  'POST /api/frp/runtime/upload',
  'GET /api/frp/endpoints',
  'POST /api/frp/endpoints',
  'PATCH /api/frp/endpoints/:id',
  'DELETE /api/frp/endpoints/:id',
  'GET /api/lan/runtime',
  'POST /api/lan/runtime',
  'POST /api/lan/runtime/upload',
]);

/** What an instance route declares for the entry above. */
export function declaredAccess({ permission, ticket }: InstanceRouteAccess): unknown {
  return ticket ? { instance: permission, ticket } : { instance: permission };
}
