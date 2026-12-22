import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { ListEventsResult, PanelEvent } from '@mystry/shared';
import { ACTIVITY_MUTATED_EVENT, ApiError, listEvents, markEventsRead } from './api';
import { errorMessage } from './errors';
import { POLL_INTERVAL_MS } from './hooks/usePolling';

/**
 * Module-level shared store for persistent activity events and the unified Activity drawer state.
 * Mirrors task-center-store's single polling loop, rate-limit backoff, visibility pause, and sign-out reset.
 */

export type ActivityTab = 'tasks' | 'events';

const PAGE_SIZE = 30;
const INCREMENTAL_LIMIT = 50;
const MAX_INCREMENTAL_PAGES = 5;
const MAX_CACHED_EVENTS = 1_000;
const RATE_LIMIT_BACKOFF_MS = 10_000;

let events: PanelEvent[] = [];
let unreadCount = 0;
let latestId = 0;
let seenLatestId: number | null = null;
let hasMore = false;
let loadError = '';
let lastSuccessAt: string | null = null;
let hasLoaded = false;
let loadingMore = false;
let drawerOpen = false;
let activeTab: ActivityTab = 'tasks';
let markedReadId = 0;
let markInFlightId = 0;

let timer: ReturnType<typeof setTimeout> | null = null;
let polling = false;
let pollingGeneration = 0;
let listEpoch = 0;
let inFlight: { generation: number; promise: Promise<void> } | null = null;
let pendingRefresh = false;
let pendingFullRefresh = false;

const listeners = new Set<() => void>();
const newEventListeners = new Set<(fresh: PanelEvent[]) => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function isActive(generation: number): boolean {
  return polling && listeners.size > 0 && generation === pollingGeneration;
}

export function isViewingMessages(): boolean {
  return drawerOpen && activeTab === 'events';
}

function mergeDescending(primary: PanelEvent[], secondary: PanelEvent[]): PanelEvent[] {
  const seen = new Set<number>();
  const merged: PanelEvent[] = [];
  for (const list of [primary, secondary]) {
    for (const event of list) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      merged.push(event);
    }
  }
  merged.sort((a, b) => b.id - a.id);
  return merged.length > MAX_CACHED_EVENTS ? merged.slice(0, MAX_CACHED_EVENTS) : merged;
}

async function markReadUpTo(targetId: number): Promise<void> {
  if (targetId <= 0 || targetId <= Math.max(markedReadId, markInFlightId)) return;
  const generation = pollingGeneration;
  markInFlightId = targetId;
  try {
    const result = await markEventsRead(targetId);
    if (generation !== pollingGeneration) return;
    markedReadId = Math.max(markedReadId, result.lastReadId, targetId);
    if (markInFlightId === targetId) markInFlightId = 0;
    unreadCount = result.unreadCount;
    emit();
  } catch {
    if (generation === pollingGeneration && markInFlightId === targetId) markInFlightId = 0;
  }
}

function deliverNewEvents(fresh: PanelEvent[]): void {
  if (fresh.length === 0 || isViewingMessages()) return;
  for (const listener of newEventListeners) listener(fresh);
}

function syncReadCursorIfViewing(): void {
  if (isViewingMessages() && unreadCount > 0 && latestId > 0) {
    void markReadUpTo(latestId);
  }
}

async function applyFullFetch(generation: number, deliveredBefore: PanelEvent[] = []): Promise<boolean> {
  const res = await listEvents({ limit: PAGE_SIZE });
  if (!isActive(generation)) return false;

  const prevSeen = seenLatestId;
  listEpoch += 1;
  loadingMore = false;
  if (prevSeen === null) {
    events = res.events;
    hasMore = res.hasMore;
    unreadCount = res.unreadCount;
    latestId = res.latestId;
    seenLatestId = res.latestId;
    loadError = '';
    lastSuccessAt = new Date().toISOString();
    hasLoaded = true;
    syncReadCursorIfViewing();
    return true;
  }

  const extraFresh = res.events.filter((event) => event.id > prevSeen).sort((a, b) => a.id - b.id);
  const byId = new Map<number, PanelEvent>();
  for (const event of [...deliveredBefore, ...extraFresh]) {
    if (event.id > prevSeen) byId.set(event.id, event);
  }
  const fresh = [...byId.values()].sort((a, b) => a.id - b.id);

  events = res.events;
  hasMore = res.hasMore;
  unreadCount = res.unreadCount;
  latestId = res.latestId;
  seenLatestId = Math.max(prevSeen, res.latestId, ...fresh.map((event) => event.id));
  loadError = '';
  lastSuccessAt = new Date().toISOString();
  hasLoaded = true;
  deliverNewEvents(fresh);
  syncReadCursorIfViewing();
  return true;
}

