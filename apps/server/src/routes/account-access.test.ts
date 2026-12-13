import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { AuthUser } from '@mystry/shared';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);
process.env.RATE_LIMIT_MAX = '1000';

test('business APIs enforce current account state, including between body parsing and the handler', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-account-access-'));
  process.env.MYSTRY_DATA_DIR = dir;
  process.env.MYSTRY_CONFIG_PATH = path.join(dir, 'none.env');
  const { buildApp } = await import('../index.js');
  const { getDb, closeDb } = await import('../db.js');
  // Capture the registered method and pattern directly, including Fastify's automatic HEAD routes.
  const routes: { method: string; url: string }[] = [];
  const initialization = channel('fastify.initialization');
  const observe = (event: unknown) => {
    const { fastify } = event as { fastify: FastifyInstance };
    fastify.addHook('onRoute', route => {
      if (!route.url.startsWith('/api/')) return;
      for (const method of [route.method].flat()) routes.push({ method, url: route.url });
    });
  };
  initialization.subscribe(observe);
  const app = await buildApp({ skipDataLock: true, logStream: { write() {} } }).finally(() => initialization.unsubscribe(observe));
  t.after(async () => {
    await app.close();
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const db = getDb();
  app.post('/api/access-probe', {
    preValidation: async () => { db.exec("UPDATE users SET role = 'member' WHERE username = 'owner'"); },
  }, async () => 'unexpected');
  const password = 'initial-password';
  const credentials = { username: 'owner', password };
  const setup = await app.inject({
    method: 'POST', url: '/api/auth/setup', payload: credentials, headers: { 'x-setup-token': process.env.SETUP_TOKEN },
  });
  assert.equal(setup.statusCode, 200);
  const { user, token } = setup.json<{ user: AuthUser; token: string }>();
  assert.deepEqual(user, { id: user.id, username: 'owner', role: 'admin', mustChangePassword: false });
  const claims = app.jwt.decode<Record<string, unknown>>(token)!;
  assert.ok(!('role' in claims) && !('mustChangePassword' in claims));
  const headers = { authorization: `Bearer ${token}` };
  const me = () => app.inject({ url: '/api/auth/me', headers });
  const login = (value: string) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { ...credentials, password: value } });
  const changePassword = (newPassword: string) => app.inject({
    method: 'POST', url: '/api/auth/password', headers, payload: { currentPassword: password, newPassword },
  });
  const betweenHooks = await app.inject({ method: 'POST', url: '/api/access-probe', headers, payload: {} });
  assert.equal(betweenHooks.statusCode, 403);
  assert.equal(betweenHooks.json().code, 'server.common.forbidden');
  assert.equal((await me()).json().user.role, 'member');

  // Discover actual registered endpoints, so new business routes are covered without editing this list.
  const exceptions = new Set([
    'GET /api/health', 'GET /api/auth/status', 'POST /api/auth/setup', 'POST /api/auth/login',
    'GET /api/auth/me', 'POST /api/auth/password', 'GET /api/auth/session-duration',
    'POST /api/launcher/shutdown', 'POST /api/launcher/reset-password', 'GET /api/launcher/remote-access',
    'PUT /api/launcher/remote-access/direct', 'POST /api/launcher/remote-access/certificate',
  ]);
  const covered = new Set<string>();
  for (const { method, url: pattern } of routes) {
    assert.ok(method === 'GET' || method === 'HEAD' || method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE',
      `Check the access policy for the new method ${method} ${pattern}`);
    if (exceptions.has(`${method === 'HEAD' ? 'GET' : method} ${pattern}`)) continue;
    const url = pattern.replace(/:\w+/g, 'sample');
    const response = await app.inject({ method, url, headers });
    assert.equal(response.statusCode, 403, `${method} ${pattern}`);
    if (method !== 'HEAD') assert.equal(response.json().code, 'server.common.forbidden', `${method} ${pattern}`);
    covered.add(`${method} ${pattern}`);
  }
  for (const route of ['GET /api/instances', 'GET /api/tasks', 'POST /api/instances/:id/console-ticket', 'PUT /api/auth/session-duration']) {
    assert.ok(covered.has(route), `Missing registered route: ${route}`);
  }
  const malformed = await app.inject({
    method: 'PUT', url: '/api/auth/session-duration', headers: { ...headers, 'content-type': 'application/json' }, payload: '{',
  });
  assert.equal(malformed.statusCode, 403);
  assert.equal((await app.inject({ url: '/api/auth/session-duration', headers })).statusCode, 200);

  db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(user.id);
  assert.equal((await login(password)).json().user.mustChangePassword, true);
  assert.equal((await me()).json().user.mustChangePassword, true);
  for (const role of ['admin', 'member']) {
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, user.id);
    for (const url of ['/api/instances', '/api/auth/session-duration']) {
      const response = await app.inject({ url, headers });
      assert.equal(response.statusCode, 403);
      assert.equal(response.json().code, 'server.auth.passwordChangeRequired');
    }
  }
  assert.equal((await changePassword(password)).json().code, 'server.auth.passwordUnchanged');
  const changed = await changePassword('changed-password');
  assert.equal(changed.statusCode, 200);
  assert.deepEqual(changed.json().user, { ...user, role: 'member', mustChangePassword: false });
  assert.equal((await me()).statusCode, 401);
  headers.authorization = `Bearer ${changed.json().token}`;
  assert.equal((await me()).statusCode, 200);
  db.prepare('UPDATE users SET disabled_at = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
  assert.equal((await me()).statusCode, 401);
  const disabled = await login('changed-password');
  assert.equal(disabled.statusCode, 403);
  assert.equal(disabled.json().code, 'server.auth.accountDisabled');
  const wrong = await login('incorrect-password');
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.json().code, 'server.auth.invalidCredentials');

  const insert = db.prepare(`INSERT INTO users (id, username, password_hash, created_at, role, disabled_at, must_change_password)
    VALUES (?, ?, 'unused', ?, ?, ?, 1)`);
  insert.run('member', 'member', '2000', 'member', null);
  insert.run('disabled', 'disabled-admin', '2001', 'admin', '2026-01-01');
  insert.run('first', 'first-admin', '2002', 'admin', null);
  insert.run('later', 'later-admin', '2003', 'admin', null);
  const reset = () => app.inject({
    method: 'POST', url: '/api/launcher/reset-password', headers: { 'x-launcher-token': process.env.LAUNCHER_TOKEN },
    payload: { password: 'recovered-password' },
  });
  assert.deepEqual((await reset()).json(), { username: 'first-admin' });
  assert.deepEqual(db.prepare('SELECT id FROM users WHERE token_version > 0 AND must_change_password = 0 ORDER BY id')
    .all().map(row => row.id).sort(), ['first', user.id].sort());
  // With every administrator disabled, the launcher is the only way back in, so it re-enables the oldest administrator.
  db.exec("UPDATE users SET disabled_at = CURRENT_TIMESTAMP WHERE role = 'admin'");
  assert.deepEqual((await reset()).json(), { username: 'disabled-admin' });
  assert.deepEqual(db.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL").all().map(row => row.id), ['disabled']);
  assert.equal((await login('changed-password')).statusCode, 403, 'other disabled accounts stay disabled');
  // With only members left, it makes the oldest enabled member an administrator.
  db.exec("UPDATE users SET role = 'member'");
  assert.deepEqual((await reset()).json(), { username: 'member' });
  assert.deepEqual(db.prepare("SELECT id FROM users WHERE role = 'admin'").all().map(row => row.id), ['member']);
  // Only a panel without accounts, which still needs its first-time setup, has nothing to recover.
  db.exec('DELETE FROM users');
  const none = await reset();
  assert.equal(none.statusCode, 409);
  assert.equal(none.json().code, 'server.auth.noAdministrator');
});
