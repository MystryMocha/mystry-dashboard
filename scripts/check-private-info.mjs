import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMainModule } from './is-main-module.mjs';

/**
 * Keeps details of the maintainer's machines out of the public repository: home-directory paths, private and overlay-network
 * addresses, and personal emails. Only generic patterns live here. Exact values (user names, host names, real addresses) stay
 * in a local list passed with --deny-file, because writing them into a public check would publish them.
 * A branch is public as soon as it is pushed, so a local pre-push hook is the real guard; CI can only keep it out of main.
 */

// Shared by the address scan and the allow-list parser, so both read an address the same way.
const DOTTED_QUAD = String.raw`(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})`;
const CIDR_PATTERN = new RegExp(String.raw`^${DOTTED_QUAD}/(\d{1,2})$`);
const CHECKED_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].map(parseCidr);

// A path counts only from its start (or right after file:// or file://localhost/), so code paths such as components/home/...
// do not match. Kept as one pattern so that C:/Users/<name> is reported once, not a second time as /Users/<name>. Doubled
// backslashes are the escaped form in JSON and code; /c/Users is how Git Bash writes the Windows profile, /mnt/c/Users how WSL
// does, //wsl$/ how Node does.
const HOME_PATH =
  /(?:(?<=file:\/\/(?:localhost)?\/?)|(?<![\w.$%~\\/-]))(?:[A-Za-z]:(?:\\{1,2}|\/)(?:Users|users|USERS)|\/(?:(?:mnt\/)?[A-Za-z]\/(?:Users|users|USERS)|home|Users)|(?:\\{2,4}|\/\/)wsl(?:\$|\.localhost)(?:\\{1,2}|\/)[^\\/\s]+(?:\\{1,2}|\/)home)(?:\\{1,2}|\/)([^\\/\s"'`<>|:*?]+)/g;
const SYSTEM_PROFILES = new Set(['public', 'default']);

// Octets above 255 and dotted numbers inside longer runs (version numbers, certificate OIDs) are not addresses. An underscore
// does not count as part of the run: file names such as screen_<address>.png join words with it.
const IPV4_PATTERN = new RegExp(String.raw`(?<![A-Za-z0-9.])${DOTTED_QUAD}(?![A-Za-z0-9]|\.\d)`, 'g');
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/g;
// npm copies registry metadata such as deprecation notices into the lockfile, and those can carry a maintainer's email.
const THIRD_PARTY_EMAILS = new Set(['package-lock.json']);
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

const LABELS = {
  path: 'local path',
  address: 'private address',
  email: 'email',
  identity: 'commit email',
  listed: 'value on the local list',
};
const HINTS = {
  path: 'write $HOME/... or C:\\Users\\<user>\\... instead.',
  address:
    'use a range listed in scripts/private-info-allow.json, or 192.0.2.x in documentation. If a new private range is really needed, add it there and say what it is for.',
  email: 'use <name>@users.noreply.github.com or an example.com address.',
  identity: 'set git user.email to your GitHub noreply address, then rewrite these commits.',
  listed: 'replace it with a placeholder. The value is on the list passed with --deny-file.',
};
const MAX_PRINTED = 50;

/** The address as a number, from the four octets DOTTED_QUAD captured; null when one is above 255. */
function toAddress(octets) {
  const numbers = octets.map(Number);
  return numbers.some((octet) => octet > 255) ? null : numbers.reduce((value, octet) => value * 256 + octet, 0);
}

export function parseCidr(text) {
  const match = CIDR_PATTERN.exec(String(text));
  const base = match ? toAddress(match.slice(1, 5)) : null;
  const prefix = match ? Number(match[5]) : NaN;
  if (base === null || prefix > 32) throw new Error(`Not an IPv4 range: ${text}`);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  if (((base & mask) >>> 0) !== base) throw new Error(`${text} is not a network address`);
  return { base, mask };
}

function inRange(address, range) {
  return ((address & range.mask) >>> 0) === range.base;
}

/** Every allowed range has to say what it is for, so a new one in a pull request can be judged from the diff. */
export function parseAllowList(jsonText) {
  const { ranges } = JSON.parse(jsonText);
  if (!Array.isArray(ranges)) throw new Error('private-info-allow.json needs a "ranges" array');
  return ranges.map((entry) => {
    if (typeof entry?.use !== 'string' || !entry.use.trim()) throw new Error(`${entry?.cidr}: say in "use" what the range is for`);
    return parseCidr(entry.cidr);
  });
}

export function parseDenyList(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line && !line.startsWith('#'));
}

function isPlaceholderUser(name) {
  return /^(?:[<$%{]|\.+$)/.test(name) || SYSTEM_PROFILES.has(name.toLowerCase());
}

function isNoreply(email) {
  const lower = email.toLowerCase();
  return lower === 'noreply@github.com' || lower.endsWith('@users.noreply.github.com');
}

// GitHub's own addresses (git@github.com in remote URLs, support@github.com in bot sign-offs) are not anyone's personal email.
function isAllowedEmail(email) {
  return isNoreply(email) || /@(?:(?:[\w-]+\.)*example\.(?:com|org|net)|github\.com)$/i.test(email);
}

function findDenied(text, denied) {
  const lower = text.toLowerCase();
  return denied.filter((value) => lower.includes(value)).map((value) => ({ kind: 'listed', match: value }));
}

export function scanLine(line, { allowedRanges, denied }, file = '') {
  const found = [];
  for (const match of line.matchAll(HOME_PATH)) {
    if (!isPlaceholderUser(match[1])) found.push({ kind: 'path', match: match[0] });
  }
  for (const match of line.matchAll(IPV4_PATTERN)) {
    const address = toAddress(match.slice(1, 5));
    if (address === null) continue;
    if (CHECKED_RANGES.some((range) => inRange(address, range)) && !allowedRanges.some((range) => inRange(address, range))) {
      found.push({ kind: 'address', match: match[0] });
    }
  }
  for (const match of THIRD_PARTY_EMAILS.has(file) ? [] : line.matchAll(EMAIL_PATTERN)) {
    if (!isAllowedEmail(match[0])) found.push({ kind: 'email', match: match[0] });
  }
  append(found, findDenied(line, denied));
  return found;
}

/**
 * A flagged file name is reported as the match, not in the location: a CI log hides matches but prints locations. Findings
 * inside such a file carry its name in their location, which report() hides in CI.
 */
function scanName(file, rules, location) {
  return scanLine(file, rules).map(({ kind }) => ({ location, kind, match: file }));
}

// push(...items) passes each item as an argument, which overflows the call stack for a very large list.
function append(target, items) {
  for (const item of items) target.push(item);
}

/** Returns findings whose location is "<label>:<line>"; for a file the label is its repository path. */
export function scanText(text, rules, label) {
  return text.split(/\r?\n/).flatMap((line, index) =>
    scanLine(line, rules, label).map((finding) => ({ location: `${label}:${index + 1}`, ...finding })),
  );
}

function git(args, cwd, { input, encoding = 'utf8' } = {}) {
  // A string input would be encoded with `encoding`, which fails for 'buffer'.
  const result = spawnSync('git', args, { cwd, input: input && Buffer.from(input), encoding, maxBuffer: 1024 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr).trim()}`);
  return result.stdout;
}

const UTF16_BOMS = [
  { bom: [0xff, 0xfe], encoding: 'utf-16le' },
  { bom: [0xfe, 0xff], encoding: 'utf-16be' },
];

/**
 * Reads files as git stores them rather than from the working tree: a symlink is checked by its target text instead of
 * being followed out of the repository, where it could print an unrelated file into a public CI log.
 */
export function checkTree(rules, cwd) {
  const entries = git(['ls-files', '--stage', '-z'], cwd)
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      // Only the first tab ends the metadata; a file name may contain tabs of its own.
      const tab = entry.indexOf('\t');
      const [mode, sha] = entry.slice(0, tab).split(' ');
      return { mode, sha, file: entry.slice(tab + 1) };
    });
  const findings = entries.flatMap(({ file }) => scanName(file, rules, 'tracked file name'));
  // A submodule entry points at a commit in another repository.
  const blobs = entries.filter((entry) => entry.mode !== '160000');
  // Each object comes back as "<sha> <type> <size>\n<content>\n".
  const objects = git(['cat-file', '--batch'], cwd, { input: blobs.map((entry) => `${entry.sha}\n`).join(''), encoding: 'buffer' });
  let offset = 0;
  for (const { file } of blobs) {
    const headerEnd = objects.indexOf(0x0a, offset);
    const header = objects.toString('latin1', offset, headerEnd);
    // A missing object comes back as "<sha> missing" with no content, and reading on would silently skip every later file.
    if (!/^\S+ blob \d+$/.test(header)) throw new Error(`Cannot read ${shownLocation(file, rules)} from git: ${header}`);
    const size = Number(header.split(' ')[2]);
    const content = objects.subarray(headerEnd + 1, headerEnd + 1 + size);
    offset = headerEnd + 2 + size;
    const text = decodeBlob(content);
    if (text !== null) append(findings, scanText(text, rules, file));
  }
  return findings;
}

/** The text of a file as git stores it, or null for a binary file. */
function decodeBlob(content) {
  // Text that Windows tools save as UTF-16 starts with this byte-order mark and is full of zero bytes.
  const utf16 = UTF16_BOMS.find(({ bom }) => content[0] === bom[0] && content[1] === bom[1]);
  if (utf16) return new TextDecoder(utf16.encoding).decode(content.subarray(2));
  // Same test git uses to call a file binary.
  if (content.subarray(0, 8000).includes(0)) return null;
  return content.toString('utf8');
}

/**
 * User config such as log.showSignature, diff.noprefix or color.diff would change the output parsed from this. A merge shows
 * no diff by default, so a value or image added while resolving one would slip through; first-parent shows what it brought in.
 */
function gitLog(args, revs, cwd) {
  return git(['-c', 'core.quotePath=false', 'log', '--no-show-signature', '--no-color', '--diff-merges=first-parent', ...args, ...revs], cwd);
}

const C_ESCAPES = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };

/**
 * A diff header quotes a name with a tab, quote, backslash or control character in it, C style. The name itself is needed:
 * in the quoted form \t runs into the text after it, so an address there no longer reads as one when CI decides what to
 * hide. Octal escapes stand for single bytes, which core.quotePath=false limits to ASCII.
 */
function unquotePath(text) {
  if (!text.startsWith('"')) return text;
  return text
    .slice(1, -1)
    .replace(/\\(?:([0-7]{3})|(.))/g, (_, octal, char) => (octal ? String.fromCharCode(parseInt(octal, 8)) : (C_ESCAPES[char] ?? char)));
}

/**
 * Checks commit messages, author and committer identities, and the lines each commit adds. Removed lines are skipped,
 * so a commit that deletes an old value passes. `revs` is passed to git log as is, e.g. ['base..head'].
 */
export function checkCommits(revs, rules, cwd) {
  const findings = [];
  // --diff-merges prints a merge's diff even without -p, and it would run into the next record. With -z every commit ends
  // with NUL, the one byte a message cannot hold, so each commit is six fields and the output ends with an empty one.
  const fields = gitLog(['--no-patch', '-z', '--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B'], revs, cwd).split('\0');
  if (fields.length % 6 !== 1) throw new Error('Cannot read the output of git log -z');
  for (let index = 0; index + 6 < fields.length; index += 6) {
    const [sha, authorName, authorEmail, committerName, committerEmail, message] = fields.slice(index, index + 6);
    const commit = `commit ${sha.slice(0, 7)}`;
    for (const [role, name, email] of [['author', authorName, authorEmail], ['committer', committerName, committerEmail]]) {
      if (!isNoreply(email)) findings.push({ location: `${commit} ${role}`, kind: 'identity', match: email });
      for (const finding of findDenied(`${name} <${email}>`, rules.denied)) findings.push({ location: `${commit} ${role}`, ...finding });
    }
    append(findings, scanText(message, rules, `${commit} message`));
  }

  const diff = gitLog(
    ['--format=%x1e%H', '-p', '-U0', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'],
    revs,
    cwd,
  );
  const sections = [];
  let sha = '';
  let section = null;
  let inHunk = false;
  let lineNumber = 0;
  for (const line of diff.split(/\r?\n/)) {
    // Inside a hunk every line starts with +, -, space or backslash; an added line that itself starts with "+++" is still content.
    if (inHunk && /^[-+ \\]/.test(line)) {
      if (line.includes('\0')) section.unreadable = true;
      if (line[0] === '+' && section.file) {
        for (const finding of scanLine(line.slice(1), rules, section.file)) {
          section.findings.push({ location: `${section.file}:${lineNumber} (commit ${sha.slice(0, 7)})`, ...finding });
        }
      }
      if (line[0] === '+' || line[0] === ' ') lineNumber += 1;
      continue;
    }
    inHunk = false;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (line.startsWith('\x1e')) sha = line.slice(1);
    else if (line.startsWith('+++ ')) {
      // git ends the header with a tab when the name contains a space, so patch tools can tell where the name stops.
      const file = line === '+++ /dev/null' ? null : unquotePath(line.slice(4).replace(/\t$/, '')).slice(2);
      section = { sha, file, findings: [], unreadable: false };
      sections.push(section);
    } else if (hunk) {
      inHunk = true;
      lineNumber = Number(hunk[1]);
    }
  }

  // Some files have no lines here a pattern can read: git shows none for a file it takes as binary, by its content or by a
  // -diff or binary attribute, and a diff attribute makes it show UTF-16 text or binary data as lines full of zero bytes.
  // Those are read whole, as the tree check reads them, since a later commit in the same push may remove them.
  const wholeFiles = [];
  for (const { sha: fileCommit, file, findings: found, unreadable } of sections) {
    if (!unreadable) append(findings, found);
    else if (file) wholeFiles.push({ sha: fileCommit, file });
  }
  for (const changed of changedFiles(revs, cwd)) {
    append(findings, scanName(changed.file, rules, `changed file name (${changed.commit})`));
    if (changed.binary) wholeFiles.push(changed);
  }
  for (const { sha: fileCommit, file } of wholeFiles) {
    const text = decodeBlob(git(['cat-file', 'blob', `${fileCommit}:${file}`], cwd, { encoding: 'buffer' }));
    if (text === null) continue;
    for (const finding of scanText(text, rules, file)) {
      findings.push({ ...finding, location: `${finding.location} (commit ${fileCommit.slice(0, 7)})` });
    }
  }
  return findings;
}

/**
 * The files each commit adds or changes, renamed ones under their new names, and whether git takes each as binary. With -z
 * each commit reads "\0<sha>\0\n<added>\t<removed>\t<name>\0…", and a commit without such files is left out. A name may hold
 * any byte but NUL and is never empty, so only the empty field before a commit id can mark where a commit starts.
 */
function changedFiles(revs, cwd) {
  // Without rename detection a renamed file lists as added under its new name, one name per entry.
  const output = gitLog(['--format=%x00%H', '--numstat', '--no-renames', '-z', '--diff-filter=d'], revs, cwd);
  const commits = [...output.matchAll(/\0([0-9a-f]+)\0\n((?:[^\0]+\0)+)/gy)];
  // The pattern stops at the first part it cannot read; the names after it would go unchecked.
  if (commits.reduce((length, [record]) => length + record.length, 0) !== output.length) {
    throw new Error('Cannot read the output of git log --numstat -z');
  }
  return commits.flatMap(([, sha, entries]) =>
    entries
      .slice(0, -1)
      .split('\0')
      .map((entry) => {
        // git counts no lines for a binary file and prints "-" for both counts.
        const counts = /^(-|\d+)\t(-|\d+)\t/.exec(entry);
        if (!counts) throw new Error('Cannot read the output of git log --numstat -z');
        return { commit: `commit ${sha.slice(0, 7)}`, sha, file: entry.slice(counts[0].length), binary: counts[1] === '-' };
      }),
  );
}

export function changedImages(revs, cwd) {
  return [...new Set(changedFiles(revs, cwd).map(({ file }) => file).filter((file) => IMAGE_FILE.test(file)))].sort();
}

/**
 * Reads what git passes a pre-push hook on stdin ("<local ref> <local sha> <remote ref> <remote sha>" per line) and returns
 * the revisions the target remote does not have yet. Deleting a remote branch pushes nothing, so it is skipped. Only the
 * target remote counts: a commit already on another remote, such as a private one, is still new to this one.
 */
export function prePushRevs(input, remote) {
  const shas = input
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/)[1])
    .filter((sha) => sha && !/^0+$/.test(sha));
  return shas.length ? [...new Set(shas), '--not', `--remotes=${remote}`] : [];
}

/**
 * The pull request title and description, read from the event file GitHub Actions provides. Passing them through a step's
 * env would not do: Actions prints every env value at the top of the step's public log.
 */
function pullRequestText() {
  if (!process.env.GITHUB_EVENT_PATH) return [];
  const pullRequest = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
  if (!pullRequest) return [];
  return [
    ['pull request title', pullRequest.title ?? ''],
    ['pull request description', pullRequest.body ?? ''],
  ];
}

// A CI log is public and outlives the commit it reports on, so there the output must not repeat a flagged value.
function inCi() {
  return process.env.GITHUB_ACTIONS === 'true';
}

/** A file name may hold a newline; escaped, each finding stays on its own line. */
function printable(text) {
  return text.replace(/[\x00-\x1f\x7f]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

/** A location holds a file name, which may itself be one of the findings. */
function shownLocation(location, rules) {
  return inCi() && scanLine(location, rules).length > 0 ? '(location hidden: its file name is flagged)' : printable(location);
}

function readAllowList() {
  const text = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'private-info-allow.json'), 'utf8');
  try {
    return parseAllowList(text);
  } catch (error) {
    // The message quotes the faulty entry, or for broken JSON the text around the fault.
    if (inCi()) throw new Error('scripts/private-info-allow.json is not valid. Run this script locally to see why.');
    throw error;
  }
}

/**
 * Actions reads workflow commands from a step's output: "::name::" at the start of a line, after any spaces, and the older
 * "##[name]" anywhere in one. A file name can hold either, so in CI such lines are printed with commands switched off. The
 * token is random, so the printed text cannot switch them back on.
 */
function printUntrusted(lines) {
  const token = inCi() ? randomUUID() : '';
  if (token) console.error(`::stop-commands::${token}`);
  for (const line of lines) console.error(line);
  if (token) console.error(`::${token}::`);
}

function report(findings, rules) {
  if (findings.length === 0) {
    console.log('No local paths, private addresses or personal emails found.');
    return;
  }
  const showValues = !inCi();
  const lines = [`Found ${findings.length} item(s) that look like private information:`];
  for (const { location, kind, match } of findings.slice(0, MAX_PRINTED)) {
    lines.push(`  ${shownLocation(location, rules)}  ${LABELS[kind]}${showValues ? `  ${printable(match)}` : ''}`);
  }
  if (findings.length > MAX_PRINTED) lines.push(`  ... and ${findings.length - MAX_PRINTED} more`);
  lines.push('How to fix:');
  for (const kind of Object.keys(LABELS)) {
    if (findings.some((finding) => finding.kind === kind)) lines.push(`  ${LABELS[kind]}: ${HINTS[kind]}`);
  }
  printUntrusted(lines);
  process.exitCode = 1;
}

function main() {
  const { values } = parseArgs({
    options: {
      tree: { type: 'boolean' },
      commits: { type: 'string' },
      'pre-push': { type: 'string' },
      'deny-file': { type: 'string' },
    },
  });
  // Without a mode nothing would be checked, and exit code 0 would read as a pass.
  if (!values.tree && !values.commits && !values['pre-push']) {
    throw new Error('Usage: check-private-info.mjs [--tree] [--commits <range> | --pre-push <remote>] [--deny-file <path>]');
  }
  const root = git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
  const rules = {
    allowedRanges: readAllowList(),
    denied: values['deny-file'] ? parseDenyList(fs.readFileSync(values['deny-file'], 'utf8')) : [],
  };

  const findings = [];
  if (values.tree) append(findings, checkTree(rules, root));
  const revs = values['pre-push']
    ? prePushRevs(fs.readFileSync(0, 'utf8'), values['pre-push'])
    : values.commits
      ? [values.commits]
      : [];
  if (revs.length) append(findings, checkCommits(revs, rules, root));
  for (const [label, text] of pullRequestText()) append(findings, scanText(text, rules, label));
  report(findings, rules);
  // The list prints image names as they are, so it waits until no name has been flagged.
  const images = revs.length && findings.length === 0 ? changedImages(revs, root) : [];
  if (images.length) {
    const note = `Check these images for private details before merging: ${images.map(printable).join(', ')}`;
    console.log(inCi() ? `::notice title=New or changed images::${note}` : `Note: ${note}`);
  }
}

if (isMainModule(import.meta.url)) {
  try {
    main();
  } catch (error) {
    // An error can name a file too, such as one git could not read.
    printUntrusted([error instanceof Error ? error.stack : String(error)]);
    process.exitCode = 1;
  }
}
