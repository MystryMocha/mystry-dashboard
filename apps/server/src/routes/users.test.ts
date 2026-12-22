/**
 * Account management by administrators: the account rules, the guard that keeps an enabled administrator, and what each change
 * does to the target's sessions, unused tickets and open consoles.
 */
import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { FastifyRequest } from 'fastify';
import type { AuthUser, UserSummary } from '@mystry/shared';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);
process.env.RATE_LIMIT_MAX = '1000';
process.env.AUTH_RATE_LIMIT_MAX = '1000';

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

test('administrators manage other accounts, and each change reaches the sessions it should', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-users-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  process.env.MYSTRY_CONFIG_PATH = path.join(dataRoot, 'none.env');
  const { buildApp } = await import('../index.js');
  const { getDb, closeDb } = await import('../db.js');
  const { consumeConsoleTicket, issueConsoleTicket } = await import('../services/console-ticket-service.js');
  const {
    getDownloadTicketStatus,
    reserveDownloadTicket,
    resetDownloadTicketsForTests,
  } = await import('../services/download-ticket-service.js');
  const { deleteUser, updateUser } = await import('../services/auth-service.js');
  const { PanelError } = await import('../utils/errors.js');
  const app = await buildApp({ skipDataLock: true, logStream: { write() {} } });
  t.after(async () => {
    resetDownloadTicketsForTests();
    await app.close();
    closeDb();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const db = getDb();

  const call = (token: string, method: Method, url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
  const login = (username: string, password: string) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  const expectError = (response: { statusCode: number; body: string }, statusCode: number, code: string) => {
    assert.equal(response.statusCode, statusCode, response.body);
    assert.equal(JSON.parse(response.body).code, code, response.body);
  };

  const emptySetup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { username: 'admin', password: '' },
    headers: { 'x-setup-token': process.env.SETUP_TOKEN },
  });
  expectError(emptySetup, 400, 'server.auth.invalidCredentialFormat');
  const overBytesSetup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { username: 'admin', password: 'é'.repeat(37) },
    headers: { 'x-setup-token': process.env.SETUP_TOKEN },
  });
  expectError(overBytesSetup, 400, 'server.auth.passwordTooManyBytes');
  assert.deepEqual(overBytesSetup.json().params, { max: 72 });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { username: 'admin', password: 'a' },
    headers: { 'x-setup-token': process.env.SETUP_TOKEN },
  });
  assert.equal(setup.statusCode, 200);
  assert.equal((await login('admin', 'a')).statusCode, 200);
  const owner = setup.json<{ token: string; user: AuthUser }>();
  const asOwner = (method: Method, url: string, payload?: object) => call(owner.token, method, url, payload);
  const create = (username: string, password = 'initial-password') =>
    asOwner('POST', '/api/users', { username, password, role: 'admin' });
  const usernames = async () => (await asOwner('GET', '/api/users')).json<UserSummary[]>().map((user) => user.username);

  // A new account is listed after the existing one and must change its password before anything else.
  const created = await create('operator');
  assert.equal(created.statusCode, 200, created.body);
  const operator = created.json<UserSummary>();
  assert.deepEqual(operator, {
    id: operator.id, username: 'operator', role: 'admin', disabled: false, mustChangePassword: true, createdAt: operator.createdAt,
    grantCount: 0,
  });
  const listed = (await asOwner('GET', '/api/users')).json<UserSummary[]>();
  assert.deepEqual(listed, [{
    id: owner.user.id, username: 'admin', role: 'admin', disabled: false, mustChangePassword: false, createdAt: listed[0]!.createdAt,
    grantCount: 0,
  }, operator]);
  const firstSignIn = await login('operator', 'initial-password');
  assert.equal(firstSignIn.json<{ user: AuthUser }>().user.mustChangePassword, true);
  const firstToken = firstSignIn.json<{ token: string }>().token;
  for (const url of ['/api/users', '/api/instances', '/api/auth/session-duration']) {
    expectError(await call(firstToken, 'GET', url), 403, 'server.auth.passwordChangeRequired');
  }
  assert.equal((await call(firstToken, 'GET', '/api/auth/me')).statusCode, 200);
  const changed = await call(firstToken, 'POST', '/api/auth/password', {
    currentPassword: 'initial-password', newPassword: 'operator-password',
  });
  assert.equal(changed.statusCode, 200, changed.body);
  assert.equal((await call(changed.json<{ token: string }>().token, 'GET', '/api/users')).statusCode, 200);

  // Usernames compare case-insensitively, letters outside ASCII included; each rule names its own limit.
  expectError(await create('Admin'), 409, 'server.users.usernameTaken');
  expectError(await create(' admin '), 409, 'server.users.usernameTaken');
  assert.equal((await create('Émile')).statusCode, 200);
  expectError(await create('émile'), 409, 'server.users.usernameTaken');
  // Names that only differ in composed and decomposed accents, in compatibility forms or in an invisible character look
  // the same in the list. Escapes keep an editor from normalizing these literals.
  expectError(await create('E\u0301mile'), 409, 'server.users.usernameTaken');
  expectError(await create('e\u200B\u0301mile'), 409, 'server.users.usernameTaken');
  expectError(await create('\uFF41\uFF44\uFF4D\uFF49\uFF4E'), 409, 'server.users.usernameTaken');
  expectError(await create('admin\u200B'), 409, 'server.users.usernameTaken');
  // Lowercasing J with a combining caron leaves the two apart; folding composes them again into \u01F0.
  assert.equal((await create('\u01F0an')).statusCode, 200);
  expectError(await create('J\u030Can'), 409, 'server.users.usernameTaken');
  const rules: Array<[object, string, object | undefined]> = [
    [{ username: ' a ' }, 'server.auth.usernameTooShort', { min: 2 }],
    [{ username: 'u'.repeat(65) }, 'server.auth.usernameTooLong', { max: 64 }],
    [{ password: '' }, 'server.auth.passwordRequired', undefined],
    [{ password: 'p'.repeat(129) }, 'server.auth.passwordTooLong', { max: 128 }],
    [{ password: 'é'.repeat(37) }, 'server.auth.passwordTooManyBytes', { max: 72 }],
  ];
  for (const [body, code, params] of rules) {
    const response = await asOwner('POST', '/api/users', { username: 'rules', password: 'rules-password', role: 'admin', ...body });
    expectError(response, 400, code);
    assert.deepEqual(response.json().params, params);
  }
  const shortyRes = await asOwner('POST', '/api/users', { username: 'shorty', password: '1', role: 'member' });
  assert.equal(shortyRes.statusCode, 200, shortyRes.body);
  const shorty = shortyRes.json<UserSummary>();
  assert.equal((await login('shorty', '1')).statusCode, 200);
  expectError(await asOwner('POST', `/api/users/${shorty.id}/password`, { password: '' }), 400, 'server.auth.passwordRequired');
  const shortyTooManyBytes = await asOwner('POST', `/api/users/${shorty.id}/password`, { password: 'é'.repeat(37) });
  expectError(shortyTooManyBytes, 400, 'server.auth.passwordTooManyBytes');
  assert.deepEqual(shortyTooManyBytes.json().params, { max: 72 });
  assert.equal((await asOwner('POST', `/api/users/${shorty.id}/password`, { password: 'x' })).statusCode, 200);
  const shortyLogin = await login('shorty', 'x');
  assert.equal(shortyLogin.statusCode, 200);
  const shortyToken = shortyLogin.json<{ token: string }>().token;
  expectError(await call(shortyToken, 'POST', '/api/auth/password', { currentPassword: 'x', newPassword: '' }), 400, 'server.auth.passwordRequired');
  const shortyChangeTooLong = await call(shortyToken, 'POST', '/api/auth/password', { currentPassword: 'x', newPassword: 'a'.repeat(73) });
  expectError(shortyChangeTooLong, 400, 'server.auth.passwordTooManyBytes');
  assert.deepEqual(shortyChangeTooLong.json().params, { max: 72 });
  assert.equal((await call(shortyToken, 'POST', '/api/auth/password', { currentPassword: 'x', newPassword: 'y' })).statusCode, 200);
  assert.equal((await login('shorty', 'y')).statusCode, 200);
  const launcherHeaders = { 'x-launcher-token': process.env.LAUNCHER_TOKEN };
  expectError(await app.inject({ method: 'POST', url: '/api/launcher/reset-password', headers: launcherHeaders, payload: { password: '' } }), 400, 'server.auth.passwordRequired');
  const launcherTooManyBytes = await app.inject({ method: 'POST', url: '/api/launcher/reset-password', headers: launcherHeaders, payload: { password: 'a'.repeat(73) } });
  expectError(launcherTooManyBytes, 400, 'server.auth.passwordTooManyBytes');
  assert.deepEqual(launcherTooManyBytes.json().params, { max: 72 });
  assert.equal((await asOwner('DELETE', `/api/users/${shorty.id}`)).statusCode, 200);
  // Roles outside admin and member, missing roles, oversized usernames and empty updates are refused.
  for (const body of [
    { username: 'bad-role', password: 'member-password', role: 'owner' },
    { username: 'no-role', password: 'member-password' },
    { username: 'u'.repeat(1025), password: 'member-password', role: 'admin' },
  ]) {
    expectError(await asOwner('POST', '/api/users', body), 400, 'server.common.invalidRequest');
  }
  for (const body of [{ role: 'owner' }, {}, { name: 'renamed' }]) {
    expectError(await asOwner('PATCH', `/api/users/${operator.id}`, body), 400, 'server.common.invalidRequest');
  }
  assert.deepEqual(await usernames(), ['admin', 'operator', 'Émile', '\u01F0an']);

  // An administrator cannot change their own account here, and an unknown id is a 404.
  const writes = (id: string): Array<[Method, string, object | undefined]> => [
    ['PATCH', `/api/users/${id}`, { disabled: true }],
    ['PATCH', `/api/users/${id}`, { role: 'admin' }],
    ['POST', `/api/users/${id}/password`, { password: 'another-password' }],
    ['DELETE', `/api/users/${id}`, undefined],
  ];
  for (const [method, url, payload] of writes(owner.user.id)) {
    expectError(await asOwner(method, url, payload), 409, 'server.users.cannotChangeSelf');
  }
  for (const [method, url, payload] of writes('missing')) {
    expectError(await asOwner(method, url, payload), 404, 'server.users.notFound');
  }
  assert.equal((await asOwner('GET', '/api/auth/me')).statusCode, 200);

  // The administrator loses access while the password hashes, after the sign-in hooks passed: nothing may be written.
  const loseAccessInHandler = async (route: string, request: () => Promise<{ statusCode: number; body: string }>) => {
    const onStart = (message: unknown) => {
      if ((message as { request: FastifyRequest }).request.routeOptions.url !== route) return;
      db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date().toISOString(), owner.user.id);
    };
    subscribe('tracing:fastify.request.handler:start', onStart);
    try {
      expectError(await request(), 401, 'server.common.unauthorized');
    } finally {
      unsubscribe('tracing:fastify.request.handler:start', onStart);
      db.prepare('UPDATE users SET disabled_at = NULL WHERE id = ?').run(owner.user.id);
    }
  };
  await loseAccessInHandler('/api/users', () => create('late-account'));
  assert.deepEqual(await usernames(), ['admin', 'operator', 'Émile', '\u01F0an']);
  await loseAccessInHandler('/api/users/:id/password', () =>
    asOwner('POST', `/api/users/${operator.id}/password`, { password: 'late-password' }));
  assert.equal((await login('operator', 'operator-password')).statusCode, 200);

  // An active account with a session, an open console, an unused console ticket and a reserved download.
  const instance = await asOwner('POST', '/api/instances', { name: 'users-revocation' });
  assert.equal(instance.statusCode, 200, instance.body);
  const instanceId = instance.json<{ id: string }>().id;
  const openSession = async (username: string) => {
    const { id } = (await create(username)).json<UserSummary>();
    const signIn = (await login(username, 'initial-password')).json<{ token: string }>();
    const activated = await call(signIn.token, 'POST', '/api/auth/password', {
      currentPassword: 'initial-password', newPassword: 'current-password',
    });
    const { token } = activated.json<{ token: string }>();
    const ticket = (await call(token, 'POST', `/api/instances/${instanceId}/console-ticket`)).json<{ ticket: string }>().ticket;
    let historyReceived!: () => void;
    const history = new Promise<void>((resolve) => { historyReceived = resolve; });
    let closedWith!: (code: number) => void;
    const closed = new Promise<number>((resolve) => { closedWith = resolve; });
    const socket = await app.injectWS(`/ws/console/${instanceId}?ticket=${ticket}`, {}, {
      onInit(ws) {
        ws.on('message', (raw) => {
          if (JSON.parse(String(raw)).type === 'history') historyReceived();
        });
        ws.on('close', (code) => closedWith(code));
      },
    });
    await history;
    assert.equal((await call(token, 'GET', '/api/auth/me')).statusCode, 200);
    return {
      id,
      token,
      socket,
      closed,
      consoleTicket: issueConsoleTicket(id, instanceId).ticket,
      downloadTicket: reserveDownloadTicket(id, { instanceId, kind: 'file', name: 'server.properties' }, () => {}).ticket,
    };
  };
  const assertRevoked = async (session: Awaited<ReturnType<typeof openSession>>) => {
    expectError(await call(session.token, 'GET', '/api/auth/me'), 401, 'server.common.unauthorized');
    assert.equal(consumeConsoleTicket(session.consoleTicket, instanceId), null);
    assert.equal(getDownloadTicketStatus(session.downloadTicket, session.id)?.status, 'failed');
    // The console only receives output, so nothing but the revocation can close it.
    const stillOpen = new Promise<string>((resolve) => { setTimeout(() => resolve('still open'), 5000).unref(); });
    const outcome = await Promise.race([session.closed, stillOpen]);
    session.socket.terminate();
    assert.equal(outcome, 4401);
  };

  const disabled = await openSession('disabled-account');
  const disabling = await asOwner('PATCH', `/api/users/${disabled.id}`, { disabled: true });
  assert.equal(disabling.statusCode, 200, disabling.body);
  assert.equal(disabling.json<UserSummary>().disabled, true);
  await assertRevoked(disabled);
  expectError(await login('disabled-account', 'current-password'), 403, 'server.auth.accountDisabled');
  expectError(await login('disabled-account', 'wrong-password'), 401, 'server.auth.invalidCredentials');
  const disabledAt = () => (db.prepare('SELECT disabled_at FROM users WHERE id = ?').get(disabled.id) as { disabled_at: string }).disabled_at;
  const firstDisabledAt = disabledAt();
  assert.equal((await asOwner('PATCH', `/api/users/${disabled.id}`, { disabled: true })).statusCode, 200);
  assert.equal(disabledAt(), firstDisabledAt);
  const enabling = await asOwner('PATCH', `/api/users/${disabled.id}`, { disabled: false });
  assert.equal(enabling.json<UserSummary>().disabled, false);
  assert.equal((await call(disabled.token, 'GET', '/api/auth/me')).statusCode, 401, 'enabling must not revive old sessions');
  assert.equal((await login('disabled-account', 'current-password')).statusCode, 200);

  const reset = await openSession('reset-account');
  const resetting = await asOwner('POST', `/api/users/${reset.id}/password`, { password: 'temporary-password' });
  assert.equal(resetting.statusCode, 200, resetting.body);
  assert.deepEqual(resetting.json(), { ok: true });
  await assertRevoked(reset);
  expectError(await login('reset-account', 'current-password'), 401, 'server.auth.invalidCredentials');
  assert.equal((await login('reset-account', 'temporary-password')).json<{ user: AuthUser }>().user.mustChangePassword, true);

  const deleted = await openSession('deleted-account');
  const deleting = await asOwner('DELETE', `/api/users/${deleted.id}`);
  assert.deepEqual(deleting.json(), { ok: true });
  await assertRevoked(deleted);
  expectError(await login('deleted-account', 'current-password'), 401, 'server.auth.invalidCredentials');
  assert.ok(!(await usernames()).includes('deleted-account'));

  // Creating a member directly works, requires a password change, and sees no instances or account list.
  const memberCreated = await asOwner('POST', '/api/users', { username: 'guest', password: 'initial-password', role: 'member' });
  assert.equal(memberCreated.statusCode, 200, memberCreated.body);
  const guest = memberCreated.json<UserSummary>();
  assert.deepEqual(guest, {
    id: guest.id, username: 'guest', role: 'member', disabled: false, mustChangePassword: true, createdAt: guest.createdAt,
    grantCount: 0,
  });
  const guestFirstToken = (await login('guest', 'initial-password')).json<{ token: string }>().token;
  const guestActivated = await call(guestFirstToken, 'POST', '/api/auth/password', {
    currentPassword: 'initial-password', newPassword: 'guest-password',
  });
  assert.equal(guestActivated.statusCode, 200, guestActivated.body);
  const guestToken = guestActivated.json<{ token: string }>().token;
  expectError(await call(guestToken, 'GET', '/api/users'), 403, 'server.common.forbidden');
  assert.deepEqual((await call(guestToken, 'GET', '/api/instances')).json(), []);

  // Demoting an admin keeps the session valid, drops tickets and closes open consoles; repeating the same role keeps tickets.
  const demoted = await openSession('demoted-account');
  const demoting = await asOwner('PATCH', `/api/users/${demoted.id}`, { role: 'member' });
  assert.equal(demoting.statusCode, 200, demoting.body);
  assert.equal(demoting.json<UserSummary>().role, 'member');
  assert.equal((await call(demoted.token, 'GET', '/api/auth/me')).json<{ user: AuthUser }>().user.role, 'member');
  expectError(await call(demoted.token, 'GET', '/api/users'), 403, 'server.common.forbidden');
  assert.equal(consumeConsoleTicket(demoted.consoleTicket, instanceId), null);
  assert.equal(getDownloadTicketStatus(demoted.downloadTicket, demoted.id)?.status, 'failed');
  const demoteClose = await Promise.race([
    demoted.closed,
    new Promise<string>((resolve) => { setTimeout(() => resolve('still open'), 5000).unref(); }),
  ]);
  demoted.socket.terminate();
  assert.equal(demoteClose, 4401);
  const keptMemberTicket = issueConsoleTicket(demoted.id, instanceId).ticket;
  assert.equal((await asOwner('PATCH', `/api/users/${demoted.id}`, { role: 'member' })).statusCode, 200);
  assert.notEqual(consumeConsoleTicket(keptMemberTicket, instanceId), null);

  // A role change keeps the session but drops tickets, and only when the role really changes.
  const kept = issueConsoleTicket(operator.id, instanceId).ticket;
  assert.equal((await asOwner('PATCH', `/api/users/${operator.id}`, { role: 'admin' })).statusCode, 200);
  assert.notEqual(consumeConsoleTicket(kept, instanceId), null);
  const demotedOp = await asOwner('PATCH', `/api/users/${operator.id}`, { role: 'member' });
  assert.equal(demotedOp.json<UserSummary>().role, 'member');
  const memberToken = (await login('operator', 'operator-password')).json<{ token: string }>().token;
  expectError(await call(memberToken, 'GET', '/api/users'), 403, 'server.common.forbidden');
  expectError(await call(memberToken, 'POST', '/api/users', { username: 'by-member', password: 'member-password', role: 'admin' }),
    403, 'server.common.forbidden');
  const dropped = issueConsoleTicket(operator.id, instanceId).ticket;
  const promoted = await asOwner('PATCH', `/api/users/${operator.id}`, { role: 'admin' });
  assert.equal(promoted.json<UserSummary>().role, 'admin');
  assert.equal(consumeConsoleTicket(dropped, instanceId), null);
  assert.equal((await call(memberToken, 'GET', '/api/users')).statusCode, 200);

  // Two creates of the same name in different case at the same moment: only one account may be written.
  const raced = await Promise.all([create('Race'), create('race')]);
  assert.deepEqual(raced.map((response) => response.statusCode).sort(), [200, 409]);
  expectError(raced.find((response) => response.statusCode === 409)!, 409, 'server.users.usernameTaken');
  assert.equal((await usernames()).filter((name) => name.toLowerCase() === 'race').length, 1);

  // Two administrators change each other at the same moment, both past the sign-in check: only one change may land.
  const insertAdmin = db.prepare("INSERT INTO users (id, username, password_hash, created_at, role) VALUES (?, ?, 'unused', ?, 'admin')");
  const races: Array<[string, (actorId: string, userId: string) => unknown]> = [
    ['disable', (actorId, userId) => updateUser(actorId, userId, { disabled: true })],
    ['demote', (actorId, userId) => updateUser(actorId, userId, { role: 'member' })],
    ['delete', (actorId, userId) => deleteUser(actorId, userId)],
  ];
  for (const [name, change] of races) {
    db.prepare('UPDATE users SET disabled_at = ? WHERE disabled_at IS NULL').run(new Date().toISOString());
    const [first, second] = [`${name}-first`, `${name}-second`];
    insertAdmin.run(first, first, new Date().toISOString());
    insertAdmin.run(second, second, new Date().toISOString());
    const results = await Promise.allSettled([first, second].map(async (actorId) => change(actorId, actorId === first ? second : first)));
    assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected'], name);
    const { reason } = results[1] as PromiseRejectedResult;
    assert.ok(reason instanceof PanelError, name);
    assert.deepEqual([reason.messageKey, reason.statusCode], ['server.users.lastAdministrator', 409], name);
    assert.deepEqual(db.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL").all().map((row) => row.id), [first]);
  }
});
