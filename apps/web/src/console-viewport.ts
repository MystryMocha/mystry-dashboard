import type { IBuffer, IBufferLine } from '@xterm/xterm';

export type ConsoleViewportAnchor = { linesAfter: number; columnsToEnd: number };

export function countConsoleLineBreaks(buffer: IBuffer, afterRow = 0): number {
  let count = 0;
  const cursor = buffer.baseY + buffer.cursorY;
  for (let row = afterRow + 1; row <= cursor; row++) {
    if (!buffer.getLine(row)?.isWrapped) count++;
  }
  return count;
}

function wrappedColumns(line: IBufferLine, next: IBufferLine, columns: number): number {
  const last = line.getCell(columns - 1);
  // A wide character that did not fit leaves an unused cell at the end of the previous row.
  return last?.getWidth() === 1 && !last.getChars() && next.getCell(0)?.getWidth() === 2
    ? columns - 1
    : columns;
}

function columnsToLineEnd(buffer: IBuffer, start: number, columns: number): number {
  let row = start;
  let count = 0;
  for (let next = buffer.getLine(row + 1); next?.isWrapped; next = buffer.getLine(row + 1)) {
    count += wrappedColumns(buffer.getLine(row)!, next, columns);
    row++;
  }
  return count + lastRowColumns(buffer.getLine(row)!, columns);
}

function lastRowColumns(line: IBufferLine, columns: number): number {
  for (let column = columns - 1; column >= 0; column--) {
    const cell = line.getCell(column);
    if (cell?.getChars()) return column + cell.getWidth();
  }
  return 0;
}

export function captureConsoleViewport(buffer: IBuffer, columns: number): ConsoleViewportAnchor | null {
  const top = buffer.viewportY;
  if (top === buffer.baseY) return null;

  // The end of the logical line stays the same even if scrollback clips its beginning.
  return { linesAfter: countConsoleLineBreaks(buffer, top), columnsToEnd: columnsToLineEnd(buffer, top, columns) };
}

export function locateConsoleViewport(buffer: IBuffer, columns: number, anchor: ConsoleViewportAnchor): number {
  let remaining = anchor.linesAfter;
  let row = buffer.baseY + buffer.cursorY;
  for (; row > 0; row--) {
    if (buffer.getLine(row)?.isWrapped) continue;
    if (remaining === 0) break;
    remaining--;
  }
  if (remaining > 0) return 0;

  let offset = columnsToLineEnd(buffer, row, columns) - anchor.columnsToEnd;
  for (let next = buffer.getLine(row + 1); next?.isWrapped; next = buffer.getLine(row + 1)) {
    const width = wrappedColumns(buffer.getLine(row)!, next, columns);
    if (offset < width) break;
    offset -= width;
    row++;
  }
  return Math.min(row, buffer.baseY);
}
