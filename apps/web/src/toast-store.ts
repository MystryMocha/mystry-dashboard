import { useSyncExternalStore } from 'react';
import type { EventTone } from '@mystry/shared';

export const MAX_VISIBLE_TOASTS = 3;
export const DEFAULT_TOAST_DURATION_MS = 4_000;

export type ToastTone = EventTone;

export type ToastAction =
  | { kind: 'link'; label: string; to: string }
  | { kind: 'openActivity'; tab: 'tasks' | 'events'; label: string };

export interface ToastInput {
  tone: ToastTone;
  title: string;
  description?: string;
  meta?: string;
  action?: ToastAction;
  durationMs?: number | null;
  dedupeKey?: string;
}

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
  meta?: string;
  action?: ToastAction;
  dedupeKey?: string;
  durationMs: number | null;
}

interface ToastEntry {
  item: ToastItem;
  remainingMs: number | null;
  startedAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  pausedByUser: boolean;
}

let nextToastId = 1;
let entries: ToastEntry[] = [];
let snapshot: readonly ToastItem[] = [];
let listeningVisibility = false;
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = entries.map((entry) => entry.item);
  for (const listener of listeners) listener();
}

function stopTimer(entry: ToastEntry): void {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (entry.startedAt !== null && entry.remainingMs !== null) {
    entry.remainingMs = Math.max(0, entry.remainingMs - (Date.now() - entry.startedAt));
  }
  entry.startedAt = null;
}

function startTimer(entry: ToastEntry): void {
  if (entry.timer !== null || entry.remainingMs === null) return;
  if (entry.pausedByUser || document.hidden) return;
  if (entry.remainingMs <= 0) {
    dismissToast(entry.item.id);
    return;
  }
  const id = entry.item.id;
  entry.startedAt = Date.now();
  entry.timer = setTimeout(() => {
    dismissToast(id);
  }, entry.remainingMs);
}

function syncVisibilityListener(): void {
  if (entries.length > 0 && !listeningVisibility) {
    listeningVisibility = true;
    document.addEventListener('visibilitychange', onVisibilityChange);
  } else if (entries.length === 0 && listeningVisibility) {
    listeningVisibility = false;
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
}

function onVisibilityChange(): void {
  if (document.hidden) {
    for (const entry of entries) stopTimer(entry);
    return;
  }
  for (const entry of [...entries]) startTimer(entry);
}

function evictForSpace(): void {
  while (entries.length >= MAX_VISIBLE_TOASTS) {
    let removeIndex = -1;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (entries[index]!.item.tone !== 'danger') {
        removeIndex = index;
        break;
      }
    }
    if (removeIndex === -1) removeIndex = entries.length - 1;
    const [removed] = entries.splice(removeIndex, 1);
    if (removed) stopTimer(removed);
  }
}

function resolveDuration(input: ToastInput): number | null {
  if (input.durationMs !== undefined) return input.durationMs;
  return input.tone === 'danger' ? null : DEFAULT_TOAST_DURATION_MS;
}

/** Shows a transient toast or replaces an active toast sharing the same dedupeKey. */
export function pushToast(input: ToastInput): string {
  const durationMs = resolveDuration(input);

  if (input.dedupeKey !== undefined) {
    const existing = entries.find((entry) => entry.item.dedupeKey === input.dedupeKey);
    if (existing) {
      stopTimer(existing);
      existing.item = {
        id: existing.item.id,
        tone: input.tone,
        title: input.title,
        description: input.description,
        meta: input.meta,
        action: input.action,
        dedupeKey: input.dedupeKey,
        durationMs,
      };
      existing.remainingMs = durationMs;
      emit();
      startTimer(existing);
      return existing.item.id;
    }
  }

  evictForSpace();
  const id = `toast-${nextToastId++}`;
  const entry: ToastEntry = {
    item: {
      id,
      tone: input.tone,
      title: input.title,
      description: input.description,
      meta: input.meta,
      action: input.action,
      dedupeKey: input.dedupeKey,
      durationMs,
    },
    remainingMs: durationMs,
    startedAt: null,
    timer: null,
    pausedByUser: false,
  };
  entries.unshift(entry);
  syncVisibilityListener();
  emit();
  startTimer(entry);
  return id;
}

export function dismissToast(id: string): void {
  const index = entries.findIndex((entry) => entry.item.id === id);
  if (index === -1) return;
  const [removed] = entries.splice(index, 1);
  if (removed) stopTimer(removed);
  syncVisibilityListener();
  emit();
}

export function pauseToast(id: string): void {
  const entry = entries.find((candidate) => candidate.item.id === id);
  if (!entry) return;
  entry.pausedByUser = true;
  stopTimer(entry);
}

export function resumeToast(id: string): void {
  const entry = entries.find((candidate) => candidate.item.id === id);
  if (!entry) return;
  entry.pausedByUser = false;
  startTimer(entry);
}

export function clearToasts(): void {
  for (const entry of entries) stopTimer(entry);
  entries = [];
  syncVisibilityListener();
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): readonly ToastItem[] {
  return snapshot;
}

export function useToasts(): readonly ToastItem[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
