// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { ConsolePanel } from '../src/components/ConsolePanel';
import { colorizeConsoleLine } from '../src/console-colorize';
import { CONSOLE_SCROLLBACK_ROWS } from '../src/console-output';
import { appendConsoleTranscript, consoleTranscriptText, EMPTY_CONSOLE_TRANSCRIPT } from '../src/console-transcript';
import { setupFormTestEnv } from './form-test-env';

vi.hoisted(() => vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null));

// Kept before any test holds frames back, so cleanup after such a test fails still waits on a frame that comes.
const { requestAnimationFrame: requestRealFrame } = globalThis;

afterEach(async () => {
  // xterm syncs its scroll area on the frame after the console resets it, and does not cancel that frame when disposed.
  await new Promise((resolve) => requestRealFrame(resolve));
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openConsole(history: string) {
  setupFormTestEnv();
  window.matchMedia = vi.fn().mockReturnValue({ addListener() {}, removeListener() {} });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ticket: 'test', expiresIn: 30 }))));

  const sockets: Array<{ onmessage?: (event: { data: string }) => void; onclose?: (event: { code?: number }) => void }> = [];
  vi.stubGlobal('WebSocket', class {
    constructor() { sockets.push(this); }
    close() {}
  });

  const observers: Array<() => void> = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observers.push(callback); }
    observe() {}
    disconnect() {}
  });

  userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, 'writeText');

  let cols = 155;
  let rows = 21;
  vi.spyOn(FitAddon.prototype, 'proposeDimensions').mockImplementation(() => ({ cols, rows }));
  const open = vi.spyOn(Terminal.prototype, 'open');
  render(<ConsolePanel instanceId="test" />);
  const term = open.mock.contexts[0];
  await waitFor(() => expect(sockets[0]?.onmessage).toBeTypeOf('function'));
  const waitForOutput = () => new Promise<void>((resolve) => term.write('', resolve));
  const send = (type: 'history' | 'output' | 'error', data: string) => {
    act(() => sockets.at(-1)!.onmessage?.({ data: JSON.stringify({ type, data }) }));
  };
  send('history', history);
  await waitForOutput();

  // Drops the connection and waits for the console to connect again, which then receives `next` as its history.
  const reconnect = async (next: string) => {
    const count = sockets.length;
    act(() => sockets.at(-1)!.onclose?.({}));
    await waitFor(() => expect(sockets[count]?.onmessage).toBeTypeOf('function'), { timeout: 3000 });
    send('history', next);
    await waitForOutput();
  };

  const resize = async (width: number, height = rows) => {
    cols = width;
    rows = height;
    act(() => observers[0]());
    await waitFor(() => {
      expect(term.cols).toBe(width);
      expect(term.rows).toBe(height);
    });
    await waitForOutput();
  };

  // Reports a size change without waiting for the console to take it, for a resize that fails.
  const reportResize = () => act(() => observers[0]());

  return { term, resize, reportResize, reconnect, send, waitForOutput, writeText };
}

function terminalText(term: Terminal): string {
  const buffer = term.buffer.active;
  let text = '';
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i)!;
    if (i > 0 && !line.isWrapped) text += '\n';
    text += line.translateToString(true);
  }
  return text.trimEnd();
}

function firstVisibleLine(term: Terminal): string {
  const buffer = term.buffer.active;
  return buffer.getLine(buffer.viewportY)!.translateToString(true);
}

function afterNextTerminalWrite(term: Terminal, expected: string, action: () => void) {
  const write = term.write.bind(term);
  let handled = false;
  vi.spyOn(term, 'write').mockImplementation((data, callback) => {
    write(data, callback);
    if (!handled && data === expected && callback) {
      handled = true;
      action();
    }
  });
  return () => expect(handled).toBe(true);
}

function waitForPaint(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

test('older console logs remain readable after a narrow and wide resize, and copy includes them at the narrow width', async () => {
  const history = Array.from({ length: 5200 }, (_, index) => `${String(index).padStart(5, '0')} ${'x'.repeat(140)}\n`).join('');
  const { term, resize, writeText } = await openConsole(history);
  expect(terminalText(term)).toBe(history.trimEnd());

  await resize(133);
  await resize(155);
  expect(terminalText(term).startsWith('00000 ')).toBe(true);
  expect(terminalText(term)).toBe(history.trimEnd());

  await resize(133);
  fireEvent.click(screen.getByRole('button', { name: '复制日志' }));
  await waitFor(() => expect(writeText.mock.calls[0]?.[0]?.trimEnd()).toBe(history.trimEnd()));
});

test('an unterminated history line remains readable and copyable when the console narrows', async () => {
  const history = `first\n${'x'.repeat(140)}END-OF-LOG`;
  const { term, resize, writeText } = await openConsole(history);
  expect(terminalText(term)).toBe(history);

  await resize(133);
  expect(terminalText(term)).toBe(history);
  fireEvent.click(screen.getByRole('button', { name: '复制日志' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(history));

  await resize(155);
  expect(terminalText(term)).toBe(history);
});

test('widening the console keeps it at the bottom after the browser reports the scroll from resetting the viewport', async () => {
  const history = `${'x'.repeat(140)}\n`.repeat(80) + 'y'.repeat(140) + 'END-OF-LOG';
  const { term, resize } = await openConsole(history);
  await resize(133);
  expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY);

  const write = term.write.bind(term);
  vi.spyOn(term, 'write').mockImplementation((data, callback) => {
    if (data !== history) return write(data, callback);
    write(data, () => {
      // jsdom does not dispatch the delayed scroll event caused by the empty viewport shrinking during reset.
      requestAnimationFrame(() => term.scrollToTop());
      callback?.();
    });
  });

  await resize(155);
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  expect(term.buffer.active.baseY).toBeGreaterThan(0);
  expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY);
});

test.each([
  ['a click on the text', (term: Terminal) => term.element!.querySelector('.xterm-screen')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))],
  ['a key that does not scroll', (term: Terminal) => term.textarea!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Shift' }))],
])('%s during a resize replay does not stop the console following the bottom', async (_input, interact) => {
  const history = `${'x'.repeat(140)}\n`.repeat(80) + 'y'.repeat(140) + 'END-OF-LOG';
  const { term, resize } = await openConsole(history);
  await resize(133);
  const write = term.write.bind(term);
  vi.spyOn(term, 'write').mockImplementation((data, callback) => {
    if (data !== history) return write(data, callback);
    write(data, () => {
      interact(term);
      requestAnimationFrame(() => term.scrollToTop());
      callback?.();
    });
  });

  await resize(155);
  await waitForPaint();
  expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY);
});

