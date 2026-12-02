import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  changedImages,
  checkCommits,
  checkTree,
  parseAllowList,
  parseCidr,
  parseDenyList,
  prePushRevs,
  scanLine,
} from './check-private-info.mjs';

// GIT_DIR and the like, set by a caller or by git for a hook, would send every git these tests start (the script's own
// included) to the caller's repository instead of the temporary ones, and the fixtures would commit there.
for (const name of Object.keys(process.env)) {
  if (name.toUpperCase().startsWith('GIT_')) delete process.env[name];
}
// The caller's global and system config could run hooks on the fixtures' commits (core.hooksPath, or hooks copied in by
// init.templateDir), failing the tests or writing outside them. A global ignore or attributes file is read even without a
// global config, from the user's config directory, and could keep fixture files out of a commit or change how git diffs
// them. Git for Windows maps "/dev/null" but rejects os.devNull.
Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'core.excludesFile',
  GIT_CONFIG_VALUE_0: '/dev/null',
  GIT_CONFIG_KEY_1: 'core.attributesFile',
  GIT_CONFIG_VALUE_1: '/dev/null',
});

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const rules = {
  allowedRanges: parseAllowList(fs.readFileSync(path.join(scriptDirectory, 'private-info-allow.json'), 'utf8')),
  denied: [],
};
const kinds = (line, ruleSet = rules) => scanLine(line, ruleSet).map((finding) => finding.kind);

// Values the check must flag are assembled at runtime, so the repository scan does not flag this file itself.
const privateAddress = [10, 20, 30, 40].join('.');
const windowsHome = ['C:', 'Users', 'alice', 'project'].join('\\');
const posixHome = ['', 'home', 'alice', 'project'].join('/');
const personalEmail = ['alice', 'mail.example-isp.net'].join('@');
const noreply = '1+tester@users.noreply.github.com';

test('home-directory paths are flagged; placeholders and code paths pass', () => {
  for (const line of [
    `cd ${windowsHome}`,
    `"dataDir": "${windowsHome.replaceAll('\\', '\\\\')}"`,
    `cd ${windowsHome.replaceAll('\\', '/')}`,
    `cd ${posixHome}`,
    `open ${['', 'Users', 'alice', 'Desktop'].join('/')}`,
    `ls ${['', 'mnt', 'c', 'Users', 'alice'].join('/')}`,
    `cd ${['', 'c', 'Users', 'alice'].join('/')}`,
    `explorer ${['', '', 'wsl$', 'Ubuntu', 'home', 'alice'].join('\\')}`,
    `"${['', '', 'wsl.localhost', 'Ubuntu', 'home', 'alice'].join('\\\\')}"`,
    `scp world.zip backup:${posixHome}`,
    `[notes](file://${posixHome}/notes.md)`,
    `file:///${windowsHome}`,
    `file:///${windowsHome.replaceAll('\\', '/')}`,
    `file://${windowsHome}`,
    `file://localhost${posixHome}`,
    `file://localhost/${windowsHome.replaceAll('\\', '/')}`,
    `ls ${['', 'mnt', 'c', 'users', 'alice'].join('/')}`,
    `ls ${['', 'mnt', 'C', 'Users', 'alice'].join('/')}`,
    `cd ${['', '', 'wsl.localhost', 'Ubuntu', 'home', 'alice'].join('/')}`,
  ]) {
    assert.deepEqual(kinds(line), ['path'], line);
  }
  for (const line of [
    'C:\\Users\\<user>\\AppData\\Local',
    'cd $HOME/mystry',
    '%USERPROFILE%\\mystry',
    'C:\\Users\\Public\\Documents',
    'cd /home/<user>/mystry',
    'const dir = `/home/${user}`;',
    'apps/web/src/components/home/alice.tsx',
    'https://example.com/home/alice',
  ]) {
    assert.deepEqual(kinds(line), [], line);
  }
});

test('private addresses outside the allowed ranges are flagged; allowed, public and non-address numbers pass', () => {
  for (const line of [
    `host ${privateAddress}:25565`,
    `${[172, 31, 0, 9].join('.')}/20`,
    [100, 100, 100, 100].join('.'),
    `screen_${privateAddress}.png`,
    `${privateAddress}_backup`,
  ]) {
    assert.deepEqual(kinds(line), ['address'], line);
  }
  for (const line of [
    'http://192.168.1.20:3000/',
    'virtualIp: 10.126.12.1',
    '203.0.113.10 and 8.8.8.8',
    '100.128.0.1',
    `v${privateAddress}`,
    `oid ${privateAddress}.5`,
    '10.20.30.400',
  ]) {
    assert.deepEqual(kinds(line), [], line);
  }
});

