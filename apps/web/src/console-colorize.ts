/**
 * Console log coloring: maps common levels to the standard ECMA-48 / ISO 6429 SGR colors.
 * INFO=green, WARN=yellow, ERROR=red (bright variants, for readability on dark terminals).
 */
/*!
 * The column width tables and readExtendedColor follow xterm.js 5.5 (src/common/input/UnicodeV6.ts and
 * src/common/InputHandler.ts), which comes with this license:
 *
 * Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
 * Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
 * Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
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

const HAS_ANSI = /\x1b\[/;
// The one form of escape sequence kept in console output. Copying strips exactly these.
const SGR_SOURCE = String.raw`\x1b\[[0-9;:]*m`;
const SGR_SEQUENCE = new RegExp(`^${SGR_SOURCE}$`);
const SGR_SEQUENCES = new RegExp(SGR_SOURCE, 'g');
// OSC ends at BEL. Other string controls consume BEL as part of their body. A lone ESC also matches, so nothing it
// starts can swallow the text after it.
const ESCAPE_SEQUENCES = /\x1b(?:(\][^\x07\x18\x1a\x1b]*|[PX^_][^\x18\x1a\x1b]*)([\x07\x18\x1a]|\x1b\\)?|\[[0-?]*[ -/]*([@-~])?|[ -/]*([0-~])?)/g;
// xterm also reads the one-character forms of these controls, such as U+009B for ESC [.
const C1_CONTROLS = /[\x80-\x9f]/g;
// Any escape, not only ESC [: ESC c alone resets the console.
const NEEDS_SANITIZING = /[\x1b\x80-\x9f]/;
const OVERWRITES = /[\b\r]/;
const STYLE_OR_CHARACTER = new RegExp(`${SGR_SOURCE}|[\\s\\S]`, 'gu');
const TAB_WIDTH = 8;
// xterm reads these as line feeds.
const VERTICAL_BREAKS = /[\v\f]/g;
// Executed by xterm rather than shown.
const CONTROL_CHARACTER = /^[\x00-\x1f\x7f]$/;
// Column widths as xterm draws them, from its Unicode 6 tables (see the license at the top of this file). Zero-width
// marks join the character before them.
const ZERO_WIDTH_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0300, 0x036f], [0x0483, 0x0486], [0x0488, 0x0489], [0x0591, 0x05bd], [0x05bf, 0x05bf], [0x05c1, 0x05c2],
  [0x05c4, 0x05c5], [0x05c7, 0x05c7], [0x0600, 0x0603], [0x0610, 0x0615], [0x064b, 0x065e], [0x0670, 0x0670],
  [0x06d6, 0x06e4], [0x06e7, 0x06e8], [0x06ea, 0x06ed], [0x070f, 0x070f], [0x0711, 0x0711], [0x0730, 0x074a],
  [0x07a6, 0x07b0], [0x07eb, 0x07f3], [0x0901, 0x0902], [0x093c, 0x093c], [0x0941, 0x0948], [0x094d, 0x094d],
  [0x0951, 0x0954], [0x0962, 0x0963], [0x0981, 0x0981], [0x09bc, 0x09bc], [0x09c1, 0x09c4], [0x09cd, 0x09cd],
  [0x09e2, 0x09e3], [0x0a01, 0x0a02], [0x0a3c, 0x0a3c], [0x0a41, 0x0a42], [0x0a47, 0x0a48], [0x0a4b, 0x0a4d],
  [0x0a70, 0x0a71], [0x0a81, 0x0a82], [0x0abc, 0x0abc], [0x0ac1, 0x0ac5], [0x0ac7, 0x0ac8], [0x0acd, 0x0acd],
  [0x0ae2, 0x0ae3], [0x0b01, 0x0b01], [0x0b3c, 0x0b3c], [0x0b3f, 0x0b3f], [0x0b41, 0x0b43], [0x0b4d, 0x0b4d],
  [0x0b56, 0x0b56], [0x0b82, 0x0b82], [0x0bc0, 0x0bc0], [0x0bcd, 0x0bcd], [0x0c3e, 0x0c40], [0x0c46, 0x0c48],
  [0x0c4a, 0x0c4d], [0x0c55, 0x0c56], [0x0cbc, 0x0cbc], [0x0cbf, 0x0cbf], [0x0cc6, 0x0cc6], [0x0ccc, 0x0ccd],
  [0x0ce2, 0x0ce3], [0x0d41, 0x0d43], [0x0d4d, 0x0d4d], [0x0dca, 0x0dca], [0x0dd2, 0x0dd4], [0x0dd6, 0x0dd6],
  [0x0e31, 0x0e31], [0x0e34, 0x0e3a], [0x0e47, 0x0e4e], [0x0eb1, 0x0eb1], [0x0eb4, 0x0eb9], [0x0ebb, 0x0ebc],
  [0x0ec8, 0x0ecd], [0x0f18, 0x0f19], [0x0f35, 0x0f35], [0x0f37, 0x0f37], [0x0f39, 0x0f39], [0x0f71, 0x0f7e],
  [0x0f80, 0x0f84], [0x0f86, 0x0f87], [0x0f90, 0x0f97], [0x0f99, 0x0fbc], [0x0fc6, 0x0fc6], [0x102d, 0x1030],
  [0x1032, 0x1032], [0x1036, 0x1037], [0x1039, 0x1039], [0x1058, 0x1059], [0x1160, 0x11ff], [0x135f, 0x135f],
  [0x1712, 0x1714], [0x1732, 0x1734], [0x1752, 0x1753], [0x1772, 0x1773], [0x17b4, 0x17b5], [0x17b7, 0x17bd],
  [0x17c6, 0x17c6], [0x17c9, 0x17d3], [0x17dd, 0x17dd], [0x180b, 0x180d], [0x18a9, 0x18a9], [0x1920, 0x1922],
  [0x1927, 0x1928], [0x1932, 0x1932], [0x1939, 0x193b], [0x1a17, 0x1a18], [0x1b00, 0x1b03], [0x1b34, 0x1b34],
  [0x1b36, 0x1b3a], [0x1b3c, 0x1b3c], [0x1b42, 0x1b42], [0x1b6b, 0x1b73], [0x1dc0, 0x1dca], [0x1dfe, 0x1dff],
  [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2063], [0x206a, 0x206f], [0x20d0, 0x20ef], [0x302a, 0x302f],
  [0x3099, 0x309a], [0xa806, 0xa806], [0xa80b, 0xa80b], [0xa825, 0xa826], [0xfb1e, 0xfb1e], [0xfe00, 0xfe0f],
  [0xfe20, 0xfe23], [0xfeff, 0xfeff], [0xfff9, 0xfffb], [0x10a01, 0x10a03], [0x10a05, 0x10a06], [0x10a0c, 0x10a0f],
  [0x10a38, 0x10a3a], [0x10a3f, 0x10a3f], [0x1d167, 0x1d169], [0x1d173, 0x1d182], [0x1d185, 0x1d18b], [0x1d1aa, 0x1d1ad],
  [0x1d242, 0x1d244], [0xe0001, 0xe0001], [0xe0020, 0xe007f], [0xe0100, 0xe01ef],
];
// U+303F is the one character xterm keeps narrow in the range from U+2E80.
const WIDE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3040, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff],
  [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x20000, 0x2fffd], [0x30000, 0x3fffd],
];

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
 * cursor moves, so xterm does not execute dangerous terminal sequences from server logs and copied text has nothing the
 * console did not show. One-character controls are read as their ESC forms first, as xterm reads them. `partial` is a
 * sequence the input ends in before it is complete.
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

/** Removes the color codes left in console output by sanitizing. */
export function stripConsoleStyles(text: string): string {
  return text.replace(SGR_SEQUENCES, '');
}

