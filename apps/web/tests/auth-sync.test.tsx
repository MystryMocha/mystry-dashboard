// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { App } from '../src/App';
import { AuthProvider } from '../src/auth';
import { api } from '../src/api';
import { LoginPage } from '../src/pages/LoginPage';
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

type Account = { id: string; username: string; role: 'admin' | 'member'; mustChangePassword: boolean };
const ADMIN: Account = { id: 'a', username: '甲', role: 'admin', mustChangePassword: false };
const OTHER_ADMIN: Account = { id: 'c', username: '丙', role: 'admin', mustChangePassword: false };
const MEMBER: Account = { id: 'b', username: '乙', role: 'member', mustChangePassword: false };
const RUNNING_TASK = { id: 'task', type: 'import', status: 'running', progress: 30, createdAt: '2026-12-13T10:00:00.000Z' };

/** The account behind each token, as the server would answer /api/auth/me. */
let accounts: Record<string, Account>;
/** 'hold' keeps /api/auth/me waiting until releaseMe(); 'offline' fails it like a dropped connection. */
let meReply: 'answer' | 'hold' | 'offline';
let releaseMe: () => void;
let meRequests: number;
/** Requests of the current test that match ADMIN_DATA and are not answered yet. */
let unanswered: Set<symbol>;
let needsSetup: boolean;
/** Fails /api/auth/status like a panel that cannot be reached. */
let statusOffline: boolean;
/** The task list each token sees; a token without one waits forever, like a slow first poll. */
let tasksByToken: Record<string, unknown[]>;
let eventsByToken: Record<string, unknown[]>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

const UNAUTHORIZED = { error: 'Unauthorized', code: 'server.common.unauthorized' };
const FORBIDDEN = { error: 'You do not have permission to perform this action.', code: 'server.common.forbidden' };

/** The requests these pages make that the stub refuses to members. */
const ADMIN_DATA = /^\/api\/(system|cores|import)/;

function Location() { return <span data-testid="location">{useLocation().pathname}</span>; }
// The deploy page uses useBlocker, so the app runs inside a data router, as in main.tsx.
function mountApp(path: string) {
  const router = createMemoryRouter(
    [{ path: '*', element: <><AuthProvider><App /></AuthProvider><Location /></> }],
    { initialEntries: [path] },
  );
  render(<RouterProvider {...ROUTER_WITHOUT_TRANSITIONS} router={router} />);
  return router;
}

/** What the other tab does to the shared storage, followed by the event this tab receives for it. */
async function otherTab(change: () => void, key: string | null) {
  change();
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem('mystry_token') }));
  });
}

async function returnToTab() {
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
}

