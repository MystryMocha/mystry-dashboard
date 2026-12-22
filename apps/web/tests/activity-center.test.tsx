// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import type { ListEventsResult, PanelEvent, TaskInfo } from '@mystry/shared';
import { api } from '../src/api';
import { AuthContext, AuthProvider } from '../src/auth';
import { App } from '../src/App';
import { TaskCenter } from '../src/components/TaskCenter';
import { ToastViewport } from '../src/components/ToastViewport';
import { ROUTER_WITHOUT_TRANSITIONS } from '../src/lazyPage';
import { setupFormTestEnv } from './form-test-env';

vi.mock('@xterm/xterm', () => ({ Terminal: class {
  static strings = { promptLabel: '', tooMuchOutput: '' };
  options = { screenReaderMode: false };
  loadAddon() {} open() {} dispose() {} clear() {} selectAll() {} write() {} writeln() {} reset() {}
  getSelection() { return ''; }
  clearSelection() {}
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));

function makeEvent(overrides: Partial<PanelEvent> & { id: number }): PanelEvent {
  return {
    createdAt: '2026-12-22T10:00:00.000Z',
    category: 'action',
    tone: 'success',
    eventType: 'file.saved',
    actorUsername: 'admin',
    instanceId: 'srv-1',
    instanceName: 'Survival',
    message: 'Saved file server.properties.',
    messageI18n: { key: 'server.events.file.saved', params: { path: 'server.properties' } },
    ...overrides,
  };
}

function Location() {
  return <span data-testid="location">{useLocation().pathname}</span>;
}

function mountActivity(options: { isAdmin?: boolean } = {}) {
  const router = createMemoryRouter(
    [{
      path: '*',
      element: (
        <AuthContext.Provider value={{ isAdmin: options.isAdmin ?? true } as never}>
          <TaskCenter />
          <ToastViewport />
          <Location />
        </AuthContext.Provider>
      ),
    }],
    { initialEntries: ['/'] },
  );
  return render(<RouterProvider {...ROUTER_WITHOUT_TRANSITIONS} router={router} />);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  setupFormTestEnv();
  vi.stubGlobal('Request', class {
    method = 'GET';
    headers = new Headers();
    signal: AbortSignal | undefined;
    constructor(public url: string, init?: { signal?: AbortSignal }) { this.signal = init?.signal; }
  });
  vi.stubGlobal('WebSocket', class { close() {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('initial load is silent (no historical toast), prioritizes active task badge over unread count, and opens Messages when only unread events exist', async () => {
  const user = userEvent.setup();
  let tasks: TaskInfo[] = [
    { id: 't1', type: 'deploy', status: 'running', progress: 40, createdAt: '2026-12-22T10:00:00.000Z' },
  ];
  const initialEvents = [
    makeEvent({ id: 10, message: 'Old saved file' }),
    makeEvent({ id: 9, actorUsername: null, instanceId: null, instanceName: null, message: 'System event', messageI18n: undefined }),
  ];
  const readCalls: Array<{ lastReadId: number }> = [];

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const href = String(url);
    if (href === '/api/tasks') return json({ tasks });
    if (href.startsWith('/api/events/read')) {
      const body = JSON.parse(String(init?.body)) as { lastReadId: number };
      readCalls.push(body);
      return json({ lastReadId: body.lastReadId, unreadCount: 0 });
    }
    if (href.startsWith('/api/events')) {
      const body: ListEventsResult = { events: initialEvents, unreadCount: 2, latestId: 10, hasMore: false };
      return json(body);
    }
    return json({});
  }));

  mountActivity();

  const trigger = await screen.findByRole('button', { name: '打开活动，1 个任务进行中' });
  expect(trigger.querySelector('.toolbar-badge')?.classList.contains('is-active')).toBe(true);
  expect(trigger.querySelector('.toolbar-badge')?.textContent).toBe('1');
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();

  // Once no task is running, the neutral badge reflects unread message count.
  tasks = [];
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

  const unreadTrigger = await screen.findByRole('button', { name: '打开活动，2 条未读消息' });
  expect(unreadTrigger.querySelector('.toolbar-badge')?.classList.contains('is-active')).toBe(false);
  expect(unreadTrigger.querySelector('.toolbar-badge')?.textContent).toBe('2');

  await user.click(unreadTrigger);
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByRole('tab', { name: /消息/ }).getAttribute('aria-selected')).toBe('true');
  expect(await within(dialog).findByText('已保存文件 server.properties')).toBeTruthy();
  expect(within(dialog).getByText('系统')).toBeTruthy();
  await waitFor(() => expect(readCalls).toEqual([{ lastReadId: 10 }]));
  expect(unreadTrigger.querySelector('.toolbar-badge')).toBeNull();
});

test('incremental afterId ASC polling shows newest-first, preserves hasMore, emits one toast per new event, and suppresses toasts while viewing Messages', async () => {
  const user = userEvent.setup();
  const requests: string[] = [];
  let stage = 0;

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const href = String(url);
    requests.push(href);
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href === '/api/events/read') {
      const body = JSON.parse(String(init?.body)) as { lastReadId: number };
      return json({ lastReadId: body.lastReadId, unreadCount: 0 });
    }
    if (href.startsWith('/api/events')) {
      const parsed = new URL(href, 'http://localhost');
      const afterId = parsed.searchParams.get('afterId');
      const beforeId = parsed.searchParams.get('beforeId');
      if (beforeId === '10') {
        return json({
          events: [
            makeEvent({ id: 9, message: 'Older msg', messageI18n: undefined }),
            makeEvent({ id: 10, message: 'Duplicate guard', messageI18n: undefined }),
          ],
          unreadCount: 0,
          latestId: 12,
          hasMore: false,
        } satisfies ListEventsResult);
      }
      if (!afterId) {
        return json({
          events: [makeEvent({ id: 10, message: 'Baseline', messageI18n: undefined })],
          unreadCount: 0,
          latestId: 10,
          hasMore: true,
        } satisfies ListEventsResult);
      }
      if (stage === 1 && afterId === '10') {
        // Server returns afterId-only results in ascending order.
        return json({
          events: [
            makeEvent({ id: 11, tone: 'info', eventType: 'instance.stopped', message: 'Stopped A', messageI18n: undefined }),
            makeEvent({ id: 12, tone: 'danger', eventType: 'instance.crashed', message: 'Crashed B', messageI18n: undefined, error: 'Out of memory' }),
          ],
          unreadCount: 2,
          latestId: 12,
          hasMore: false,
        } satisfies ListEventsResult);
      }
      if (stage === 2 && afterId === '12') {
        return json({
          events: [
            makeEvent({ id: 13, tone: 'success', message: 'Quiet event', messageI18n: undefined }),
          ],
          unreadCount: 1,
          latestId: 13,
          hasMore: false,
        } satisfies ListEventsResult);
      }
      return json({ events: [], unreadCount: 0, latestId: stage === 0 ? 10 : stage === 1 ? 12 : 13, hasMore: false } satisfies ListEventsResult);
    }
    return json({});
  }));

  mountActivity();
  await waitFor(() => expect(requests.some((r) => r === '/api/events?limit=30')).toBe(true));
  expect(screen.queryByRole('status')).toBeNull();

  // Trigger incremental poll for events 11 and 12 (returned ASC).
  stage = 1;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

  const infoToast = await screen.findByRole('status');
  const dangerToast = await screen.findByRole('alert');
  expect(within(infoToast).getByText('Stopped A')).toBeTruthy();
  expect(within(dangerToast).getByText('Crashed B')).toBeTruthy();
  expect(within(dangerToast).getByText('Out of memory')).toBeTruthy();
  expect(requests.some((r) => r.startsWith('/api/events?limit=50&afterId=10'))).toBe(true);

  // Dismiss toasts before opening drawer so only drawer state is inspected.
  for (const btn of screen.getAllByRole('button', { name: '关闭通知' })) await user.click(btn);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();

  await user.click(screen.getByRole('button', { name: '打开活动，2 条未读消息' }));
  const dialog = screen.getByRole('dialog');
  const messages = within(dialog).getAllByRole('article').map((el) => el.textContent);
  expect(messages[0]).toContain('Crashed B');
  expect(messages[1]).toContain('Stopped A');
  expect(messages[2]).toContain('Baseline');

  // hasMore from the initial page was preserved despite incremental poll returning hasMore: false.
  const loadMore = within(dialog).getByRole('button', { name: '加载更多' });
  await user.click(loadMore);
  expect(await within(dialog).findByText('Older msg')).toBeTruthy();
  expect(within(dialog).getAllByText('Baseline')).toHaveLength(1);
  expect(within(dialog).queryByRole('button', { name: '加载更多' })).toBeNull();

  // While viewing Messages, newly arrived event 13 appends silently, marks read, and emits no toast.
  stage = 2;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(await within(dialog).findByText('Quiet event')).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
  await waitFor(() => expect(requests.filter((r) => r === '/api/events/read').length).toBeGreaterThanOrEqual(2));
});