// Parameters that turn off what others turned on. Every style is written back after a reset, which leaves all of them off,
// so the attribute is dropped: a style that only turned things off again is the default style.
const SGR_CLEARS: Partial<Record<number, string[]>> = {
  22: ['1', '2'], 23: ['3'], 24: ['4'], 25: ['5'], 27: ['7'], 28: ['8'], 29: ['9'], 39: ['fg'], 49: ['bg'], 55: ['53'],
};

/** The attribute an SGR parameter sets, so a later parameter for the same attribute replaces it. */
function sgrAttribute(code: number): string | undefined {
  if ((code >= 30 && code <= 38) || (code >= 90 && code <= 97)) return 'fg';
  if ((code >= 40 && code <= 48) || (code >= 100 && code <= 107)) return 'bg';
  // 59 is kept as a color rather than dropped: xterm reads it as a white underline color, not none.
  if (code === 58 || code === 59) return 'ul';
  // Double underline replaces the single form.
  if (code === 21) return '4';
  // xterm draws nothing for the rest, rapid blink among them.
  if ((code >= 1 && code <= 9 && code !== 6) || code === 53) return String(code);
  return undefined;
}

/**
 * The attributes in effect, each kept once however many sequences set it. Lines are colored from the style earlier lines
 * left on, so a line rewritten by a carriage return can write each change as a reset and the whole style after it:
 * xterm has no other way to turn an underline color off.
 */
