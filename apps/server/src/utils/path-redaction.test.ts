/**
 * What members read in place of the panel's absolute paths: the last name of each path in message texts, in Windows and POSIX
 * spelling alike, while the data a response carries stays as it is.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { redactPaths, redactPathsInText } from './path-redaction.js';

test('a text keeps only the last name of each absolute path, in Windows and POSIX spelling', () => {
  const cases: [text: string, expected: string][] = [
    // Node.js quotes the paths in its errors, and Windows account names often contain a space.
    [
      String.raw`EPERM: operation not permitted, rename 'D:\Jane Doe\mystry\data\instances\a1\world' -> 'D:\Jane Doe\mystry\data\instances\a1\world.old'`,
      "EPERM: operation not permitted, rename 'world' -> 'world.old'",
    ],
    [String.raw`spawn C:\Program Files\Eclipse Adoptium\jdk-21\bin\java.exe ENOENT`, 'spawn java.exe ENOENT'],
    [
      'Java runtime file not found: D:/jane/mystry/data/runtimes/java/bin/java.exe. Rescan and select again.',
      'Java runtime file not found: java.exe. Rescan and select again.',
    ],
    [String.raw`open \\nas\share\backups\a1.tar.gz failed`, 'open a1.tar.gz failed'],
    [String.raw`D:\\jane\\data\\x.jar`, 'x.jar'],
    [
      "ENOENT: no such file or directory, open '/srv/jane/mystry/data/instances/a1/server.properties'",
      "ENOENT: no such file or directory, open 'server.properties'",
    ],
    ['Cannot write /srv/My Servers/a1/world (EACCES)', 'Cannot write world (EACCES)'],
    ['kept in /var/lib/mystry/.mystry-rollback/a1/', 'kept in a1'],
    // Apostrophes are allowed in names on both systems.
    [String.raw`open 'D:\Mike's Servers\data\instances\a1\world'`, "open 'world'"],
    ["open '/srv/o'brien/data/a1/world'", "open 'world'"],
    // An ideographic space can stand in a Chinese account name.
    ['D:\\张\u3000三\\mystry\\data\\x.jar is missing', 'x.jar is missing'],
    // A POSIX name may hold the colon that Windows forbids, as a dated folder does.
    ['/srv/jane:x/data/a1', 'a1'],
    ['/srv/backup 2026-12-15T10:00:00/a1/world failed', 'world failed'],
    ['/srv/jane/a.jar: permission denied', 'a.jar: permission denied'],
    // Paths with text between them stay apart, and so does the text.
    [
      "EPERM: operation not permitted, rename '/srv/jane/data/a1/world' -> '/srv/jane/data/a1/world.old'",
      "EPERM: operation not permitted, rename 'world' -> 'world.old'",
    ],
    ['Error: /srv/jane/a.jar: permission denied, see /etc/x', 'Error: a.jar: permission denied, see x'],
    ['copy /a/b /c/d', 'copy b d'],
    ['paths: /a/b, /c/d.', 'paths: b, d.'],
    [String.raw`-cp D:\jane\a.jar;D:\jane\b.jar`, '-cp a.jar;b.jar'],
    [String.raw`D:\mc\a1,E:\mc\a2`, 'a1,a2'],
    // A reason after "path: " keeps its own slashes.
    ['tar: /data/a1/world: Cannot read: Input/output error', 'tar: world: Cannot read: Input/output error'],
    ["cp: error reading '/a/b': Input/output error", "cp: error reading 'b': Input/output error"],
    ['/srv/jane/a.jar: read/write failed', 'a.jar: read/write failed'],
    ['Error: /srv/jane/a.jar: permission denied, see docs/setup.md', 'Error: a.jar: permission denied, see docs/setup.md'],
  ];
  for (const [text, expected] of cases) assert.equal(redactPathsInText(text), expected, text);

  // Text without an absolute path stays as it is: URLs, relative paths, and slashes between words or numbers.
  for (const text of [
    'The download failed (HTTP 404): https://example.com/files/server.jar',
    'world/level.dat is missing',
    'read and/or write',
    'Invalid request: body/grants/0/level must be equal to one of the allowed values',
    './logs/latest.log',
    '~/servers/a1',
    'Backed up 3/5 files at 23:30',
  ]) {
    assert.equal(redactPathsInText(text), text);
  }
});

test('the messages of a body keep only the last name of each absolute path', () => {
  const runtime = String.raw`D:\Jane Doe\mystry\data\runtimes\java\bin\java.exe`;
  assert.deepEqual(
    redactPaths({
      error: `Java runtime file not found: ${runtime}. Rescan and select again.`,
      code: 'server.instance.javaRuntimeFileMissing',
      params: { path: runtime },
    }),
    {
      error: 'Java runtime file not found: java.exe. Rescan and select again.',
      code: 'server.instance.javaRuntimeFileMissing',
      params: { path: 'java.exe' },
    },
  );
  // A body with a code and no English text gets none.
  assert.deepEqual(redactPaths({ code: 'server.instance.javaRuntimeFileMissing', params: { path: runtime } }), {
    code: 'server.instance.javaRuntimeFileMissing',
    params: { path: 'java.exe' },
  });

  // A message nested as the param of another, and the English text rendered beside it.
  const kept = '/srv/jane/mystry/data/.mystry-rollback/a1';
  assert.deepEqual(
    redactPaths({
      id: 't1',
      status: 'failed',
      progress: 40,
      error: `The scheduled backup of Survival failed: Replacing the server files failed and the original files couldn't be put back automatically. They're kept in ${kept}.`,
      errorI18n: {
        key: 'server.backups.schedule.runFailed',
        params: { name: 'Survival', reason: { key: 'server.backups.rollbackFailed', params: { path: kept } } },
      },
    }),
    {
      id: 't1',
      status: 'failed',
      progress: 40,
      error: "The scheduled backup of Survival failed: Replacing the server files failed and the original files couldn't be put back automatically. They're kept in a1.",
      errorI18n: {
        key: 'server.backups.schedule.runFailed',
        params: { name: 'Survival', reason: { key: 'server.backups.rollbackFailed', params: { path: 'a1' } } },
      },
    },
  );

  // A param that carries an error's own text, and texts that have no message.
  assert.deepEqual(
    redactPaths([
      {
        key: 'server.instance.createDirFailed',
        params: { dir: String.raw`D:\mystry\data\instances\a1`, reason: String.raw`EACCES: permission denied, mkdir 'D:\mystry\data\instances\a1'` },
      },
      { error: String.raw`EBUSY: resource busy or locked, open 'D:\jane\data\instances\a1\world\session.lock'` },
      { state: 'failed', attempt: 1, max: 3, at: '2026-01-01T00:00:00.000Z', reason: 'spawn /opt/jdk 21/bin/java ENOENT' },
      { status: 'running', progress: 5, message: "Copying '/srv/jane/data/instances/a1/world'" },
    ]),
    [
      { key: 'server.instance.createDirFailed', params: { dir: 'a1', reason: "EACCES: permission denied, mkdir 'a1'" } },
      { error: "EBUSY: resource busy or locked, open 'session.lock'" },
      { state: 'failed', attempt: 1, max: 3, at: '2026-01-01T00:00:00.000Z', reason: 'spawn java ENOENT' },
      { status: 'running', progress: 5, message: "Copying 'world'" },
    ],
  );
});

test('a body is left as it is apart from its messages, and is never changed in place', () => {
  // Data fields keep their paths, and so does the content of a file.
  const data = {
    path: '/srv/jane/notes.txt',
    content: "error=/srv/jane/x\nmessage='D:\\jane\\y'",
    installPath: String.raw`D:\jane\mystry\data\instances\a1`,
    entries: [{ name: 'world', size: 1 }],
  };
  assert.equal(redactPaths(data), data);
  const message = { error: 'The instance does not exist.', code: 'server.instance.notFound' };
  assert.equal(redactPaths(message), message);

  // Params hold whatever a service put there; what is neither text nor a message passes, rather than failing the response.
  const odd = { error: 'Instance not found.', code: 'server.instance.notFound', params: { a: null, b: true, c: undefined, d: { x: 1 } } };
  assert.equal(redactPaths(odd), odd);
  const oddMessage = { key: 'server.instance.notFound', params: null };
  assert.equal(redactPaths(oddMessage), oddMessage);

  const shared = { id: 'a1', autoRestartState: { state: 'failed', attempt: 1, max: 3, at: 'x', reason: '/srv/jane/data/java failed' } };
  const before = structuredClone(shared);
  const redacted = redactPaths(shared) as typeof shared;
  assert.equal(redacted.autoRestartState.reason, 'java failed');
  assert.deepEqual(shared, before);
});

test('a long or awkward text is read in time, since every member response passes through here', () => {
  // A pattern that can split one name in many ways takes seconds on texts like these and holds up the whole panel.
  const texts = [
    'spawn /srv/mc/a1/fabric-server-mc.1.21.4-loader.0.16.10-launcher.1.0.1.jar ENOENT',
    '/srv/jane/x.jar is missing because the disk is full',
    String.raw`D:\jane\x.jar is missing because the disk is full`,
    `/x ${'lorem ipsum dolor sit amet, '.repeat(1100)}`,
    `/${'a'.repeat(30_000)}`,
    `/x/${'a '.repeat(15_000)}`,
    `C:\\${'a '.repeat(15_000)}`,
    '/a/b '.repeat(6_000),
  ];
  for (const text of texts) {
    const started = performance.now();
    redactPathsInText(text);
    assert.ok(performance.now() - started < 500, `${text.slice(0, 40)}… took ${performance.now() - started} ms`);
  }
});
