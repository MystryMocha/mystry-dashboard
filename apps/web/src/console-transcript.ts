import { stripConsoleStyles, styleLeftOnBy, withoutTrailingLoneMark } from './console-colorize';

// Only a memory bound, for lines with unusually many color codes: a full scrollback of plain log lines takes a fraction of it.
const MAX_TRANSCRIPT_CHARS = 8 * 1024 * 1024;
const TRIM_LINES = 1000;
const TRIM_BATCH = 64 * 1024;

/** Console output as written, which the console is rebuilt and copied from, with the number of line breaks in it. */
export type ConsoleTranscript = { readonly text: string; readonly lineBreaks: number };

export const EMPTY_CONSOLE_TRANSCRIPT: ConsoleTranscript = { text: '', lineBreaks: 0 };

export function countLineBreaks(text: string, end = text.length): number {
  let count = 0;
  for (let index = text.indexOf('\n'); index !== -1 && index < end; index = text.indexOf('\n', index + 1)) count++;
  return count;
}

/** The index just past the `count`th line break. */
function afterLineBreaks(text: string, count: number): number {
  let index = -1;
  while (count-- > 0) index = text.indexOf('\n', index + 1);
  return index + 1;
}

// The output from `start` on, for a console that is reset before it: it starts with the style the output before `start`
// left on, which the lines after were colorized from.
function keptFrom(text: string, start: number): string {
  return styleLeftOnBy(text.slice(0, start)) + text.slice(start);
}

/**
 * Appends output and drops the oldest lines beyond `maxLines`. Every line takes at least one row, so keeping as many lines
 * as the terminal has rows leaves a replay or a copy never with less than the screen, however many color codes a line has.
 */
export function appendConsoleTranscript(
  transcript: ConsoleTranscript,
  output: string,
  maxLines: number,
  maxChars = MAX_TRANSCRIPT_CHARS,
): ConsoleTranscript {
  let text = transcript.text + output;
  let lineBreaks = transcript.lineBreaks + countLineBreaks(output);
  // Trim in batches to avoid flattening the whole string on each write.
  if (lineBreaks > maxLines + TRIM_LINES) {
    text = keptFrom(text, afterLineBreaks(text, lineBreaks - maxLines));
    lineBreaks = maxLines;
  }
  if (text.length <= maxChars) return { text, lineBreaks };

  // Prefer a line boundary so styling stays intact.
  const cutoff = text.length - maxChars + TRIM_BATCH;
  const lineEnd = text.indexOf('\n', cutoff);
  if (lineEnd !== -1 && lineEnd - cutoff <= TRIM_BATCH) {
    return { text: keptFrom(text, lineEnd + 1), lineBreaks: lineBreaks - countLineBreaks(text, lineEnd + 1) };
  }

  // A single oversized line may have no nearby boundary. Remove its color codes before cutting it, and give the lines
  // after it the style it left on.
  const lineStart = text.lastIndexOf('\n', cutoff - 1) + 1;
  const end = lineEnd === -1 ? text.length : lineEnd;
  const prefix = stripConsoleStyles(text.slice(lineStart, end));
  const tail = keptFrom(text, end);
  return {
    text: prefix.slice(Math.max(0, prefix.length + tail.length - maxChars + TRIM_BATCH)).replace(/^[\uDC00-\uDFFF]/, '') + tail,
    lineBreaks: lineBreaks - countLineBreaks(text, lineStart),
  };
}

// Carriage returns and backspaces were applied as each line was colorized, so only line breaks are left to keep.
export function consoleTranscriptText(transcript: ConsoleTranscript): string {
  const lines = transcript.text.replace(/[^\n]+/g, (line) => withoutTrailingLoneMark(line));
  return stripConsoleStyles(lines).replace(/\r\n/g, '\n').replace(/[\x00-\x07\x0b\x0c\x0e-\x1f\x7f]/g, '');
}