beforeEach(() => {
  setupFormTestEnv();
  accounts = { 'token-a': ADMIN, 'token-b': MEMBER, 'token-c': OTHER_ADMIN };
  meReply = 'answer';
  releaseMe = () => {};
  meRequests = 0;
  needsSetup = false;
  statusOffline = false;
  tasksByToken = { 'token-a': [], 'token-b': [] };
  eventsByToken = { 'token-a': [], 'token-b': [], 'token-c': [] };
  // Route navigation builds Node's own Request with jsdom's AbortSignal, which Node rejects unless stubbed.
  vi.stubGlobal('Request', class {
    method = 'GET';
    headers = new Headers();
    signal: AbortSignal | undefined;
    constructor(public url: string, init?: { signal?: AbortSignal }) { this.signal = init?.signal; }
  });
  vi.stubGlobal('WebSocket', class { close() {} });
  const respond = async (url: string, options?: RequestInit) => {
    const path = String(url);
    const token = new Headers(options?.headers).get('Authorization')?.replace(/^Bearer /, '') ?? '';
    if (path === '/api/auth/status') {
      if (statusOffline) throw new TypeError('Failed to fetch');
      return json({ needsSetup });
    }
    if (path === '/api/auth/login') return json({ error: 'This account is disabled.', code: 'server.auth.accountDisabled' }, 403);
    if (path === '/api/auth/me') {
      meRequests += 1;
      if (meReply === 'offline') throw new TypeError('Failed to fetch');
      const answer = () => (accounts[token] ? json({ user: accounts[token] }) : json(UNAUTHORIZED, 401));
      if (meReply === 'hold') return new Promise<Response>((resolve) => { releaseMe = () => resolve(answer()); });
      return answer();
    }
    const account = accounts[token];
    if (!account) return json(UNAUTHORIZED, 401);
    if (path === '/api/probe/forbidden') return json(FORBIDDEN, 403);
    if (path === '/api/probe/password-change') {
      return json({ error: 'Change your password before you continue.', code: 'server.auth.passwordChangeRequired' }, 403);
    }
    if (path === '/api/probe/other') {
      return json({ error: 'Creating remote nodes is disabled.', code: 'server.system.remoteNodeCreationDisabled' }, 403);
    }
    if (account.role !== 'admin' && ADMIN_DATA.test(path)) return json(FORBIDDEN, 403);
    if (path === '/api/tasks') {
      const tasks = tasksByToken[token];
      return tasks ? json({ tasks }) : new Promise<Response>(() => {});
    }
    if (path === '/api/events' || path.startsWith('/api/events?')) {
      const events = eventsByToken[token] ?? [];
      return json({ events, unreadCount: events.length, latestId: events.length, hasMore: false });
    }
    if (path === '/api/events/read') return json({ lastReadId: 0, unreadCount: 0 });
    if (path.startsWith('/api/system/java-runtimes')) return json({ runtimes: [], installable: [] });
    if (path === '/api/system/java') return json({ available: false });
    if (/^\/api\/cores\/[a-z]+\/versions$/.test(path)) return json({ versions: ['26.3'] });
    if (path === '/api/system/download-source') return json({ source: 'official' });
    if (path === '/api/instances' || path === '/api/nodes') return json([]);
    if (path.startsWith('/api/stats/overview')) {
      return json({
        range: '7d', from: '2026-12-06T12:00:00.000Z', to: '2026-12-13T12:00:00.000Z', bucketSeconds: 3600,
        processMetricsSupported: true, ioMetricsSupported: true, ioReadFailed: { network: false, disk: false }, buckets: [], runs: [],
        host: { osName: 'Windows 11', cpuModel: 'Test CPU', cpuThreads: 8, totalMemoryBytes: 16 * 1024 ** 3, bootedAt: '2026-12-12T12:00:00.000Z' },
        diskBreakdown: { instancesBytes: 0, backupsBytes: 0, backupsOnSameVolume: true },
      });
    }
    return json({});
  };
  // A set of its own for each test: a request left over from the test before must not be taken off this one's.
  const waiting = unanswered = new Set<symbol>();
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (!ADMIN_DATA.test(String(url))) return respond(url, options);
    const request = Symbol();
    waiting.add(request);
    try {
      return await respond(url, options);
    } finally {
      waiting.delete(request);
    }
  }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/**
 * Waits until the open deploy page has everything it asks for. A request sent or answered after the account is demoted is
 * refused, and the panel rightly reads the user again for it, which would count as a read the test did not cause.
 */
async function deployPageLoaded() {
  await screen.findByLabelText('实例名称');
  do {
    await waitFor(() => expect(unanswered.size).toBe(0));
    // An answer may make the page ask for something more.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  } while (unanswered.size > 0);
}

async function openDeployAndType(text: string): Promise<HTMLInputElement> {
  const user = userEvent.setup();
  const name = await screen.findByLabelText('实例名称') as HTMLInputElement;
  await user.clear(name);
  await user.type(name, text);
  return name;
}

test('reading the user again shows no splash and keeps the open page with what was typed', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  const name = await openDeployAndType('my-server');
  expect(screen.getByText('管理员')).toBeTruthy();

  // The account changed on the server while this tab was in the background.
  accounts['token-a'] = { ...ADMIN, username: '甲二' };
  meReply = 'hold';
  await returnToTab();
  expect(meRequests).toBe(2);
  expect(document.querySelector('.splash')).toBeNull();
  expect(screen.getByLabelText('实例名称')).toBe(name);
  expect(name.value).toBe('my-server');

  await act(async () => releaseMe());
  expect(await screen.findByText('甲二')).toBeTruthy();
  expect(screen.getByLabelText('实例名称')).toBe(name);
  expect(name.value).toBe('my-server');
});

test('an administrator demoted on the deploy page gets the no-permission notice in its place, without the splash', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  await openDeployAndType('my-server');
  accounts['token-a'] = { ...ADMIN, role: 'member' };
  meReply = 'hold';
  await returnToTab();
  expect(document.querySelector('.splash')).toBeNull();
  await act(async () => releaseMe());
  expect(await screen.findByText('成员')).toBeTruthy();
  expect(screen.getByText('没有权限')).toBeTruthy();
  expect(screen.queryByLabelText('实例名称')).toBeNull();
  expect(document.querySelector('.sidebar a[href="/deploy"]')).toBeNull();
});