test('personal emails are flagged; noreply, example domains and package versions pass', () => {
  assert.deepEqual(kinds(`contact ${personalEmail}`), ['email']);
  for (const line of [
    noreply,
    'noreply@github.com',
    'git clone git@github.com:owner/repo.git',
    'Signed-off-by: dependabot[bot] <support@github.com>',
    'admin@example.com',
    'ops@mail.example.org',
    'npm i react@18.3.1 @mystry/shared',
  ]) {
    assert.deepEqual(kinds(line), [], line);
  }
  const deprecated = `"deprecated": "Old versions are not supported. Contact ${personalEmail}"`;
  assert.deepEqual(scanLine(deprecated, rules, 'package-lock.json'), []);
  assert.deepEqual(scanLine(`"resolved": "http://${privateAddress}:4873/x.tgz"`, rules, 'package-lock.json').map((f) => f.kind), ['address']);
});

test('local list entries match anywhere in a line, ignoring case', () => {
  const denied = parseDenyList('# machine names\n\n  Mocha-PC  \r\n');
  assert.deepEqual(denied, ['mocha-pc']);
  assert.deepEqual(scanLine('built on MOCHA-pc yesterday', { ...rules, denied }), [{ kind: 'listed', match: 'mocha-pc' }]);
  // Spread into push(), this many matches on one line would overflow the call stack.
  assert.equal(scanLine('a', { ...rules, denied: Array(200_000).fill('a') }).length, 200_000);
});

test('each allowed range must say what it is for and be a network address', () => {
  assert.throws(() => parseAllowList('{ "ranges": [{ "cidr": "192.168.1.0/24" }] }'), /use/);
  assert.throws(() => parseAllowList('{ "ranges": [{ "cidr": "192.168.1.0/24", "use": " " }] }'), /use/);
  assert.throws(() => parseAllowList('{}'), /ranges/);
  assert.throws(() => parseCidr('192.168.1.5/24'), /network address/);
  assert.throws(() => parseCidr('192.168.1.0/33'), /Not an IPv4 range/);
});

test('pre-push input: deleting a remote branch is skipped, everything else is checked against the target remote', () => {
  const [a, b, zero] = ['a', 'b', '0'].map((digit) => digit.repeat(40));
  assert.deepEqual(
    prePushRevs(`refs/heads/x ${a} refs/heads/x ${zero}\n(delete) ${zero} refs/heads/y ${b}\n`, 'origin'),
    [a, '--not', '--remotes=origin'],
  );
  assert.deepEqual(prePushRevs('', 'origin'), []);
});

function createRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-private-info-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (args, email = noreply, input = undefined) => {
    const identity = { GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: email };
    const result = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
      cwd: root,
      input,
      encoding: 'utf8',
      env: { ...process.env, ...identity },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(['init', '-q']);
  const commit = (message, files, email) => {
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], email);
    return git(['rev-parse', '--short=7', 'HEAD']);
  };
  return { root, git, commit };
}

test('commits: added lines, messages and identities are checked; removed lines are not', (t) => {
  const { root, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': `old ${privateAddress}\n` });
  const added = commit('docs: add notes', {
    'a.txt': 'cleaned\n',
    'b.md': `one\nsee ${posixHome}\n++ ${privateAddress}\n`,
    'my notes.md': `${posixHome}\n`,
  });
  const message = commit(`fix: copied from ${windowsHome}`, { 'c.txt': 'x\n' }, personalEmail);
  commit('docs: add screenshot', { 'shot.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]) });

  const range = [`${base}..HEAD`];
  const found = checkCommits(range, rules, root).map((finding) => `${finding.location} ${finding.kind}`);
  assert.deepEqual(found.sort(), [
    `b.md:2 (commit ${added}) path`,
    `b.md:3 (commit ${added}) address`,
    `commit ${message} author identity`,
    `commit ${message} committer identity`,
    `commit ${message} message:1 path`,
    `my notes.md:1 (commit ${added}) path`,
  ]);
  assert.deepEqual(changedImages(range, root), ['shot.png']);

  const listed = checkCommits(range, { ...rules, denied: ['tester'] }, root).filter((finding) => finding.kind === 'listed');
  assert.equal(listed.length, 6, 'author and committer of each of the three commits');
});

test('commits: a file without plain text lines in the diff is read as the tree check reads it, even if later removed', (t) => {
  const { root, commit } = createRepo(t);
  // -diff makes git show text as binary; diff makes it show UTF-16 or binary content as lines full of zero bytes.
  const base = commit('docs: start', { '.gitattributes': 'marked.txt -diff\nforced.* diff\n' });
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`fine\r\n${windowsHome}\r\n`, 'utf16le')]);
  const binary = Buffer.concat([Buffer.from([0, 1]), Buffer.from(`\n${posixHome}\n`)]);
  const files = { 'marked.txt': `fine\n${posixHome}\n`, 'utf16.txt': utf16, 'forced.txt': utf16, 'data.bin': binary, 'forced.bin': binary };
  const added = commit('docs: add files', files);
  for (const name of Object.keys(files)) fs.rmSync(path.join(root, name));
  commit('docs: remove files', {});
  assert.deepEqual(
    checkCommits([`${base}..HEAD`], rules, root).map((finding) => `${finding.location} ${finding.kind}`).sort(),
    [`forced.txt:2 (commit ${added}) path`, `marked.txt:2 (commit ${added}) path`, `utf16.txt:2 (commit ${added}) path`],
  );
});

