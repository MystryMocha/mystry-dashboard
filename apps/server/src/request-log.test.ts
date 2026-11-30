/**
 * The log must not carry a usable ticket: download tickets open a file without signing in, so a log line with one in it
 * would let anyone who reads the log download that file while the ticket is still reserved.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { FileDownloadTicketResult } from '@mystry/shared';
import { redactLogLine } from './utils/log-redaction.js';

process.env.JWT_SECRET = 'a'.repeat(64);
process.env.SETUP_TOKEN = 'b'.repeat(64);
process.env.LAUNCHER_TOKEN = 'c'.repeat(64);

test('download tickets stay out of the log, however the request spells them', async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-request-log-test-'));
  process.env.MYSTRY_DATA_DIR = dataRoot;
  const { buildApp } = await import('./index.js');
  const { closeDb } = await import('./db.js');
  const { resetDownloadTicketsForTests } = await import('./services/download-ticket-service.js');
  const { defaultInstanceDir } = await import('./utils/path.js');
  const logged: string[] = [];
  const app = await buildApp({ skipDataLock: true, logStream: { write: (line) => logged.push(line) } });
  t.after(async () => {
    resetDownloadTicketsForTests();
    await app.close();
    closeDb();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: { 'x-setup-token': 'b'.repeat(64) },
    payload: { username: 'admin', password: 'password1234' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  const authorization = { authorization: `Bearer ${setup.json<{ token: string }>().token}` };
  const created = await app.inject({ method: 'POST', url: '/api/instances', headers: authorization, payload: { name: 'log', coreType: 'custom' } });
  assert.equal(created.statusCode, 200, created.body);
  const id = created.json<{ id: string }>().id;
  fs.writeFileSync(path.join(defaultInstanceDir(id), 'server.properties'), 'motd=log\n');

  const tickets: string[] = [];
  const issue = async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/instances/${id}/files/download-ticket`,
      headers: authorization,
      payload: { path: 'server.properties' },
    });
    assert.equal(res.statusCode, 200, res.body);
    const { ticket } = res.json<FileDownloadTicketResult>();
    tickets.push(ticket);
    return ticket;
  };
  const send = async (method: 'GET' | 'DELETE' | 'HEAD', url: string, expected: number, signedIn = true) => {
    const res = await app.inject({ method, url, ...(signedIn ? { headers: authorization } : {}) });
    assert.equal(res.statusCode, expected, `${method} ${url}: ${res.body}`);
  };
  const ticketBase = `/api/instances/${id}/files/download-ticket`;

  // The forms the panel's own pages send.
  const statusTicket = await issue();
  await send('GET', `${ticketBase}/${statusTicket}/status`, 200);
  await send('DELETE', `${ticketBase}/${statusTicket}`, 204);
  await send('GET', `/api/instances/${id}/files/download?path=server.properties&ticket=${await issue()}`, 200, false);
  // The router and the query parser also accept percent-encoded letters in a route or parameter name.
  const encodedTicket = await issue();
  await send('GET', `/api/instances/${id}/files/%64ownload-ticket/${encodedTicket}/status`, 200);
  await send('GET', `/api/instances/${id}/files/download?path=server.properties&%74icket=${encodedTicket}`, 200, false);
  // The router also matches an empty instance ID; the handler then answers 404 and the ticket stays valid.
  await send('GET', `/api/instances//files/download-ticket/${await issue()}/status`, 404);
  // A request that matches no route. Without a web build, Fastify's own 404 handler also puts the URL in its message.
  await send('GET', `${ticketBase}/${await issue()}/status/extra`, 404);
  // A download route does not answer HEAD, and the ticket still opens the download afterwards, so that 404 must not log it.
  const headUrl = `/api/instances/${id}/files/download?path=server.properties&ticket=${await issue()}`;
  await send('HEAD', headUrl, 404, false);
  await send('GET', headUrl, 200, false);
  // The requests below are sent over a real connection, because injected requests drop `#` and reject some characters.
  await app.listen({ host: '127.0.0.1', port: 0 });
  const rawGet = (requestPath: string, headers: http.OutgoingHttpHeaders = {}) =>
    new Promise<number | undefined>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: (app.server.address() as AddressInfo).port, path: requestPath, headers }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        })
        .on('error', reject);
    });
  // A client other than a browser can send `#`, which the router reads as the start of the query, like `?`.
  assert.equal(await rawGet(`/api/instances/${id}/files/download#ticket=${await issue()}&path=server.properties`), 200);
  // Quotes and backslashes in the instance ID still reach the route, and the log line escapes them.
  assert.equal(await rawGet(`/api/instances/a"b\\c/files/download-ticket/${await issue()}/status`, authorization), 404);
  // The WebSocket plugin logs the path of an upgrade request that reaches a route without a WebSocket handler.
  let socketClosed!: Promise<unknown>;
  await app.injectWS(`/api/instances/${id}/files/download?path=server.properties&ticket=${await issue()}`, {}, {
    onInit(ws) {
      socketClosed = new Promise((resolve) => ws.on('close', resolve));
    },
  });
  await socketClosed;
  // The plugin's side of the injected connection would otherwise wait 30 seconds for a close that never arrives.
  for (const client of app.websocketServer.clients) client.terminate();

  for (const ticket of tickets) {
    assert.ok(!logged.some((line) => line.includes(ticket)), `a ticket reached the log:\n${logged.join('')}`);
  }
  // Each of those requests was logged, so a log that lost them does not pass the check above.
  const requestUrls = logged.flatMap((line) => (JSON.parse(line) as { req?: { url?: string } }).req?.url ?? []);
  for (const expected of [
    `${ticketBase}/[redacted]/status`,
    `${ticketBase}/[redacted]`,
    `/api/instances/${id}/files/download?path=server.properties&ticket=[redacted]`,
    `/api/instances/${id}/files/%64ownload-ticket/[redacted]/status`,
    `/api/instances/${id}/files/download?path=server.properties&%74icket=[redacted]`,
    '/api/instances//files/download-ticket/[redacted]/status',
    `${ticketBase}/[redacted]/status/extra`,
    `/api/instances/${id}/files/download#ticket=[redacted]&path=server.properties`,
    '/api/instances/a"b\\c/files/download-ticket/[redacted]/status',
  ]) {
    assert.ok(requestUrls.includes(expected), `${expected} is not in ${JSON.stringify(requestUrls)}`);
  }
  const upgradePath = `/api/instances/${id}/files/download?path=server.properties&ticket=[redacted]`;
  assert.ok(logged.some((line) => (JSON.parse(line) as { path?: string }).path === upgradePath), logged.join(''));
});

test('log lines from anywhere lose their tickets, and nothing else', () => {
  const ticket = 'hGzpPcpDQxVJvlJSSIe-xoQlvKT535mURU901h58vnY';
  assert.equal(redactLogLine(`/ws/console/a?ticket=${ticket}&x=1`), '/ws/console/a?ticket=[redacted]&x=1');
  assert.equal(redactLogLine(`/api/auth/x?token=${ticket}`), '/api/auth/x?token=[redacted]');
  // A file whose path merely contains the route's words, and parameters that only start like a secret, are left alone.
  for (const untouched of [
    '/api/instances/a/files/download?path=config/download-ticket/readme.txt',
    '/api/instances/a/files/content?path=download-ticket%2Freadme.txt',
    '/api/instances/a/files?ticketing=1&tokens=2',
  ]) {
    assert.equal(redactLogLine(untouched), untouched);
  }
});
