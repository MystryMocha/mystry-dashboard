// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  DEFAULT_TOAST_DURATION_MS,
  MAX_VISIBLE_TOASTS,
  clearToasts,
  dismissToast,
  pauseToast,
  pushToast,
  resumeToast,
  useToasts,
} from '../src/toast-store';
import { act, cleanup, renderHook } from '@testing-library/react';

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  clearToasts();
});

afterEach(() => {
  clearToasts();
  cleanup();
  vi.useRealTimers();
});

test('auto-dismisses success, info, and warning after 4000 ms while danger stays until dismissed', () => {
  const { result } = renderHook(() => useToasts());

  act(() => {
    pushToast({ tone: 'success', title: 'Saved' });
    pushToast({ tone: 'warning', title: 'Restart scheduled' });
    pushToast({ tone: 'danger', title: 'Server crashed' });
  });

  expect(result.current).toHaveLength(3);

  act(() => {
    vi.advanceTimersByTime(DEFAULT_TOAST_DURATION_MS - 1);
  });
  expect(result.current).toHaveLength(3);

  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(result.current.map((item) => item.title)).toEqual(['Server crashed']);

  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(result.current).toHaveLength(1);

  act(() => {
    dismissToast(result.current[0]!.id);
  });
  expect(result.current).toHaveLength(0);
});

test('caps visible toasts at 3, evicting oldest non-danger first and falling back to oldest danger', () => {
  expect(MAX_VISIBLE_TOASTS).toBe(3);
  const { result } = renderHook(() => useToasts());

  act(() => {
    pushToast({ tone: 'danger', title: 'Crash 1' });
    pushToast({ tone: 'info', title: 'Info 1' });
    pushToast({ tone: 'success', title: 'Success 1' });
    pushToast({ tone: 'info', title: 'Info 2' });
  });

  // Info 1 is the oldest non-danger toast, so Crash 1 stays visible.
  expect(result.current.map((item) => item.title)).toEqual(['Info 2', 'Success 1', 'Crash 1']);

  act(() => {
    clearToasts();
    pushToast({ tone: 'danger', title: 'Danger 1' });
    pushToast({ tone: 'danger', title: 'Danger 2' });
    pushToast({ tone: 'danger', title: 'Danger 3' });
    pushToast({ tone: 'info', title: 'Info 3' });
  });

  expect(result.current.map((item) => item.title)).toEqual(['Info 3', 'Danger 3', 'Danger 2']);
});

test('dedupeKey updates in place without adding a second toast and resets the timer', () => {
  const { result } = renderHook(() => useToasts());

  let firstId = '';
  act(() => {
    firstId = pushToast({ tone: 'info', title: 'First', dedupeKey: 'event:42' });
  });

  act(() => {
    vi.advanceTimersByTime(3_000);
  });

  let secondId = '';
  act(() => {
    secondId = pushToast({ tone: 'success', title: 'Updated', description: 'Done', dedupeKey: 'event:42' });
  });

  expect(secondId).toBe(firstId);
  expect(result.current).toHaveLength(1);
  expect(result.current[0]).toMatchObject({ id: firstId, tone: 'success', title: 'Updated', description: 'Done' });

  act(() => {
    vi.advanceTimersByTime(3_999);
  });
  expect(result.current).toHaveLength(1);

  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(result.current).toHaveLength(0);
});

test('pauseToast and resumeToast freeze and resume the remaining countdown', () => {
  const { result } = renderHook(() => useToasts());

  let id = '';
  act(() => {
    id = pushToast({ tone: 'info', title: 'Paused toast' });
  });

  act(() => {
    vi.advanceTimersByTime(1_500);
    pauseToast(id);
    vi.advanceTimersByTime(10_000);
  });
  expect(result.current).toHaveLength(1);

  act(() => {
    resumeToast(id);
    vi.advanceTimersByTime(2_499);
  });
  expect(result.current).toHaveLength(1);

  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(result.current).toHaveLength(0);
});

test('document.hidden pauses timers and visibilitychange resumes them', () => {
  const { result } = renderHook(() => useToasts());

  act(() => {
    pushToast({ tone: 'success', title: 'Tab toast' });
    vi.advanceTimersByTime(2_000);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(10_000);
  });
  expect(result.current).toHaveLength(1);

  act(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(1_999);
  });
  expect(result.current).toHaveLength(1);

  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(result.current).toHaveLength(0);
});

test('clearToasts cancels active timers and empties the queue immediately', () => {
  const { result } = renderHook(() => useToasts());

  act(() => {
    pushToast({ tone: 'success', title: 'One' });
    pushToast({ tone: 'danger', title: 'Two' });
    clearToasts();
  });

  expect(result.current).toHaveLength(0);
  act(() => {
    vi.advanceTimersByTime(10_000);
  });
  expect(result.current).toHaveLength(0);
});