test('commits: a line added while resolving a merge is checked', (t) => {
  const { root, git, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': 'a\n' });
  git(['switch', '-q', '-c', 'side']);
  commit('docs: side', { 'b.txt': 'b\n' });
  git(['switch', '-q', '-']);
  commit('docs: main', { 'c.txt': 'c\n' });
  git(['merge', '-q', '--no-ff', '--no-commit', 'side']);
  fs.writeFileSync(path.join(root, 'merged.txt'), `${posixHome}\n`);
  fs.writeFileSync(path.join(root, 'merged.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]));
  git(['add', 'merged.txt', 'merged.png']);
  git(['commit', '-q', '-m', 'Merge branch side']);
  const merge = git(['rev-parse', '--short=7', 'HEAD']);

  assert.deepEqual(
    checkCommits([`${base}..HEAD`], rules, root).map((finding) => `${finding.location} ${finding.kind}`),
    [`merged.txt:1 (commit ${merge}) path`],
  );
  assert.deepEqual(changedImages([`${base}..HEAD`], root), ['merged.png']);
});

test('commits: a merge in the range does not spill into the commits read around it', (t) => {
  const { root, git, commit } = createRepo(t);
  commit('docs: start', { 'a.txt': 'a\n' });
  git(['switch', '-q', '-c', 'side']);
  const side = commit(`docs: copied from ${windowsHome}`, { 'b.txt': 'b\n' });
  git(['switch', '-q', '-']);
  const mainline = commit('docs: main', { 'c.txt': 'c\n' });
  git(['merge', '-q', '--no-ff', '-m', 'Merge branch side', 'side']);
  const merge = git(['rev-parse', '--short=7', 'HEAD']);
  const describe = (revs) => checkCommits(revs, rules, root).map((finding) => `${finding.location} ${finding.kind}`);

  // Only the merge, so it is the last commit git log prints.
  assert.deepEqual(describe([merge, `^${mainline}`, `^${side}`]), []);
  // The merge first, then the side commit it brought in, as on a push of a merged pull request.
  assert.deepEqual(describe([`${mainline}..${merge}`]), [`commit ${side} message:1 path`]);
});

// Staged straight into the index: Windows allows neither a tab in a file name nor, without extra rights, a symlink.
// protectNTFS is on by default in Git for Windows and would refuse such a name even in the index.
function stage(git, root, mode, name, content) {
  fs.writeFileSync(path.join(root, 'staged.tmp'), content);
  const blob = git(['hash-object', '-w', 'staged.tmp']);
  fs.rmSync(path.join(root, 'staged.tmp'));
  git(['-c', 'core.protectNTFS=false', 'update-index', '--add', '--cacheinfo', `${mode},${blob},${name}`]);
}

test('names: a renamed image is listed, a deleted one is not, and a name with a tab is reported whole', (t) => {
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]);
  const { root, git, commit } = createRepo(t);
  const base = commit('docs: start', { 'shot.bin': image, 'old.png': Buffer.from([0x89, 0, 2]) });
  git(['mv', 'shot.bin', 'shot.png']);
  git(['rm', '-q', 'old.png']);
  stage(git, root, '100644', 'tab\tname.md', `${posixHome}\n`);
  git(['commit', '-q', '-m', 'docs: rename']);
  const renamed = git(['rev-parse', '--short=7', 'HEAD']);

  assert.deepEqual(changedImages([`${base}..HEAD`], root), ['shot.png']);
  assert.deepEqual(checkTree(rules, root).map((finding) => finding.location), ['tab\tname.md:1']);
  // git quotes a name with a tab in its diff header; the location gives the name itself, as the tree check does.
  assert.deepEqual(
    checkCommits([`${base}..HEAD`], rules, root).map((finding) => finding.location),
    [`tab\tname.md:1 (commit ${renamed})`],
  );
});

test('names: CI hides a flagged name that git quotes in its diff header', (t) => {
  const { root, git, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': 'a\n' });
  // Quoted, the tab turns into the letters \t, and the address after it no longer stands on its own.
  stage(git, root, '100644', `tab\t${privateAddress}.md`, `${posixHome}\n`);
  git(['commit', '-q', '-m', 'docs: add notes']);
  const ci = runCli(root, ['--commits', `${base}..HEAD`], { env: { GITHUB_ACTIONS: 'true' } });
  assert.equal(ci.status, 1);
  assert.match(ci.stderr, / {2}local path/);
  assert.ok(!ci.stderr.includes(privateAddress), 'a public CI log must not repeat the name');
});

test('commits: a record separator in a commit message does not split the commit', (t) => {
  const { root, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': 'a\n' });
  const odd = commit(`docs: notes\x1e${windowsHome}`, { 'b.txt': 'b\n' });
  assert.deepEqual(
    checkCommits([`${base}..HEAD`], rules, root).map((finding) => `${finding.location} ${finding.kind}`),
    [`commit ${odd} message:1 path`],
  );
});

test('names: a control character in a file name does not split it', (t) => {
  const { root, git, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': 'a\n' });
  const name = `odd\x1e${privateAddress}.png`;
  stage(git, root, '100644', name, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]));
  git(['commit', '-q', '-m', 'docs: add image']);
  const added = git(['rev-parse', '--short=7', 'HEAD']);

  assert.deepEqual(changedImages([`${base}..HEAD`], root), [name]);
  assert.deepEqual(
    checkCommits([`${base}..HEAD`], rules, root).map(({ location, match }) => `${location} ${match}`),
    [`changed file name (commit ${added}) ${name}`],
  );
});

test('names: control characters in a name are escaped in the output, so Actions reads no command from it', (t) => {
  const { root, git, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': 'a\n' });
  stage(git, root, '100644', 'shot\n::error::injected.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]));
  git(['commit', '-q', '-m', 'docs: add image']);
  const ci = runCli(root, ['--commits', `${base}..HEAD`], { env: { GITHUB_ACTIONS: 'true' } });
  assert.equal(ci.status, 0, ci.stderr);
  assert.match(ci.stdout, /::notice title=New or changed images::.*shot\\x0a::error::injected\.png/);
  assert.doesNotMatch(`${ci.stdout}${ci.stderr}`, /^::error::/m);

  stage(git, root, '100644', 'notes\n::error::injected.md', `${posixHome}\n`);
  const flagged = runCli(root, ['--tree']);
  assert.equal(flagged.status, 1);
  assert.match(flagged.stderr, /notes\\x0a::error::injected\.md:1 {2}local path/);
  assert.doesNotMatch(flagged.stderr, /^::error::/m);
});

// In CI, a line that can carry a file name must sit between ::stop-commands::<token> and ::<token>::.
function printedWithCommandsOff(output, text) {
  const lines = output.split(/\r?\n/);
  const stop = lines.findIndex((line) => line.startsWith('::stop-commands::'));
  const token = stop < 0 ? '' : lines[stop].slice('::stop-commands::'.length);
  const resume = lines.indexOf(`::${token}::`);
  const at = lines.findIndex((line) => line.includes(text));
  return token.length >= 32 && stop < at && at < resume;
}

test('command line: in CI file names are printed while workflow commands are off', (t) => {
  const { root, git, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': 'a\n' });
  // Actions reads "::name::" at the start of a line, after spaces, and the older "##[name]" anywhere in one. Git for Windows
  // keeps a name with ":" out of the index, so the commit is built with mktree, as one pushed from elsewhere could be.
  const blob = git(['hash-object', '-w', '--stdin'], noreply, `${posixHome}\n`);
  const names = ['::error::new.md', 'old ##[error]style.md'];
  const tree = git(['mktree', '-z'], noreply, names.map((name) => `100644 blob ${blob}\t${name}\0`).join(''));
  git(['update-ref', 'HEAD', git(['commit-tree', '-p', 'HEAD', '-m', 'docs: add notes', tree])]);
  const ci = runCli(root, ['--commits', `${base}..HEAD`], { env: { GITHUB_ACTIONS: 'true' } });
  assert.equal(ci.status, 1);
  assert.ok(printedWithCommandsOff(ci.stderr, '::error::new.md'), ci.stderr);
  assert.ok(printedWithCommandsOff(ci.stderr, '##[error]style.md'), ci.stderr);
});

function runCli(root, args, { input = '', env = {}, directory = scriptDirectory } = {}) {
  return spawnSync(process.execPath, [path.join(directory, 'check-private-info.mjs'), ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_EVENT_PATH: '', GITHUB_ACTIONS: '', ...env },
  });
}

test('command line: a broken allow list stops the check, and CI does not repeat what the file says', (t) => {
  const { root, commit } = createRepo(t);
  commit('docs: start', { 'notes.md': 'fine\n' });
  // The allow list is read from next to the script, so the script runs from a copy.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mystry-private-info-script-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const name of ['check-private-info.mjs', 'is-main-module.mjs']) {
    fs.copyFileSync(path.join(scriptDirectory, name), path.join(directory, name));
  }
  fs.writeFileSync(path.join(directory, 'private-info-allow.json'), JSON.stringify({ ranges: [{ cidr: privateAddress, use: 'no prefix' }] }));

  const local = runCli(root, ['--tree'], { directory });
  assert.notEqual(local.status, 0);
  assert.ok(local.stderr.includes(privateAddress), 'a local run says which entry is wrong');
  const ci = runCli(root, ['--tree'], { directory, env: { GITHUB_ACTIONS: 'true' } });
  assert.notEqual(ci.status, 0);
  assert.match(ci.stderr, /private-info-allow\.json/);
  assert.ok(!ci.stderr.includes(privateAddress), 'a public CI log must not repeat the value');
});

test('names: a file name is checked in the tree and in the commit that adds it, and then no image list is printed', (t) => {
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]);
  const { root, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': 'a\n' });
  commit('docs: add screenshot', { 'shot.png': image });
  const clean = runCli(root, ['--commits', `${base}..HEAD`], { env: { GITHUB_ACTIONS: 'true' } });
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /::notice title=New or changed images::.*shot\.png/);

  const named = `notes-${privateAddress}.png`;
  const added = commit('docs: add notes', { [named]: image });
  const describe = (findings) => findings.map(({ location, kind, match }) => `${location} ${kind} ${match}`);
  assert.deepEqual(describe(checkTree(rules, root)), [`tracked file name address ${named}`]);
  assert.deepEqual(describe(checkCommits([`${base}..HEAD`], rules, root)), [`changed file name (commit ${added}) address ${named}`]);

  const flagged = runCli(root, ['--tree', '--commits', `${base}..HEAD`], { env: { GITHUB_ACTIONS: 'true' } });
  assert.equal(flagged.status, 1);
  assert.match(flagged.stderr, /tracked file name {2}private address/);
  // The image list prints names as they are, so it waits until none of them is flagged.
  assert.ok(!`${flagged.stdout}${flagged.stderr}`.includes(privateAddress), 'a public CI log must not repeat the name');
});

test('names: CI does not print a flagged file name in the location of findings inside that file', (t) => {
  const { root, commit } = createRepo(t);
  const base = commit('docs: start', { 'a.txt': 'a\n' });
  commit('docs: add notes', { [`notes-${privateAddress}.md`]: `${posixHome}\n` });
  for (const args of [['--tree'], ['--commits', `${base}..HEAD`]]) {
    const ci = runCli(root, args, { env: { GITHUB_ACTIONS: 'true' } });
    assert.equal(ci.status, 1);
    assert.match(ci.stderr, / {2}local path/);
    assert.ok(!ci.stderr.includes(privateAddress), args.join(' '));
  }
});

test('tree: text files are checked line by line, binary files are skipped, a link is checked by its target', (t) => {
  const { root, git, commit } = createRepo(t);
  commit('docs: start', {
    'notes.md': `fine\n${posixHome}\n`,
    'blob.bin': Buffer.concat([Buffer.from([0]), Buffer.from(privateAddress)]),
    // Windows PowerShell 5.1 writes text this way by default (Out-File, >).
    'utf16.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`fine\r\n${posixHome}\r\n`, 'utf16le')]),
    'utf16be.txt': Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(`fine\r\n${posixHome}\r\n`, 'utf16le').swap16()]),
  });
  stage(git, root, '120000', 'link', windowsHome);
  assert.deepEqual(
    checkTree(rules, root).map((finding) => `${finding.location} ${finding.kind}`),
    ['link:1 path', 'notes.md:2 path', 'utf16.txt:2 path', 'utf16be.txt:2 path'],
  );
});