async function runIncrementalFetch(generation: number): Promise<boolean> {
  let cursor = seenLatestId!;
  const fresh: PanelEvent[] = [];
  let lastRes: ListEventsResult | null = null;
  let pages = 0;

  while (pages < MAX_INCREMENTAL_PAGES) {
    const res = await listEvents({ afterId: cursor, limit: INCREMENTAL_LIMIT });
    if (!isActive(generation)) return false;
    lastRes = res;
    pages += 1;

    // A drop in latestId means previously visible events disappeared (for example, a revoked grant); discard this burst so revoked events are not toasted.
    if (res.latestId < latestId) {
      return applyFullFetch(generation);
    }

    const pageFresh = res.events.filter((event) => event.id > cursor);
    fresh.push(...pageFresh);
    if (!res.hasMore || pageFresh.length === 0) break;
    cursor = pageFresh[pageFresh.length - 1]!.id;
  }

  if (lastRes && pages >= MAX_INCREMENTAL_PAGES && lastRes.hasMore) {
    return applyFullFetch(generation, fresh);
  }

  if (fresh.length > 0) {
    events = mergeDescending([...fresh].reverse(), events);
  }
  if (lastRes) {
    latestId = Math.max(latestId, lastRes.latestId);
    unreadCount = lastRes.unreadCount;
    seenLatestId = Math.max(seenLatestId!, lastRes.latestId, ...fresh.map((event) => event.id));
  }
  loadError = '';
  lastSuccessAt = new Date().toISOString();
  hasLoaded = true;
  deliverNewEvents(fresh);
  syncReadCursorIfViewing();
  return true;
}

async function runTick(generation: number, full: boolean): Promise<void> {
  let rateLimited = false;
  try {
    const ok = seenLatestId === null || full
      ? await applyFullFetch(generation)
      : await runIncrementalFetch(generation);
    if (!ok || !isActive(generation)) return;
    schedule(POLL_INTERVAL_MS, generation);
  } catch (error) {
    if (!isActive(generation)) return;
    loadError = errorMessage(error);
    hasLoaded = true;
    rateLimited = error instanceof ApiError && error.status === 429;
    if (rateLimited) {
      pendingRefresh = false;
      pendingFullRefresh = false;
    }
    schedule(rateLimited ? RATE_LIMIT_BACKOFF_MS : POLL_INTERVAL_MS, generation);
  }
  if (isActive(generation)) emit();
}

function tick(full = false): Promise<void> {
  const generation = pollingGeneration;
  if (!isActive(generation)) return Promise.resolve();
  if (inFlight?.generation === generation) {
    pendingRefresh = true;
    pendingFullRefresh ||= full;
    return inFlight.promise;
  }
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }

  const promise = runTick(generation, full).finally(() => {
    if (inFlight?.promise === promise) inFlight = null;
    if (isActive(generation) && pendingRefresh) {
      const nextFull = pendingFullRefresh;
      pendingRefresh = false;
      pendingFullRefresh = false;
      void tick(nextFull);
    }
  });
  inFlight = { generation, promise };
  return promise;
}

function schedule(delay: number, generation: number): void {
  if (!isActive(generation)) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    if (!isActive(generation)) return;
    if (document.hidden) {
      schedule(POLL_INTERVAL_MS, generation);
      return;
    }
    void tick(false);
  }, delay);
}

function onVisibilityChange(): void {
  if (!document.hidden && listeners.size > 0) void tick(false);
}