test.each([
  ['history replay', 'unfinished'],
  ['in-place reflow', ''],
])('widening the console keeps the logical log line being read during %s', async (_mode, tail) => {
  const history = Array.from({ length: 100 }, (_, index) => `${String(index).padStart(3, '0')} ${'x'.repeat(140)}\n`).join('') + tail;
  const { term, resize } = await openConsole(history);
  await resize(133);
  await waitForPaint();
  const firstVisible = () => term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true);
  term.scrollToLine(100);
  expect(firstVisible()).toMatch(/^050 /);

  await resize(155);
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  expect(firstVisible()).toMatch(/^050 /);

  await resize(133);
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  expect(firstVisible()).toMatch(/^050 /);
});

test('clearing the console discards queued and displayed output, and resizing does not restore it', async () => {
  const { term, resize, send, waitForOutput, writeText } = await openConsole('older log');
  send('output', ' queued before clear\n');
  fireEvent.click(screen.getByRole('button', { name: '清空屏幕' }));
  await waitForOutput();
  expect(terminalText(term)).toBe('');
  fireEvent.click(screen.getByRole('button', { name: '复制日志' }));
  expect(screen.getByRole('status').textContent).toContain('暂无可复制');
  expect(writeText).not.toHaveBeenCalled();

  send('output', 'new log\n');
  await resize(133);
  await resize(155);
  expect(terminalText(term)).toBe('new log');
  fireEvent.click(screen.getByRole('button', { name: '复制日志' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('new log\n'));
});

test('narrowing preserves the visible tail when live output finishes the line during resizing', async () => {
  const history = `earlier\n${'x'.repeat(135)}TAIL-WAS-HERE`;
  const output = ' COMPLETE\nNEW LOG\n';
  const { term, resize, send, writeText } = await openConsole(history);
  const checkInterleaved = afterNextTerminalWrite(term, '', () => send('output', output));

  await resize(133);
  checkInterleaved();
  fireEvent.click(screen.getByRole('button', { name: '复制日志' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(history + output));
  expect(terminalText(term)).toBe((history + output).trimEnd());
});

test('widening a full console keeps history that was still readable before the resize', async () => {
  const { term, resize, send, waitForOutput } = await openConsole('');
  await resize(235);
  await waitForPaint();
  for (let start = 0; start < 10050; start += 250) {
    const count = Math.min(250, 10050 - start);
    const lines = Array.from({ length: count }, (_, index) =>
      `${String(start + index).padStart(5, '0')} ${'x'.repeat(222)}\n`,
    );
    send('output', lines.join(''));
    await waitForOutput();
  }
  expect(term.buffer.active.length).toBe(10021);
  term.scrollToLine(100);
  const row = firstVisibleLine(term);
  expect(row).toMatch(/^00130 /);

  await resize(255);
  await waitForPaint();
  expect(firstVisibleLine(term)).toBe(row);
  expect(terminalText(term)).toContain(row);
});

test('widening retains the reading position within an older log line whose prefix was clipped', async () => {
  const longLine = Array.from({ length: 350 }, (_, index) => `${String(index).padStart(4, '0')}abcdefghijklm `).join('');
  const tail = Array.from({ length: 9980 }, (_, index) => `line ${String(index).padStart(4, '0')}\n`).join('');
  const { term, resize } = await openConsole(`${longLine}\n${tail}`);
  await resize(133);
  await waitForPaint();
  term.scrollToTop();
  const before = longLine.indexOf(firstVisibleLine(term).slice(0, 24));
  expect(before).toBeGreaterThan(155);

  await resize(155);
  await waitForPaint();
  const after = longLine.indexOf(firstVisibleLine(term).slice(0, 24));
  expect(after).toBeGreaterThanOrEqual(0);
  expect(Math.abs(before - after)).toBeLessThan(155);
  // The wider console has room for more of the line's beginning.
  expect(longLine.indexOf(term.buffer.active.getLine(0)!.translateToString(true).slice(0, 24))).toBeLessThan(before);
});

test('copy preserves terminal overwrites caused by carriage returns and backspaces', async () => {
  const { term, send, waitForOutput, writeText } = await openConsole('');
  send('output', 'download 10%\rdownload 90%\ncorrectX\b!\n');
  await waitForOutput();
  expect(terminalText(term)).toBe('download 90%\ncorrect!');

  fireEvent.click(screen.getByRole('button', { name: '复制日志' }));
  await waitFor(() => expect(writeText).toHaveBeenCalled());
  expect(writeText.mock.calls[0]?.[0]?.trimEnd()).toBe(terminalText(term));
});

test.each(['resize fence', 'queued replay'])('clearing after the %s leaves only subsequent live output', async (step) => {
  const history = `${'x'.repeat(145)} OLD`;
  const { term, resize, send, waitForOutput, writeText } = await openConsole(history);
  const checkInterleaved = afterNextTerminalWrite(term, step === 'resize fence' ? '' : history, () => {
    send('output', 'written before clear\n');
    fireEvent.click(screen.getByRole('button', { name: '清空屏幕' }));
    send('output', 'written after clear\n');
  });

  await resize(133);
  await waitForOutput();
  await waitForPaint();
  checkInterleaved();
  expect(terminalText(term)).toBe('written after clear');
  fireEvent.click(screen.getByRole('button', { name: '复制日志' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('written after clear\n'));
});

test.each(['unfinished', ''])('widening preserves the reading position while new lines arrive (tail: %j)', async (tail) => {
  const history = Array.from({ length: 100 }, (_, index) => `${String(index).padStart(3, '0')} ${'x'.repeat(140)}\n`).join('') + tail;
  const { term, resize, send } = await openConsole(history);
  await resize(133);
  await waitForPaint();
  term.scrollToLine(100);
  expect(firstVisibleLine(term)).toMatch(/^050 /);
  const output = ' new-1\nnew-2\n';
  const checkInterleaved = afterNextTerminalWrite(term, '', () => send('output', output));

  await resize(155);
  await waitForPaint();
  checkInterleaved();
  expect(firstVisibleLine(term)).toMatch(/^050 /);
  expect(terminalText(term)).toBe((history + output).trimEnd());
});

test('the bottom follows live output written after a resize replay was queued', async () => {
  const history = `${`${'x'.repeat(140)}\n`.repeat(100)}unfinished`;
  const { term, resize, send, waitForOutput } = await openConsole(history);
  const output = ' new-1\nnew-2\n';
  const checkInterleaved = afterNextTerminalWrite(term, history, () => send('output', output));

  await resize(133);
  await waitForOutput();
  await waitForPaint();
  checkInterleaved();
  expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY);
  expect(terminalText(term)).toBe((history + output).trimEnd());
});

test('an in-place resize does not pull the reader back down after they scroll up', async () => {
  const history = Array.from({ length: 100 }, (_, index) => `${String(index).padStart(3, '0')} ${'x'.repeat(140)}\n`).join('');
  const { term, resize } = await openConsole(history);
  const resizeTerminal = term.resize.bind(term);
  vi.spyOn(term, 'resize').mockImplementation((cols, rows) => {
    resizeTerminal(cols, rows);
    // Input received before the next paint should take precedence over following the bottom.
    requestAnimationFrame(() => {
      term.element!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -120 }));
      term.scrollToLine(100);
    });
  });

  await resize(133);
  await waitForPaint();
  expect(firstVisibleLine(term)).toMatch(/^050 /);
});

test('retained console output is bounded even for an oversized colored line', () => {
  const history = `\x1b[92m${'𠮷'.repeat(1_100_000)}\x1b[0m\r\n`;
  const transcript = appendConsoleTranscript({ text: history, lineBreaks: 1 }, 'recent output', 10_021, 2 * 1024 * 1024);
  expect(transcript.text.length).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(transcript.text.startsWith('𠮷')).toBe(true);
  expect(transcript.lineBreaks).toBe(1);
  expect(consoleTranscriptText(transcript)).toMatch(/𠮷\nrecent output$/u);
});

// The style the first line leaves on, then more lines than the console keeps, then a line still arriving.
const DROPPED_STYLE_HISTORY = `\x1b[31mPRE\n${'x\n'.repeat(CONSOLE_SCROLLBACK_ROWS + 2000)}AB`;

function lastRowStarting(term: Terminal, start: string): number {
  const buffer = term.buffer.active;
  for (let row = buffer.length - 1; row >= 0; row--) if (buffer.getLine(row)!.translateToString(true).startsWith(start)) return row;
  throw new Error(`no row starts with ${start}`);
}

test('a line rewritten after the oldest output was dropped starts from the style the console shows', async () => {
  const { term, send, waitForOutput } = await openConsole(DROPPED_STYLE_HISTORY);
  send('output', '\b\x1b[1mC\nNEXT\n');
  await waitForOutput();

  const native = await nativeTerminal(`${DROPPED_STYLE_HISTORY}\b\x1b[1mC\nNEXT\n`);
  const [row, nativeRow] = [lastRowStarting(term, 'AC'), lastRowStarting(native, 'AC')];
  for (const offset of [-1, 0, 1]) expect(rowStyles(term, row + offset).slice(0, 2)).toEqual(rowStyles(native, nativeRow + offset).slice(0, 2));
  native.dispose();
});

test('rebuilt at another width after the oldest output was dropped, the console keeps the style earlier lines left on', async () => {
  const { term, resize } = await openConsole(DROPPED_STYLE_HISTORY);
  await resize(133);

  const native = await nativeTerminal(DROPPED_STYLE_HISTORY);
  const [row, nativeRow] = [lastRowStarting(term, 'AB'), lastRowStarting(native, 'AB')];
  for (const offset of [-1, 0]) expect(rowStyles(term, row + offset).slice(0, 2)).toEqual(rowStyles(native, nativeRow + offset).slice(0, 2));
  native.dispose();
});

test('the lines after an oversized line cut short keep the style it left on', async () => {
  const output = `\x1b[31m${'a'.repeat(300_000)}\nnext\n`;
  const transcript = appendConsoleTranscript(EMPTY_CONSOLE_TRANSCRIPT, output, 10_021, 200_000);
  expect(transcript.text.length).toBeLessThanOrEqual(200_000);

  const replayed = await nativeTerminal(transcript.text);
  const native = await nativeTerminal(output);
  expect(rowStyles(replayed, lastRowStarting(replayed, 'next'))).toEqual(rowStyles(native, lastRowStarting(native, 'next')));
  replayed.dispose();
  native.dispose();
});

const clearButton = () => screen.getByRole('button', { name: '清空屏幕' });
const copyButton = () => screen.getByRole('button', { name: '复制日志' });

function numberedLines(count: number, width: number, digits = 3): string {
  return Array.from({ length: count }, (_, index) => `${String(index).padStart(digits, '0')} ${'x'.repeat(width)}\n`).join('');
}

test('growing only in height does not replay a full console', async () => {
  const history = Array.from({ length: 10050 }, (_, index) => `${String(index).padStart(5, '0')}\n`).join('');
  const { term, resize } = await openConsole(history);
  expect(term.buffer.active.length).toBe(10021);
  const write = vi.spyOn(term, 'write');

  await resize(155, 30);
  expect(write.mock.calls.map(([data]) => data)).not.toContain('\x1bc');
  expect(firstVisibleLine(term)).not.toBe('');
});

test('clearing the console keeps the line still being received', async () => {
  const { term, send, waitForOutput, writeText } = await openConsole('');
  send('output', 'old line\n[12:00:00 INFO]: Hel');
  fireEvent.click(clearButton());
  send('output', 'lo\n');
  await waitForOutput();

  expect(terminalText(term)).toBe('[12:00:00 INFO]: Hello');
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('[12:00:00 INFO]: Hello\n'));
});

test('a history snapshot over 2 Mi characters still fills the scrollback of a wide console', async () => {
  const { term, resize, send, waitForOutput } = await openConsole('');
  await resize(235);
  const history = numberedLines(10050, 222, 5);
  expect(history.length).toBeGreaterThan(2 * 1024 * 1024);

  send('history', history);
  await waitForOutput();
  expect(term.buffer.active.length).toBe(10021);
  expect(term.buffer.active.getLine(0)!.translateToString(true)).toMatch(/^00030 /);
});

test('a second resize before the first restore paints keeps the reading position', async () => {
  const { term, resize } = await openConsole(`${numberedLines(100, 140)}unfinished`);
  await resize(133);
  await waitForPaint();
  term.scrollToLine(100);
  expect(firstVisibleLine(term)).toMatch(/^050 /);

  // Hold the restore frames so the second resize runs while the first restore is still waiting.
  const frames: Array<FrameRequestCallback | undefined> = [];
  const { requestAnimationFrame: requestFrame, cancelAnimationFrame: cancelFrame } = globalThis;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames[id - 1] = undefined; });
  await resize(155);
  await resize(140);
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  vi.stubGlobal('cancelAnimationFrame', cancelFrame);
  for (const frame of frames) frame?.(performance.now());
  await waitForPaint();

  expect(firstVisibleLine(term)).toMatch(/^050 /);
});