test('command line: a file with a very large number of findings is still reported', (t) => {
  const { root, commit } = createRepo(t);
  // Spread into push(), this many findings would overflow the call stack before anything is printed.
  commit('docs: add a dump', { 'dump.txt': `${privateAddress}\n`.repeat(200_000) });
  const result = runCli(root, ['--tree']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Found 200000 item\(s\)/);
  assert.match(result.stderr, /\.\.\. and 199950 more/);
});

test('tree: an index entry whose object is missing stops the check instead of hiding the files after it', (t) => {
  const { root, git, commit } = createRepo(t);
  commit('docs: start', { 'a.txt': 'a\n', 'z.md': `${posixHome}\n` });
  git(['update-index', '--add', '--cacheinfo', `100644,${'1'.repeat(40)},ghost.txt`]);
  assert.throws(() => checkTree(rules, root), /ghost\.txt/);

  // The error names the file, and a public CI log must not show a name that is itself flagged.
  git(['update-index', '--add', '--cacheinfo', `100644,${'2'.repeat(40)},ghost-${privateAddress}.txt`]);
  git(['update-index', '--force-remove', 'ghost.txt']);
  const ci = runCli(root, ['--tree'], { env: { GITHUB_ACTIONS: 'true' } });
  assert.notEqual(ci.status, 0);
  assert.match(ci.stderr, /Cannot read/);
  assert.ok(!ci.stderr.includes(privateAddress), 'a public CI log must not repeat the name');
  assert.ok(printedWithCommandsOff(ci.stderr, 'Cannot read'), ci.stderr);
});

