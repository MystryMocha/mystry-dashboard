/**
 * Sign-in is checked before the body is read, so a request that is not signed in gets no body parsed for it. A body can take
 * minutes to arrive, though, and the session may be revoked meanwhile; the request must then be refused, not carried out.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { BackupScheduleInfo } from '@mystry/shared';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);

test('a session revoked while the body arrives refuses the request', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-sign-in-after-body-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  const { buildApp } = await import('../index.js');
  const { defaultInstanceDir } = await import('../utils/path.js');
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
  let password = 'password1234';
  let token = setup.json<{ token: string }>().token;
  const created = await app.inject({
    method: 'POST',
    url: '/api/instances',
    headers: { authorization: `Bearer ${token}` },
    payload: { name: 'revoked-mid-body' },
  });
  assert.equal(created.statusCode, 200);
  const id = created.json<{ id: string }>().id;

  /** Sends the start of the body, revokes the session by changing the password once the server reads it, then sends the rest. */
  async function sendWhileRevoking(method: 'PUT' | 'POST', url: string, body: unknown) {
    const text = JSON.stringify(body);
    const stream = new PassThrough();
    stream.write(text.slice(0, 5));
    const response = app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: stream,
    });
    // The server only reads the body after the sign-in check has let the request through.
    for (let attempt = 0; stream.readableLength > 0; attempt += 1) {
      assert.ok(attempt < 500, 'the server never started reading the body');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const newPassword = `${password}-next`;
    const changed = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { authorization: `Bearer ${token}` },
      payload: { currentPassword: password, newPassword },
    });
    assert.equal(changed.statusCode, 200, changed.body);
    password = newPassword;
    stream.end(text.slice(5));
    const result = await response;
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin12', password } });
    assert.equal(login.statusCode, 200, login.body);
    token = login.json<{ token: string }>().token;
    return result;
  }

  await t.test('backup schedule', async () => {
    const url = `/api/instances/${id}/backup-schedule`;
    const res = await sendWhileRevoking('PUT', url, { enabled: true, time: '23:30', keep: 3 });
    assert.equal(res.statusCode, 401, res.body);
    const schedule = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    assert.equal(schedule.json<BackupScheduleInfo>().enabled, false);
  });

  await t.test('file save', async () => {
    const res = await sendWhileRevoking('PUT', `/api/instances/${id}/files/content`, { path: 'notes.txt', content: 'written' });
    assert.equal(res.statusCode, 401, res.body);
    assert.equal(fs.existsSync(path.join(defaultInstanceDir(id), 'notes.txt')), false);
  });
});
