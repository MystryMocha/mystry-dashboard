/**
 * What a member may do with an instance, by the level of its grant there: which routes answer, how the rest refuse, what the
 * responses leave out, and how a change of grant reaches tasks, unused tickets and open consoles. Administrators manage grants.
 */
import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import {
  CONSOLE_CLOSE_SESSION_REVOKED,
  type ConsoleMessage,
  type DashboardMetrics,
  type InstanceAccessLevel,
  type InstanceGrant,
  type InstanceInfo,
  type JavaRuntimeListResult,
  type StatsOverview,
  type TaskInfo,
  type UserSummary,
} from '@mystry/shared';
import type { InstanceRow } from '../db.js';
import { INSTANCE_ROUTES } from '../test-fixtures/route-access.js';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);
process.env.RATE_LIMIT_MAX = '100000';
process.env.AUTH_RATE_LIMIT_MAX = '1000';

type Method = NonNullable<InjectOptions['method']>;

/** The level order of the Instance Access table in docs/api.md, written out rather than taken from the code under test. */
const LEVEL_ORDER: readonly InstanceAccessLevel[] = ['view', 'operate', 'manage'];
const reaches = (granted: InstanceAccessLevel, required: InstanceAccessLevel) =>
  LEVEL_ORDER.indexOf(granted) >= LEVEL_ORDER.indexOf(required);

function fakeChild(): ChildProcessWithoutNullStreams {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  Object.assign(child, {
    pid: Math.floor(Math.random() * 100_000) + 10_000,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: () => true,
  });
  setImmediate(() => child.emit('spawn'));
  return child;
}