type Style = ReadonlyMap<string, string>;

const DEFAULT_STYLE: Style = new Map();

// Moved to the end, so the sequence written for a style changes attributes in the order the line last changed them.
function setAttribute(attributes: Map<string, string>, attribute: string, value: string): void {
  attributes.delete(attribute);
  attributes.set(attribute, value);
}

// xterm caps every parameter at this. A larger number written back would read as "1e+21", whose "e" ends the sequence
// as a cursor movement.
const MAX_SGR_PARAM = 0x7fffffff;

function sgrNumber(text: string | undefined): number {
  return Math.min(Number.parseInt(text ?? '', 10) || 0, MAX_SGR_PARAM);
}

// xterm keeps the first 32 parameters of a sequence and the first 32 values after colons across them. It drops the
// rest, digits and all.
const MAX_SGR_PARAMS = 32;
const MAX_SGR_SUBPARAMS = 32;

/** The parameters of an SGR sequence as far as xterm keeps them, each with the values after its colons. */
function sgrParams(sequence: string): string[] {
  let subparams = 0;
  return sequence.slice(2, -1).split(';').slice(0, MAX_SGR_PARAMS).map((param) => {
    const [main, ...subs] = param.split(':');
    const kept = subs.slice(0, MAX_SGR_SUBPARAMS - subparams);
    subparams += kept.length;
    return [main, ...kept].join(':');
  });
}

/**
 * An underline as xterm's _processUnderline reads the style after its colon: missing or past the five it draws is
 * single, 0 is off. Written back in one spelling, so the style earlier lines left on, which a rewritten line writes again
 * at every change, takes a few characters however many the server spent on it.
 */
function underlineValue(subs: string[]): string {
  if (!subs.length || subs[0] === '') return '4';
  const style = sgrNumber(subs[0]);
  if (style === 0) return '4:0';
  return style > 1 && style <= 5 ? `4:${style}` : '4';
}

/**
 * Reads a 38, 48 or 58 step by step as xterm's _extractColor does: a color space, then the values it needs, 0 for any
 * missing. Values after a colon belong to the parameter before them and end the color, so in "38;5:42;1" the 1 is bold.
 * Another color space, as in "48:3", changes nothing, keeps the color set before, and still takes the parameters xterm
 * skips after it. The color is written back whole, so the parameters written after it cannot be read as part of it.
 */
function readExtendedColor(params: string[], index: number, code: number): { value?: string; extra: number } {
  // The target, the color space, a color space id that is ignored, then up to three values. An empty value after a
  // colon is -1 until the defaults are applied.
  const read = [code, 0, -1, 0, 0, 0];
  let shift = 0;
  let advance = 0;
  do {
    const [main, ...subs] = params[index + advance].split(':');
    read[advance + shift] = sgrNumber(main);
    if (subs.length) {
      let sub = 0;
      do {
        if (read[1] === 5) shift = 1;
        read[advance + sub + 1 + shift] = subs[sub] === '' ? -1 : sgrNumber(subs[sub]);
      } while (++sub < subs.length && sub + advance + 1 + shift < read.length);
      break;
    }
    if ((read[1] === 5 && advance + shift >= 2) || (read[1] === 2 && advance + shift >= 5)) break;
    // Without colons, a color space leaves the slot of its id empty.
    if (read[1]) shift = 1;
  } while (++advance + index < params.length && advance + shift < read.length);

  const [space, , ...values] = read.slice(1).map((value, position) => (position > 0 && value === -1 ? 0 : value));
  if (space === 5) return { value: `${code};5;${values[0]}`, extra: advance };
  // A value after a colon past the blue one is stored by xterm and then ignored. Written back it would be read on its own.
  if (space === 2) return { value: `${code};2;${values.slice(0, 3).join(';')}`, extra: advance };
  return { extra: advance };
}