test('toast actions link to live instances, omit links for instance.deleted, and open Messages for non-instance warnings/errors', async () => {
  const user = userEvent.setup();
  const requests: string[] = [];
  let stage = 0;

  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const href = String(url);
    requests.push(href);
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href === '/api/events/read') return json({ lastReadId: 3, unreadCount: 0 });
    if (href.startsWith('/api/events')) {
      if (stage === 0) return json({ events: [], unreadCount: 0, latestId: 0, hasMore: false });
      return json({
        events: [
          makeEvent({ id: 1, tone: 'success', instanceId: 'srv-1', instanceName: 'Survival', message: 'Live instance event', messageI18n: undefined }),
          makeEvent({ id: 2, tone: 'info', eventType: 'instance.deleted', instanceId: 'srv-gone', instanceName: 'Gone', message: 'Deleted instance Gone', messageI18n: undefined }),
          makeEvent({ id: 3, tone: 'danger', instanceId: null, instanceName: null, message: 'Panel failure', messageI18n: undefined }),
        ],
        unreadCount: 3,
        latestId: 3,
        hasMore: false,
      });
    }
    return json({});
  }));

  mountActivity();
  await waitFor(() => expect(requests).toContain('/api/events?limit=30'));
  stage = 1;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

  const dangerToast = await screen.findByRole('alert');
  expect(within(dangerToast).getByText('Panel failure')).toBeTruthy();
  const statuses = screen.getAllByRole('status');
  const liveToast = statuses.find((el) => el.textContent?.includes('Live instance event'))!;
  const deletedToast = statuses.find((el) => el.textContent?.includes('Deleted instance Gone'))!;

  expect(within(liveToast).getByRole('link', { name: '查看实例' }).getAttribute('href')).toBe('/instances/srv-1');
  expect(within(deletedToast).queryByRole('link', { name: '查看实例' })).toBeNull();

  await user.click(within(dangerToast).getByRole('button', { name: '查看消息' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('tab', { name: /消息/ }).getAttribute('aria-selected')).toBe('true');
});