async function eventually(done: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; !done(); attempt += 1) {
    assert.ok(attempt < 1000, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('a member reaches each instance only as far as its grant goes', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-instance-access-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  process.env.MYSTRY_CONFIG_PATH = path.join(dataRoot, 'none.env');
  // Backups are made below, and must stay in the test directory whatever the environment says.
  process.env.BACKUP_DIR = path.join(dataRoot, 'backups');
  const { buildApp } = await import('../index.js');
  const { getDb, closeDb } = await import('../db.js');
  const { processManager } = await import('../services/process-manager.js');
  const { getInstanceRow } = await import('../services/instance-service.js');
  const { createTask, listTasks, shutdownTasks } = await import('../services/task-service.js');
  const { getSharedMetricsService } = await import('../services/stats-service.js');
  const { saveInstanceLan } = await import('../services/lan-service.js');
  const { defaultInstanceDir } = await import('../utils/path.js');
  const app = await buildApp({ skipDataLock: true, logStream: { write() {} } });
  t.after(async () => {
    await app.close();
    await shutdownTasks();
    closeDb();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const db = getDb();

  const call = (token: string, method: Method, url: string, payload?: object | string, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...headers }, ...(payload !== undefined ? { payload } : {}) });
  const expectError = (response: LightMyRequestResponse, statusCode: number, code: string, what = '') => {
    assert.equal(response.statusCode, statusCode, `${what} ${response.body}`);
    assert.equal(response.json().code, code, `${what} ${response.body}`);
  };
  const isRefusal = (response: LightMyRequestResponse) =>
    (response.statusCode === 404 && response.json().code === 'server.instance.notFound')
    || (response.statusCode === 403 && response.json().code === 'server.common.forbidden');
  /** The same request on a granted instance and on one that does not exist must be indistinguishable. */
  const assertLikeMissing = async (token: string, method: Method, url: (id: string) => string, id: string) => {
    const hidden = await call(token, method, url(id));
    const missing = await call(token, method, url('no-such-instance'));
    expectError(hidden, 404, 'server.instance.notFound', `${method} ${url(id)}`);
    assert.equal(hidden.body, missing.body, `${method} ${url(id)}`);
    assert.equal(hidden.headers['content-type'], missing.headers['content-type']);
    assert.equal(hidden.headers['content-length'], missing.headers['content-length']);
  };

  const setup = await app.inject({
    method: 'POST', url: '/api/auth/setup', headers: { 'x-setup-token': process.env.SETUP_TOKEN }, payload: { username: 'owner', password: 'owner-password' },
  });
  assert.equal(setup.statusCode, 200);
  const admin = setup.json<{ token: string; user: { id: string } }>();
  const createInstance = async (name: string) => {
    const created = await call(admin.token, 'POST', '/api/instances', { name });
    assert.equal(created.statusCode, 200, created.body);
    return created.json<InstanceInfo>().id;
  };
  const granted = await createInstance('granted');
  const other = await createInstance('other');

  // Members can only be made by writing the role directly until the interface offers it.
  const addMember = async (username: string) => {
    const created = await call(admin.token, 'POST', '/api/users', { username, password: `${username}-password`, role: 'admin' });
    assert.equal(created.statusCode, 200, created.body);
    const { id } = created.json<UserSummary>();
    db.prepare("UPDATE users SET role = 'member', must_change_password = 0 WHERE id = ?").run(id);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: `${username}-password` } });
    assert.equal(login.statusCode, 200, login.body);
    return { id, token: login.json<{ token: string }>().token };
  };
  const member = await addMember('friend');
  const grantsUrl = `/api/users/${member.id}/grants`;
  const setGrants = async (grants: InstanceGrant[]) => {
    const response = await call(admin.token, 'PUT', grantsUrl, { grants });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<InstanceGrant[]>();
  };
  const grantLevel = (level: InstanceAccessLevel | null) => setGrants(level ? [{ instanceId: granted, level }] : []);
  const settleTasks = () => eventually(() => listTasks(200).every((task) => task.status !== 'pending' && task.status !== 'running'), 'tasks to settle');

  await t.test('administrators set grants, and bad requests are refused with their own code', async () => {
    assert.deepEqual((await call(admin.token, 'GET', grantsUrl)).json(), []);
    const saved = await setGrants([{ instanceId: other, level: 'operate' }, { instanceId: granted, level: 'view' }]);
    const byInstance = (grants: InstanceGrant[]) => [...grants].sort((a, b) => (a.instanceId < b.instanceId ? -1 : 1));
    assert.deepEqual(byInstance(saved), byInstance([{ instanceId: granted, level: 'view' }, { instanceId: other, level: 'operate' }]));
    assert.deepEqual((await call(admin.token, 'GET', grantsUrl)).json(), saved);

    expectError(await call(admin.token, 'GET', '/api/users/no-such-user/grants'), 404, 'server.users.notFound');
    expectError(await call(admin.token, 'PUT', '/api/users/no-such-user/grants', { grants: [] }), 404, 'server.users.notFound');
    const unknown = await call(admin.token, 'PUT', grantsUrl, { grants: [{ instanceId: 'no-such-instance', level: 'view' }] });
    expectError(unknown, 400, 'server.users.grantInstanceNotFound');
    assert.deepEqual(unknown.json().params, { instanceId: 'no-such-instance' });
    expectError(await call(admin.token, 'PUT', grantsUrl, { grants: [{ instanceId: granted, level: 'view' }, { instanceId: granted, level: 'manage' }] }),
      400, 'server.common.invalidRequest');
    for (const body of [{ grants: [{ instanceId: granted, level: 'admin' }] }, { grants: [{ instanceId: granted }] }, {}]) {
      assert.equal((await call(admin.token, 'PUT', grantsUrl, body)).statusCode, 400, JSON.stringify(body));
    }
    expectError(await call(admin.token, 'PUT', `/api/users/${admin.user.id}/grants`, { grants: [] }), 409, 'server.users.cannotChangeSelf');
    // A refused change leaves the grants as they were.
    assert.deepEqual((await call(admin.token, 'GET', grantsUrl)).json(), saved);
    for (const [method, payload] of [['GET', undefined], ['PUT', { grants: [] }]] as const) {
      expectError(await call(member.token, method, grantsUrl, payload), 403, 'server.common.forbidden');
    }
  });

  await t.test('every instance route follows the level of the grant, and without one answers like a missing instance', async (st) => {
    // Nothing is started for real; a backup made at operate and above runs against the empty instance.
    for (const name of ['start', 'stop', 'restart', 'dismissOrphan'] as const) st.mock.method(processManager, name, async () => {});
    for (const level of [null, ...LEVEL_ORDER]) {
      await grantLevel(level);
      for (const [route, expected] of INSTANCE_ROUTES) {
        const [method, pattern] = route.split(' ') as [Method, string];
        const url = (id: string) => pattern.replace(':id', id).replace(/:\w+/g, 'sample');
        // An instance without a grant looks missing whatever the grant on another instance.
        await assertLikeMissing(member.token, method, url, other);
        if (level === null) {
          await assertLikeMissing(member.token, method, url, granted);
          continue;
        }
        const response = await call(member.token, method, url(granted));
        if (reaches(level, expected.level)) {
          assert.ok(!isRefusal(response) && response.statusCode < 500, `${level} reaches ${route}: ${response.statusCode} ${response.body}`);
        } else {
          expectError(response, 403, 'server.common.forbidden', `${level} on ${route}`);
        }
      }
    }
    await settleTasks();
    // A download that carries a ticket skips the sign-in hook, so a ticket that is not valid must not tell instances apart either.
    const downloads = [
      (id: string) => `/api/instances/${id}/files/download?path=server.properties&ticket=forged`,
      (id: string) => `/api/instances/${id}/backups/sample/download?ticket=forged`,
    ];
    for (const url of downloads) {
      const [hidden, missing] = await Promise.all([other, 'no-such-instance'].map((id) => app.inject({ url: url(id) })));
      expectError(hidden!, 401, 'server.files.download.linkExpired', url(other));
      assert.equal(hidden!.body, missing!.body);
    }
  });

  await t.test('a request refused for its grant is answered before its body is read', async () => {
    const malformed = (token: string) =>
      call(token, 'PATCH', `/api/instances/${granted}`, '{', { 'content-type': 'application/json' });
    await grantLevel(null);
    expectError(await malformed(member.token), 404, 'server.instance.notFound');
    await grantLevel('operate');
    expectError(await malformed(member.token), 403, 'server.common.forbidden');
    // Only a request let through gets to the body and finds it broken.
    await grantLevel('manage');
    const parsed = await malformed(member.token);
    assert.equal(parsed.statusCode, 400, parsed.body);
  });

  await t.test('each level writes what it may and is refused the next level up', async (st) => {
    const stop = st.mock.method(processManager, 'stop', async () => {});
    await grantLevel('view');
    expectError(await call(member.token, 'POST', `/api/instances/${granted}/stop`), 403, 'server.common.forbidden');
    assert.equal(stop.mock.callCount(), 0);
    await grantLevel('operate');
    const stopped = await call(member.token, 'POST', `/api/instances/${granted}/stop`);
    assert.equal(stopped.statusCode, 200, stopped.body);
    assert.equal(stop.mock.callCount(), 1);

    const schedule = `/api/instances/${granted}/backup-schedule`;
    const plan = { enabled: true, time: '23:30', keep: 3 };
    expectError(await call(member.token, 'PUT', schedule, plan), 403, 'server.common.forbidden');
    assert.equal((await call(member.token, 'GET', schedule)).json().enabled, false);
    await grantLevel('manage');
    assert.equal((await call(member.token, 'PUT', schedule, plan)).statusCode, 200);
    assert.equal((await call(member.token, 'GET', schedule)).json().enabled, true);

    // Deleting an instance, and its multiplayer settings, stay with administrators whatever the grant.
    await setGrants([{ instanceId: granted, level: 'manage' }, { instanceId: other, level: 'manage' }]);
    expectError(await call(member.token, 'DELETE', `/api/instances/${other}`), 403, 'server.common.forbidden');
    expectError(await call(member.token, 'PUT', `/api/instances/${granted}/lan`, { enabled: false }), 403, 'server.common.forbidden');
    expectError(await call(member.token, 'PUT', `/api/instances/${granted}/tunnel`, { enabled: false }), 403, 'server.common.forbidden');
    assert.ok(getInstanceRow(other));
  });

  await t.test('a member sees only what its grants show, without secrets or absolute paths', async (st) => {
    await grantLevel('view');
    const list = (await call(member.token, 'GET', '/api/instances')).json<InstanceInfo[]>();
    assert.deepEqual(list.map((info) => [info.id, info.access, info.installPath]), [[granted, 'view', null]]);
    const detail = (await call(member.token, 'GET', `/api/instances/${granted}`)).json<InstanceInfo>();
    assert.deepEqual([detail.access, detail.installPath], ['view', null]);
    const everything = (await call(admin.token, 'GET', '/api/instances')).json<InstanceInfo[]>();
    assert.deepEqual(everything.map((info) => info.access), ['admin', 'admin']);
    assert.ok(everything.every((info) => typeof info.installPath === 'string' && path.isAbsolute(info.installPath)));

    // The shared sample is cached between requests: the member's copy leaves the other instance out, the cache keeps it.
    const sample: DashboardMetrics = {
      sampledAt: new Date().toISOString(), cpuPercent: 1, memory: { usedBytes: 1, totalBytes: 2 }, disk: null, warnings: [],
      instances: {
        [granted]: { cpuPercent: 1, memoryBytes: 10, state: 'ready' },
        [other]: { cpuPercent: 2, memoryBytes: 20, state: 'ready' },
      },
    };
    st.mock.method(getSharedMetricsService(), 'get', async () => sample);
    assert.deepEqual(Object.keys((await call(member.token, 'GET', '/api/system/metrics')).json<DashboardMetrics>().instances), [granted]);
    assert.deepEqual(Object.keys(sample.instances).sort(), [granted, other].sort());
    assert.deepEqual(Object.keys((await call(admin.token, 'GET', '/api/system/metrics')).json<DashboardMetrics>().instances).sort(),
      [granted, other].sort());

    // The overview counts only the granted instance's runs and resource use; the whole machine stays as it is.
    const sampledAt = new Date(Date.now() - 2 * 3600_000).toISOString();
    db.prepare(`INSERT INTO metric_samples (sampled_at, instance_id, cpu_percent, memory_bytes)
      VALUES (?, NULL, 20, 1000), (?, ?, 5, 500), (?, ?, 7, 700)`).run(sampledAt, sampledAt, granted, sampledAt, other);
    const readyAt = new Date(Date.now() - 3 * 3600_000).toISOString();
    const run = db.prepare('INSERT INTO instance_runs (instance_id, started_at, ready_at) VALUES (?, ?, ?)');
    run.run(granted, readyAt, readyAt);
    run.run(other, readyAt, readyAt);
    const overview = (token: string) => call(token, 'GET', '/api/stats/overview?range=7d').then((res) => res.json<StatsOverview>());
    const instanceMemory = (stats: StatsOverview) => stats.buckets.flatMap((bucket) => bucket.instancesMemoryBytes ?? []);
    const seen = await overview(member.token);
    assert.deepEqual(seen.runs.map((item) => item.instanceId), [granted]);
    assert.deepEqual(instanceMemory(seen), [500]);
    const all = await overview(admin.token);
    assert.deepEqual(all.runs.map((item) => item.instanceId).sort(), [granted, other].sort());
    assert.deepEqual(instanceMemory(all), [1200]);

    // Java runtimes: a member who manages an instance sees which exist, not where they are, and cannot start a rescan.
    assert.equal((await call(admin.token, 'GET', '/api/system/java-runtimes')).statusCode, 200);
    const runtimePath = path.join(dataRoot, 'runtimes', 'java', 'fake', 'bin', 'java');
    db.prepare(`INSERT INTO java_runtimes (id, path, version, major_version, source, verified_at, available)
      VALUES ('fake-runtime', ?, '21.0.1', 21, 'panel', '2026-01-01', 1)`).run(runtimePath);
    expectError(await call(member.token, 'GET', '/api/system/java-runtimes'), 403, 'server.common.forbidden');
    await grantLevel('manage');
    const runtimes = (await call(member.token, 'GET', '/api/system/java-runtimes')).json<JavaRuntimeListResult>().runtimes;
    assert.ok(runtimes.length > 0);
    assert.ok(runtimes.every((runtime) => runtime.path === null));
    expectError(await call(member.token, 'GET', '/api/system/java-runtimes?refresh=1'), 403, 'server.common.forbidden');
    const adminRuntimes = (await call(admin.token, 'GET', '/api/system/java-runtimes')).json<JavaRuntimeListResult>().runtimes;
    assert.equal(adminRuntimes.find((runtime) => runtime.id === 'fake-runtime')?.path, runtimePath);

    // The virtual LAN's secret goes only into the instructions for a friend, which need manage.
    const { networkSecret } = saveInstanceLan(granted, { enabled: true });
    const secrets = [process.env.JWT_SECRET!, process.env.SETUP_TOKEN!, process.env.LAUNCHER_TOKEN!, networkSecret];
    const absolute = [dataRoot, defaultInstanceDir(granted), runtimePath].flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
    const readable = [
      '/api/auth/me', '/api/auth/session-duration', '/api/instances', `/api/instances/${granted}`, `/api/instances/${granted}/local-network`,
      `/api/instances/${granted}/tunnel`, `/api/instances/${granted}/lan`, `/api/instances/${granted}/backups`,
      `/api/instances/${granted}/backup-schedule`, `/api/instances/${granted}/files`, `/api/instances/${granted}/config/server.properties`,
      '/api/tasks', '/api/system/metrics', '/api/stats/overview', '/api/system/java', '/api/system/java-runtimes',
    ];
    for (const url of readable) {
      const response = await call(member.token, 'GET', url);
      assert.equal(response.statusCode, 200, `${url} ${response.body}`);
      for (const value of [...secrets, ...absolute]) assert.ok(!response.body.includes(value), `${url} leaks ${value}`);
    }
    const friend = await call(member.token, 'GET', `/api/instances/${granted}/lan/friend`);
    assert.equal(friend.statusCode, 200, friend.body);
    // The scan above would have caught the secret: the one response meant to carry it does.
    assert.ok(friend.body.includes(networkSecret));
    for (const value of absolute) assert.ok(!friend.body.includes(value), `friend instructions leak ${value}`);
    await grantLevel('operate');
    expectError(await call(member.token, 'GET', `/api/instances/${granted}/lan/friend`), 403, 'server.common.forbidden');
  });

  await t.test('tasks are seen through the current grant on their instance', async () => {
    await grantLevel('operate');
    const backup = await call(member.token, 'POST', `/api/instances/${granted}/backups`);
    assert.equal(backup.statusCode, 200, backup.body);
    const backupTask = backup.json<TaskInfo>();
    await settleTasks();
    const finished = listTasks(200).find((task) => task.id === backupTask.id);
    assert.equal(finished?.status, 'completed', finished?.error ?? undefined);
    // A restore belongs to its instance too.
    await grantLevel('manage');
    const restoreUrl = `/api/instances/${granted}/backups/${finished.result?.backupId}/restore`;
    const restore = await call(member.token, 'POST', restoreUrl, { backupCurrent: false });
    assert.equal(restore.statusCode, 200, restore.body);
    const restoreTask = restore.json<TaskInfo>();
    await settleTasks();
    await grantLevel('operate');
    const onOther = createTask('backup', undefined, other);
    const panelTask = createTask('deploy');
    const listed = async (token: string) => (await call(token, 'GET', '/api/tasks')).json<{ tasks: TaskInfo[] }>().tasks.map((task) => task.id);
    const memberTasks = await listed(member.token);
    assert.ok(memberTasks.includes(backupTask.id) && memberTasks.includes(restoreTask.id));
    assert.ok(!memberTasks.includes(onOther.id) && !memberTasks.includes(panelTask.id));
    assert.equal((await call(member.token, 'GET', `/api/tasks/${backupTask.id}`)).statusCode, 200);
    const adminTasks = await listed(admin.token);
    assert.ok([backupTask.id, onOther.id, panelTask.id].every((id) => adminTasks.includes(id)));

    // Viewing an instance does not show its tasks, and a task out of sight answers like one that does not exist.
    for (const level of ['view', null] as const) {
      await grantLevel(level);
      assert.deepEqual(await listed(member.token), []);
      for (const id of [backupTask.id, restoreTask.id, onOther.id, panelTask.id]) {
        const hidden = await call(member.token, 'GET', `/api/tasks/${id}`);
        const missing = await call(member.token, 'GET', '/api/tasks/no-such-task');
        expectError(hidden, 404, 'server.tasks.notFound');
        assert.equal(hidden.body, missing.body);
      }
    }
  });

  await t.test("a member reads errors and task texts with file names in place of the panel's absolute paths", async (st) => {
    const { panelErrorBody } = await import('../utils/errors.js');
    const { updateTask } = await import('../services/task-service.js');
    const instanceDir = defaultInstanceDir(granted);
    // The paths sit under the test's data directory, which also holds the account name of the computer.
    const leaks = (body: string) => body.includes(dataRoot) || body.includes(JSON.stringify(dataRoot).slice(1, -1));
    await grantLevel('operate');

    // The instance is bound to a Java runtime whose file was deleted after the scan.
    const runtimePath = path.join(dataRoot, 'runtimes', 'java', 'deleted', 'bin', 'java');
    db.prepare(`INSERT INTO java_runtimes (id, path, version, major_version, source, verified_at, available)
      VALUES ('deleted-runtime', ?, '21.0.1', 21, 'panel', '2026-01-01', 1)`).run(runtimePath);
    db.prepare("UPDATE instances SET java_runtime_id = 'deleted-runtime' WHERE id = ?").run(granted);
    fs.writeFileSync(path.join(instanceDir, 'server.jar'), 'stub');
    // Finding the file missing marks the runtime unavailable, and the next start would then be refused without a path.
    const startWithoutJava = (token: string) => {
      db.prepare("UPDATE java_runtimes SET available = 1 WHERE id = 'deleted-runtime'").run();
      return call(token, 'POST', `/api/instances/${granted}/start`);
    };
    const refused = await startWithoutJava(member.token);
    assert.equal(refused.statusCode, 400, refused.body);
    assert.deepEqual(refused.json(), panelErrorBody('server.instance.javaRuntimeFileMissing', { path: 'java' }));
    const refusedToAdmin = await startWithoutJava(admin.token);
    assert.equal(refusedToAdmin.statusCode, 400);
    assert.equal(refusedToAdmin.body, JSON.stringify(panelErrorBody('server.instance.javaRuntimeFileMissing', { path: runtimePath })));
    db.prepare('UPDATE instances SET java_runtime_id = NULL WHERE id = ?').run(granted);

    // An error without a message key keeps its own text, with only the file name of each path.
    const lock = path.join(instanceDir, 'world', 'session.lock');
    st.mock.method(processManager, 'stop', async () => {
      throw new Error(`EBUSY: resource busy or locked, open '${lock}'`);
    });
    const busy = await call(member.token, 'POST', `/api/instances/${granted}/stop`);
    assert.equal(busy.statusCode, 400, busy.body);
    assert.deepEqual(busy.json(), { error: "EBUSY: resource busy or locked, open 'session.lock'" });
    const busyToAdmin = await call(admin.token, 'POST', `/api/instances/${granted}/stop`);
    assert.equal(busyToAdmin.body, JSON.stringify({ error: `EBUSY: resource busy or locked, open '${lock}'` }));

    // Failed tasks: one with a message key, one with the raw text of an error.
    const kept = path.join(dataRoot, '.mystry-rollback', granted);
    const restore = createTask('restore', undefined, granted);
    updateTask(restore.id, { status: 'failed', error: { key: 'server.backups.rollbackFailed', params: { path: kept } } });
    const world = path.join(instanceDir, 'world');
    const backup = createTask('backup', undefined, granted);
    updateTask(backup.id, { status: 'failed', error: `EPERM: operation not permitted, rename '${world}' -> '${world}.old'` });
    const task = async (token: string, id: string) => (await call(token, 'GET', `/api/tasks/${id}`)).json<TaskInfo>();
    const restoreSeen = await task(member.token, restore.id);
    assert.deepEqual(restoreSeen.errorI18n, { key: 'server.backups.rollbackFailed', params: { path: granted } });
    assert.equal(restoreSeen.error,
      `Replacing the server files failed and the original files couldn't be put back automatically. They're kept in ${granted}.`);
    assert.equal((await task(member.token, backup.id)).error, "EPERM: operation not permitted, rename 'world' -> 'world.old'");
    const listed = await call(member.token, 'GET', '/api/tasks');
    assert.ok(listed.json<{ tasks: TaskInfo[] }>().tasks.some((item) => item.id === restore.id));
    assert.ok(!leaks(listed.body), listed.body);
    assert.deepEqual((await task(admin.token, restore.id)).errorI18n, { key: 'server.backups.rollbackFailed', params: { path: kept } });
    assert.equal((await task(admin.token, backup.id)).error, `EPERM: operation not permitted, rename '${world}' -> '${world}.old'`);

    // An object built from a file's keys goes out as written, even where a key looks like a message.
    await grantLevel('manage');
    const propertiesFile = path.join(instanceDir, 'server.properties');
    const properties = 'motd=A Minecraft Server\nmessage=/srv/jane/mystry/data/a1\nerror=D:/jane/mystry/world\n';
    fs.writeFileSync(propertiesFile, properties);
    const read = await call(member.token, 'GET', `/api/instances/${granted}/config/server.properties`);
    assert.equal(read.statusCode, 200, read.body);
    assert.deepEqual([read.json().message, read.json().error], ['/srv/jane/mystry/data/a1', 'D:/jane/mystry/world']);
    fs.rmSync(propertiesFile);
    // A route that does not exist has no declaration to read, and still answers.
    assert.equal((await call(member.token, 'GET', '/api/no-such-route')).statusCode, 404);
  });

  await t.test('a change of grant voids unused tickets and closes open consoles; reading the console does not allow commands', async (st) => {
    const manager = processManager as unknown as {
      spawnMinecraft: (...args: unknown[]) => ChildProcessWithoutNullStreams;
      resolveJavaCommand: (id: string | null) => Promise<string>;
    };
    let child: ChildProcessWithoutNullStreams | null = null;
    st.mock.method(manager, 'spawnMinecraft', () => {
      child = fakeChild();
      return child;
    });
    st.mock.method(manager, 'resolveJavaCommand', async () => 'java');
    fs.writeFileSync(path.join(defaultInstanceDir(granted), 'server.jar'), 'stub');
    await processManager.start(getInstanceRow(granted)! as InstanceRow);
    const running = child as ChildProcessWithoutNullStreams | null;
    assert.ok(running);
    st.after(() => {
      Object.assign(running, { exitCode: 0 });
      running.emit('exit', 0, null);
    });
    const stdin: string[] = [];
    running.stdin.on('data', (chunk) => stdin.push(String(chunk)));
    running.stdout.emit('data', Buffer.from('hello from the server\n'));

    const consoleTicket = async () => {
      const response = await call(member.token, 'POST', `/api/instances/${granted}/console-ticket`);
      assert.equal(response.statusCode, 200, response.body);
      return response.json<{ ticket: string }>().ticket;
    };
    const openConsole = async (ticket: string) => {
      const frames: ConsoleMessage[] = [];
      let closed: number | null = null;
      const socket = await app.injectWS(`/ws/console/${granted}?ticket=${encodeURIComponent(ticket)}`, {}, {
        onInit(ws) {
          ws.on('message', (raw) => frames.push(JSON.parse(String(raw)) as ConsoleMessage));
          ws.on('close', (code) => { closed = code; });
        },
      });
      return { socket, frames, closed: () => closed };
    };
    const downloadTicket = async () => {
      const response = await call(member.token, 'POST', `/api/instances/${granted}/files/download-ticket`, { path: 'server.jar' });
      assert.equal(response.statusCode, 200, response.body);
      return response.json<{ ticket: string }>().ticket;
    };
    const download = (ticket: string) =>
      app.inject({ url: `/api/instances/${granted}/files/download?path=server.jar&ticket=${encodeURIComponent(ticket)}` });

    // Tickets taken while managing the instance stop working once the grant changes, and the open console is closed.
    await grantLevel('manage');
    const unusedConsole = await consoleTicket();
    const unusedDownload = await downloadTicket();
    const opened = await openConsole(await consoleTicket());
    await eventually(() => opened.frames.some((frame) => frame.type === 'history'), 'the console history');
    await grantLevel('view');
    await eventually(() => opened.closed() !== null, 'the open console to close');
    assert.equal(opened.closed(), CONSOLE_CLOSE_SESSION_REVOKED);
    expectError(await download(unusedDownload), 401, 'server.files.download.linkExpired');
    const stale = await openConsole(unusedConsole);
    await eventually(() => stale.closed() !== null, 'the stale ticket to be refused');
    assert.equal(stale.frames.find((frame) => frame.type === 'error')?.code, 'server.instance.consoleTicketInvalid');

    // Viewing reads the console as it runs, but a command is refused without closing the connection.
    const viewing = await openConsole(await consoleTicket());
    await eventually(() => viewing.frames.some((frame) => frame.type === 'history'), 'the console history');
    assert.match(viewing.frames.find((frame) => frame.type === 'history')!.data, /hello from the server/);
    running.stdout.emit('data', Buffer.from('a later line\n'));
    await eventually(() => viewing.frames.some((frame) => frame.type === 'output' && frame.data.includes('a later line')), 'live output');
    viewing.socket.send(JSON.stringify({ type: 'command', data: 'op friend' }));
    await eventually(() => viewing.frames.some((frame) => frame.type === 'error'), 'the refusal');
    assert.equal(viewing.frames.find((frame) => frame.type === 'error')?.code, 'server.common.forbidden');
    assert.equal(viewing.closed(), null);
    assert.deepEqual(stdin, []);
    expectError(await call(member.token, 'POST', `/api/instances/${granted}/command`, { command: 'op friend' }), 403, 'server.common.forbidden');

    // Saving the same grants changes nothing, so the console stays open.
    await grantLevel('view');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(viewing.closed(), null);
    // A grant removed behind the service's back is still caught at the next command.
    db.prepare('DELETE FROM instance_grants WHERE user_id = ?').run(member.id);
    viewing.socket.send(JSON.stringify({ type: 'command', data: 'list' }));
    await eventually(() => viewing.closed() !== null, 'the console to close');
    assert.equal(viewing.closed(), CONSOLE_CLOSE_SESSION_REVOKED);
    assert.deepEqual(stdin, []);

    // Operating sends commands.
    await grantLevel('operate');
    const operating = await openConsole(await consoleTicket());
    await eventually(() => operating.frames.some((frame) => frame.type === 'history'), 'the console history');
    operating.socket.send(JSON.stringify({ type: 'command', data: 'list' }));
    await eventually(() => stdin.join('').includes('list'), 'the command to reach the server');
    operating.socket.terminate();

    // A download ticket is checked again when it is used, so a grant lowered behind the service's back stops it too.
    await grantLevel('manage');
    const lowered = await downloadTicket();
    db.prepare("UPDATE instance_grants SET level = 'operate' WHERE user_id = ?").run(member.id);
    expectError(await download(lowered), 401, 'server.files.download.linkExpired');
    await grantLevel('manage');
    const fresh = await download(await downloadTicket());
    assert.equal(fresh.statusCode, 200);
    assert.equal(fresh.body, 'stub');
  });

  await t.test('a backup download ticket is checked again when it is used', async () => {
    // The console steps above end by stopping the instance, and a backup of a stopped instance runs to the end.
    assert.equal(processManager.getStatus(granted), 'stopped');
    await grantLevel('manage');
    const made = await call(admin.token, 'POST', `/api/instances/${granted}/backups`);
    assert.equal(made.statusCode, 200, made.body);
    // Earlier steps leave tasks that never finish, so this waits for its own backup only.
    const madeTask = () => listTasks(200).find((task) => task.id === made.json<TaskInfo>().id);
    await eventually(() => madeTask()?.status === 'completed', 'the backup to finish');
    const backupId = madeTask()?.result?.backupId;
    assert.ok(backupId);
    const backupTicket = async () => {
      const response = await call(member.token, 'POST', `/api/instances/${granted}/backups/${backupId}/download-ticket`);
      assert.equal(response.statusCode, 200, response.body);
      return response.json<{ ticket: string }>().ticket;
    };
    const backupDownload = (ticket: string) =>
      app.inject({ url: `/api/instances/${granted}/backups/${backupId}/download?ticket=${encodeURIComponent(ticket)}` });
    const loweredBackup = await backupTicket();
    db.prepare("UPDATE instance_grants SET level = 'operate' WHERE user_id = ?").run(member.id);
    expectError(await backupDownload(loweredBackup), 401, 'server.files.download.linkExpired');
    await grantLevel('manage');
    const downloaded = await backupDownload(await backupTicket());
    assert.equal(downloaded.statusCode, 200);
    assert.ok(downloaded.rawPayload.length > 0);
  });

  await t.test('grants go with their instance and their account, and the user list counts them', async () => {
    const deputy = await addMember('deputy');
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(deputy.id);
    // An administrator's grants are kept and apply once the account is a member.
    const deputyGrants = await call(admin.token, 'PUT', `/api/users/${deputy.id}/grants`, { grants: [{ instanceId: other, level: 'view' }] });
    assert.equal(deputyGrants.statusCode, 200, deputyGrants.body);
    const deputyView = async () => (await call(deputy.token, 'GET', '/api/instances')).json<InstanceInfo[]>().map((info) => [info.id, info.access]);
    assert.deepEqual((await deputyView()).sort(), [[granted, 'admin'], [other, 'admin']].sort());
    db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(deputy.id);
    assert.deepEqual(await deputyView(), [[other, 'view']]);

    await setGrants([{ instanceId: granted, level: 'operate' }, { instanceId: other, level: 'view' }]);
    const counts = async () => Object.fromEntries((await call(admin.token, 'GET', '/api/users')).json<UserSummary[]>()
      .map((user) => [user.username, user.grantCount]));
    assert.deepEqual(await counts(), { owner: 0, friend: 2, deputy: 1 });

    const removed = await call(admin.token, 'DELETE', `/api/instances/${other}`);
    assert.equal(removed.statusCode, 200, removed.body);
    assert.deepEqual((await call(admin.token, 'GET', grantsUrl)).json(), [{ instanceId: granted, level: 'operate' }]);
    assert.deepEqual(await counts(), { owner: 0, friend: 1, deputy: 0 });

    assert.equal((await call(admin.token, 'DELETE', `/api/users/${member.id}`)).statusCode, 200);
    assert.deepEqual(db.prepare('SELECT user_id FROM instance_grants').all(), []);
  });
});
