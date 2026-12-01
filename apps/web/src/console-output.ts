import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import {
  appendConsoleTranscript,
  consoleTranscriptText,
  countLineBreaks,
  EMPTY_CONSOLE_TRANSCRIPT,
  type ConsoleTranscript,
} from './console-transcript';
import { captureConsoleViewport, countConsoleLineBreaks, locateConsoleViewport, type ConsoleViewportAnchor } from './console-viewport';

export const CONSOLE_SCROLLBACK_ROWS = 10_000;
const RESIZE_SETTLE_MS = 100;
// Input that can move the console's scroll position: the wheel, a touch, paging keys and the scrollbar.
const READER_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End']);
// An in-band reset goes through xterm's write queue, after any already queued output.
const RESET_TERMINAL = '\x1bc';

type Write = (text: string, callback?: () => void) => void;
type TerminalWrite = { text: string; callback?: () => void };

function scrollsConsole(event: Event): boolean {
  if (event instanceof KeyboardEvent) return SCROLL_KEYS.has(event.key);
  // A click on the text selects it. Only the scrollbar, which belongs to the viewport element, scrolls.
  if (event.type === 'mousedown') return event.target instanceof Element && event.target.classList.contains('xterm-viewport');
  return true;
}

export type ConsoleOutput = {
  /** Shows live output. */
  write: (text: string) => void;
  /** Shows a history snapshot, which can end on `openLine`: a line whose rest arrives as live output. */
  writeSnapshot: (text: string, openLine: string) => void;
  /** Runs once everything written so far has been parsed. */
  afterWrites: (callback: () => void) => void;
  /** A half-received line stays pending so it still arrives whole, including the part a history snapshot showed. */
  clear: () => void;
  getText: () => string;
  dispose: () => void;
};

/**
 * What the console shows, the transcript it is rebuilt and copied from, and the reader's place in it, kept in step as the
 * console changes size. xterm can drop old rows when lines wrap and does not reflow the line the cursor is on, so a resize
 * that would lose output rebuilds the console from the transcript instead. `onRebuilt` runs after each rebuild.
 */