test('command line: exit code 1 with findings, local list and pull request text are checked', (t) => {
  const { root, git, commit } = createRepo(t);
  const head = commit('docs: start', { 'notes.md': 'fine\n' });
  const run = (args, options) => runCli(root, args, options);

  const clean = run(['--tree']);
  assert.equal(clean.status, 0, clean.stderr);
  assert.notEqual(run([]).status, 0, 'no mode checks nothing, so it must not pass');

  // GitHub Actions hands the workflow its event as a JSON file.
  const eventFile = path.join(root, 'event.json');
  fs.writeFileSync(eventFile, JSON.stringify({ pull_request: { title: 'docs: fine', body: `Reach it at ${privateAddress}` } }));
  const described = run(['--tree'], { env: { GITHUB_EVENT_PATH: eventFile } });
  assert.equal(described.status, 1);
  assert.match(described.stderr, /pull request description:1 {2}private address/);
  assert.match(described.stderr, /How to fix/);
  assert.ok(described.stderr.includes(privateAddress), 'a local run shows the value');

  const ci = run(['--tree'], { env: { GITHUB_EVENT_PATH: eventFile, GITHUB_ACTIONS: 'true' } });
  assert.equal(ci.status, 1);
  assert.match(ci.stderr, /pull request description:1 {2}private address/);
  assert.ok(!ci.stderr.includes(privateAddress), 'a public CI log must not repeat the value');

  fs.writeFileSync(eventFile, JSON.stringify({ before: '0'.repeat(40) }));
  assert.equal(run(['--tree'], { env: { GITHUB_EVENT_PATH: eventFile } }).status, 0, 'a push event has no pull request text');

  const listFile = path.join(root, 'private-values.txt');
  fs.writeFileSync(listFile, 'tester\n');
  const push = { input: `refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n` };
  // Already on another remote (a private one, say) but new to origin: it still has to be checked.
  git(['update-ref', 'refs/remotes/private/main', 'HEAD']);
  const pushed = run(['--pre-push', 'origin', '--deny-file', listFile], push);
  assert.equal(pushed.status, 1);
  assert.match(pushed.stderr, /value on the local list {2}tester/);
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const alreadyThere = run(['--pre-push', 'origin', '--deny-file', listFile], push);
  assert.equal(alreadyThere.status, 0, alreadyThere.stderr);

  assert.notEqual(run(['--pre-push', 'origin', '--deny-file', path.join(root, 'missing.txt')]).status, 0);
});
