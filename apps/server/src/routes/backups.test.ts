/**
 * Backup endpoint regression: authentication, create, list, ticket download, upload, restore parameter validation, delete, rejecting file changes during a restore,
 * and reading and saving the automatic backup schedule.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { BackupInfo, BackupListResult, BackupScheduleInfo, FileDownloadTicketResult, TaskInfo } from '@mystry/shared';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);

function multipart(filename: string, contents: Buffer) {
  const boundary = 'mystry-backup-route-test-boundary';
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/gzip\r\n\r\n`),
      contents,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

test('backup endpoints end to end', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-backup-routes-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  const { buildApp } = await import('../index.js');
  const { getTask } = await import('../services/task-service.js');
  const { defaultInstanceDir } = await import('../utils/path.js');
  const { processManager } = await import('../services/process-manager.js');
  const app = await buildApp({ skipDataLock: true });
  t.after(async () => {
    await app.close();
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
  const authorization = { authorization: `Bearer ${setup.json<{ token: string }>().token}` };

  const created = await app.inject({ method: 'POST', url: '/api/instances', headers: authorization, payload: { name: 'backup-routes' } });
  assert.equal(created.statusCode, 200);
  const id = created.json<{ id: string }>().id;
  fs.writeFileSync(path.join(defaultInstanceDir(id), 'server.properties'), 'motd=routes\n');

  const unauthenticated = await app.inject({ method: 'GET', url: `/api/instances/${id}/backups` });
  assert.equal(unauthenticated.statusCode, 401);
  const unknownInstance = await app.inject({ method: 'GET', url: '/api/instances/doesnotexist/backups', headers: authorization });
  assert.equal(unknownInstance.statusCode, 404);

  const started = await app.inject({ method: 'POST', url: `/api/instances/${id}/backups`, headers: authorization });
  assert.equal(started.statusCode, 200);
  let task = started.json<TaskInfo>();
  assert.equal(task.type, 'backup');
  for (let attempt = 0; attempt < 500 && task.status !== 'completed' && task.status !== 'failed'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    task = getTask(task.id)!;
  }
  assert.equal(task.status, 'completed', task.error);

  const list = await app.inject({ method: 'GET', url: `/api/instances/${id}/backups`, headers: authorization });
  const [backup] = list.json<BackupListResult>().backups;
  assert.ok(backup);
  assert.equal(backup.id, task.result?.backupId);

  // Download: a ticket can only be used for the backup it was issued for, and only once.
  const ticketResponse = await app.inject({
    method: 'POST',
    url: `/api/instances/${id}/backups/${backup.id}/download-ticket`,
    headers: authorization,
  });
  assert.equal(ticketResponse.statusCode, 200);
  const { ticket } = ticketResponse.json<FileDownloadTicketResult>();
  // Download managers and link previews send HEAD before the download. It is refused and leaves the ticket for the download.
  const head = await app.inject({
    method: 'HEAD',
    url: `/api/instances/${id}/backups/${backup.id}/download?ticket=${encodeURIComponent(ticket)}`,
  });
  assert.equal(head.statusCode, 404);
  const download = await app.inject({
    method: 'GET',
    url: `/api/instances/${id}/backups/${backup.id}/download?ticket=${encodeURIComponent(ticket)}`,
  });
  assert.equal(download.statusCode, 200);
  assert.match(String(download.headers['content-disposition']), /backup-routes-.+\.tar\.gz/);
  assert.equal(download.rawPayload.length, backup.sizeBytes);
  const replay = await app.inject({
    method: 'GET',
    url: `/api/instances/${id}/backups/${backup.id}/download?ticket=${encodeURIComponent(ticket)}`,
  });
  assert.equal(replay.statusCode, 401);
  const noTicket = await app.inject({ method: 'GET', url: `/api/instances/${id}/backups/${backup.id}/download` });
  assert.equal(noTicket.statusCode, 401);

  // A ticket is bound to the kind of download it was issued for, not only to a name: a file named like a backup must not unlock
  // that backup, nor the backup's ticket that file. Both a file named after the backup ID and one at the path backups used to be
  // keyed by are tried.
  const issue = async (url: string, payload?: object) => {
    const res = await app.inject({ method: 'POST', url, headers: authorization, ...(payload ? { payload } : {}) });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<FileDownloadTicketResult>().ticket;
  };
  for (const lookalikePath of [backup.id, `@backup/${backup.id}`]) {
    const lookalike = path.join(defaultInstanceDir(id), lookalikePath);
    fs.mkdirSync(path.dirname(lookalike), { recursive: true });
    fs.writeFileSync(lookalike, 'not a backup');
    const fileUrl = `/api/instances/${id}/files/download?path=${encodeURIComponent(lookalikePath)}`;
    const backupUrl = `/api/instances/${id}/backups/${backup.id}/download?`;
    // One ticket at a time, each ending with its own download, so a panel set to a single download slot runs this too.
    const fileTicket = await issue(`/api/instances/${id}/files/download-ticket`, { path: lookalikePath });
    const fileTicketOnBackup = await app.inject({ method: 'GET', url: `${backupUrl}ticket=${encodeURIComponent(fileTicket)}` });
    assert.equal(fileTicketOnBackup.statusCode, 401, `a file ticket for ${lookalikePath} opened a backup`);
    const fileByOwnTicket = await app.inject({ method: 'GET', url: `${fileUrl}&ticket=${encodeURIComponent(fileTicket)}` });
    assert.equal(fileByOwnTicket.body, 'not a backup');
    const backupTicket = await issue(`/api/instances/${id}/backups/${backup.id}/download-ticket`);
    const backupTicketOnFile = await app.inject({ method: 'GET', url: `${fileUrl}&ticket=${encodeURIComponent(backupTicket)}` });
    assert.equal(backupTicketOnFile.statusCode, 401, `a backup ticket opened the file ${lookalikePath}`);
    const backupByOwnTicket = await app.inject({ method: 'GET', url: `${backupUrl}ticket=${encodeURIComponent(backupTicket)}` });
    assert.equal(backupByOwnTicket.rawPayload.length, backup.sizeBytes);
    fs.rmSync(lookalike);
  }
  fs.rmSync(path.join(defaultInstanceDir(id), '@backup'), { recursive: true });
  // Sign-in is checked before the body is read, as for the file routes: a request that is not signed in gets no body parsed.
  const unauthenticatedBadBody = await app.inject({
    method: 'POST',
    url: `/api/instances/${id}/backups/${backup.id}/restore`,
    headers: { 'content-type': 'application/json' },
    payload: '{not json',
  });
  assert.equal(unauthenticatedBadBody.statusCode, 401, unauthenticatedBadBody.body);

  const uploadBody = multipart('copy.tar.gz', download.rawPayload);
  const uploaded = await app.inject({
    method: 'POST',
    url: `/api/instances/${id}/backups/upload`,
    headers: { ...authorization, 'content-type': uploadBody.contentType },
    payload: uploadBody.payload,
  });
  assert.equal(uploaded.statusCode, 200, uploaded.body);
  assert.equal(uploaded.json<BackupInfo>().source, 'upload');
  const brokenBody = multipart('broken.tar.gz', Buffer.from('broken'));
  const broken = await app.inject({
    method: 'POST',
    url: `/api/instances/${id}/backups/upload`,
    headers: { ...authorization, 'content-type': brokenBody.contentType },
    payload: brokenBody.payload,
  });
  assert.equal(broken.statusCode, 400);
  assert.equal(broken.json<{ code: string }>().code, 'server.backups.archive.corrupted');

  const badRestore = await app.inject({
    method: 'POST',
    url: `/api/instances/${id}/backups/${backup.id}/restore`,
    headers: authorization,
    payload: { backupCurrent: true, overwrite: 'yes' },
  });
  assert.equal(badRestore.statusCode, 400);
  const badId = await app.inject({
    method: 'POST',
    url: `/api/instances/${id}/backups/..%2F..%2Fetc/restore`,
    headers: authorization,
    payload: { backupCurrent: false },
  });
  assert.equal(badId.statusCode, 400);

  const release = processManager.beginMaintenance(id, 'server.backups.busyRestoring');
  try {
    const write = await app.inject({
      method: 'PUT',
      url: `/api/instances/${id}/files/content`,
      headers: authorization,
      payload: { path: 'server.properties', content: 'motd=changed\n' },
    });
    assert.equal(write.statusCode, 409);
    const removeDuringRestore = await app.inject({
      method: 'DELETE',
      url: `/api/instances/${id}/files?path=server.properties`,
      headers: authorization,
    });
    assert.equal(removeDuringRestore.statusCode, 409);
    assert.equal(removeDuringRestore.json<{ code: string }>().code, 'server.backups.busyRestoring');
    const start = await app.inject({ method: 'POST', url: `/api/instances/${id}/start`, headers: authorization });
    assert.equal(start.statusCode, 409);
  } finally {
    release();
  }
  assert.equal(fs.readFileSync(path.join(defaultInstanceDir(id), 'server.properties'), 'utf8'), 'motd=routes\n');
  const removeFile = await app.inject({
    method: 'DELETE',
    url: `/api/instances/${id}/files?path=server.properties`,
    headers: authorization,
  });
  assert.equal(removeFile.statusCode, 200, removeFile.body);
  assert.equal(fs.existsSync(path.join(defaultInstanceDir(id), 'server.properties')), false);

  const removed = await app.inject({ method: 'DELETE', url: `/api/instances/${id}/backups/${backup.id}`, headers: authorization });
  assert.equal(removed.statusCode, 204);
  const missing = await app.inject({ method: 'DELETE', url: `/api/instances/${id}/backups/${backup.id}`, headers: authorization });
  assert.equal(missing.statusCode, 404);

  // Automatic backup schedule: defaults until saved, strict validation, and the saved values read back.
  const scheduleUrl = `/api/instances/${id}/backup-schedule`;
  assert.equal((await app.inject({ method: 'GET', url: scheduleUrl })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/instances/doesnotexist/backup-schedule', headers: authorization })).statusCode, 404);
  const defaults = await app.inject({ method: 'GET', url: scheduleUrl, headers: authorization });
  assert.equal(defaults.statusCode, 200, defaults.body);
  const defaultSchedule = defaults.json<BackupScheduleInfo>();
  assert.deepEqual(
    { ...defaultSchedule, utcOffsetMinutes: 0 },
    { enabled: false, time: '04:00', keep: 7, utcOffsetMinutes: 0, lastBackupAt: null, lastFailure: null },
  );
  assert.equal(defaultSchedule.utcOffsetMinutes, -new Date().getTimezoneOffset() || 0);
  for (const payload of [
    { enabled: true, time: '24:00', keep: 7 },
    { enabled: true, time: '4:00', keep: 7 },
    { enabled: true, time: '04:00', keep: 0 },
    { enabled: true, time: '04:00', keep: 366 },
    { enabled: true, time: '04:00', keep: 2.5 },
    { enabled: true, time: '04:00' },
    { enabled: true, time: '04:00', keep: 7, timeZone: 'UTC' },
  ]) {
    const rejected = await app.inject({ method: 'PUT', url: scheduleUrl, headers: authorization, payload });
    assert.equal(rejected.statusCode, 400, JSON.stringify(payload));
    assert.equal(rejected.json<{ code: string }>().code, 'server.backups.schedule.invalidParams');
  }
  assert.equal((await app.inject({ method: 'PUT', url: scheduleUrl, payload: { enabled: true, time: '23:30', keep: 3 } })).statusCode, 401);
  const saved = await app.inject({ method: 'PUT', url: scheduleUrl, headers: authorization, payload: { enabled: true, time: '23:30', keep: 3 } });
  assert.equal(saved.statusCode, 200, saved.body);
  const reread = await app.inject({ method: 'GET', url: scheduleUrl, headers: authorization });
  for (const schedule of [saved.json<BackupScheduleInfo>(), reread.json<BackupScheduleInfo>()]) {
    assert.deepEqual(
      { enabled: schedule.enabled, time: schedule.time, keep: schedule.keep, lastBackupAt: schedule.lastBackupAt, lastFailure: schedule.lastFailure },
      { enabled: true, time: '23:30', keep: 3, lastBackupAt: null, lastFailure: null },
    );
  }

  // Deleting an instance: the backup directory is deleted with it by default, and kept when keepBackups=1.
  const { backupRoot } = await import('../services/backup-service.js');
  const { getDb } = await import('../db.js');
  const scheduleRows = (instanceId: string) => Number((getDb()
    .prepare('SELECT COUNT(*) AS c FROM instance_backup_schedules WHERE instance_id = ?')
    .get(instanceId) as { c: number }).c);
  async function instanceWithBackup(name: string): Promise<string> {
    const response = await app.inject({ method: 'POST', url: '/api/instances', headers: authorization, payload: { name } });
    const instanceId = response.json<{ id: string }>().id;
    let backupTask = (await app.inject({ method: 'POST', url: `/api/instances/${instanceId}/backups`, headers: authorization })).json<TaskInfo>();
    for (let attempt = 0; attempt < 500 && backupTask.status !== 'completed' && backupTask.status !== 'failed'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      backupTask = getTask(backupTask.id)!;
    }
    assert.equal(backupTask.status, 'completed', backupTask.error);
    return instanceId;
  }
  const dropped = await instanceWithBackup('drop-backups');
  assert.ok(fs.existsSync(path.join(backupRoot(), dropped)));
  const droppedSchedule = await app.inject({
    method: 'PUT',
    url: `/api/instances/${dropped}/backup-schedule`,
    headers: authorization,
    payload: { enabled: true, time: '04:00', keep: 7 },
  });
  assert.equal(droppedSchedule.statusCode, 200, droppedSchedule.body);
  assert.equal(scheduleRows(dropped), 1);
  const deleteDropped = await app.inject({ method: 'DELETE', url: `/api/instances/${dropped}`, headers: authorization });
  assert.equal(deleteDropped.statusCode, 200, deleteDropped.body);
  assert.equal(fs.existsSync(path.join(backupRoot(), dropped)), false);
  assert.equal(scheduleRows(dropped), 0, 'the schedule goes with its instance');
  assert.equal(scheduleRows(id), 1);

  // Withdrawing EULA acceptance rewrites eula.txt, so the next scheduled backup must not be skipped as unchanged.
  const settingsUrl = `/api/instances/${id}`;
  const agreed = await app.inject({ method: 'PATCH', url: settingsUrl, headers: authorization, payload: { acceptEula: true } });
  assert.equal(agreed.statusCode, 200, agreed.body);
  getDb().prepare('UPDATE instance_backup_schedules SET server_ran = 0 WHERE instance_id = ?').run(id);
  const withdrawn = await app.inject({ method: 'PATCH', url: settingsUrl, headers: authorization, payload: { acceptEula: false } });
  assert.equal(withdrawn.statusCode, 200, withdrawn.body);
  assert.equal(fs.readFileSync(path.join(defaultInstanceDir(id), 'eula.txt'), 'utf8'), 'eula=false\n');
  const noted = getDb().prepare('SELECT server_ran FROM instance_backup_schedules WHERE instance_id = ?').get(id) as { server_ran: number };
  assert.equal(noted.server_ran, 1);

  const kept = await instanceWithBackup('keep-backups');
  const deleteKept = await app.inject({ method: 'DELETE', url: `/api/instances/${kept}?keepBackups=1`, headers: authorization });
  assert.equal(deleteKept.statusCode, 200, deleteKept.body);
  assert.equal(fs.readdirSync(path.join(backupRoot(), kept)).some((name) => name.endsWith('.tar.gz')), true);
});
