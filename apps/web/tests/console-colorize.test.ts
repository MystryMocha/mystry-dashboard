// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import {
  colorizeConsoleLine,
  colorizeConsoleStream,
  createConsoleColorizeState,
  flushConsoleColorize,
} from '../src/console-colorize';

// jsdom has no canvas; xterm only measures characters with it.
vi.hoisted(() => vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null));

async function writeToTerminal(output: string): Promise<Terminal> {
  const term = new Terminal({ cols: 80, rows: 5, convertEol: true });
  await new Promise<void>((resolve) => term.write(output, resolve));
  return term;
}

// The console flushes the history frame before live output arrives.
function flushedBetween(history: string, output: string): string {
  const state = createConsoleColorizeState();
  return colorizeConsoleStream(history, state) + flushConsoleColorize(state) + colorizeConsoleStream(output, state);
}

test.each([
  ['empty SGR', '\x1b[mplain', 'plain'],
  ['colon-separated SGR', '\x1b[38:2::255:0:0mred\x1b[m', 'red'],
  ['SGR and character set selection', '\x1b[32mOK\x1b(B\x1b[m', 'OK'],
  ['keypad mode', 'a\x1b=b', 'ab'],
  ['OSC terminated by BEL', '\x1b]0;title\x07Done', 'Done'],
  ['OSC terminated by ST', '\x1b]0;title\x1b\\Done', 'Done'],
  ['DCS terminated by ST', '\x1bP+q544e\x1b\\Done', 'Done'],
  ['lone ESC', 'lone\x1b', 'lone'],
  ['erase in line', 'x\x1b[Ky', 'xy'],
  ['private CSI ending in m', '\x1b[>4;2mkeys', 'keys'],
  ['C1 erase in display', '\u009b2Jcleared', 'cleared'],
  ['C1 SGR', '\u009b31mred\u009b0m', 'red'],
  ['C1 OSC and ST', '\u009d0;title\u009cDone', 'Done'],
  ['C1 reverse index', 'up\u008dline', 'upline'],
])('keeps log text after filtering %s', (_name, line, visible) => {
  expect(colorizeConsoleLine(line).replace(/\x1b\[[0-9;:]*m/g, '')).toBe(visible);
});

test.each([
  ['colon-separated SGR', '\x1b[38:2::255:0:0mred\x1b[m', '\x1b[38:2::255:0:0mred\x1b[m'],
  ['SGR and character set selection', '\x1b[32mOK\x1b(B\x1b[m', '\x1b[32mOK\x1b[m'],
])('preserves server colors in %s', (_name, line, colored) => {
  expect(colorizeConsoleLine(line)).toBe(colored);
});

test('drops colors in the one-character form, which only text such as chat can bring', () => {
  expect(colorizeConsoleLine('[12:00:00 INFO]: <Steve> \u009b31mred\u009b0m')).toBe(
    '\x1b[92m[12:00:00 INFO]: <Steve> red\x1b[0m',
  );
});

test('a chat line cannot hide the log lines after it', async () => {
  const output = colorizeConsoleStream(
    '[12:00:00 INFO]: <Steve> hi\u009b8m\n[12:00:00 INFO]: Steve issued server command: /op Steve\n',
    createConsoleColorizeState(),
  );
  const term = await writeToTerminal(output);
  expect(term.buffer.active.getLine(1)!.getCell(0)!.isInvisible()).toBe(0);
  term.dispose();
});

test('colors by log level after stripping controls', () => {
  expect(colorizeConsoleLine('\x1b[K[12:00:00 INFO]: Done')).toBe('\x1b[92m[12:00:00 INFO]: Done\x1b[0m');
});

test('a log line keeps its level color after the columns a tab skipped', async () => {
  const output = colorizeConsoleStream('\x1b[44;4mPRE\n[INFO] \tB\bC\n', createConsoleColorizeState());
  const term = await writeToTerminal(output);
  const line = term.buffer.active.getLine(1)!;
  expect(line.translateToString(true)).toBe('[INFO]  C');
  // Bright green
  expect([line.getCell(0)!.getFgColor(), line.getCell(8)!.getFgColor()]).toEqual([10, 10]);
  term.dispose();
});

test('an underline style xterm reads the same is written back the same, however it is spelled', () => {
  // Every change of style in a rewritten line writes the whole style again.
  const rewrite = (underline: string) => {
    const state = createConsoleColorizeState();
    colorizeConsoleStream(`\x1b[${underline}mPRE\n`, state);
    return colorizeConsoleStream('AB\r\x1b[31mC\x1b[32mD\n', state);
  };
  expect(rewrite(`4:${'0'.repeat(64)}3`)).toBe(rewrite('4:3'));
  expect(rewrite('4:')).toBe(rewrite('4'));
  expect(rewrite('4:1')).toBe(rewrite('4'));
  expect(rewrite('4:9')).toBe(rewrite('4'));
  expect(rewrite('4:00')).toBe(rewrite('4:0'));
});

test('keeps the normal screen after a C1 screen switch', async () => {
  const output = colorizeConsoleStream('before\n\u009b?1049hafter\n', createConsoleColorizeState());
  const term = await writeToTerminal(output);
  expect(term.buffer.active.type).toBe('normal');
  expect(term.buffer.active.getLine(1)!.translateToString(true)).toBe('after');
  term.dispose();
});

test('keeps existing rows after a reset sequence', async () => {
  const output = colorizeConsoleStream('kept\nplain line\x1bc\n', createConsoleColorizeState());
  const term = await writeToTerminal(output);
  expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe('kept');
  term.dispose();
});

test('keeps the color of an SGR split by a flush', async () => {
  const term = await writeToTerminal(flushedBetween('x\x1b[3', '1mred\x1b[0m\n'));
  const line = term.buffer.active.getLine(0)!;
  expect(line.translateToString(true)).toBe('xred');
  expect(line.getCell(1)!.getFgColor()).toBe(1);
  term.dispose();
});

test('drops a one-character color split by a flush', () => {
  expect(flushedBetween('x\u009b3', '1mred\u009b0m\n')).toBe('xred\n');
});

test('flushes text after a title sequence closed by a C1 terminator', () => {
  const state = createConsoleColorizeState();
  colorizeConsoleStream('\x1b]0;title\u009cDone', state);
  expect(flushConsoleColorize(state)).toBe('Done');
});

test.each([
  ['ESC form', 'x\x1b]0;a\n'],
  ['C1 form', 'x\u009d0;a\n'],
])('shows the log lines after a title left open in its %s', (_name, open) => {
  const state = createConsoleColorizeState();
  const output = [open, '[12:00:00 INFO]: line 2\n', '> list\n']
    .map((chunk) => colorizeConsoleStream(chunk, state))
    .join('');
  expect(output.replace(/\x1b\[[0-9;:]*m/g, '')).toBe('x\n[12:00:00 INFO]: line 2\n> list\n');
});

test.each([
  ['BEL', '\x07'],
  ['CAN', '\x18'],
  ['SUB', '\x1a'],
])('drops a title that %s ends', (_name, ending) => {
  expect(colorizeConsoleLine(`x\x1b]0;title${ending}Done`)).toBe('xDone');
});

test('drops a DCS with BEL in its body up to its terminator', () => {
  expect(colorizeConsoleLine('x\x1bPqfirst\x07second\x1b\\Done')).toBe('xDone');
});

test.each([
  ['x\x1b]0;ti', 'tle\x07Done\n'],
  ['x\x1b]0;title\x1b', '\\Done\n'],
])('drops a title sequence split after %j', async (before, after) => {
  const term = await writeToTerminal(flushedBetween(before, after));
  expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe('xDone');
  term.dispose();
});

test('output cut and flushed anywhere keeps no control sequence but complete colors', () => {
  // A fixed seed keeps a failing input reproducible.
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pieces = ['\x1b', '[', ']', 'P', '0', ';', '8', 'm', 'h', '?', '\\', '\x07', '\x18', '\u009b', '\u009c', '\u009d', '\u0090', '\n', '\r', 'a', '中'];
  const failures: string[][] = [];
  for (let run = 0; run < 2000; run += 1) {
    const state = createConsoleColorizeState();
    const chunks: string[] = [];
    let output = '';
    for (let chunk = 0; chunk < 4; chunk += 1) {
      let text = '';
      for (let length = Math.floor(random() * 12); length > 0; length -= 1) text += pieces[Math.floor(random() * pieces.length)];
      chunks.push(text);
      output += colorizeConsoleStream(text, state);
      if (random() < 0.4) output += flushConsoleColorize(state);
    }
    output += flushConsoleColorize(state);
    if (/[\x1b\x80-\x9f]/.test(output.replace(/\x1b\[[0-9;:]*m/g, ''))) failures.push(chunks);
  }
  expect(failures.slice(0, 3)).toEqual([]);
});

test('keeps the normal screen after a screen switch split by a flush', async () => {
  const term = await writeToTerminal(flushedBetween('a\x1b[?1049', 'hb\n'));
  expect(term.buffer.active.type).toBe('normal');
  expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe('ab');
  term.dispose();
});