test('reading the user again while offline keeps the user signed in on the open page', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  const name = await openDeployAndType('my-server');

  meReply = 'offline';
  await returnToTab();
  await waitFor(() => expect(meRequests).toBe(2));
  await act(async () => {});
  expect(screen.getByTestId('location').textContent).toBe('/deploy');
  expect(screen.getByText('管理员')).toBeTruthy();
  expect(screen.getByLabelText('实例名称')).toBe(name);
  expect(name.value).toBe('my-server');
  expect(localStorage.getItem('mystry_token')).toBe('token-a');
});

test('reading the user again after the session ended goes back to the login page', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByText('管理员')).toBeTruthy();

  delete accounts['token-a'];
  await returnToTab();
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/login'));
  expect(localStorage.getItem('mystry_token')).toBeNull();
});

test('after the panel comes back while the connection error shows, signing out shows the sign-in form', async () => {
  const user = userEvent.setup();
  statusOffline = true;
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByRole('heading', { name: '面板服务不可用' })).toBeTruthy();

  statusOffline = false;
  await returnToTab();
  expect(await screen.findByText('管理员')).toBeTruthy();

  await user.click(within(document.querySelector('.sidebar') as HTMLElement).getByRole('button', { name: '退出登录' }));
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/login'));
  expect(await screen.findByRole('button', { name: '登录' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: '面板服务不可用' })).toBeNull();
});

test('a 403 forbidden reads the user again, and a 403 about the request itself does not', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByText('管理员')).toBeTruthy();
  await deployPageLoaded();
  accounts['token-a'] = { ...ADMIN, role: 'member' };
  const before = meRequests;

  await act(async () => { await api('/api/probe/other').catch(() => {}); });
  expect(meRequests).toBe(before);
  expect(screen.getByText('管理员')).toBeTruthy();

  await act(async () => { await api('/api/probe/forbidden').catch(() => {}); });
  expect(await screen.findByText('成员')).toBeTruthy();
  expect(meRequests).toBe(before + 1);
  expect(document.querySelector('.sidebar a[href="/deploy"]')).toBeNull();
});

test('several refused requests at once read the user only once', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByText('管理员')).toBeTruthy();
  const before = meRequests;
  await act(async () => {
    await Promise.all([1, 2, 3].map(() => api('/api/probe/forbidden').catch(() => {})));
  });
  await waitFor(() => expect(meRequests).toBe(before + 1));
});

test('a 403 asking for a new password reads the user again and shows only the password form', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByText('管理员')).toBeTruthy();
  accounts['token-a'] = { ...ADMIN, mustChangePassword: true };

  await act(async () => { await api('/api/probe/password-change').catch(() => {}); });
  expect(await screen.findByText('继续使用前，请先修改密码。')).toBeTruthy();
  expect(document.querySelector('.sidebar')).toBeNull();
});

test('when another tab signs in as someone else, this tab follows and starts the page and the task center over', async () => {
  // The first account has a running task; the second account's task list is still loading.
  tasksByToken = { 'token-a': [RUNNING_TASK] };
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByRole('button', { name: '打开活动，1 个任务进行中' })).toBeTruthy();
  const name = await openDeployAndType('my-server');

  await otherTab(() => localStorage.setItem('mystry_token', 'token-c'), 'mystry_token');
  expect(await screen.findByText('丙', { selector: '.user-name' })).toBeTruthy();
  const fresh = await screen.findByLabelText('实例名称') as HTMLInputElement;
  expect(fresh).not.toBe(name);
  expect(fresh.value).not.toBe('my-server');
  // The first account's running task is not shown to the second one.
  expect(screen.queryByRole('button', { name: '打开活动，1 个任务进行中' })).toBeNull();
  expect(document.querySelector('.toolbar-badge')).toBeNull();
});

