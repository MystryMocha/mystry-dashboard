/**
 * Instance names are stored trimmed and must not be empty, whichever endpoint writes them: create, deploy and rename.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { InstanceInfo, TaskInfo } from '@mystry/shared';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);

const sha1 = (data: string) => createHash('sha1').update(data).digest('hex');

async function waitUntil(check: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('instance names are trimmed and checked on every write', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-instance-name-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  const { buildApp } = await import('../index.js');
  const app = await buildApp({ skipDataLock: true });
  t.after(async () => {
    await app.close();
    const { shutdownTasks } = await import('../services/task-service.js');
    await shutdownTasks();
    const { closeDb } = await import('../db.js');
    closeDb();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: { 'x-setup-token': 'b'.repeat(64) },
    payload: { username: 'admin12', password: 'password1234' },
  });
  assert.equal(setup.statusCode, 200);
  const headers = { authorization: `Bearer ${setup.json<{ token: string }>().token}` };
  const getInstance = async (id: string) =>
    (await app.inject({ method: 'GET', url: `/api/instances/${id}`, headers })).json<InstanceInfo>();

  const created = await app.inject({ method: 'POST', url: '/api/instances', headers, payload: { name: '  Survival  ' } });
  assert.equal(created.statusCode, 200);
  const id = created.json<InstanceInfo>().id;
  assert.equal((await getInstance(id)).name, 'Survival');

  await t.test('create with only spaces or with nothing is refused with the same error', async () => {
    for (const name of ['   ', '']) {
      const res = await app.inject({ method: 'POST', url: '/api/instances', headers, payload: { name } });
      assert.equal(res.statusCode, 400, res.body);
      assert.equal(res.json<{ code: string }>().code, 'server.instance.nameRequired', JSON.stringify(name));
    }
  });

  await t.test('importing a server folder stores the trimmed name and refuses an empty one before a task starts', async () => {
    const source = path.join(dataRoot, 'imports', 'old-server');
    fs.mkdirSync(source, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(source, 'server.jar'), 'server jar');
    for (const name of ['   ', '']) {
      const res = await app.inject({ method: 'POST', url: '/api/import/existing', headers, payload: { name, sourceId: 'old-server' } });
      assert.equal(res.statusCode, 400, res.body);
      assert.equal(res.json<{ code: string }>().code, 'server.instance.nameRequired', JSON.stringify(name));
    }
    const res = await app.inject({
      method: 'POST',
      url: '/api/import/existing',
      headers,
      payload: { name: '  Imported  ', sourceId: 'old-server', acceptEula: true },
    });
    assert.equal(res.statusCode, 200, res.body);
    const taskId = res.json<TaskInfo>().id;
    let task: TaskInfo | undefined;
    await waitUntil(async () => {
      task = (await app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers })).json<TaskInfo>();
      return task.status === 'completed' || task.status === 'failed';
    });
    assert.equal(task!.status, 'completed', task!.error);
    assert.equal((await getInstance(task!.result!.instanceId as string)).name, 'Imported');
  });

  await t.test('rename stores the trimmed name', async () => {
    const res = await app.inject({ method: 'PATCH', url: `/api/instances/${id}`, headers, payload: { name: '  Renamed  ' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await getInstance(id)).name, 'Renamed');
  });

  await t.test('rename to only spaces or to nothing is refused with the same error and keeps the old name', async () => {
    for (const name of ['   ', '']) {
      const res = await app.inject({ method: 'PATCH', url: `/api/instances/${id}`, headers, payload: { name } });
      assert.equal(res.statusCode, 400, res.body);
      assert.equal(res.json<{ code: string }>().code, 'server.instance.nameRequired', JSON.stringify(name));
    }
    assert.equal((await getInstance(id)).name, 'Renamed');
  });

  await t.test('deploy stores the trimmed name', async (t) => {
    const jar = 'server jar';
    const detail = JSON.stringify({
      downloads: { server: { url: 'https://piston-data.mojang.com/v1/objects/fixture/server.jar', sha1: sha1(jar) } },
    });
    t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
      const value = String(url);
      if (value.includes('version_manifest')) {
        return Response.json({
          versions: [{ id: '1.21.1', url: 'https://piston-meta.mojang.com/v1/packages/fixture/1.21.1.json', sha1: sha1(detail) }],
        });
      }
      if (value.endsWith('/1.21.1.json')) return new Response(detail);
      if (value.endsWith('/server.jar')) return new Response(jar);
      throw new TypeError('fetch failed');
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/cores/deploy',
      headers,
      payload: { name: '  Deployed  ', coreType: 'vanilla', mcVersion: '1.21.1', acceptEula: true },
    });
    assert.equal(res.statusCode, 200, res.body);
    const taskId = res.json<TaskInfo>().id;
    let task: TaskInfo | undefined;
    await waitUntil(async () => {
      task = (await app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers })).json<TaskInfo>();
      return task.status === 'completed' || task.status === 'failed';
    });
    assert.equal(task!.status, 'completed', task!.error);
    assert.equal((await getInstance(task!.result!.instanceId as string)).name, 'Deployed');
  });

  await t.test('deploy with only spaces or with nothing is refused before a task starts', async () => {
    for (const name of ['   ', '']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/cores/deploy',
        headers,
        payload: { name, coreType: 'vanilla', mcVersion: '1.21.1' },
      });
      assert.equal(res.statusCode, 400, res.body);
      assert.equal(res.json<{ code: string }>().code, 'server.instance.nameRequired', JSON.stringify(name));
    }
  });
});
