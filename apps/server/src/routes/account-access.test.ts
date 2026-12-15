import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { INSTANCE_PERMISSION_LEVELS, type AuthUser } from '@mystry/shared';
import {
  ADMIN_ROUTES,
  EXPECTED_PERMISSION_LEVELS,
  INSTANCE_ROUTES,
  OTHER_OPEN_ROUTES,
  declaredAccess,
} from '../test-fixtures/route-access.js';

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
  const routes: { method: string; url: string; access: unknown }[] = [];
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
  // Each permission needs the level the Instance Access table in docs/api.md gives it.
  assert.deepEqual(INSTANCE_PERMISSION_LEVELS, EXPECTED_PERMISSION_LEVELS);
  // Every /api route is in exactly one table and declares what that table gives it; a route in none fails, so a new route has to
  // be placed. Administrator routes declare nothing and refuse a member with 403. A member without a grant gets the same 404
  // from every instance route.
  const covered = new Set<string>();
  for (const { method, url: pattern, access } of routes) {
    if (!pattern.startsWith('/api/')) continue;
    assert.ok(method === 'GET' || method === 'HEAD' || method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE',
      `Check the access policy for the new method ${method} ${pattern}`);
    const route = `${method === 'HEAD' ? 'GET' : method} ${pattern}`;
    // This test adds the probe itself, after the panel's routes.
    if (route === 'POST /api/access-probe') continue;
    covered.add(route);
    const url = pattern.replace(/:\w+/g, 'sample');
    const instanceRoute = INSTANCE_ROUTES.get(route);
    if (instanceRoute) {
      assert.deepEqual(access, declaredAccess(instanceRoute), route);
      assert.equal(INSTANCE_PERMISSION_LEVELS[instanceRoute.permission], instanceRoute.level, route);
      const response = await app.inject({ method: method as InjectOptions['method'], url, headers });
      assert.equal(response.statusCode, 404, `${method} ${pattern}`);
      if (method !== 'HEAD') assert.equal(response.json().code, 'server.instance.notFound', `${method} ${pattern}`);
      continue;
    }
    if (OTHER_OPEN_ROUTES.has(route)) {
      assert.deepEqual(access, OTHER_OPEN_ROUTES.get(route), route);
      continue;
    }
    assert.ok(ADMIN_ROUTES.has(route), `${route} is in no table of test-fixtures/route-access.ts: add it with the access docs/api.md (Instance Access) gives it`);
    assert.equal(access, undefined, `${route} is for administrators only, so it declares nothing`);
    const response = await app.inject({ method: method as InjectOptions['method'], url, headers });
    assert.equal(response.statusCode, 403, `${method} ${pattern}`);
    if (method !== 'HEAD') assert.equal(response.json().code, 'server.common.forbidden', `${method} ${pattern}`);
  }
  const tables = [...INSTANCE_ROUTES.keys(), ...OTHER_OPEN_ROUTES.keys(), ...ADMIN_ROUTES];
  assert.equal(new Set(tables).size, tables.length, 'a route is in more than one table');
  for (const route of tables) assert.ok(covered.has(route), `Missing registered route: ${route}`);
  // A member with a grant on no instance chooses no Java runtime.
  for (const url of ['/api/system/java', '/api/system/java-runtimes']) {
    const response = await app.inject({ url, headers });
    assert.equal(response.statusCode, 403, url);
    assert.equal(response.json().code, 'server.common.forbidden', url);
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
    // An instance route asks for the password change before it looks at grants, so the answer is not the hidden instance's 404.
    for (const url of ['/api/instances', '/api/auth/session-duration', '/api/instances/sample']) {
      const response = await app.inject({ url, headers });
      assert.equal(response.statusCode, 403, url);
      assert.equal(response.json().code, 'server.auth.passwordChangeRequired', url);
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