test.each([
  ['signs out', () => localStorage.removeItem('mystry_token'), 'mystry_token'],
  ['clears all of storage', () => localStorage.clear(), null],
] as const)('when another tab %s, this tab goes back to the login page', async (_, change, key) => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByText('管理员')).toBeTruthy();

  await otherTab(change, key);
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/login'));
  expect(await screen.findByRole('button', { name: '登录' })).toBeTruthy();
  expect(document.querySelector('.sidebar')).toBeNull();
});

test('when another tab finishes the first-run setup, this tab signs in too', async () => {
  needsSetup = true;
  mountApp('/login');
  expect(await screen.findByLabelText('初始化令牌')).toBeTruthy();

  await otherTab(() => localStorage.setItem('mystry_token', 'token-a'), 'mystry_token');
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/'));
  expect(await screen.findByText('管理员')).toBeTruthy();
});

test('signing out while the user is being read again does not sign this tab back in', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByText('管理员')).toBeTruthy();
  meReply = 'hold';
  await returnToTab();

  await otherTab(() => localStorage.removeItem('mystry_token'), 'mystry_token');
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/login'));
  await act(async () => releaseMe());
  expect(screen.getByTestId('location').textContent).toBe('/login');
  expect(document.querySelector('.sidebar')).toBeNull();
});

test('a change to another storage key does not read the user again', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByText('管理员')).toBeTruthy();
  const before = meRequests;
  await otherTab(() => localStorage.setItem('mystry_sidebar_collapsed', '1'), 'mystry_sidebar_collapsed');
  expect(meRequests).toBe(before);
});

test('a member sees no deploy or import entry, and opening those addresses directly says there is no permission', async () => {
  localStorage.setItem('mystry_token', 'token-b');
  const router = mountApp('/deploy');
  expect(await screen.findByRole('heading', { level: 1, name: '一键部署' })).toBeTruthy();
  expect(screen.getByText('没有权限')).toBeTruthy();
  expect(screen.queryByLabelText('实例名称')).toBeNull();
  expect(await screen.findByText('成员')).toBeTruthy();
  for (const bar of ['.sidebar', '.tab-bar']) {
    expect(document.querySelector(`${bar} a[href="/deploy"]`)).toBeNull();
    expect(document.querySelector(`${bar} a[href="/import"]`)).toBeNull();
    expect(document.querySelector(`${bar} a[href="/instances"]`)).toBeTruthy();
    expect(document.querySelector(`${bar} a[href="/multiplayer"]`)).toBeTruthy();
  }

  await act(async () => { await router.navigate('/import'); });
  expect(await screen.findByRole('heading', { level: 1, name: '导入服务端' })).toBeTruthy();
  expect(screen.getByText('没有权限')).toBeTruthy();
  expect(screen.getByText('成员')).toBeTruthy();
  // The pages never mounted, so nothing only they ask for was requested.
  const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
  expect(asked.filter((url) => ADMIN_DATA.test(url) && url !== '/api/system/metrics')).toEqual([]);
  expect(screen.getByRole('link', { name: '返回首页' }).getAttribute('href')).toBe('/');
});

test('an administrator sees the deploy and import entries in both bars', async () => {
  localStorage.setItem('mystry_token', 'token-a');
  mountApp('/deploy');
  expect(await screen.findByText('管理员')).toBeTruthy();
  for (const bar of ['.sidebar', '.tab-bar']) {
    expect(document.querySelector(`${bar} a[href="/deploy"]`)).toBeTruthy();
    expect(document.querySelector(`${bar} a[href="/import"]`)).toBeTruthy();
  }
});

test('signing in to a disabled account shows why in the form and does not read the user', async () => {
  const user = userEvent.setup();
  render(<AuthProvider><LoginPage /></AuthProvider>);
  await user.type(await screen.findByLabelText('用户名'), 'someone');
  await user.type(screen.getByLabelText('密码'), 'right-password');
  await user.click(screen.getByRole('button', { name: '登录' }));
  expect(await screen.findByText(/此账号已停用/)).toBeTruthy();
  expect(screen.queryByText(/This account is disabled/)).toBeNull();
  expect(meRequests).toBe(0);
});
