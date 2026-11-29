/**
 * The file manager's changing endpoints and the server.properties save share two rules: none of them touches the instance directory
 * while a restore is replacing it, and each change is noted so the next scheduled backup is not skipped as "nothing changed".
 * Covers each of them over HTTP. Withdrawing EULA acceptance also rewrites a file, but through the instance settings route, which
 * is not exercised here.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);
process.env.MAX_TEXT_FILE_BYTES = '4096';

const boundary = 'mystry-file-change-guard-test-boundary';
const multipartType = `multipart/form-data; boundary=${boundary}`;

function filePart(filename: string, contents: string): Buffer {
  return Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n`
    + `Content-Type: application/octet-stream\r\n\r\n${contents}\r\n--${boundary}--\r\n`,
  );
}

function fieldPartOnly(): Buffer {
  return Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nno file here\r\n--${boundary}--\r\n`);
}

type ErrorJson = { code?: string; params?: Record<string, unknown> };

test('file-changing endpoints refuse during a restore and note each change for the scheduled backup', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-file-change-guard-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  const { buildApp } = await import('../index.js');
  const { config } = await import('../config.js');
  const { getDb, closeDb } = await import('../db.js');
  const { defaultInstanceDir } = await import('../utils/path.js');
  const { processManager } = await import('../services/process-manager.js');
  const app = await buildApp({ skipDataLock: true });
  t.after(async () => {
    await app.close();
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
  const authorization = { authorization: `Bearer ${setup.json<{ token: string }>().token}` };
  const created = await app.inject({ method: 'POST', url: '/api/instances', headers: authorization, payload: { name: 'file-change-guard' } });
  assert.equal(created.statusCode, 200);
  const id = created.json<{ id: string }>().id;
  const dir = defaultInstanceDir(id);
  const inDir = (name: string) => path.join(dir, name);
  const files = `/api/instances/${id}/files`;

  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO instance_backup_schedules (instance_id, enabled, time_of_day, keep_count, server_ran, created_at, updated_at)
       VALUES (?, 1, '04:00', 7, 0, ?, ?)`,
    )
    .run(id, now, now);
  const noted = (): boolean => {
    const row = getDb().prepare('SELECT server_ran FROM instance_backup_schedules WHERE instance_id = ?').get(id) as { server_ran: number };
    return row.server_ran === 1;
  };
  const clearNote = (): void => {
    getDb().prepare('UPDATE instance_backup_schedules SET server_ran = 0 WHERE instance_id = ?').run(id);
    assert.equal(noted(), false);
  };

  const saveText = (name: string, content: string) =>
    app.inject({ method: 'PUT', url: `${files}/content`, headers: authorization, payload: { path: name, content } });
  const mkdir = (name: string) =>
    app.inject({ method: 'POST', url: `${files}/mkdir`, headers: authorization, payload: { path: name } });
  const rename = (from: string, to: string) =>
    app.inject({ method: 'POST', url: `${files}/rename`, headers: authorization, payload: { from, to } });
  const upload = (payload: Buffer) =>
    app.inject({ method: 'POST', url: `${files}/upload`, headers: { ...authorization, 'content-type': multipartType }, payload });
  const saveProperties = (patch: Record<string, string>) =>
    app.inject({ method: 'PUT', url: `/api/instances/${id}/config/server.properties`, headers: authorization, payload: patch });
  const remove = (name: string) =>
    app.inject({ method: 'DELETE', url: `${files}?path=${encodeURIComponent(name)}`, headers: authorization });

  fs.writeFileSync(inDir('server.properties'), 'motd=before\n');
  fs.writeFileSync(inDir('notes.txt'), 'before');

  await t.test('every change is refused while a restore is replacing the directory, and nothing is touched or noted', async () => {
    clearNote();
    const endRestore = processManager.beginMaintenance(id, 'server.backups.busyRestoring');
    try {
      const attempts = {
        saveText: await saveText('notes.txt', 'changed'),
        mkdir: await mkdir('made-during-restore'),
        rename: await rename('notes.txt', 'renamed.txt'),
        upload: await upload(filePart('uploaded-during-restore.txt', 'payload')),
        saveProperties: await saveProperties({ motd: 'changed' }),
        remove: await remove('notes.txt'),
      };
      for (const [name, response] of Object.entries(attempts)) {
        assert.equal(response.statusCode, 409, `${name}: ${response.body}`);
        assert.equal(response.json<ErrorJson>().code, 'server.backups.busyRestoring', name);
      }
    } finally {
      endRestore();
    }
    assert.equal(fs.readFileSync(inDir('notes.txt'), 'utf8'), 'before');
    assert.equal(fs.readFileSync(inDir('server.properties'), 'utf8'), 'motd=before\n');
    assert.deepEqual(fs.readdirSync(dir).filter((name) => /restore|renamed/.test(name)), []);
    assert.equal(noted(), false);
  });

  await t.test('each successful change is noted', async () => {
    clearNote();
    const saved = await saveText('notes.txt', 'after');
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(saved.json(), { ok: true });
    assert.equal(fs.readFileSync(inDir('notes.txt'), 'utf8'), 'after');
    assert.equal(noted(), true, 'save text');

    clearNote();
    const made = await mkdir('plugins');
    assert.equal(made.statusCode, 200, made.body);
    assert.deepEqual(made.json(), { ok: true });
    assert.equal(fs.statSync(inDir('plugins')).isDirectory(), true);
    assert.equal(noted(), true, 'mkdir');

    clearNote();
    const renamed = await rename('notes.txt', 'renamed.txt');
    assert.equal(renamed.statusCode, 200, renamed.body);
    assert.deepEqual(renamed.json(), { ok: true });
    assert.equal(fs.readFileSync(inDir('renamed.txt'), 'utf8'), 'after');
    assert.equal(noted(), true, 'rename');

    clearNote();
    const uploaded = await upload(filePart('uploaded.txt', 'payload'));
    assert.equal(uploaded.statusCode, 200, uploaded.body);
    assert.deepEqual(uploaded.json(), { path: 'uploaded.txt' });
    assert.equal(fs.readFileSync(inDir('uploaded.txt'), 'utf8'), 'payload');
    assert.equal(noted(), true, 'upload');

    clearNote();
    const properties = await saveProperties({ motd: 'after' });
    assert.equal(properties.statusCode, 200, properties.body);
    assert.deepEqual(properties.json(), { ok: true });
    assert.match(fs.readFileSync(inDir('server.properties'), 'utf8'), /^motd=after$/m);
    assert.equal(noted(), true, 'server.properties');

    clearNote();
    const removed = await remove('uploaded.txt');
    assert.equal(removed.statusCode, 200, removed.body);
    assert.deepEqual(removed.json(), { ok: true });
    assert.equal(fs.existsSync(inDir('uploaded.txt')), false);
    assert.equal(noted(), true, 'delete');
  });

  await t.test('a change that fails before it touches anything is not noted', async () => {
    fs.writeFileSync(inDir('kept.txt'), 'kept');
    fs.mkdirSync(inDir('taken'));
    clearNote();
    const missingSource = await rename('missing.txt', 'other.txt');
    assert.equal(missingSource.statusCode, 400);
    assert.equal(missingSource.json<ErrorJson>().code, 'server.files.rename.sourceNotFound');
    assert.equal(noted(), false, 'rename');

    const conflict = await rename('kept.txt', 'taken');
    assert.equal(conflict.statusCode, 409, conflict.body);
    assert.equal(conflict.json<ErrorJson>().code, 'server.files.rename.conflict');
    assert.equal(noted(), false, 'rename onto an existing name');

    const outside = await saveText('../outside.txt', 'x');
    assert.equal(outside.statusCode, 400);
    assert.equal(outside.json<ErrorJson>().code, 'server.files.path.outside');
    assert.equal(noted(), false, 'save text');

    const noFile = await upload(fieldPartOnly());
    assert.equal(noFile.statusCode, 400, noFile.body);
    assert.equal(noFile.json<ErrorJson>().code, 'server.files.upload.missing');
    assert.equal(noFile.json<ErrorJson>().params, undefined);
    assert.equal(noted(), false, 'upload without a file');
  });

  await t.test('an upload still arriving when a restore starts is dropped instead of being moved in', async () => {
    clearNote();
    const body = filePart('arrives-late.txt', 'payload');
    const split = body.indexOf('payload') + 3;
    const receiving = (): boolean =>
      fs.existsSync(config.uploadDir) && fs.readdirSync(config.uploadDir).some((name) => name.startsWith('.tmp-file-'));
    const payload = new PassThrough();
    const pending = Promise.resolve(
      app.inject({ method: 'POST', url: `${files}/upload`, headers: { ...authorization, 'content-type': multipartType }, payload }),
    );
    try {
      payload.write(body.subarray(0, split));
      for (let attempt = 0; attempt < 500 && !receiving(); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(receiving(), true, 'the upload passed the first check and is being received');

      const endRestore = processManager.beginMaintenance(id, 'server.backups.busyRestoring');
      try {
        payload.end(body.subarray(split));
        const response = await pending;
        assert.equal(response.statusCode, 409, response.body);
        assert.equal(response.json<ErrorJson>().code, 'server.backups.busyRestoring');
      } finally {
        endRestore();
      }
    } finally {
      // A failure above may leave the request waiting for the rest of its body. Only an error on the payload ends it: the
      // injected request ignores a plain close.
      if (!payload.writableEnded) {
        void pending.catch(() => undefined);
        payload.destroy(new Error('the test gave up on this upload'));
      }
    }
    assert.equal(fs.existsSync(inDir('arrives-late.txt')), false);
    assert.equal(receiving(), false, 'the received part is removed');
    assert.equal(noted(), false);
  });

  await t.test('a server.properties save that would outgrow the text limit is refused with the limit and not noted', async () => {
    const limit = config.maxTextFileBytes;
    const nearLimit = `motd=${'a'.repeat(limit - 64)}\n`;
    fs.writeFileSync(inDir('server.properties'), nearLimit);
    clearNote();
    const tooLarge = await saveProperties({ 'extra-key': 'b'.repeat(256) });
    assert.equal(tooLarge.statusCode, 400, tooLarge.body.slice(0, 300));
    assert.equal(tooLarge.json<ErrorJson>().code, 'server.files.serverProperties.tooLarge');
    assert.deepEqual(tooLarge.json<ErrorJson>().params, { limit });
    assert.equal(fs.readFileSync(inDir('server.properties'), 'utf8'), nearLimit);
    assert.equal(noted(), false);
  });

  await t.test('a delete that fails is still noted, because a folder may have been removed in part', async () => {
    clearNote();
    const missing = await remove('missing.txt');
    assert.equal(missing.statusCode, 400, missing.body);
    assert.equal(noted(), true);
  });
});