test('mutating api() requests trigger immediate event refresh, while POST /api/events/read does not loop', async () => {
  const eventRequests: string[] = [];
  let stage = 0;

  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const href = String(url);
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href === '/api/events/read') return json({ lastReadId: 1, unreadCount: 0 });
    if (href.startsWith('/api/events')) {
      eventRequests.push(href);
      if (stage === 0) return json({ events: [], unreadCount: 0, latestId: 0, hasMore: false });
      return json({
        events: [makeEvent({ id: 1, message: 'Created account bob', messageI18n: undefined })],
        unreadCount: 1,
        latestId: 1,
        hasMore: false,
      });
    }
    return json({ ok: true });
  }));

  mountActivity();
  await waitFor(() => expect(eventRequests).toHaveLength(1));

  stage = 1;
  await act(async () => {
    await api('/api/users', { method: 'POST', json: { username: 'bob' } });
  });
  await waitFor(() => expect(eventRequests).toHaveLength(2));
  expect(await screen.findByText('Created account bob')).toBeTruthy();

  const countBeforeRead = eventRequests.length;
  await act(async () => {
    await api('/api/events/read', { method: 'POST', json: { lastReadId: 1 } });
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(eventRequests).toHaveLength(countBeforeRead);
});

test('tab switcher supports ArrowLeft/ArrowRight, shows stale callout on error, and differentiates member empty state', async () => {
  const user = userEvent.setup();
  let failEvents = false;

  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const href = String(url);
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href.startsWith('/api/events')) {
      if (failEvents) return json({ error: 'Server unavailable' }, 503);
      return json({ events: [], unreadCount: 0, latestId: 0, hasMore: false });
    }
    return json({});
  }));

  mountActivity({ isAdmin: false });
  await user.click(await screen.findByRole('button', { name: '打开活动' }));
  const tasksTab = screen.getByRole('tab', { name: '任务' });
  const eventsTab = screen.getByRole('tab', { name: '消息' });
  expect(tasksTab.getAttribute('tabindex')).toBe('0');
  expect(eventsTab.getAttribute('tabindex')).toBe('-1');
  tasksTab.focus();
  fireEvent.keyDown(tasksTab, { key: 'ArrowRight' });
  expect(eventsTab.getAttribute('aria-selected')).toBe('true');
  expect(eventsTab.getAttribute('tabindex')).toBe('0');
  expect(tasksTab.getAttribute('tabindex')).toBe('-1');
  expect(document.activeElement).toBe(eventsTab);
  expect(await screen.findByText('你有权限的实例事件与本人账号操作会记录在这里。')).toBeTruthy();

  failEvents = true;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(await screen.findByText(/状态可能已过期：Server unavailable/)).toBeTruthy();

  fireEvent.keyDown(eventsTab, { key: 'ArrowLeft' });
  expect(tasksTab.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(tasksTab);
});