export function createConsoleOutput(term: Terminal, fit: FitAddon, element: HTMLElement, onRebuilt: () => void): ConsoleOutput {
  let disposed = false;
  let transcript = EMPTY_CONSOLE_TRANSCRIPT;
  // The end of the transcript already shown for a line still arriving, which a history snapshot can end on.
  let openLine = '';
  let deferredWrites: TerminalWrite[] | undefined;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  let viewportRevision = 0;
  // Counts resets as they are queued, so a resize can tell that one is waiting behind it.
  let queuedResets = 0;
  let pendingRestore: { apply: () => void; cancel: () => void } | undefined;
  // Set by the reader's own input, which the replay's scroll events cannot imitate.
  let readerScrolled = false;

  // Written ahead of any deferred writes, which arrived after the snapshot being rebuilt from. Every write reaches xterm
  // here: a callback that throws would stop xterm's write queue for good, so its error is reported instead.
  const writeNow: Write = (text, callback) => term.write(text, callback && (() => {
    try {
      callback();
    } catch (error) {
      console.error(error);
    }
  }));
  const writeTerminal: Write = (text, callback) => {
    if (deferredWrites) deferredWrites.push({ text, callback });
    else writeNow(text, callback);
  };

  const append = (base: ConsoleTranscript, text: string) => {
    transcript = appendConsoleTranscript(base, text, CONSOLE_SCROLLBACK_ROWS + term.rows);
  };

  const restoreViewport = (anchor: ConsoleViewportAnchor | null, revision: number) => {
    if (disposed || revision !== viewportRevision || readerScrolled) return;

    const buffer = term.buffer.active;
    const row = anchor ? locateConsoleViewport(buffer, term.cols, anchor) : buffer.baseY;
    // The marker keeps the row aligned if live output trims scrollback before the next frame.
    const marker = anchor ? term.registerMarker(row - buffer.baseY - buffer.cursorY) : undefined;
    const scroll = () => {
      // Scrolling by the reader takes precedence over the position kept for them.
      if (readerScrolled) return;
      if (anchor) term.scrollToLine(Math.max(0, marker?.line ?? row));
      else term.scrollToBottom();
    };
    const cancel = () => {
      cancelAnimationFrame(frame);
      marker?.dispose();
      pendingRestore = undefined;
    };
    const apply = () => {
      scroll();
      cancel();
    };
    scroll();
    // A shrinking scroll area makes the browser clamp it and report a scroll on the next frame, which xterm follows.
    // Set the position again after that.
    const frame = requestAnimationFrame(apply);
    pendingRestore = { apply, cancel };
  };

  // The reader's place before the console changes, which is kept unless they scroll from here on.
  // It counts lines up from the end, which `addedLines` of output written along with the change move down.
  const captureViewport = (addedLines = 0) => {
    // A restore still waiting for its frame holds the position to keep. Apply it before reading the viewport.
    pendingRestore?.apply();
    const position = captureConsoleViewport(term.buffer.active, term.cols);
    readerScrolled = false;
    return { anchor: position && { ...position, linesAfter: position.linesAfter + addedLines }, revision: ++viewportRevision };
  };

  // Rebuilds the console from `text` through `write`, keeping the reader where they were. `beforeText` runs on the reset.
  const rebuild = (write: Write, text: string, addedLines: number, beforeText?: () => void) => {
    let kept: ReturnType<typeof captureViewport> | undefined;
    // Read the position once everything before has been parsed.
    write('', () => {
      if (!disposed) kept = captureViewport(addedLines);
    });
    write(RESET_TERMINAL, beforeText && (() => {
      if (!disposed) beforeText();
    }));
    write(text, () => {
      if (disposed || !kept) return;
      restoreViewport(kept.anchor, kept.revision);
      onRebuilt();
    });
  };

  const writeOutput = (text: string, isSnapshot: boolean) => {
    if (!text) return;
    const shown = openLine;
    openLine = '';
    if (shown && !text.startsWith(shown)) {
      // The rest of the line rewrote or recolored what was shown. Only the whole line reads right at every width.
      append({ text: transcript.text.slice(0, -shown.length), lineBreaks: transcript.lineBreaks }, text);
      queuedResets++;
      rebuild(writeTerminal, transcript.text, countLineBreaks(text));
      return;
    }
    const rest = text.slice(shown.length);
    if (!rest) return;
    append(transcript, rest);
    // A snapshot can end mid-line and need replay on the next resize. Start with exactly what is available for that replay.
    writeTerminal(isSnapshot ? transcript.text : rest);
  };

  // Whether resizing to `cols` has to rebuild the console from the snapshot instead of letting xterm reflow it.
  const needsReplay = (snapshot: ConsoleTranscript, cols: number) => {
    const buffer = term.buffer.active;
    const lineBreaks = countConsoleLineBreaks(buffer);
    // A snapshot cut short by the memory bound would lose lines the screen still has.
    if (snapshot.lineBreaks < lineBreaks) return false;
    // xterm does not reflow the line the cursor is on.
    if (cols !== term.cols && snapshot.text !== '' && !snapshot.text.endsWith('\n')) return true;
    // Only a wider console can show history dropped when lines wrapped. A taller one gains a few rows at most.
    if (cols <= term.cols) return false;
    // The oldest line lost its beginning.
    if (buffer.getLine(0)?.isWrapped) return true;
    // Lines that fit one row already take no fewer when wider.
    return lineBreaks < buffer.baseY + buffer.cursorY && snapshot.lineBreaks > lineBreaks;
  };

  const fitTerminal = (snapshot: ConsoleTranscript, resetsBefore: number) => {
    const next = fit.proposeDimensions();
    if (!next || !Number.isFinite(next.cols) || !Number.isFinite(next.rows)) return;
    if (next.cols === term.cols && next.rows === term.rows) return;
    // A reset waiting in the deferred writes rebuilds the console after this, from newer output than the snapshot.
    if (resetsBefore === queuedResets && needsReplay(snapshot, next.cols)) {
      rebuild(writeNow, snapshot.text, 0, () => fit.fit());
      return;
    }
    const { anchor, revision } = captureViewport();
    fit.fit();
    restoreViewport(anchor, revision);
  };

  const scheduleFit = () => {
    clearTimeout(resizeTimer);
    // The sidebar changes width on every animation frame. Reflow once when the dimensions settle.
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined;
      if (deferredWrites) return;
      const snapshot = transcript;
      const resets = queuedResets;
      const writes: TerminalWrite[] = [];
      // Hold later writes until after the fit or replay so the snapshot and terminal agree at the fence.
      deferredWrites = writes;
      writeNow('', () => {
        if (disposed) return;
        try {
          if (resizeTimer === undefined) fitTerminal(snapshot, resets);
        } finally {
          // Released even when the fit fails, or later output would wait for good.
          deferredWrites = undefined;
          for (const { text, callback } of writes) writeNow(text, callback);
        }
      });
    }, RESIZE_SETTLE_MS);
  };

  const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleFit);
  resizeObserver?.observe(element);
  // Browser zoom can change character sizes even when the observed box keeps its dimensions.
  window.addEventListener('resize', scheduleFit);
  // Captured before xterm handles them, since it may stop their propagation.
  const markReaderScrolled = (event: Event) => {
    if (scrollsConsole(event)) readerScrolled = true;
  };
  for (const type of READER_SCROLL_EVENTS) element.addEventListener(type, markReaderScrolled, { capture: true, passive: true });

  return {
    write: (text) => writeOutput(text, false),
    writeSnapshot: (text, tail) => {
      writeOutput(text + tail, true);
      if (tail && transcript.text.endsWith(tail)) openLine = tail;
    },
    afterWrites: (callback) => writeTerminal('', () => {
      if (!disposed) callback();
    }),
    clear: () => {
      viewportRevision++;
      queuedResets++;
      pendingRestore?.cancel();
      transcript = EMPTY_CONSOLE_TRANSCRIPT;
      openLine = '';
      // A restore set up before the reset was parsed would scroll the new output to its top.
      writeTerminal(RESET_TERMINAL, () => pendingRestore?.cancel());
    },
    getText: () => consoleTranscriptText(transcript),
    dispose: () => {
      disposed = true;
      clearTimeout(resizeTimer);
      deferredWrites = undefined;
      pendingRestore?.cancel();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', scheduleFit);
      for (const type of READER_SCROLL_EVENTS) element.removeEventListener(type, markReaderScrolled, { capture: true });
    },
  };
}