function applySgr(style: Style, sequence: string): Style {
  const attributes = new Map(style);
  const params = sgrParams(sequence);
  for (let index = 0; index < params.length; index++) {
    // An empty parameter means 0.
    const [main, ...subs] = params[index].split(':');
    const code = sgrNumber(main);
    if (code === 0) {
      attributes.clear();
      continue;
    }
    // Written back as the number alone, so the styles of several sequences written back as one stay within what xterm
    // keeps of a sequence. An underline keeps its style.
    let value = code === 4 ? underlineValue(subs) : String(code);
    // An underline of style 0 is off, as after 24.
    const clears = SGR_CLEARS[value === '4:0' ? 24 : code];
    if (clears) {
      for (const attribute of clears) attributes.delete(attribute);
      continue;
    }
    // An extended color takes its index or its red, green and blue from the values after it.
    if (code === 38 || code === 48 || code === 58) {
      const color = readExtendedColor(params, index, code);
      index += color.extra;
      if (!color.value) continue;
      value = color.value;
    }
    const attribute = sgrAttribute(code);
    if (attribute) setAttribute(attributes, attribute, value);
  }
  return attributes;
}

/** The style a line leaves on, from the style it starts with. */
function styleAfter(line: string, start: Style): Style {
  let style = start;
  for (const [sequence] of line.matchAll(SGR_SEQUENCES)) style = applySgr(style, sequence);
  return style;
}

/** The sequence that changes the console from one style to the next, or nothing if both are written the same. */
function styleChange(from: Style, to: Style): string {
  const params = [...to.values()].join(';');
  if (params === [...from.values()].join(';')) return '';
  return params ? `\x1b[0;${params}m` : RESET;
}

/** The sequence that sets, on a console just reset, the style that console output leaves on. */
export function styleLeftOnBy(output: string): string {
  return styleChange(DEFAULT_STYLE, styleAfter(output, DEFAULT_STYLE));
}

function inRanges(codePoint: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (codePoint > ranges[middle][1]) low = middle + 1;
    else if (codePoint < ranges[middle][0]) high = middle - 1;
    else return true;
  }
  return false;
}

// Zero-width marks are checked first: xterm lets them override the wide ranges.
function columnWidth(character: string): 0 | 1 | 2 {
  const codePoint = character.codePointAt(0)!;
  if (inRanges(codePoint, ZERO_WIDTH_RANGES)) return 0;
  return inRanges(codePoint, WIDE_RANGES) ? 2 : 1;
}

// The start of the SGR sequence that ends right before `index`, or -1.
function styleEndingAt(text: string, index: number): number {
  if (text[index - 1] !== 'm') return -1;
  const start = text.lastIndexOf('\x1b', index - 1);
  return start >= 0 && SGR_SEQUENCE.test(text.slice(start, index)) ? start : -1;
}

function characterBefore(text: string, index: number): string {
  const code = text.charCodeAt(index - 1);
  const high = text.charCodeAt(index - 2);
  return code >= 0xdc00 && code <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? text.slice(index - 2, index) : text[index - 1];
}

/**
 * Whether xterm joins a zero-width mark written right after `token` to the character before it: `true` or `false`, or
 * `undefined` where that is left as it was before `token`. A mark joins the character printed right before it and the
 * marks that joined it. One with nothing to join takes a column of its own, and xterm joins no further mark to it. A
 * style or a control keeps the next mark from joining. DEL does not, as xterm ignores it.
 */
function markJoinsAfter(token: string): boolean | undefined {
  if (token === '\x7f') return undefined;
  if (token.startsWith('\x1b[') || CONTROL_CHARACTER.test(token)) return false;
  return columnWidth(token) > 0 || undefined;
}

function joinsAfter(token: string, joins: boolean): boolean {
  return markJoinsAfter(token) ?? joins;
}

/**
 * A line of console output as xterm reads it from its row: a zero-width mark that joined no character and stands in
 * the last column written is left out, as xterm does not draw it either.
 */