test('switching accounts remounts Shell and clears active toasts and cached events', async () => {
  const requests: string[] = [];
  let stage = 0;
  let currentUser = { id: 'a', username: '甲', role: 'admin', mustChangePassword: false };

  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const href = String(url);
    requests.push(href);
    if (href === '/api/auth/status') return json({ needsSetup: false });
    if (href === '/api/auth/me') return json({ user: currentUser });
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href === '/api/instances' || href === '/api/nodes') return json([]);
    if (href.startsWith('/api/stats/overview')) {
      return json({
        range: '7d', from: '2026-12-06T12:00:00.000Z', to: '2026-12-13T12:00:00.000Z', bucketSeconds: 3600,
        processMetricsSupported: true, ioMetricsSupported: true, ioReadFailed: { network: false, disk: false }, buckets: [], runs: [],
        host: { osName: 'Windows 11', cpuModel: 'Test CPU', cpuThreads: 8, totalMemoryBytes: 16 * 1024 ** 3, bootedAt: '2026-12-12T12:00:00.000Z' },
        diskBreakdown: null,
      });
    }
    if (href.startsWith('/api/events')) {
      if (currentUser.id === 'a' && stage === 1) {
        return json({
          events: [makeEvent({ id: 5, tone: 'danger', message: 'Secret admin alert', messageI18n: undefined })],
          unreadCount: 1,
          latestId: 5,
          hasMore: false,
        });
      }
      return json({ events: [], unreadCount: 0, latestId: 0, hasMore: false });
    }
    return json({});
  }));

  localStorage.setItem('mystry_token', 'token-a');
  const router = createMemoryRouter(
    [{ path: '*', element: <AuthProvider><App /></AuthProvider> }],
    { initialEntries: ['/'] },
  );
  render(<RouterProvider {...ROUTER_WITHOUT_TRANSITIONS} router={router} />);

  expect(await screen.findByText('甲', { selector: '.user-name' })).toBeTruthy();
  await waitFor(() => expect(requests).toContain('/api/events?limit=30'));
  stage = 1;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(await screen.findByText('Secret admin alert')).toBeTruthy();

  currentUser = { id: 'b', username: '乙', role: 'member', mustChangePassword: false };
  localStorage.setItem('mystry_token', 'token-b');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'mystry_token', newValue: 'token-b' }));
  });

  expect(await screen.findByText('乙', { selector: '.user-name' })).toBeTruthy();
  expect(screen.queryByText('Secret admin alert')).toBeNull();
  expect(document.querySelector('.toolbar-badge')).toBeNull();
});

