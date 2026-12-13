import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { FastifyInstance, InjectOptions } from 'fastify';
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
  const { config } = await import('../config.js');
  // buildApp creates the instance, so onRoute is attached through the initialization channel; it also sees automatic HEAD routes.
  const routes: { method: string; url: string; access: string | undefined }[] = [];
  const initialization = channel('fastify.initialization');
  const observe = (event: unknown) => {
    const { fastify } = event as { fastify: FastifyInstance };
    fastify.addHook('onRoute', route => {
      for (const method of [route.method].flat()) routes.push({ method, url: route.url, access: route.config?.access });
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

  // The sign-in hook only guards /api routes, so any other route has to be one of these. A built frontend adds its static files.
  const staticRoutes = fs.existsSync(config.webDist) ? ['GET /*', 'HEAD /*'] : [];
  assert.deepEqual(routes.filter(route => !route.url.startsWith('/api/')).map(route => `${route.method} ${route.url}`).sort(),
    ['GET /ws/console/:id', 'HEAD /ws/console/:id', 'OPTIONS *', ...staticRoutes].sort());
  // Every /api route outside these exceptions must refuse a member with 403, and each exception keeps its declared access.
  const exceptions = new Map([
    ['GET /api/health', 'public'], ['GET /api/auth/status', 'public'], ['POST /api/auth/setup', 'public'],
    ['POST /api/auth/login', 'public'], ['GET /api/auth/me', 'self'], ['POST /api/auth/password', 'self'],
    ['GET /api/auth/session-duration', 'signedIn'], ['POST /api/launcher/shutdown', 'launcher'],
    ['POST /api/launcher/reset-password', 'launcher'], ['GET /api/launcher/remote-access', 'launcher'],
    ['PUT /api/launcher/remote-access/direct', 'launcher'], ['POST /api/launcher/remote-access/certificate', 'launcher'],
  ]);
  const covered = new Set<string>();
  for (const { method, url: pattern, access } of routes) {
    if (!pattern.startsWith('/api/')) continue;
    assert.ok(method === 'GET' || method === 'HEAD' || method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE',
      `Check the access policy for the new method ${method} ${pattern}`);
    const expectedAccess = exceptions.get(`${method === 'HEAD' ? 'GET' : method} ${pattern}`);
    if (expectedAccess !== undefined) {
      assert.equal(access, expectedAccess, `${method} ${pattern}`);
      continue;
    }
    const url = pattern.replace(/:\w+/g, 'sample');
    const response = await app.inject({ method, url, headers });
    assert.equal(response.statusCode, 403, `${method} ${pattern}`);
    if (method !== 'HEAD') assert.equal(response.json().code, 'server.common.forbidden', `${method} ${pattern}`);
    covered.add(`${method} ${pattern}`);
  }
  for (const route of ['GET /api/instances', 'GET /api/tasks', 'POST /api/instances/:id/console-ticket', 'PUT /api/auth/session-duration']) {
    assert.ok(covered.has(route), `Missing registered route: ${route}`);
  }
  // The sign-in hook lets 'launcher' routes through, so each must refuse a request without LAUNCHER_TOKEN by itself.
  const launcherRoutes = routes.filter(route => route.access === 'launcher');
  assert.ok(launcherRoutes.length > 0);
  for (const { method, url } of launcherRoutes) {
    const response = await app.inject({ method: method as InjectOptions['method'], url });
    assert.equal(response.statusCode, 401, `${method} ${url}`);
    if (method !== 'HEAD') assert.equal(response.json().code, 'server.auth.invalidLauncherToken', `${method} ${url}`);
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
  // With every administrator disabled, the oldest one is re-enabled.
  db.exec("UPDATE users SET disabled_at = CURRENT_TIMESTAMP WHERE role = 'admin'");
  assert.deepEqual((await reset()).json(), { username: 'disabled-admin' });
  assert.deepEqual(db.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL").all().map(row => row.id), ['disabled']);
  assert.equal((await login('changed-password')).statusCode, 403, 'other disabled accounts stay disabled');
  // With only members left, it makes the oldest enabled member an administrator.
  db.exec("UPDATE users SET role = 'member'");
  assert.deepEqual((await reset()).json(), { username: 'member' });
  assert.deepEqual(db.prepare("SELECT id FROM users WHERE role = 'admin'").all().map(row => row.id), ['member']);
  db.exec('DELETE FROM users');
  const none = await reset();
  assert.equal(none.statusCode, 409);
  assert.equal(none.json().code, 'server.auth.noAdministrator');
});
