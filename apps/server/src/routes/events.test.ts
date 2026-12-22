import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { InjectOptions } from 'fastify';
import type {
  AuthUser,
  InstanceGrant,
  InstanceInfo,
  ListEventsResult,
  MarkEventsReadResult,
  UserSummary,
} from '@mystry/shared';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);
process.env.RATE_LIMIT_MAX = '10000';
process.env.AUTH_RATE_LIMIT_MAX = '1000';

type Method = NonNullable<InjectOptions['method']>;

test('panel events enforce grant visibility, redaction, monotonic cursors, snapshots and retention', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-events-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  process.env.MYSTRY_CONFIG_PATH = path.join(dataRoot, 'none.env');
  process.env.BACKUP_DIR = path.join(dataRoot, 'backups');

  const { buildApp } = await import('../index.js');
  const { getDb, closeDb } = await import('../db.js');
  const {
    prunePanelEvents,
    recordPanelEvent,
    recordTaskSettledEvent,
  } = await import('../services/event-service.js');
  const { runBackgroundTask, shutdownTasks } = await import('../services/task-service.js');

  const app = await buildApp({ skipDataLock: true, logStream: { write() {} } });
  t.after(async () => {
    await app.close();
    await shutdownTasks();
    closeDb();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const call = (token: string, method: Method, url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload !== undefined ? { payload } : {}),
    });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: { 'x-setup-token': process.env.SETUP_TOKEN },
    payload: { username: 'owner', password: 'owner-password' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  const owner = setup.json<{ token: string; user: AuthUser }>();

  const createInstance = async (name: string) => {
    const res = await call(owner.token, 'POST', '/api/instances', { name });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<InstanceInfo>();
  };
  const alpha = await createInstance('Alpha');
  const beta = await createInstance('Beta');

  const createMember = async (username: string) => {
    const created = await call(owner.token, 'POST', '/api/users', {
      username,
      password: `${username}-initial`,
      role: 'member',
    });
    assert.equal(created.statusCode, 200, created.body);
    const summary = created.json<UserSummary>();
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username, password: `${username}-initial` },
    });
    assert.equal(signIn.statusCode, 200, signIn.body);
    const firstToken = signIn.json<{ token: string }>().token;
    const changed = await call(firstToken, 'POST', '/api/auth/password', {
      currentPassword: `${username}-initial`,
      newPassword: `${username}-password`,
    });
    assert.equal(changed.statusCode, 200, changed.body);
    return { user: summary, token: changed.json<{ token: string }>().token };
  };

  const setGrants = async (userId: string, grants: InstanceGrant[]) => {
    const res = await call(owner.token, 'PUT', `/api/users/${userId}/grants`, { grants });
    assert.equal(res.statusCode, 200, res.body);
  };

  const viewer = await createMember('viewer');
  const operator = await createMember('operator');
  const manager = await createMember('manager');

  await setGrants(viewer.user.id, [{ instanceId: alpha.id, level: 'view' }]);
  await setGrants(operator.user.id, [{ instanceId: alpha.id, level: 'operate' }]);
  await setGrants(manager.user.id, [{ instanceId: alpha.id, level: 'manage' }]);

  // Manager saves a file on Alpha and a temp account changes password.
  const writeFileRes = await call(manager.token, 'PUT', `/api/instances/${alpha.id}/files/content`, {
    path: 'notes.txt',
    content: 'hello',
  });
  assert.equal(writeFileRes.statusCode, 200, writeFileRes.body);

  // Record synthetic events covering every visibility level and path redaction.
  const viewCrashId = recordPanelEvent({
    category: 'system',
    tone: 'danger',
    eventType: 'instance.crashed',
    instance: { id: alpha.id, name: alpha.name },
    minAccess: 'view',
    message: { key: 'server.events.instance.crashed' },
    error: 'Failed reading C:\\secret\\folder\\server.jar',
  })!;
  const operateTaskId = recordTaskSettledEvent('backup', 'failed', alpha.id, null, {
    key: 'server.tasks.restartCleanupFailed',
    params: { reason: '/opt/panel/data/staging/tmp.zip denied' },
  })!;
  const otherInstanceId = recordPanelEvent({
    category: 'system',
    tone: 'danger',
    eventType: 'instance.crashed',
    instance: { id: beta.id, name: beta.name },
    minAccess: 'view',
    message: { key: 'server.events.instance.crashed' },
  })!;
  const adminDeployTaskId = recordTaskSettledEvent('deploy', 'completed', null, alpha.id)!;

  assert.ok(viewCrashId > 0 && operateTaskId > 0 && otherInstanceId > 0 && adminDeployTaskId > 0);

  // Background task settlement writes a task event automatically.
  const bgTask = await runBackgroundTask('backup', { key: 'server.tasks.queued' }, async () => {}, { instanceId: alpha.id });
  assert.ok(bgTask.id);
  for (let i = 0; i < 100; i += 1) {
    const check = await call(owner.token, 'GET', `/api/tasks/${bgTask.id}`);
    if (check.json<{ status: string }>().status === 'completed') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const listEvents = async (token: string, query = '') => {
    const res = await call(token, 'GET', `/api/events${query}`);
    assert.equal(res.statusCode, 200, res.body);
    return res.json<ListEventsResult>();
  };

  const adminFeed = await listEvents(owner.token, '?limit=50');
  assert.ok(adminFeed.events.some((ev) => ev.id === adminDeployTaskId));
  assert.ok(adminFeed.events.some((ev) => ev.id === otherInstanceId));
  assert.ok(adminFeed.events.some((ev) => ev.eventType === 'task.completed' && ev.instanceId === alpha.id));
  assert.equal(adminFeed.events.find((ev) => ev.id === viewCrashId)?.error, 'Failed reading C:\\secret\\folder\\server.jar');

  const viewerFeed = await listEvents(viewer.token, '?limit=50');
  assert.ok(viewerFeed.events.some((ev) => ev.eventType === 'auth.passwordChanged'));
  assert.ok(viewerFeed.events.some((ev) => ev.id === viewCrashId));
  assert.ok(!viewerFeed.events.some((ev) => ev.id === operateTaskId));
  assert.ok(!viewerFeed.events.some((ev) => ev.eventType === 'file.saved'));
  assert.ok(!viewerFeed.events.some((ev) => ev.id === otherInstanceId));
  assert.ok(!viewerFeed.events.some((ev) => ev.id === adminDeployTaskId));
  assert.ok(!viewerFeed.events.some((ev) => ev.eventType === 'user.created'));
  assert.equal(viewerFeed.events.filter((ev) => ev.eventType === 'auth.passwordChanged').length, 1);

  // Path redaction applies to member responses without modifying path-redaction.ts.
  assert.equal(viewerFeed.events.find((ev) => ev.id === viewCrashId)?.error, 'Failed reading server.jar');

  const operatorFeed = await listEvents(operator.token, '?limit=50');
  assert.ok(operatorFeed.events.some((ev) => ev.id === viewCrashId));
  assert.ok(operatorFeed.events.some((ev) => ev.id === operateTaskId));
  assert.ok(!operatorFeed.events.some((ev) => ev.eventType === 'file.saved'));
  assert.ok(!operatorFeed.events.some((ev) => ev.id === adminDeployTaskId));
  const redactedTask = operatorFeed.events.find((ev) => ev.id === operateTaskId)!;
  assert.ok(redactedTask.error && !redactedTask.error.includes('/opt/panel') && redactedTask.error.includes('tmp.zip'));

  const managerFeed = await listEvents(manager.token, '?limit=50');
  assert.ok(managerFeed.events.some((ev) => ev.id === viewCrashId));
  assert.ok(managerFeed.events.some((ev) => ev.id === operateTaskId));
  assert.ok(managerFeed.events.some((ev) => ev.eventType === 'file.saved' && ev.actorUsername === 'manager'));
  assert.ok(!managerFeed.events.some((ev) => ev.id === adminDeployTaskId));
  assert.ok(!managerFeed.events.some((ev) => ev.eventType === 'user.created'));

  // Downgrading and revoking grants immediately hides previously visible events (including self-authored manage events).
  await setGrants(manager.user.id, [{ instanceId: alpha.id, level: 'view' }]);
  const downgradedFeed = await listEvents(manager.token, '?limit=50');
  assert.ok(downgradedFeed.events.some((ev) => ev.id === viewCrashId));
  assert.ok(!downgradedFeed.events.some((ev) => ev.eventType === 'file.saved'));
  await setGrants(manager.user.id, []);
  const revokedFeed = await listEvents(manager.token, '?limit=50');
  assert.ok(!revokedFeed.events.some((ev) => ev.id === viewCrashId));

  // Leading slashes in file paths are normalized so admins and members see the same relative path.
  const leadingSlashWrite = await call(owner.token, 'PUT', `/api/instances/${alpha.id}/files/content`, {
    path: '/plugins/note.txt',
    content: 'hi',
  });
  assert.equal(leadingSlashWrite.statusCode, 200, leadingSlashWrite.body);

  // Monotonic read cursor clamping and unreadCount (re-fetch latest after the two setGrants and file write events above).
  const beforeRead = await listEvents(owner.token, '?limit=50');
  const adminSlashEvent = beforeRead.events.find((ev) => ev.eventType === 'file.saved' && ev.message.includes('note.txt'));
  assert.equal(adminSlashEvent?.message, 'Saved file plugins/note.txt.');
  assert.equal(beforeRead.unreadCount, beforeRead.events.length);
  assert.ok(beforeRead.latestId > adminFeed.latestId);
  const clampedFuture = await call(owner.token, 'POST', '/api/events/read', { lastReadId: 999_999_999 });
  assert.equal(clampedFuture.statusCode, 200, clampedFuture.body);
  assert.deepEqual(clampedFuture.json<MarkEventsReadResult>(), { lastReadId: beforeRead.latestId, unreadCount: 0 });
  const oversized = await call(owner.token, 'POST', '/api/events/read', { lastReadId: Number.MAX_SAFE_INTEGER + 1 });
  assert.equal(oversized.statusCode, 400, oversized.body);
  const backwards = await call(owner.token, 'POST', '/api/events/read', { lastReadId: 1 });
  assert.equal(backwards.statusCode, 200, backwards.body);
  assert.deepEqual(backwards.json<MarkEventsReadResult>(), { lastReadId: beforeRead.latestId, unreadCount: 0 });

  // No-op grant replacement does not emit a duplicate user.grantsUpdated event.
  const grantsCountBefore = beforeRead.events.filter((ev) => ev.eventType === 'user.grantsUpdated').length;
  await setGrants(viewer.user.id, [{ instanceId: alpha.id, level: 'view' }]);
  const afterNoOpGrants = await listEvents(owner.token, '?limit=50');
  assert.equal(afterNoOpGrants.events.filter((ev) => ev.eventType === 'user.grantsUpdated').length, grantsCountBefore);

  // Member read cursor clamps to the newest event visible to that member, not hidden admin events.
  const viewerVisible = await listEvents(viewer.token, '?limit=50');
  const viewerRead = await call(viewer.token, 'POST', '/api/events/read', { lastReadId: beforeRead.latestId + 100 });
  assert.equal(viewerRead.statusCode, 200, viewerRead.body);
  assert.deepEqual(viewerRead.json<MarkEventsReadResult>(), { lastReadId: viewerVisible.latestId, unreadCount: 0 });

  // Category filter, hasMore, beforeId descending pagination and afterId ascending polling.
  const page1 = await listEvents(owner.token, '?limit=1&category=system');
  assert.equal(page1.events.length, 1);
  assert.equal(page1.hasMore, true);
  const page2 = await listEvents(owner.token, `?limit=2&beforeId=${page1.events[0]!.id}&category=system`);
  assert.equal(page2.events.length, 1);
  assert.equal(page2.hasMore, false);
  const newer = await listEvents(owner.token, `?afterId=${page2.events[0]!.id}&limit=1&category=system`);
  assert.deepEqual(newer.events.map((ev) => ev.id), [page1.events[0]!.id]);
  const allAfterFirst = await listEvents(owner.token, `?afterId=${0}&limit=2&category=system`);
  assert.equal(allAfterFirst.hasMore, false);
  assert.ok(allAfterFirst.events[0]!.id < allAfterFirst.events[1]!.id);

  // Process lifecycle listener records instance.crashed vs instance.startFailed based on exitedAfterReady.
  const { EventEmitter } = await import('node:events');
  const { attachProcessEventLifecycle, detachProcessEventLifecycle } = await import('../services/event-service.js');
  const emitter = Object.assign(new EventEmitter(), {
    ready: false,
    exitedAfterReady() { return this.ready; },
  });
  attachProcessEventLifecycle(emitter);
  try {
    emitter.ready = false;
    emitter.emit('status', alpha.id, 'crashed');
    emitter.ready = true;
    emitter.emit('status', alpha.id, 'crashed');
  } finally {
    detachProcessEventLifecycle(emitter);
  }
  const lifecycleFeed = await listEvents(owner.token, '?limit=50&category=system');
  assert.ok(lifecycleFeed.events.some((ev) => ev.eventType === 'instance.startFailed' && ev.instanceId === alpha.id));
  assert.ok(lifecycleFeed.events.some((ev) => ev.eventType === 'instance.crashed' && ev.instanceId === alpha.id));

  // Missing user on PUT /api/users/:id/grants returns 404.
  const missingUserGrants = await call(owner.token, 'PUT', '/api/users/no-such-user/grants', { grants: [] });
  assert.equal(missingUserGrants.statusCode, 404, missingUserGrants.body);

  // Snapshots survive deleting the actor and the instance.
  await setGrants(manager.user.id, [{ instanceId: beta.id, level: 'manage' }]);
  const betaWrite = await call(manager.token, 'PUT', `/api/instances/${beta.id}/files/content`, {
    path: 'keep.txt',
    content: 'snapshot',
  });
  assert.equal(betaWrite.statusCode, 200, betaWrite.body);
  assert.equal((await call(owner.token, 'DELETE', `/api/users/${manager.user.id}`)).statusCode, 200);
  assert.equal((await call(owner.token, 'DELETE', `/api/instances/${beta.id}`)).statusCode, 200);
  const afterDelete = await listEvents(owner.token, '?limit=50');
  const snapshotEvent = afterDelete.events.find((ev) => ev.eventType === 'file.saved' && ev.instanceId === beta.id);
  assert.ok(snapshotEvent);
  assert.equal(snapshotEvent.actorUsername, 'manager');
  assert.equal(snapshotEvent.instanceName, 'Beta');

  // Retention pruning keeps exactly the newest N rows while keeping IDs monotonic.
  const removed = prunePanelEvents(5);
  assert.ok(removed > 0);
  const remaining = (getDb().prepare('SELECT id FROM panel_events ORDER BY id DESC').all() as Array<{ id: number }>).map((row) => Number(row.id));
  assert.equal(remaining.length, 5);
  const nextId = recordPanelEvent({
    category: 'action',
    tone: 'info',
    eventType: 'test.afterPrune',
    minAccess: 'admin',
    message: 'After prune',
  })!;
  assert.ok(nextId > remaining[0]!);
});