test('stale loadMore response after manual refresh is discarded without leaving a gap or overwriting hasMore', async () => {
  const user = userEvent.setup();
  let resolveOldLoadMore!: (res: Response) => void;
  let fullFetchCount = 0;

  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const href = String(url);
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href.startsWith('/api/events')) {
      const parsed = new URL(href, 'http://localhost');
      if (parsed.searchParams.get('beforeId') === '31') {
        return new Promise<Response>((resolve) => { resolveOldLoadMore = resolve; });
      }
      fullFetchCount += 1;
      if (fullFetchCount === 1) {
        return json({
          events: [makeEvent({ id: 31, message: 'Old top', messageI18n: undefined })],
          unreadCount: 0,
          latestId: 31,
          hasMore: true,
        } satisfies ListEventsResult);
      }
      return json({
        events: [makeEvent({ id: 100, message: 'Refreshed top', messageI18n: undefined })],
        unreadCount: 0,
        latestId: 100,
        hasMore: true,
      } satisfies ListEventsResult);
    }
    return json({});
  }));

  mountActivity();
  await user.click(await screen.findByRole('button', { name: '打开活动' }));
  const dialog = screen.getByRole('dialog');
  await user.click(within(dialog).getByRole('tab', { name: /消息/ }));
  await user.click(within(dialog).getByRole('button', { name: '加载更多' }));
  await waitFor(() => expect(resolveOldLoadMore).toBeTypeOf('function'));

  // Manual refresh replaces the list with a newer page while the old beforeId request is still in flight.
  await user.click(within(dialog).getByRole('button', { name: '刷新活动' }));
  expect(await within(dialog).findByText('Refreshed top')).toBeTruthy();

  await act(async () => {
    resolveOldLoadMore(json({
      events: [makeEvent({ id: 30, message: 'Stale older', messageI18n: undefined })],
      unreadCount: 0,
      latestId: 31,
      hasMore: false,
    } satisfies ListEventsResult));
    await Promise.resolve();
  });

  expect(within(dialog).queryByText('Stale older')).toBeNull();
  expect(within(dialog).getByRole('button', { name: '加载更多' })).toBeTruthy();
});

test('incremental polling falls back to full fetch without toasting when latestId drops mid-burst, and retries failed read marks on next poll', async () => {
  const user = userEvent.setup();
  const requests: string[] = [];
  let readAttempts = 0;
  let stage = 0;

  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const href = String(url);
    requests.push(href);
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href === '/api/events/read') {
      readAttempts += 1;
      if (readAttempts === 1) return json({ error: 'Temporary failure' }, 500);
      return json({ lastReadId: 10, unreadCount: 0 });
    }
    if (href.startsWith('/api/events')) {
      const parsed = new URL(href, 'http://localhost');
      const afterId = parsed.searchParams.get('afterId');
      if (stage === 0) {
        return json({
          events: [makeEvent({ id: 10, message: 'Visible event', messageI18n: undefined })],
          unreadCount: 1,
          latestId: 10,
          hasMore: false,
        } satisfies ListEventsResult);
      }
      if (stage === 1 && afterId === '10') {
        return json({
          events: [makeEvent({ id: 11, tone: 'danger', message: 'Revoked burst event', messageI18n: undefined })],
          unreadCount: 1,
          latestId: 11,
          hasMore: true,
        } satisfies ListEventsResult);
      }
      if (stage === 1 && afterId === '11') {
        return json({
          events: [],
          unreadCount: 0,
          latestId: 5,
          hasMore: false,
        } satisfies ListEventsResult);
      }
      return json({
        events: [makeEvent({ id: 5, message: 'After revocation', messageI18n: undefined })],
        unreadCount: 0,
        latestId: 5,
        hasMore: false,
      } satisfies ListEventsResult);
    }
    return json({});
  }));

  mountActivity();
  await waitFor(() => expect(requests).toContain('/api/events?limit=30'));

  // Mid-burst revocation discards the burst event instead of toasting it.
  stage = 1;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await waitFor(() => expect(requests.filter((r) => r === '/api/events?limit=30')).toHaveLength(2));
  expect(screen.queryByText('Revoked burst event')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();

  // Opening Messages retries a previously failed mark-read request on subsequent refresh even when no new events arrive.
  stage = 0;
  await user.click(screen.getByRole('button', { name: '打开活动' }));
  const dialog = screen.getByRole('dialog');
  await user.click(within(dialog).getByRole('tab', { name: /消息/ }));
  await user.click(within(dialog).getByRole('button', { name: '刷新活动' }));
  await waitFor(() => expect(readAttempts).toBe(1));
  await user.click(within(dialog).getByRole('button', { name: '刷新活动' }));
  await waitFor(() => expect(readAttempts).toBe(2));
  expect(within(dialog).getByRole('tab', { name: '消息' }).querySelector('.segmented-count')).toBeNull();
});