function onActivityMutated(): void {
  if (listeners.size === 0) return;
  refreshActivityEvents();
}

function start(): void {
  if (polling) return;
  polling = true;
  pollingGeneration += 1;
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener(ACTIVITY_MUTATED_EVENT, onActivityMutated);
  emit();
  void tick(false);
}

function stop(): void {
  polling = false;
  pollingGeneration += 1;
  listEpoch += 1;
  inFlight = null;
  pendingRefresh = false;
  pendingFullRefresh = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener(ACTIVITY_MUTATED_EVENT, onActivityMutated);

  events = [];
  unreadCount = 0;
  latestId = 0;
  seenLatestId = null;
  hasMore = false;
  loadError = '';
  lastSuccessAt = null;
  hasLoaded = false;
  loadingMore = false;
  drawerOpen = false;
  activeTab = 'tasks';
  markedReadId = 0;
  markInFlightId = 0;
}

export function refreshActivityEvents(options?: { full?: boolean }): void {
  if (listeners.size === 0) return;
  void tick(options?.full === true);
}

export async function loadMoreEvents(): Promise<void> {
  if (loadingMore || !hasMore || events.length === 0) return;
  const generation = pollingGeneration;
  const epoch = listEpoch;
  const oldestId = events[events.length - 1]!.id;
  loadingMore = true;
  emit();
  try {
    const res = await listEvents({ beforeId: oldestId, limit: PAGE_SIZE });
    if (generation !== pollingGeneration || epoch !== listEpoch) return;
    events = mergeDescending(events, res.events);
    hasMore = res.hasMore;
    unreadCount = res.unreadCount;
    latestId = Math.max(latestId, res.latestId);
  } catch (error) {
    if (generation !== pollingGeneration || epoch !== listEpoch) return;
    loadError = errorMessage(error);
  } finally {
    if (generation === pollingGeneration && epoch === listEpoch) {
      loadingMore = false;
      emit();
    }
  }
}

export function openActivityDrawer(tab?: ActivityTab): void {
  drawerOpen = true;
  if (tab) activeTab = tab;
  if (activeTab === 'events' && unreadCount > 0 && latestId > 0) {
    void markReadUpTo(latestId);
  }
  emit();
}

export function closeActivityDrawer(): void {
  drawerOpen = false;
  emit();
}

export function setActivityTab(tab: ActivityTab): void {
  activeTab = tab;
  if (drawerOpen && tab === 'events' && unreadCount > 0 && latestId > 0) {
    void markReadUpTo(latestId);
  }
  emit();
}

export function subscribeNewEvents(listener: (fresh: PanelEvent[]) => void): () => void {
  newEventListeners.add(listener);
  return () => {
    newEventListeners.delete(listener);
  };
}

export function useActivityEvents(): {
  events: PanelEvent[];
  unreadCount: number;
  latestId: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  lastSuccessAt: string | null;
  drawerOpen: boolean;
  activeTab: ActivityTab;
  refresh: (options?: { full?: boolean }) => void;
  loadMore: () => Promise<void>;
  openDrawer: (tab?: ActivityTab) => void;
  closeDrawer: () => void;
  setTab: (tab: ActivityTab) => void;
} {
  const [, forceRender] = useReducer((count: number) => count + 1, 0);
  const refreshRef = useRef(refreshActivityEvents);
  refreshRef.current = refreshActivityEvents;

  useEffect(() => {
    listeners.add(forceRender);
    start();
    return () => {
      listeners.delete(forceRender);
      if (listeners.size === 0) stop();
    };
  }, []);

  return {
    events,
    unreadCount,
    latestId,
    hasMore,
    loading: !hasLoaded,
    loadingMore,
    error: loadError,
    lastSuccessAt,
    drawerOpen,
    activeTab,
    refresh: useCallback((options?: { full?: boolean }) => refreshRef.current(options), []),
    loadMore: loadMoreEvents,
    openDrawer: openActivityDrawer,
    closeDrawer: closeActivityDrawer,
    setTab: setActivityTab,
  };
}