test('scrolling right after a resize replay is not undone when the next frame paints', async () => {
  const history = `${numberedLines(100, 140)}unfinished`;
  const { term, resize } = await openConsole(history);
  await resize(133);
  await waitForPaint();
  const write = term.write.bind(term);
  vi.spyOn(term, 'write').mockImplementation((data, callback) => {
    if (data !== history) return write(data, callback);
    write(data, () => {
      callback?.();
      term.element!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -120 }));
      term.scrollToLine(40);
    });
  });

  await resize(155);
  await waitForPaint();
  expect(term.buffer.active.viewportY).toBe(40);
});

test('a carriage return in a wrapped line reads the same at every width', async () => {
  const resolved = `DONE${'x'.repeat(136)}TAIL`;
  const { term, resize, writeText } = await openConsole(`${'x'.repeat(140)}TAIL\rDONE\nunfinished`);
  expect(terminalText(term)).toBe(`${resolved}\nunfinished`);

  // The unfinished last line makes the narrower width replay the log.
  await resize(133);
  expect(terminalText(term)).toBe(`${resolved}\nunfinished`);
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${resolved}\nunfinished`));
});

test.each([
  ['the history ends on a carriage return', 'Downloading 50%\r', 'Downloading 60%\n', 'Downloading 60%'],
  ['the history ends on backspaces', 'Progress: 50%\b\b\b', '75%\n', 'Progress: 75%'],
  ['the live output starts with a carriage return', 'Progress 45%', '\rProgress 46%\rProgress 100%\n', 'Progress 100%'],
  ['the live output starts with backspaces', 'Loading |', '\b/\b-\bdone\n', 'Loading done'],
])('%s: live output finishing the last history line overwrites it', async (_name, tail, output, line) => {
  const { term, send, waitForOutput, writeText } = await openConsole(`earlier\n${tail}`);
  send('output', output);
  await waitForOutput();

  expect(terminalText(term)).toBe(`earlier\n${line}`);
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`earlier\n${line}\n`));
});

test('a colored line rewritten by a carriage return keeps the color of the text left showing', async () => {
  const { term, send, waitForOutput } = await openConsole('');
  send('output', '\x1b[33mwaiting\x1b[0m\r\x1b[32mdone\x1b[0m\n');
  await waitForOutput();

  expect(terminalText(term)).toBe('doneing');
  const line = term.buffer.active.getLine(0)!;
  expect([line.getCell(0)!.getFgColor(), line.getCell(4)!.getFgColor()]).toEqual([2, 3]);
});

test('copying a log with carriage returns writes to the clipboard within the click', async () => {
  const { send, waitForOutput, writeText } = await openConsole('');
  send('output', 'download 10%\rdownload 90%\n');
  await waitForOutput();

  fireEvent.click(copyButton());
  expect(writeText).toHaveBeenCalledWith('download 90%\n');
});

test.each([
  ['\x1b[mplain', 'plain'],
  ['\x1b[38:2::255:0:0mred\x1b[m', 'red'],
  ['\x1b[32mOK\x1b(B\x1b[m', 'OK'],
  ['a\x1b=b', 'ab'],
  ['\x1b]0;title\x07Done', 'Done'],
  ['\x1b]0;title\x1b\\Done', 'Done'],
  ['\x1bP+q544e\x1b\\Done', 'Done'],
  ['lone\x1b', 'lone'],
  ['x\x1b[Ky', 'xy'],
  ['\x1b[>4;2mkeys', 'keys'],
  ['\u009b2Jcleared', 'cleared'],
  ['\u009b31mred\u009b0m', 'red'],
  ['\u009d0;title\u009cDone', 'Done'],
  ['up\u008dline', 'upline'],
])('the console shows and copies %j without other control sequences', (line, visible) => {
  const shown = colorizeConsoleLine(line);
  expect(shown.replace(/\x1b\[[0-9;:]*m/g, '')).toBe(visible);
  expect(consoleTranscriptText({ text: `${shown}\n`, lineBreaks: 1 })).toBe(`${visible}\n`);
});

test('a history line wider than the console and rewritten by live output reads the same on screen and when copied', async () => {
  const { term, resize, send, waitForOutput, writeText } = await openConsole(`earlier\n${'x'.repeat(140)}50%\r`);
  await resize(133);
  send('output', 'DONE\n');
  await waitForOutput();

  const line = `DONE${'x'.repeat(136)}50%`;
  expect(terminalText(term)).toBe(`earlier\n${line}`);
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`earlier\n${line}\n`));
});

test('widening in place keeps the reading position after the browser reports the clamped scroll', async () => {
  const { term, resize } = await openConsole(numberedLines(100, 140));
  await resize(133);
  await waitForPaint();
  term.scrollToLine(100);
  expect(firstVisibleLine(term)).toMatch(/^050 /);

  const frames: FrameRequestCallback[] = [];
  const { requestAnimationFrame: requestFrame } = globalThis;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  await resize(155);
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  // The browser reports the scroll from the shrunken scroll area before it runs frame callbacks, and xterm follows it.
  term.scrollToBottom();
  for (const frame of frames) frame(performance.now());

  expect(firstVisibleLine(term)).toMatch(/^050 /);
});

test('widening after the console grew taller still brings back history dropped at the narrow width', async () => {
  const history = numberedLines(5200, 141, 5);
  const { term, resize } = await openConsole(history);
  await resize(133);
  await resize(133, 30);
  await resize(155, 30);

  expect(terminalText(term)).toBe(history.trimEnd());
});

test('styles built up from several sequences stay with the text a carriage return leaves showing', async () => {
  const { term, send, waitForOutput } = await openConsole('');
  send('output', '\x1b[1m\x1b[33mwaiting\r\x1b[32mdo\x1b[0m\n');
  await waitForOutput();

  expect(terminalText(term)).toBe('doiting');
  const line = term.buffer.active.getLine(0)!;
  expect([0, 2].map((column) => line.getCell(column)!.getFgColor())).toEqual([2, 3]);
  expect([0, 2].map((column) => Boolean(line.getCell(column)!.isBold()))).toEqual([true, true]);
});

test.each([
  ['one color set again and again', '\x1b[31mx'.repeat(20_000)],
  ['codes the console ignores', Array.from({ length: 20_000 }, (_, index) => `\x1b[${1000 + index}mx`).join('')],
])('a line of %s rewritten by a carriage return is resolved in linear time', (_name, text) => {
  const start = performance.now();
  const shown = colorizeConsoleLine(`${text}\ry`);

  expect(performance.now() - start).toBeLessThan(1000);
  expect(shown.replace(/\x1b\[[0-9;:]*m/g, '')).toBe(`y${'x'.repeat(19_999)}`);
});

test('a line rewritten by a carriage return keeps the colors it inherited from the line before', async () => {
  const { term, send, waitForOutput } = await openConsole('');
  send('output', '\x1b[31mfirst\n\x1b[1mload 10%\rload 20%\n\x1b[0m');
  await waitForOutput();

  expect(terminalText(term)).toBe('first\nload 20%');
  const cell = term.buffer.active.getLine(1)!.getCell(0)!;
  expect([cell.getFgColor(), Boolean(cell.isBold())]).toEqual([1, true]);
});

test('a colored history line finished by live output is extended without rebuilding the console', async () => {
  const { term, send, waitForOutput, writeText } = await openConsole('earlier\n[12:00:00 INFO]: Hel');
  const write = vi.spyOn(term, 'write');
  send('output', 'lo\n');
  await waitForOutput();

  expect(write.mock.calls.some(([data]) => String(data).startsWith('\x1bc'))).toBe(false);
  expect(terminalText(term)).toBe('earlier\n[12:00:00 INFO]: Hello');
  expect(term.buffer.active.getLine(1)!.getCell(20)!.getFgColor()).toBe(10);
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('earlier\n[12:00:00 INFO]: Hello\n'));
});

test.each([
  ['a color', 'x\x1b[3', '1mred\x1b[0m\n', 'xred'],
  ['a title', 'x\x1b]0;ti', 'tle\x07Done\n', 'xDone'],
  ['a screen switch', 'x\x1b[?1049', 'hy\n', 'xy'],
])('a history snapshot that ends inside %s shows none of it, before or after live output completes it', async (_name, tail, rest, line) => {
  const { term, send, waitForOutput, writeText } = await openConsole(`earlier\n${tail}`);
  expect(terminalText(term)).toBe('earlier\nx');

  send('output', rest);
  await waitForOutput();
  expect(term.buffer.active.type).toBe('normal');
  expect(terminalText(term)).toBe(`earlier\n${line}`);
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`earlier\n${line}\n`));
});

test('a color split by the history snapshot after a reconnect shows none of it, and applies once live output completes it', async () => {
  const { term, reconnect, send, waitForOutput } = await openConsole('earlier\n');
  await reconnect('earlier\nx\x1b[3');
  send('output', '1mred\x1b[0m\n');
  await waitForOutput();

  const text = terminalText(term);
  expect(text).toContain('已重新连接');
  expect(text.startsWith('earlier\nx')).toBe(true);
  expect(text.endsWith('red')).toBe(true);
  // Neither half of the color code shows as text.
  expect(text).not.toContain('3');
  expect(text).not.toContain('1m');
  const buffer = term.buffer.active;
  const row = Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)!)
    .find((line) => line.translateToString(true).includes('red'))!;
  expect(row.getCell(row.translateToString(true).indexOf('red'))!.getFgColor()).toBe(1);
});

test('a color split by the end of a history snapshot applies once live output completes it', async () => {
  const { term, send, waitForOutput } = await openConsole('earlier\nx\x1b[3');
  send('output', '1mred\x1b[0m\n');
  await waitForOutput();
  expect(term.buffer.active.getLine(1)!.getCell(1)!.getFgColor()).toBe(1);
});

test.each(['without', 'during'])('rebuilding the console for a rewritten history line keeps the reader where they were, %s a resize', async (timing) => {
  const { term, resize, send, waitForOutput } = await openConsole(`${numberedLines(100, 140)}Progress 45%`);
  term.scrollToLine(50);
  expect(firstVisibleLine(term)).toMatch(/^050 /);

  if (timing === 'during') {
    const checkInterleaved = afterNextTerminalWrite(term, '', () => send('output', '\rProgress 100%\n'));
    await resize(133);
    checkInterleaved();
  } else {
    send('output', '\rProgress 100%\n');
  }
  await waitForOutput();
  await waitForPaint();

  expect(firstVisibleLine(term)).toMatch(/^050 /);
  expect(terminalText(term).endsWith('\n099 ' + 'x'.repeat(140) + '\nProgress 100%')).toBe(true);
});

/** A terminal that has shown raw output as xterm itself does, with no coloring or rewriting by the console. */
async function nativeTerminal(data: string): Promise<Terminal> {
  const native = new Terminal({ cols: 155, rows: 21, convertEol: true });
  await new Promise<void>((resolve) => native.write(data, resolve));
  return native;
}

/**
 * Each column of a row: the characters drawn there, how many columns they take, their colors and the attributes the
 * console keeps. A column xterm leaves empty, such as the half of a wide character written over, reads as the space the
 * console writes there, which looks the same.
 */
function rowStyles(term: Terminal, row = 0) {
  const line = term.buffer.active.getLine(row)!;
  return Array.from({ length: term.cols }, (_, column) => {
    const cell = line.getCell(column)!;
    // xterm's cells also carry how an underline is drawn, which its public type leaves out.
    const underline = cell as unknown as {
      getUnderlineStyle(): number;
      getUnderlineColorMode(): number;
      getUnderlineColor(): number;
    };
    return [
      cell.getChars() || ' ', cell.getWidth(), cell.getFgColorMode(), cell.getFgColor(), cell.getBgColorMode(),
      cell.getBgColor(), cell.isBold(), cell.isDim(), cell.isItalic(), cell.isUnderline(), cell.isBlink(),
      cell.isInverse(), cell.isInvisible(), cell.isStrikethrough(), cell.isOverline(), underline.getUnderlineStyle(),
      underline.getUnderlineColorMode(), underline.getUnderlineColor(),
    ];
  });
}

/** Sends output to the console and checks its first `rows` rows against what xterm shows for the raw output. */
async function expectStylesAsXtermShows(output: string, rows = 1) {
  const { term, send, waitForOutput } = await openConsole('');
  send('output', output);
  await waitForOutput();

  const native = await nativeTerminal(output);
  for (let row = 0; row < rows; row++) expect(rowStyles(term, row)).toEqual(rowStyles(native, row));
  native.dispose();
}

test.each([
  '\x1b[38;05;1mAB\r\x1b[22mC',
  '\x1b[38;05;8mA\x1b[31mB\rC',
  '\x1b[38;5mA\x1b[1mB\rC',
  '\x1b[48;2;255mA\x1b[4mB\rC',
  '\x1b[38mA\x1b[1mB\rC',
  '\x1b[38;7;1;2;3;4;9mA\x1b[39mB\rC',
  '\x1b[38;5;1000000000000000000000mAB\rC',
  '\x1b[48;2;1000000000000000000000;0;0mAB\rC',
  '\x1b[38;5:42;1mAB\rC',
  '\x1b[38;2;255:0:0;1mAB\rC',
  '\x1b[48;2:1:2:3:4;4mAB\rC',
  '\x1b[38;2;1;2;3:8mAB\rC',
  '\x1b[48;5;7mA\x1b[48:3mB\rC',
  '\x1b[38:2mA\x1b[38:9mB\rC',
  '\x1b[38;5;1mA\x1b[38:5:42mB\rC',
])('extended colors rewritten by a carriage return keep the styles xterm shows: %j', async (line) => {
  // Whatever the panel writes back stays a color sequence.
  expect(colorizeConsoleLine(line).replace(/\x1b\[[0-9;:]*m/g, '')).not.toContain('\x1b');
  await expectStylesAsXtermShows(`${line}\n`);
});

test.each([
  `\x1b[4${':'.repeat(31)};38;5:42;1mAB\rC`,
  `\x1b[4${':'.repeat(32)};38;5:42;1mAB\rC`,
  `\x1b[${'0;'.repeat(31)}8mAB\rC`,
  `\x1b[${'0;'.repeat(32)}8mAB\rC`,
  `\x1b[4mA\x1b[1${':'.repeat(32)}m\x1b[4:0mB\rC`,
])('styles rewritten by a carriage return are read only as far as xterm reads a sequence: %j', async (line) => {
  await expectStylesAsXtermShows(`${line}\n`);
});

test.each([
  '中Q\r\x1b[41mX',
  'X中Q\b\b\x1b[41mY',
])('the other half of a wide character written over takes the style written with, as in xterm: %j', async (line) => {
  await expectStylesAsXtermShows(`${line}\n`);
});

test('the columns a tab skips in a line rewritten by a carriage return stay as blank as xterm leaves them', async () => {
  await expectStylesAsXtermShows('\x1b[41;4mAB\tC\rX\n');
});

test('once the console scrolls, the columns a tab skips keep the background the line started with, as in xterm', async () => {
  // xterm starts each line it scrolls in with the background in use at the line break.
  await expectStylesAsXtermShows(`${'x\n'.repeat(25)}\x1b[44mPRE\n\x1b[4mAB\tC\rX\n`, 27);
});

test('rapid blink, which xterm does not draw, leaves blink on in a line rewritten by a carriage return', async () => {
  await expectStylesAsXtermShows('\x1b[5mA\x1b[6mB\rC\n');
});

test.each([
  '\x1b[48;5;7mPRE\nAB\r\x1b[48:3;1mC\nNEXT\n',
  '\x1b[44mPRE\nAB\r\x1b[31mC\nNEXT\n',
])('a line rewritten by a carriage return keeps the colors of the line before where it turns its own off: %j', async (output) => {
  await expectStylesAsXtermShows(output, 3);
});

test.each([
  '\x1b[31mPRE\nAB\r\x1b[32mC\nNEXT\n',
  '\x1b[2mPRE\nAB\r\x1b[1mC\nNEXT\n',
  '\x1b[1mPRE\nAB\r\x1b[1mC\nNEXT\n',
  '\x1b[31mPRE\nAB\r\x1b[0mC\nNEXT\n',
  '\x1b[4;58;5;2mPRE\nAB\r\x1b[24mC\nNEXT\n',
])('a line rewritten by a carriage return shows the styles earlier lines left on where xterm does: %j', async (output) => {
  await expectStylesAsXtermShows(output, 3);
});

test.each([
  ['\x1b[31mPRE\nAB\r\x1b[1mC', 'D\n'],
  ['\x1b[31mPRE\nAB\r\x1b[32mC', '\nNEXT\n'],
])('a rewritten line a history snapshot ends on starts from the style earlier lines left on, before and after the rest arrives: %j', async (history, rest) => {
  const { term, send, waitForOutput } = await openConsole(history);
  await waitForOutput();
  const shown = await nativeTerminal(history);
  for (const row of [0, 1, 2]) expect(rowStyles(term, row)).toEqual(rowStyles(shown, row));
  shown.dispose();

  send('output', rest);
  await waitForOutput();
  const native = await nativeTerminal(`${history}${rest}`);
  for (const row of [0, 1, 2]) expect(rowStyles(term, row)).toEqual(rowStyles(native, row));
  native.dispose();
});

test.each(['4:', '4::3', '4:0', '4:00', '4:1', '4:5', '4:6', '4:0003', `4:${'9'.repeat(12)}`])(
  'an underline style earlier lines left on reads as xterm draws it in a rewritten line: %j',
  async (underline) => {
    await expectStylesAsXtermShows(`\x1b[${underline}mPRE\nAB\r\x1b[31mC\n`, 2);
  },
);

test('an underline a carriage return leaves without its later color keeps the color xterm draws it in', async () => {
  await expectStylesAsXtermShows('\x1b[31;4mAB\x1b[58;5;2m\rC\n');
});

test.each([
  ['', '\x1b[31;4;7mPRE\nAB\tC\rX\n', 2],
  ['once the console scrolls ', `${'x\n'.repeat(25)}\x1b[44;4mPRE\n\x1b[41mAB\tC\rX\n`, 27],
])('%safter a line that left styles on, the columns a tab skips look as xterm leaves them', async (_when, output, rows) => {
  await expectStylesAsXtermShows(output, rows);
});

test('a line rewritten after a notice from the panel starts from the style the notice leaves, as plain text does', async () => {
  const { term, send, waitForOutput } = await openConsole('');
  send('output', '\x1b[31mred\n');
  send('error', 'failed');
  send('output', 'plain\nAB\r\x1b[1mC\n');
  await waitForOutput();

  const rows = Array.from({ length: 5 }, (_, row) => rowStyles(term, row));
  const plain = rows.findIndex((row) => row[0][0] === 'p');
  // The notice ends on the default style, so neither line after it is red.
  expect(rows[plain][0][2]).toBe(0);
  expect(rows[plain + 1].slice(0, 2).map((cell) => [cell[0], cell[2], Boolean(cell[6])])).toEqual([['C', 0, true], ['B', 0, false]]);
});

test('a line rewritten after the screen is cleared starts from the default style the clear leaves', async () => {
  const { term, send, waitForOutput } = await openConsole('');
  send('output', '\x1b[31mred\n');
  await waitForOutput();
  fireEvent.click(clearButton());
  send('output', 'plain\nAB\r\x1b[1mC\n');
  await waitForOutput();

  const rows = Array.from({ length: 3 }, (_, row) => rowStyles(term, row));
  const plain = rows.findIndex((row) => row[0][0] === 'p');
  expect(rows[plain][0][2]).toBe(0);
  expect(rows[plain + 1].slice(0, 2).map((cell) => [cell[0], cell[2], Boolean(cell[6])])).toEqual([['C', 0, true], ['B', 0, false]]);
});

test('bold switched off and on again stays where xterm shows it after a carriage return', async () => {
  const { term, send, waitForOutput } = await openConsole('');
  send('output', '\x1b[1mA\x1b[22mB\x1b[1mC\rD\n');
  await waitForOutput();

  expect(terminalText(term)).toBe('DBC');
  const line = term.buffer.active.getLine(0)!;
  expect([0, 1, 2].map((column) => Boolean(line.getCell(column)!.isBold()))).toEqual([true, false, true]);
});

test.each([
  'Loading 10%\r完成',
  '中文abc\rXY',
  '中文\rX',
  'ab\b\b中',
  'éx\rY',
  'ก้X\rY',
  'שׁX\rY',
  '้้AX\rY',
  'e\x7f́X\rY',
  'A\x1b[10ḿ\rB',
  'A\x1b[10ḿ',
  'A\x1b[10ḿ̂',
  'A\x1b[10ḿ\x07',
  'A\x7f́',
  '中\rX',
  'a中\ra\x1b[10m̂',
])('wide and combining characters, written over or not, read on screen and when copied as xterm shows them: %j', async (line) => {
  const { term, send, waitForOutput, writeText } = await openConsole('');
  send('output', `${line}\n`);
  await waitForOutput();

  const native = await nativeTerminal(`${line}\n`);
  const expected = terminalText(native);
  expect(terminalText(term)).toBe(expected);
  // The text alone does not show a mark that stands in a column of its own.
  expect(rowStyles(term)).toEqual(rowStyles(native));
  native.dispose();
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${expected}\n`));
});

test.each([
  '\x1b[31m中\x1b[39m\rX',
  '\x1b[41m中\x1b[49m\rX',
  '\x1b[1;2;3;5;7;9;53m中\x1b[22;23;25;27;29;55m\rX',
  '\x1b[8m中\x1b[28m\rX',
  '\x1b[4m中\x1b[24m\rX',
  '\x1b[4m中\x1b[4:0m\rX',
  '\x1b[31mPRE\x1b[39m\n中\rX',
  '\x1b[41mPRE\x1b[49m\n中\rX',
  '\x1b[59m中\rX',
  '\x1b[58;5;2m中\rX',
])('a wide character written over half with styles turned off again, or only an underline color, reads on screen and when copied as xterm shows it: %j', async (output) => {
  const { term, send, waitForOutput, writeText } = await openConsole('');
  send('output', `${output}\n`);
  await waitForOutput();

  const native = await nativeTerminal(`${output}\n`);
  const expected = terminalText(native);
  expect(terminalText(term)).toBe(expected);
  for (const row of [0, 1]) expect(rowStyles(term, row)).toEqual(rowStyles(native, row));
  native.dispose();
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${expected}\n`));
});

test('vertical tab and form feed start a new line on screen and in copied text', async () => {
  const { term, send, waitForOutput, writeText } = await openConsole('');
  send('output', 'top\x0bmiddle\x0cbottom\n');
  await waitForOutput();

  expect(terminalText(term)).toBe('top\nmiddle\nbottom');
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('top\nmiddle\nbottom\n'));
});

// About 1.5 s alone, but it has run past the default 5 s on a CI runner busy with the rest of the suite.
test('widening a full console of densely colored lines keeps the history that was readable before', async () => {
  const { term, resize, send, waitForOutput, writeText } = await openConsole('');
  await resize(133);
  // 146 visible columns in 70 colored pieces: about 500 characters for two rows at this width.
  const line = (index: number) => `${String(index).padStart(5, '0')} ${Array.from({ length: 70 }, (_, piece) => `\x1b[3${piece % 8}mxx`).join('')}\x1b[0m\n`;
  for (let start = 0; start < 5200; start += 200) {
    send('output', Array.from({ length: 200 }, (_, index) => line(start + index)).join(''));
    await waitForOutput();
  }
  // One short line after the two-row ones leaves the oldest row holding the end of a line whose beginning was dropped.
  send('output', 'end\n');
  await waitForOutput();
  const oldestLine = () => {
    const buffer = term.buffer.active;
    for (let row = 0; row < buffer.length; row++) {
      const text = buffer.getLine(row)!;
      if (!text.isWrapped) return Number(text.translateToString(true).slice(0, 5));
    }
    return NaN;
  };
  expect(term.buffer.active.getLine(0)!.isWrapped).toBe(true);
  const before = oldestLine();

  await resize(155);
  expect(oldestLine()).toBeLessThanOrEqual(before);
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalled());
  expect(writeText.mock.calls[0][0]).toContain(`\n${String(before).padStart(5, '0')} `);
}, 20_000);

test('output keeps arriving after a resize fails', async () => {
  const { term, reportResize, send, waitForOutput } = await openConsole('before\n');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failure = new Error('layout failed');
  vi.mocked(FitAddon.prototype.proposeDimensions).mockImplementationOnce(() => { throw failure; });

  reportResize();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await waitForOutput();
  send('output', 'after\n');
  await waitForOutput();

  expect(terminalText(term)).toBe('before\nafter');
  expect(logged).toHaveBeenCalledWith(failure);
});

test('output keeps arriving after the console fails to fit while it is rebuilt', async () => {
  const { term, reportResize, send, waitForOutput } = await openConsole('before\nunfinished');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failure = new Error('layout failed');
  // Wider, so the line still arriving makes the console rebuild, but the fit during the rebuild fails.
  vi.mocked(FitAddon.prototype.proposeDimensions).mockImplementation(() => ({ cols: 170, rows: 21 }));
  vi.spyOn(FitAddon.prototype, 'fit').mockImplementationOnce(() => { throw failure; });

  reportResize();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await waitForOutput();
  send('output', ' done\nafter\n');
  await waitForOutput();

  expect(terminalText(term)).toBe('before\nunfinished done\nafter');
  expect(logged).toHaveBeenCalledWith(failure);
});