test('incremental polling falls back to full fetch after hitting the incremental page cap', async () => {
  const requests: string[] = [];
  let stage = 0;

  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const href = String(url);
    requests.push(href);
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href.startsWith('/api/events')) {
      const parsed = new URL(href, 'http://localhost');
      const afterId = Number(parsed.searchParams.get('afterId'));
      if (stage === 0 || !Number.isFinite(afterId) || afterId === 0) {
        return json({
          events: [makeEvent({ id: stage === 0 ? 1 : 99, message: stage === 0 ? 'Initial' : 'Capped full', messageI18n: undefined })],
          unreadCount: stage === 0 ? 0 : 1,
          latestId: stage === 0 ? 1 : 99,
          hasMore: stage !== 0,
        } satisfies ListEventsResult);
      }
      return json({
        events: [makeEvent({ id: afterId + 1, message: `Burst ${afterId + 1}`, messageI18n: undefined })],
        unreadCount: 1,
        latestId: 99,
        hasMore: true,
      } satisfies ListEventsResult);
    }
    return json({});
  }));

  mountActivity();
  await waitFor(() => expect(requests).toContain('/api/events?limit=30'));

  stage = 1;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await waitFor(() => expect(requests.filter((r) => r === '/api/events?limit=30')).toHaveLength(2));
  expect(requests.filter((r) => r.includes('afterId=')).length).toBe(5);
});

test('ToastViewport pauses auto-dismiss on hover and focus and resumes when both leave', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const requests: string[] = [];
  let stage = 0;

  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const href = String(url);
    requests.push(href);
    if (href === '/api/tasks') return json({ tasks: [] });
    if (href.startsWith('/api/events')) {
      if (stage === 0) return json({ events: [], unreadCount: 0, latestId: 0, hasMore: false });
      return json({
        events: [makeEvent({ id: 1, tone: 'info', message: 'Hoverable toast', messageI18n: undefined })],
        unreadCount: 1,
        latestId: 1,
        hasMore: false,
      });
    }
    return json({});
  }));

  mountActivity();
  await waitFor(() => expect(requests).toContain('/api/events?limit=30'));

  stage = 1;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  const toast = await screen.findByRole('status');
  const closeBtn = within(toast).getByRole('button', { name: '关闭通知' });

  await act(async () => {
    vi.advanceTimersByTime(1_000);
    fireEvent.mouseEnter(toast);
    vi.advanceTimersByTime(10_000);
  });
  expect(screen.getByRole('status')).toBeTruthy();

  await act(async () => {
    fireEvent.focus(closeBtn);
    fireEvent.mouseLeave(toast);
    vi.advanceTimersByTime(10_000);
  });
  expect(screen.getByRole('status')).toBeTruthy();

  await act(async () => {
    fireEvent.blur(closeBtn);
    vi.advanceTimersByTime(1_500);
  });
  expect(screen.getByRole('status')).toBeTruthy();

  await act(async () => {
    vi.advanceTimersByTime(2_000);
  });
  expect(screen.queryByRole('status')).toBeNull();
});