export function withoutTrailingLoneMark(line: string): string {
  // Styles and controls after the last character write nothing.
  let end = line.length;
  for (let style = styleEndingAt(line, end); ; style = styleEndingAt(line, end)) {
    if (style >= 0) end = style;
    else if (end > 0 && CONTROL_CHARACTER.test(line[end - 1])) end--;
    else break;
  }
  if (end === 0) return line;
  const last = characterBefore(line, end);
  if (columnWidth(last) !== 0) return line;
  const mark = end - last.length;
  // Read back only as far as the first token that decides it, as a copy reads every line of a long transcript.
  let joins: boolean | undefined;
  for (let index = mark; joins === undefined && index > 0; ) {
    const style = styleEndingAt(line, index);
    const token = style >= 0 ? line.slice(style, index) : characterBefore(line, index);
    joins = markJoinsAfter(token);
    index -= token.length;
  }
  return joins ? line : line.slice(0, mark) + line.slice(end);
}

// `blank` marks the other half of a wide character written over, which xterm leaves empty.
type Cell = { char: string; style: Style; wide: boolean; blank?: boolean };
// The second column of a wide character.
const COVERED = null;
// Changes nothing in xterm, which never switches from the primary font. Like any escape sequence, it keeps xterm from
// joining the mark after it to the character before it.
const JOIN_BREAK = '\x1b[10m';

type ColorizedLine = { text: string; end: Style };

/**
 * Applies carriage returns and backspaces within one line, so the line reads the same at every console width and in
 * copied text: a carriage return goes back to the start of the line, not of the screen row it wrapped onto. Colors
 * stay with the characters they were written with. `start` is the style earlier lines left on.
 */
function resolveConsoleOverwrites(line: string, start: Style): ColorizedLine {
  const cells: Array<Cell | typeof COVERED | undefined> = [];
  let style = start;
  let column = 0;
  let joins = false;
  // Writing over either column of a wide character leaves its other column blank, in the style being written with.
  const splitWide = (at: number) => {
    const cell = cells[at];
    if (cell === COVERED) cells[at - 1] = { char: ' ', style, wide: false, blank: true };
    else if (cell?.wide) cells[at + 1] = { char: ' ', style, wide: false, blank: true };
  };
  for (const [token] of line.matchAll(STYLE_OR_CHARACTER)) {
    const joined = joins;
    joins = joinsAfter(token, joined);
    if (token === '\r') column = 0;
    else if (token === '\b') column = Math.max(0, column - 1);
    else if (token === '\t') column += TAB_WIDTH - (column % TAB_WIDTH);
    else if (token.startsWith('\x1b[')) style = applySgr(style, token);
    else if (CONTROL_CHARACTER.test(token)) continue;
    else if (joined && columnWidth(token) === 0) {
      (cells[column - 1] === COVERED ? cells[column - 2] as Cell : cells[column - 1] as Cell).char += token;
    } else {
      const wide = columnWidth(token) === 2;
      splitWide(column);
      if (wide) splitWide(column + 1);
      cells[column++] = { char: token, style, wide };
      if (wide) cells[column++] = COVERED;
    }
  }

  // xterm writes nothing in the columns a tab skips, so they stay as the row was: blank, or once the console scrolls, in
  // the background color the line before left on. A tab cannot skip them here, as xterm stops tabs at the columns of each
  // screen row rather than of the line.
  const bg = start.get('bg');
  const gap: Style = bg ? new Map([['bg', bg]]) : DEFAULT_STYLE;
  // xterm leaves the other half of a wide character written over empty, which the console can only write as a space.
  // Ending the line, it is left unwritten where that looks the same whether or not the console has scrolled, so copied
  // text ends where xterm's row text does. xterm keeps an underline color on a cell only while an underline is on.
  const looksUnwritten = (style: Style) => [...style.keys()].every((attribute) => attribute === 'ul');
  for (let last = cells[cells.length - 1]; !bg && last?.blank && looksUnwritten(last.style); last = cells[cells.length - 1]) cells.pop();
  let output = '';
  let current = start;
  let joinable = false;
  const write = (text: string) => {
    output += text;
    joinable = joinsAfter(text, joinable);
  };
  const setStyle = (next: Style) => {
    if (next === current) return;
    const change = styleChange(current, next);
    if (change) write(change);
    current = next;
  };
  for (const cell of cells) {
    if (cell === COVERED) continue;
    setStyle(cell ? cell.style : gap);
    const char = cell?.char ?? ' ';
    // A mark in a column of its own would otherwise join the character before it.
    if (joinable && columnWidth(char) === 0) write(JOIN_BREAK);
    write(char);
  }
  // Later lines inherit the colors in effect where this one ended.
  setStyle(style);
  return { text: output, end: style };
}

