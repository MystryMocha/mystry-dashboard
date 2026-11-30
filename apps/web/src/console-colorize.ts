/**
 * Console log coloring: maps common levels to the standard ECMA-48 / ISO 6429 SGR colors.
 * INFO=green, WARN=yellow, ERROR=red (bright variants, for readability on dark terminals).
 */
import { LOCALES, translate, type MessageKey } from './i18n';

const RESET = '\x1b[0m';

const ANSI = {
  info: '\x1b[92m', // Bright green
  warn: '\x1b[93m', // Bright yellow
  error: '\x1b[91m', // Bright red
  debug: '\x1b[96m', // Bright cyan
  fatal: '\x1b[95m', // Bright magenta
  command: '\x1b[1;97m', // Bold bright white: sent commands echoed by the panel
} as const;

/** How the server's process-manager echoes a sent command: "> command". */
const COMMAND_ECHO_PREFIX = '> ';

const SGR_SEQUENCE = /^\x1b\[[0-9;:]*m$/;
// OSC ends at BEL. Other string controls consume BEL as part of their body. A lone ESC also matches, so nothing it
// starts can swallow the text after it.
const ESCAPE_SEQUENCES = /\x1b(?:(\][^\x07\x18\x1a\x1b]*|[PX^_][^\x18\x1a\x1b]*)([\x07\x18\x1a]|\x1b\\)?|\[[0-?]*[ -/]*([@-~])?|[ -/]*([0-~])?)/g;
// xterm also reads the one-character forms of these controls, such as U+009B for ESC [.
const C1_CONTROLS = /[\x80-\x9f]/g;
// Any escape, not only ESC [: ESC c alone resets the console.
const NEEDS_SANITIZING = /[\x1b\x80-\x9f]/;

/**
 * Prefix of the panel's own notices: the forms in every UI language are collected, so after switching languages old logs and
 * the Chinese "[面板]" written by older server versions are still colored.
 */
function prefixesFor(key: MessageKey): string[] {
  return [...new Set(LOCALES.map((locale) => translate(locale, key)))];
}

const PANEL_PREFIXES = prefixesFor('console.prefix.panel');
const ERROR_PREFIXES = prefixesFor('console.prefix.error');

/**
 * Servers color their output in the ESC form. The one-character forms reach the log through text such as player chat,
 * which Minecraft lets through, so U+009B becomes the private ESC [ ? and is removed even when it would set a color:
 * with ESC [ 8 m a chat line could otherwise hide the lines after it.
 */
function toEscapeForm(control: string): string {
  return control === '\x9b' ? '\x1b[?' : `\x1b${String.fromCharCode(control.charCodeAt(0) - 0x40)}`;
}

/**
 * Strips every escape sequence other than SGR (ESC [ … m), such as OSC (clipboard read/write, title), screen clears and
 * cursor moves, so xterm does not execute dangerous terminal sequences from server logs. `partial` is a sequence the
 * input ends in before it is complete.
 */
function sanitizeAnsi(input: string): { text: string; partial: string } {
  if (!NEEDS_SANITIZING.test(input)) return { text: input, partial: '' };

  const normalized = input.replace(C1_CONTROLS, toEscapeForm);
  let text = '';
  let partial = '';
  let start = 0;

  for (const match of normalized.matchAll(ESCAPE_SEQUENCES)) {
    const [sequence, stringBody, stringEnd, csiEnd, escapeEnd] = match;
    text += normalized.slice(start, match.index);
    start = match.index + sequence.length;

    if (SGR_SEQUENCE.test(sequence)) text += sequence;
    if (start === normalized.length && !stringEnd && !csiEnd && !escapeEnd) {
      // The introducer is enough to discard the rest of an open string in the next chunk.
      partial = stringBody ? sequence.slice(0, 2) : sequence;
    }
  }

  return { text: text + normalized.slice(start), partial };
}

/** Matches common Minecraft / Log4j level forms, e.g. [Server thread/INFO], /WARN] */
const LEVEL_RE =
  /(?:^|[^A-Za-z0-9_])(?:\/)?(FATAL|ERROR|SEVERE|WARN(?:ING)?|INFO|DEBUG|TRACE)(?=[\]:\s])/i;

export type ConsoleColorizeState = {
  pending: string;
};

export function createConsoleColorizeState(): ConsoleColorizeState {
  return { pending: '' };
}

function colorForLevel(level: string): string | null {
  switch (level.toUpperCase()) {
    case 'FATAL':
      return ANSI.fatal;
    case 'ERROR':
    case 'SEVERE':
      return ANSI.error;
    case 'WARN':
    case 'WARNING':
      return ANSI.warn;
    case 'INFO':
      return ANSI.info;
    case 'DEBUG':
    case 'TRACE':
      return ANSI.debug;
    default:
      return null;
  }
}

/** Adds ANSI color to a single log line; lines that bring their own colors are sanitized and returned as is. */
export function colorizeConsoleLine(line: string): string {
  return colorizeSanitizedLine(sanitizeAnsi(line).text);
}

function colorizeSanitizedLine(line: string): string {
  if (line.includes('\x1b[')) return line;

  // The panel's own notices
  if (ERROR_PREFIXES.some((prefix) => line.startsWith(prefix))) return `${ANSI.error}${line}${RESET}`;
  if (PANEL_PREFIXES.some((prefix) => line.startsWith(prefix))) return `${ANSI.debug}${line}${RESET}`;
  if (line.startsWith(COMMAND_ECHO_PREFIX)) return `${ANSI.command}${line}${RESET}`;

  const match = LEVEL_RE.exec(line);
  if (!match?.[1]) return line;
  const color = colorForLevel(match[1]);
  if (!color) return line;
  return `${color}${line}${RESET}`;
}

/**
 * Streaming coloring: colors complete lines and keeps the unfinished fragment in state.pending.
 * The original line break form (\n or \r\n) is preserved.
 */
export function colorizeConsoleStream(chunk: string, state: ConsoleColorizeState): string {
  const text = state.pending + chunk;
  let out = '';
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 10 /* \n */) continue;
    const rawLine = text.slice(start, i);
    const hadCr = rawLine.endsWith('\r');
    const content = hadCr ? rawLine.slice(0, -1) : rawLine;
    // Each line is cleaned up on its own: a string control that is never closed hides the rest of its line, not
    // every log line after it until a BEL or ESC happens to arrive.
    out += colorizeConsoleLine(content) + (hadCr ? '\r\n' : '\n');
    start = i + 1;
  }

  state.pending = text.slice(start);
  return out;
}

/**
 * Flushes the unfinished fragment when the connection ends or the history has been written. An escape sequence it ends
 * in stays pending; cleaned up on its own it would show as text such as "31m".
 */
export function flushConsoleColorize(state: ConsoleColorizeState): string {
  const { text, partial } = sanitizeAnsi(state.pending);
  state.pending = partial;
  return colorizeSanitizedLine(text);
}
