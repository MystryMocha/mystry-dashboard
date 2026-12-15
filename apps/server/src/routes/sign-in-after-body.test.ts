/**
 * Sign-in is checked before the body is read, so a request that is not signed in gets no body parsed for it. A body can take
 * minutes to arrive, though, and the session may be revoked meanwhile; the request must then be refused, not carried out. An
 * upload is read inside the handler, after every sign-in hook, so its change must check the sign-in again before it takes effect.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { BackupListResult, BackupScheduleInfo, FileDownloadTicketResult, TaskInfo } from '@mystry/shared';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);

test('a session revoked while the body arrives refuses the request', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-sign-in-after-body-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  // The config is read at load time. Point it at no file, so the repo's .env cannot change what this test relies on. Variables
  // already in the environment would still win, so limits and timeouts from there are dropped for their defaults, and the rest
  // is set explicitly: backups made here stay in the test directory, and revoking a sign-in once per case must stay under the
  // sign-in rate limit.
  process.env.MYSTRY_CONFIG_PATH = path.join(dataRoot, 'none.env');
  // Case-insensitive: on Windows a variable set in lower case is still read under its upper-case name.
  for (const key of Object.keys(process.env)) {
    if (/^MAX_|_(TIMEOUT_MS|WINDOW_MS|TTL_SECONDS|RATE_LIMIT_MAX)$/i.test(key)) delete process.env[key];
  }
  process.env.BACKUP_DIR = path.join(dataRoot, 'backups');
  process.env.AUTH_RATE_LIMIT_MAX = '100';
  process.env.RATE_LIMIT_MAX = '1000';
  const { buildApp } = await import('../index.js');
  const { defaultInstanceDir } = await import('../utils/path.js');
  const { getTask } = await import('../services/task-service.js');
  const { frpcPlatformSupported } = await import('../services/frp-runtime.js');
  const { lanPlatformSupported } = await import('../services/lan-runtime.js');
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

  const json = (body: unknown) => ({ contentType: 'application/json', body: Buffer.from(JSON.stringify(body)) });
  const multipart = (filename: string, contents: Buffer) => {
    const boundary = 'mystry-sign-in-after-body-boundary';
    return {
      contentType: `multipart/form-data; boundary=${boundary}`,
      body: Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        contents,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    };
  };

  type Payload = { contentType: string; body: Buffer };

  /**
   * Sends the start of the body, runs `meanwhile` once the server reads it, then sends the rest. A multipart upload is read inside
   * the handler, so for one `meanwhile` runs after every sign-in hook has let the request through.
   */
  async function sendWhile(method: 'PUT' | 'POST', url: string, payload: Payload, meanwhile: () => Promise<void>, signIn = token) {
    const stream = new PassThrough();
    stream.write(payload.body.subarray(0, 5));
    const response = app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${signIn}`, 'content-type': payload.contentType },
      payload: stream,
    });
    // The server only reads the body after the sign-in check has let the request through.
    for (let attempt = 0; stream.readableLength > 0; attempt += 1) {
      assert.ok(attempt < 500, 'the server never started reading the body');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await meanwhile();
    stream.end(payload.body.subarray(5));
    return response;
  }

  /** Revokes the sign-in in use by changing the password, then signs in again for the requests that follow. */
  async function changePassword() {
    const newPassword = `${password}-next`;
    const changed = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { authorization: `Bearer ${token}` },
      payload: { currentPassword: password, newPassword },
    });
    assert.equal(changed.statusCode, 200, changed.body);
    password = newPassword;
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin12', password } });
    assert.equal(login.statusCode, 200, login.body);
    token = login.json<{ token: string }>().token;
  }

  const sendWhileRevoking = (method: 'PUT' | 'POST', url: string, payload: Payload) =>
    sendWhile(method, url, payload, changePassword);

  await t.test('backup schedule', async () => {
    const url = `/api/instances/${id}/backup-schedule`;
    const res = await sendWhileRevoking('PUT', url, json({ enabled: true, time: '23:30', keep: 3 }));
    assert.equal(res.statusCode, 401, res.body);
    const schedule = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    assert.equal(schedule.json<BackupScheduleInfo>().enabled, false);
  });

  await t.test('file save', async () => {
    const res = await sendWhileRevoking('PUT', `/api/instances/${id}/files/content`, json({ path: 'notes.txt', content: 'written' }));
    assert.equal(res.statusCode, 401, res.body);
    assert.equal(fs.existsSync(path.join(defaultInstanceDir(id), 'notes.txt')), false);
  });

  await t.test('file upload', async () => {
    const res = await sendWhileRevoking('POST', `/api/instances/${id}/files/upload`, multipart('uploaded.txt', Buffer.from('uploaded')));
    assert.equal(res.statusCode, 401, res.body);
    assert.equal(fs.existsSync(path.join(defaultInstanceDir(id), 'uploaded.txt')), false);
  });

  await t.test('backup upload', async (st) => {
    const headers = () => ({ authorization: `Bearer ${token}` });
    const listBackups = async () =>
      (await app.inject({ method: 'GET', url: `/api/instances/${id}/backups`, headers: headers() })).json<BackupListResult>().backups;
    const started = await app.inject({ method: 'POST', url: `/api/instances/${id}/backups`, headers: headers() });
    assert.equal(started.statusCode, 200, started.body);
    // Read the task directly: polling its endpoint this often would run into the per-route rate limit on a slow machine.
    let task = started.json<TaskInfo>();
    for (let attempt = 0; task.status !== 'completed' && task.status !== 'failed'; attempt += 1) {
      assert.ok(attempt < 1000, 'the backup did not finish');
      await new Promise((resolve) => setTimeout(resolve, 10));
      task = getTask(task.id)!;
    }
    assert.equal(task.status, 'completed', task.error);
    const [backup] = await listBackups();
    assert.ok(backup);
    const ticket = await app.inject({ method: 'POST', url: `/api/instances/${id}/backups/${backup.id}/download-ticket`, headers: headers() });
    const archive = await app.inject({
      method: 'GET',
      url: `/api/instances/${id}/backups/${backup.id}/download?ticket=${encodeURIComponent(ticket.json<FileDownloadTicketResult>().ticket)}`,
    });
    assert.equal(archive.statusCode, 200);

    const url = `/api/instances/${id}/backups/upload`;
    const res = await sendWhileRevoking('POST', url, multipart('copy.tar.gz', archive.rawPayload));
    assert.equal(res.statusCode, 401, res.body);
    assert.deepEqual((await listBackups()).map((item) => item.id), [backup.id]);

    // The archive is moved into place before the record that lists it is written, and the move awaits: a sign-in that ends
    // then must not get the backup listed either, nor leave its archive behind.
    const rename = fs.promises.rename;
    let revoked = false;
    st.mock.method(fs.promises, 'rename', async (from: fs.PathLike, to: fs.PathLike) => {
      await rename(from, to);
      const name = path.basename(String(to));
      if (!revoked && name.endsWith('.tar.gz') && !name.startsWith('.tmp-')) {
        revoked = true;
        await changePassword();
      }
    });
    const { contentType, body } = multipart('moved.tar.gz', archive.rawPayload);
    const moved = await app.inject({
      method: 'POST',
      url,
      headers: { ...headers(), 'content-type': contentType },
      payload: body,
    });
    assert.ok(revoked, 'the upload never moved its archive into place');
    assert.equal(moved.statusCode, 401, moved.body);
    assert.deepEqual((await listBackups()).map((item) => item.id), [backup.id]);
    const archives = fs.readdirSync(path.join(process.env.BACKUP_DIR!, id)).filter((name) => name.endsWith('.tar.gz'));
    assert.deepEqual(archives, [`${backup.id}.tar.gz`]);
  });

  await t.test('file upload whose sign-in expires on the way', async (st) => {
    // A fixed clock, so the test neither waits for real time nor depends on how fast the machine is or on its clock moving: the
    // token has a minute left when the request comes in, and the clock jumps past its expiry while the file arrives.
    let now = Date.now();
    st.mock.method(Date, 'now', () => now);
    const { id: userId, username, tv } = app.jwt.decode<{ id: string; username: string; tv: number }>(token)!;
    const shortLived = app.jwt.sign({ id: userId, username, tv }, { expiresIn: '60s' });
    const { exp } = app.jwt.decode<{ exp: number }>(shortLived)!;
    const passExpiry = async () => {
      now = exp * 1000 + 1;
    };
    const url = `/api/instances/${id}/files/upload`;
    const res = await sendWhile('POST', url, multipart('expired.txt', Buffer.from('late')), passExpiry, shortLived);
    assert.equal(res.statusCode, 401, res.body);
    assert.equal(fs.existsSync(path.join(defaultInstanceDir(id), 'expired.txt')), false);
  });

  // Neither archive is genuine, so without the check the install would refuse it for its digest with a 400 instead.
  await t.test('frp program upload', { skip: !frpcPlatformSupported() && 'frp has no build for this platform' }, async () => {
    const res = await sendWhileRevoking('POST', '/api/frp/runtime/upload', multipart('frp.tar.gz', Buffer.from('not an archive')));
    assert.equal(res.statusCode, 401, res.body);
  });

  await t.test('EasyTier program upload', { skip: !lanPlatformSupported() && 'EasyTier has no build for this platform' }, async () => {
    const res = await sendWhileRevoking('POST', '/api/lan/runtime/upload', multipart('easytier.zip', Buffer.from('not an archive')));
    assert.equal(res.statusCode, 401, res.body);
  });

  const { getDb } = await import('../db.js');
  const setRole = (role: 'admin' | 'member') => {
    getDb().prepare('UPDATE users SET role = ? WHERE id = ?').run(role, setup.json().user.id);
  };

  await t.test('a demotion during a folder import batch discards the batch and its session', async () => {
    const started = await app.inject({
      method: 'POST',
      url: '/api/import/folder-uploads',
      headers: { authorization: `Bearer ${token}` },
      payload: { folderName: 'world', fileCount: 1, totalBytes: 4 },
    });
    assert.equal(started.statusCode, 200, started.body);
    const uploadId = started.json<{ id: string }>().id;
    const boundary = 'mystry-folder-batch-boundary';
    const batch = {
      contentType: `multipart/form-data; boundary=${boundary}`,
      body: Buffer.from([
        `--${boundary}\r\nContent-Disposition: form-data; name="path"\r\n\r\nserver.properties\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="server.properties"\r\nContent-Type: application/octet-stream\r\n\r\ndata\r\n`,
        `--${boundary}--\r\n`,
      ].join('')),
    };
    const res = await sendWhile('POST', `/api/import/folder-uploads/${uploadId}/files`, batch, async () => setRole('member'));
    setRole('admin');
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json().code, 'server.common.forbidden');
    const session = await app.inject({ url: `/api/import/folder-uploads/${uploadId}`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(session.statusCode, 404, session.body);
  });

  await t.test('a demotion during a ZIP import preview upload creates no preview', async () => {
    // The smallest valid archive: an end-of-central-directory record and no entries.
    const emptyZip = Buffer.alloc(22);
    emptyZip.writeUInt32LE(0x06054b50, 0);
    const uploads = path.join(dataRoot, 'uploads');
    const previewTemps = () => (fs.existsSync(uploads) ? fs.readdirSync(uploads).filter((name) => name.includes('import-preview')) : []);
    const res = await sendWhile('POST', '/api/import/previews', multipart('server.zip', emptyZip), async () => setRole('member'));
    setRole('admin');
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json().code, 'server.common.forbidden');
    assert.deepEqual(previewTemps(), []);
  });

  await t.test('a demotion during a file upload keeps the sign-in but discards the file', async () => {
    const demote = async () => setRole('member');
    const response = await sendWhile('POST', `/api/instances/${id}/files/upload`, multipart('restricted.txt', Buffer.from('data')), demote);
    // A member without a grant cannot tell this instance from one that does not exist.
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().code, 'server.instance.notFound');
    assert.equal(fs.existsSync(path.join(defaultInstanceDir(id), 'restricted.txt')), false);
    const me = await app.inject({ url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });
    assert.equal(me.json().user.role, 'member');
    setRole('admin');
  });

  await t.test('a grant lowered during a file upload keeps the sign-in but discards the file', async () => {
    const userId = setup.json().user.id as string;
    const grant = getDb().prepare(`INSERT INTO instance_grants (user_id, instance_id, level, created_at, updated_at)
      VALUES (?, ?, ?, '2026-01-01', '2026-01-01') ON CONFLICT (user_id, instance_id) DO UPDATE SET level = excluded.level`);
    setRole('member');
    grant.run(userId, id, 'manage');
    try {
      // Written straight to the table, so nothing but the check before the upload takes effect can notice it.
      const lower = async () => { grant.run(userId, id, 'operate'); };
      const response = await sendWhile('POST', `/api/instances/${id}/files/upload`, multipart('lowered.txt', Buffer.from('data')), lower);
      assert.equal(response.statusCode, 403, response.body);
      assert.equal(response.json().code, 'server.common.forbidden');
      assert.equal(fs.existsSync(path.join(defaultInstanceDir(id), 'lowered.txt')), false);
      const me = await app.inject({ url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });
      assert.equal(me.statusCode, 200);

      grant.run(userId, id, 'manage');
      const kept = await sendWhile('POST', `/api/instances/${id}/files/upload`, multipart('kept.txt', Buffer.from('data')), async () => {});
      assert.equal(kept.statusCode, 200, kept.body);
      assert.equal(fs.readFileSync(path.join(defaultInstanceDir(id), 'kept.txt'), 'utf8'), 'data');
    } finally {
      getDb().prepare('DELETE FROM instance_grants WHERE user_id = ?').run(userId);
      setRole('admin');
    }
  });
});