/** Matches common Minecraft / Log4j level forms, e.g. [Server thread/INFO], /WARN] */
const LEVEL_RE =
  /(?:^|[^A-Za-z0-9_])(?:\/)?(FATAL|ERROR|SEVERE|WARN(?:ING)?|INFO|DEBUG|TRACE)(?=[\]:\s])/i;

export type ConsoleColorizeState = {
  pending: string;
  // The style the lines written so far left on, which a line rewritten by a carriage return starts from.
  style: Style;
};

export function createConsoleColorizeState(): ConsoleColorizeState {
  return { pending: '', style: DEFAULT_STYLE };
}

/** Lines start from no style again once the console is reset. */
export function resetConsoleColorizeStyle(state: ConsoleColorizeState): void {
  state.style = DEFAULT_STYLE;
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

function levelColor(line: string): string | null {
  // The panel's own notices
  if (ERROR_PREFIXES.some((prefix) => line.startsWith(prefix))) return ANSI.error;
  if (PANEL_PREFIXES.some((prefix) => line.startsWith(prefix))) return ANSI.debug;
  if (line.startsWith(COMMAND_ECHO_PREFIX)) return ANSI.command;

  const match = LEVEL_RE.exec(line);
  return match?.[1] ? colorForLevel(match[1]) : null;
}

/**
 * Adds ANSI color to a single log line; lines that bring their own colors are sanitized and returned as is.
 * Carriage returns and backspaces are applied first. With a state, the line starts from the style earlier lines left on
 * and leaves its own for the next.
 */
export function colorizeConsoleLine(line: string, state?: ConsoleColorizeState): string {
  const { text, end } = colorizeSanitizedLine(sanitizeAnsi(line).text, state?.style ?? DEFAULT_STYLE);
  if (state) state.style = end;
  return text;
}

function colorizeSanitizedLine(line: string, start: Style): ColorizedLine {
  const hasAnsi = HAS_ANSI.test(line);
  const resolved = OVERWRITES.test(line)
    ? resolveConsoleOverwrites(line, start)
    : { text: line, end: hasAnsi ? styleAfter(line, start) : start };
  if (hasAnsi) return resolved;

  const color = levelColor(stripConsoleStyles(resolved.text));
  if (!color) return resolved;
  // The columns a tab skipped can change the style partway, so the level color is written again after each change.
  return { text: `${color}${resolved.text.replace(SGR_SEQUENCES, `$&${color}`)}${RESET}`, end: DEFAULT_STYLE };
}

/**
 * Streaming coloring: colors complete lines and keeps the unfinished fragment in state.pending.
 * The original line break form (\n or \r\n) is preserved.
 */
export function colorizeConsoleStream(chunk: string, state: ConsoleColorizeState): string {
  // Turned into line breaks here, so every width, a replay and copied text break the line where the screen does.
  const text = state.pending + chunk.replace(VERTICAL_BREAKS, '\n');
  let out = '';
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 10 /* \n */) continue;
    const rawLine = text.slice(start, i);
    const hadCr = rawLine.endsWith('\r');
    const content = hadCr ? rawLine.slice(0, -1) : rawLine;
    // Each line is cleaned up on its own: a string control that is never closed hides the rest of its line, not
    // every log line after it until a BEL or ESC happens to arrive.
    out += colorizeConsoleLine(content, state) + (hadCr ? '\r\n' : '\n');
    start = i + 1;
  }

  state.pending = text.slice(start);
  return out;
}

/**
 * The unfinished fragment as shown before the rest of its line arrives. It is colored as a whole line would be, and
 * its colors stay on for the rest of the line.
 */
export function previewConsoleColorize(state: ConsoleColorizeState): string {
  const { text } = colorizeSanitizedLine(sanitizeAnsi(state.pending).text, state.style);
  return text.endsWith(RESET) ? text.slice(0, -RESET.length) : text;
}

/**
 * Flushes the unfinished fragment as a line of its own, as before a notice from the panel. An escape sequence it ends
 * in stays pending; cleaned up on its own it would show as text such as "31m".
 */
export function flushConsoleColorize(state: ConsoleColorizeState): string {
  const { text, partial } = sanitizeAnsi(state.pending);
  state.pending = partial;
  const line = colorizeSanitizedLine(text, state.style);
  state.style = line.end;
  return line.text;
}
