/**
 * The panel's absolute paths show where its data directory is and the account name on the computer, so members read message
 * texts with only the last name of each path. Only messages change: file contents and the other data a body carries stay.
 */
import { isPanelMessage, isServerMessageKey, renderPanelMessage, type PanelMessage } from '@mystry/shared';

// A character of a file or folder name inside a message, other than the ASCII space, which the pattern handles: anything
// Windows allows in a name, and in a POSIX name also the colon, which a dated folder may hold. Messages are English, so
// other spaces (U+3000 in a Chinese account name) belong to names. An apostrophe or colon that closes a path ends up in the
// last name, where it was anyway. Double quotes and ">" stay out of names, so "'a' -> 'b'" reads as two paths. A Windows
// name stops before a drive letter, so a list such as "a.jar;C:\b.jar" reads as two paths.
const NOT_IN_NAME = String.raw`\\/"<>|*?\x00-\x20`;
const WINDOWS_NAME = String.raw`(?:(?![A-Za-z]:[\\/])[^${NOT_IN_NAME}:])`;
const POSIX_NAME = `[^${NOT_IN_NAME}]`;

// The separators, the folders and the last name of a path. A folder name may hold spaces, as Windows account names often
// do, but not start or end with one. A colon before a space ends the path, since tools write "path: reason" and a reason
// such as "Input/output error" holds a slash. The last name ends at the first space, since the text goes on after it.
// A path followed by words and a POSIX or UNC path can still read as one path, which drops those words and the name of
// the first path but shows no folder. Each space must be followed by a name, which keeps the match linear in the text.
function pathAfterRoot(name: string): string {
  return String.raw`[\\/]+(?:${name}+(?:(?<!:) +${name}+)*[\\/]+)*${name}*`;
}

// A Windows path starts at a drive letter or a share (\\server\); a POSIX path at a slash that follows no word character,
// dot, tilde, hyphen, slash or backslash and comes before a name, which leaves web URLs, relative paths and "and/or" alone.
// A POSIX "file:///" URL stays whole, which the panel does not write in messages.
const ABSOLUTE_PATH = new RegExp(
  String.raw`(?:(?<!\w)[A-Za-z]:|\\\\${WINDOWS_NAME}+)${pathAfterRoot(WINDOWS_NAME)}` +
    String.raw`|(?<![\w.~/\\-])(?=/${POSIX_NAME})${pathAfterRoot(POSIX_NAME)}`,
  'g',
);

function lastName(absolute: string): string {
  return absolute.split(/[\\/]+/).filter(Boolean).pop() ?? absolute;
}

/** Replaces each absolute path in a free text, such as an error from Node.js, with its last name. */
export function redactPathsInText(text: string): string {
  return text.replace(ABSOLUTE_PATH, lastName);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Params hold whatever a service put there, so anything other than text or a message passes unchanged.
function redactParam(value: unknown): unknown {
  // A param that starts with a path may go on with text, such as a reason or a process's output, so the whole value is read
  // as text.
  if (typeof value === 'string') return redactPathsInText(value);
  return isPanelMessage(value) ? redactMessage(value) : value;
}

function redactParams(params: Record<string, unknown>): Record<string, unknown> {
  const redacted = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, redactParam(value)]));
  return Object.keys(params).some((name) => redacted[name] !== params[name]) ? redacted : params;
}

function redactMessage(message: PanelMessage): PanelMessage {
  if (!isPlainObject(message.params)) return message;
  const params = redactParams(message.params);
  return params === message.params ? message : { ...message, params: params as PanelMessage['params'] };
}

/** The English text beside a message is rendered from it again; a text that has no message is cleaned as it is. */
function redactText(text: string, message: unknown, redacted: unknown): string {
  if (!isPanelMessage(message)) return redactPathsInText(text);
  return redacted === message ? text : renderPanelMessage(redacted as PanelMessage);
}

/**
 * A response body with the paths in its messages reduced to their last names, or the body itself when it has none. What
 * changes is copied, since some bodies are shared between requests. A message is a `{ key, params }` anywhere, an error
 * body's `{ error, code, params }`, the `error` and `message` texts rendered from the `errorI18n` and `messageI18n` beside
 * them, and the free text of an `error`, `message` or `reason` that has no message.
 */
export function redactPaths(body: unknown): unknown {
  if (Array.isArray(body)) {
    const items = body.map(redactPaths);
    return items.some((item, index) => item !== body[index]) ? items : body;
  }
  if (!isPlainObject(body)) return body;
  if (isPanelMessage(body)) return redactMessage(body);

  const changes: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(body)) {
    const redacted = redactPaths(value);
    if (redacted !== value) changes[name] = redacted;
  }
  const { code, params } = body;
  if (isServerMessageKey(code)) {
    if (isPlainObject(params)) {
      const redacted = redactParams(params) as PanelMessage['params'];
      if (redacted !== params) {
        changes.params = redacted;
        if (typeof body.error === 'string') changes.error = renderPanelMessage({ key: code, params: redacted });
      }
    }
  } else if (typeof body.error === 'string') {
    changes.error = redactText(body.error, body.errorI18n, changes.errorI18n ?? body.errorI18n);
  }
  if (typeof body.message === 'string') {
    changes.message = redactText(body.message, body.messageI18n, changes.messageI18n ?? body.messageI18n);
  }
  if (typeof body.reason === 'string') changes.reason = redactPathsInText(body.reason);

  const changed = Object.keys(changes).some((name) => changes[name] !== body[name]);
  return changed ? { ...body, ...changes } : body;
}
