// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  createDirectory,
  deleteFileEntry,
  listFiles,
  readTextFile,
  renameFileEntry,
  saveTextFile,
  uploadFile,
} from '../src/api';

type Sent = { url: string; method: string | undefined; body: unknown; contentType: string | null };

let sent: Sent[] = [];

beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    sent.push({ url, method: options?.method, body: options?.body, contentType: new Headers(options?.headers).get('Content-Type') });
    return new Response(JSON.stringify({ ok: true }));
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// A file name may hold spaces, "&", "#" or "?": unencoded, those would cut the path short or start another query parameter.
const id = 'my server';
const instance = '/api/instances/my%20server';
const nested = 'plugins/My Plugin/a&b #1?.yml';
const nestedQuery = 'plugins%2FMy%20Plugin%2Fa%26b%20%231%3F.yml';

test('file requests: listing and reading put the encoded path in the query and send no method', async () => {
  await listFiles(id, '');
  await listFiles(id, nested);
  await readTextFile(id, nested);
  expect(sent).toEqual([
    { url: `${instance}/files?path=`, method: undefined, body: undefined, contentType: null },
    { url: `${instance}/files?path=${nestedQuery}`, method: undefined, body: undefined, contentType: null },
    { url: `${instance}/files/content?path=${nestedQuery}`, method: undefined, body: undefined, contentType: null },
  ]);
});

test('file requests: saving, renaming and creating a folder send the paths as JSON', async () => {
  await saveTextFile(id, { path: nested, content: 'text' });
  await saveTextFile(id, { path: nested, content: '', onConflict: 'fail' });
  await renameFileEntry(id, nested, 'plugins/renamed.yml');
  await createDirectory(id, 'plugins/new folder');
  const contentType = 'application/json';
  expect(sent.map((request) => ({ ...request, body: JSON.parse(String(request.body)) }))).toEqual([
    { url: `${instance}/files/content`, method: 'PUT', body: { path: nested, content: 'text' }, contentType },
    { url: `${instance}/files/content`, method: 'PUT', body: { path: nested, content: '', onConflict: 'fail' }, contentType },
    { url: `${instance}/files/rename`, method: 'POST', body: { from: nested, to: 'plugins/renamed.yml' }, contentType },
    { url: `${instance}/files/mkdir`, method: 'POST', body: { path: 'plugins/new folder' }, contentType },
  ]);
});

test('file requests: deleting names the entry in the query', async () => {
  await deleteFileEntry(id, nested);
  expect(sent).toEqual([{ url: `${instance}/files?path=${nestedQuery}`, method: 'DELETE', body: undefined, contentType: null }]);
});

test('file requests: an upload names the folder in the query and carries the file in the "file" field', async () => {
  const file = new File(['payload'], 'notes.txt');
  await uploadFile(id, 'plugins/My Plugin', file);
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe(`${instance}/files/upload?path=plugins%2FMy%20Plugin`);
  expect(sent[0].method).toBe('POST');
  // Left unset so the browser writes the multipart boundary itself.
  expect(sent[0].contentType).toBeNull();
  const form = sent[0].body as FormData;
  expect([...form.keys()]).toEqual(['file']);
  expect((form.get('file') as File).name).toBe('notes.txt');
});
