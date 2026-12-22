// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import {
  accessAllows,
  type InstanceAccess,
  type InstanceAccessLevel,
  type InstancePermission,
  type ServerMessageKey,
} from '@mystry/shared';
import { App } from '../src/App';
import { AuthProvider } from '../src/auth';
import { JavaRuntimeSelect } from '../src/components/JavaRuntimeSelect';
import { t as translateNow } from '../src/i18n';
import { ROUTER_WITHOUT_TRANSITIONS } from '../src/lazyPage';
import { setupFormTestEnv } from './form-test-env';

vi.mock('@xterm/xterm', () => ({ Terminal: class {
  static strings = { promptLabel: '', tooMuchOutput: '' };
  options = { screenReaderMode: false };
  cols = 80;
  rows = 24;
  buffer = { active: { length: 0, baseY: 0, cursorY: 0, viewportY: 0, getLine: () => undefined } };
  loadAddon() {} open() {} dispose() {} scrollToBottom() {}
  write(data: string, callback?: () => void) { terminalText += data; callback?.(); }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} proposeDimensions() { return { cols: 80, rows: 24 }; } } }));

const LEVELS: InstanceAccessLevel[] = ['view', 'operate', 'manage'];
const ADDRESS = '10.126.126.1:25565';

let terminalText: string;
let role: 'admin' | 'member';
/** The instances the account may see, with what it may do there; the rest do not exist for it. */
let grants: Record<string, InstanceAccess>;
let extra: Record<string, unknown>;
let backups: unknown[];
let requests: string[];
/** Requests the server refused. A page that hides what the account cannot use never causes one. */
let refused: string[];
/** Overrides of what an instance endpoint answers, by the path after the instance id. */
let answers: Record<string, unknown>;
/** Answers the console ticket request in place of the usual ticket. */
let refuseTicket: { status: number; code: ServerMessageKey } | null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refusal = (status: number, code: ServerMessageKey) => json({ error: code, code }, status);

const instanceInfo = (id: string) => ({
  id, name: `服务器-${id}`, coreType: 'paper', status: 'running', ready: true, jarFile: 'server.jar', jvmArgs: '-Xms1G -Xmx2G',
  nodeId: 'local', acceptEula: true, javaRuntimeId: null, mcVersion: '1.21.1', installPath: null, requiresMigration: false,
  access: grants[id], ...extra,
});

/** What each instance endpoint needs, as the server's routes declare it; 'admin' is the server's default. */
function instanceNeeds(method: string, rest: string): InstancePermission | 'admin' {
  if (method === 'GET' && (rest === '' || rest === '/local-network')) return 'instance.view';
  if (method === 'GET' && (rest === '/lan' || rest === '/tunnel')) return 'multiplayer.read';
  if (rest === '/lan/friend' || rest === '/tunnel/friend-config') return 'multiplayer.friend';
  if (rest === '/console-ticket') return 'console.read';
  if (method === 'GET' && (rest === '/backups' || rest === '/backup-schedule')) return 'backup.read';
  if (method === 'POST' && rest === '/backups') return 'backup.create';
  if (/^\/(backups|backup-schedule)/.test(rest)) return 'backup.manage';
  if (/^\/(files|config)/.test(rest)) return 'files';
  if (/^\/(start|stop|restart)/.test(rest)) return 'power';
  if (rest === '' && method === 'PATCH') return 'settings';
  return 'admin';
}

function instanceAnswer(id: string, rest: string): unknown {
  if (rest === '') return instanceInfo(id);
  if (rest === '/local-network') {
    return { port: 25565, addresses: ['192.168.1.5'], publicIpv4: [], publicIpv6: [], publicHost: 'play.example.com', platform: 'win32', panelPort: 3000, serverIpBlocked: false };
  }
  if (rest === '/lan') return { enabled: true, status: 'running', peers: [], useSharedPeers: true, sharedPeers: [], joinAddress: ADDRESS, listenPort: 11010, detail: null, warning: null };
  if (rest === '/tunnel') {
    return { enabled: true, status: 'running', endpointId: 'e1', mode: 'stcp', remotePort: null, localPort: 25565, visitorBindPort: 25566, joinAddress: '127.0.0.1:25566', detail: null };
  }
  if (rest === '/console-ticket') return { ticket: 't', expiresIn: 30 };
  if (rest === '/backups') return { backups };
  if (rest === '/backup-schedule') return { enabled: true, time: '04:00', keep: 7, utcOffsetMinutes: 0, lastBackupAt: null, lastFailure: null };
  if (rest.startsWith('/files/content')) return { content: '[]' };
  if (rest.startsWith('/files')) return [];
  return {};
}

function answer(url: string, method: string): Response {
  const { pathname: path } = new URL(url, 'http://localhost');
  if (path === '/api/auth/status') return json({ needsSetup: false });
  if (path === '/api/auth/me') return json({ user: { id: 'u', username: '乙', role, mustChangePassword: false } });
  if (path === '/api/tasks') return json({ tasks: [] });
  if (path === '/api/events') return json({ events: [], unreadCount: 0, latestId: 0, hasMore: false });
  if (path === '/api/events/read') return json({ lastReadId: 0, unreadCount: 0 });
  if (path === '/api/instances' && method === 'GET') return json(Object.keys(grants).map(instanceInfo));
  if (path === '/api/system/metrics') return json({ sampledAt: '2026-12-19T10:00:00Z', cpuPercent: 10, memory: null, disk: null, instances: {}, warnings: [] });
  if (path === '/api/stats/overview') {
    return json({
      range: '7d', from: '2026-12-12T12:00:00.000Z', to: '2026-12-19T12:00:00.000Z', bucketSeconds: 3600, processMetricsSupported: true, ioMetricsSupported: true,
      ioReadFailed: { network: false, disk: false }, buckets: [], runs: [], host: { osName: 'Windows 11', cpuModel: null, cpuThreads: 8, totalMemoryBytes: 16 * 1024 ** 3, bootedAt: '2026-12-18T12:00:00.000Z' }, diskBreakdown: null,
    });
  }
  const managesOne = role === 'admin' || Object.values(grants).some((access) => accessAllows(access, 'settings'));
  if (path === '/api/system/java' && managesOne) return json({ available: true, version: '21.0.5', majorVersion: 21 });
  if (path === '/api/system/java-runtimes' && managesOne && !url.includes('refresh=1')) return json({ runtimes: [], installable: [21] });

  const [, id, rest = ''] = /^\/api\/instances\/([^/]+)(\/.*)?$/.exec(path) ?? [];
  if (id) {
    const access = grants[decodeURIComponent(id)];
    if (!access) return refusal(404, 'server.instance.notFound');
    const needs = instanceNeeds(method, rest);
    const allowed = needs === 'admin' ? access === 'admin' : accessAllows(access, needs);
    if (allowed && rest === '/console-ticket' && refuseTicket) return refusal(refuseTicket.status, refuseTicket.code);
    if (allowed) {
      const body = instanceAnswer(id, rest);
      return json(answers[rest] ? { ...(body as object), ...(answers[rest] as object) } : body);
    }
  } else if (role === 'admin') {
    if (path === '/api/frp/endpoints') {
      return json([{ id: 'e1', name: 'frp', serverAddr: 'frp.example.com', serverPort: 7000, visitHost: '', transport: 'tcp', tls: true, tokenSet: true }]);
    }
    return json({});
  }
  refused.push(`${method} ${url}`);
  return refusal(403, 'server.common.forbidden');
}

function Location() { return <span data-testid="location">{useLocation().pathname}</span>; }
function open(path: string) {
  const router = createMemoryRouter([{ path: '*', element: <><AuthProvider><App /></AuthProvider><Location /></> }], { initialEntries: [path] });
  render(<RouterProvider {...ROUTER_WITHOUT_TRANSITIONS} router={router} />);
  return router;
}
const main = () => within(document.querySelector('main') as HTMLElement);
/** Lets everything a page asks for when it opens be answered. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
const press = async (name: string) => {
  const button = await screen.findByRole('button', { name });
  await act(async () => button.click());
};
/** The next 5-second poll: coming back to the foreground polls at once. */
const pollNow = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

beforeEach(() => {
  setupFormTestEnv();
  localStorage.setItem('mystry_token', 'test-only');
  terminalText = '';
  role = 'member';
  grants = { a: 'view' };
  extra = {};
  backups = [{ id: 'b1', instanceId: 'a', instanceName: 'a', source: 'manual', createdAt: '2026-12-18T01:02:03.000Z', sizeBytes: 2048, fileCount: 3, contentBytes: 4096 }];
  requests = [];
  refused = [];
  refuseTicket = null;
  answers = {};
  // Route navigation builds Node's own Request with jsdom's AbortSignal, which Node rejects unless stubbed.
  vi.stubGlobal('Request', class {
    method = 'GET';
    headers = new Headers();
    signal: AbortSignal | undefined;
    constructor(public url: string, init?: { signal?: AbortSignal }) { this.signal = init?.signal; }
  });
  vi.stubGlobal('WebSocket', class { close() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    requests.push(String(url));
    return answer(String(url), options?.method ?? 'GET');
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const TABS: Record<InstanceAccessLevel, string[]> = {
  view: ['控制台'],
  operate: ['控制台', '备份'],
  manage: ['控制台', '文件管理', '参数配置', '备份', '实例设置'],
};

test.each(LEVELS)('at %s every page a member can open asks only for what the server allows', async (level) => {
  grants = { a: level };
  const router = open('/');
  for (const path of [
    '/', '/instances', '/deploy', '/import', '/settings',
    '/multiplayer?method=direct', '/multiplayer?method=lan', '/multiplayer?method=frp',
    '/instances/a', '/instances/a/files', '/instances/a/config', '/instances/a/backups', '/instances/a/settings',
  ]) {
    await act(async () => { await router.navigate(path); });
    await waitFor(() => expect(document.querySelector('main h1')).toBeTruthy());
    await settle();
    expect(refused, path).toEqual([]);
  }
});

test.each(LEVELS)('at %s the instance page shows only the tabs the level reaches, and the others lead to the console', async (level) => {
  grants = { a: level };
  const router = open('/instances/a');
  const tabs = within(await screen.findByRole('navigation', { name: '实例功能' }));
  expect(tabs.getAllByRole('link').map((link) => link.textContent)).toEqual(TABS[level]);

  for (const [tab, path] of [['文件管理', 'files'], ['参数配置', 'config'], ['备份', 'backups'], ['实例设置', 'settings']] as const) {
    await act(async () => { await router.navigate(`/instances/a/${path}`); });
    await settle();
    expect(screen.getByTestId('location').textContent, tab).toBe(TABS[level].includes(tab) ? `/instances/a/${path}` : '/instances/a');
  }
});

test.each([['view', false], ['operate', true], ['manage', true]] as const)('at %s the power buttons and the command box are shown: %s', async (level, shown) => {
  grants = { a: level };
  open('/instances/a');
  await screen.findByRole('heading', { level: 1, name: '服务器-a' });
  expect(Boolean(main().queryByRole('button', { name: '停止' }))).toBe(shown);
  expect(Boolean(main().queryByRole('button', { name: '重启' }))).toBe(shown);
  expect(Boolean(main().queryByRole('textbox'))).toBe(shown);
  expect(Boolean(main().queryByRole('group', { name: '常用命令' }))).toBe(shown);
  // Reading the output needs no more than view.
  expect(main().getByRole('button', { name: '复制日志' })).toBeTruthy();
});

test('the instance list offers each member only what the instance grants, and no way to add or delete one', async () => {
  grants = { a: 'view', b: 'operate' };
  open('/instances');
  const row = (name: string) => within(screen.getByRole('link', { name }).closest('li') as HTMLElement);
  await screen.findByRole('link', { name: '服务器-a' });
  expect(row('服务器-a').queryAllByRole('button')).toEqual([]);
  expect(row('服务器-b').getByRole('button', { name: '停止' })).toBeTruthy();
  await act(async () => { row('服务器-b').getByRole('button', { name: '更多操作' }).click(); });
  expect(await screen.findByText('重启实例')).toBeTruthy();
  expect(screen.queryByText('删除实例')).toBeNull();
  expect(main().queryByRole('link', { name: '一键部署' })).toBeNull();
  expect(screen.queryByText('创建空实例')).toBeNull();
});

test('a member without instances is told how they appear, with no way to add one', async () => {
  grants = {};
  const router = open('/');
  for (const path of ['/', '/instances', '/multiplayer']) {
    await act(async () => { await router.navigate(path); });
    expect(await main().findByText('管理员授权后，实例会显示在这里。'), path).toBeTruthy();
    expect(document.querySelector('a[href="/deploy"], a[href="/import"]'), path).toBeNull();
  }
  expect(refused).toEqual([]);
});

test('members get no way to open the panel to other devices; administrators do', async () => {
  open('/');
  await screen.findByRole('heading', { level: 2, name: '本机' });
  await settle();
  expect(screen.queryAllByRole('button', { name: '在其他设备上打开' })).toEqual([]);
  cleanup();
  role = 'admin';
  grants = { a: 'admin' };
  open('/');
  await waitFor(() => expect(screen.getAllByRole('button', { name: '在其他设备上打开' })).toHaveLength(2));
});

test('panel settings leave a member language, appearance, sign-out and the password', async () => {
  open('/settings');
  await screen.findByRole('button', { name: '修改密码' });
  expect(main().getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['这台设备', '账号']);
  expect(main().getByRole('combobox', { name: '语言' })).toBeTruthy();
  expect(main().getByRole('button', { name: '退出登录' })).toBeTruthy();
});

test('at operate backups can be read and made; managing them and the schedule needs manage', async () => {
  grants = { a: 'operate' };
  open('/instances/a/backups');
  const schedule = await screen.findByRole('switch', { name: '每天定时备份' }) as HTMLInputElement;
  await waitFor(() => expect(schedule.checked).toBe(true));
  expect(schedule.disabled).toBe(true);
  expect(main().getByRole('button', { name: '立即备份' })).toBeTruthy();
  for (const name of ['上传备份', '下载', '还原', '修改计划']) expect(main().queryByRole('button', { name }), name).toBeNull();
  expect(document.querySelector('.backup-row button')).toBeNull();

  grants = { a: 'manage' };
  await pollNow();
  expect(await main().findByRole('button', { name: '上传备份' })).toBeTruthy();
  expect(main().getByRole('button', { name: '下载' })).toBeTruthy();
  expect(main().getByRole('button', { name: '修改计划' })).toBeTruthy();
  expect(schedule.disabled).toBe(false);
});

test.each([['lan', '复制加入说明'], ['frp', '复制玩家配置']])('multiplayer %s: members see the status and the address, and only manage gets what players need', async (method, copy) => {
  const router = open(`/multiplayer?method=${method}`);
  const toggle = await screen.findByRole('switch', { name: '对玩家开放这个实例' }) as HTMLInputElement;
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(true);
  expect(main().getByText('只有管理员能开关。')).toBeTruthy();
  expect(main().getByText('向能管理这个实例的人要玩家加入用的文件。')).toBeTruthy();
  expect(main().getByText(method === 'lan' ? ADDRESS : '127.0.0.1:25566')).toBeTruthy();
  expect(main().queryByRole('button', { name: copy })).toBeNull();

  grants = { a: 'manage' };
  await act(async () => { await router.navigate('/'); });
  await act(async () => { await router.navigate(`/multiplayer?method=${method}`); });
  expect(await main().findByRole('button', { name: copy })).toBeTruthy();
  expect((main().getByRole('switch') as HTMLInputElement).disabled).toBe(true);
  expect(refused).toEqual([]);
});

test('direct connection: a member sees the public address but not its setting or the firewall steps', async () => {
  open('/multiplayer');
  expect(await screen.findByText('play.example.com:25565')).toBeTruthy();
  expect(main().queryByRole('textbox')).toBeNull();
  expect(document.querySelector('.direct-checklist')).toBeNull();
});

test('a start problem names its reason to everyone, and offers the fix only to who can change the settings', async () => {
  extra = { status: 'stopped', startIssue: { kind: 'java-too-old', requiredJava: 21 } };
  grants = { a: 'operate' };
  open('/instances/a');
  expect(await screen.findByText('这个服务器需要 Java 21')).toBeTruthy();
  expect(main().getByText('请联系管理员处理。')).toBeTruthy();
  expect(main().queryByRole('link', { name: '打开实例设置' })).toBeNull();

  grants = { a: 'manage' };
  await pollNow();
  expect(await main().findByRole('link', { name: '打开实例设置' })).toBeTruthy();
  // Downloading Java to the panel's computer is not something a member can do.
  expect(main().queryByRole('link', { name: /下载 Java/ })).toBeNull();
});

test('once access is withdrawn the instance page says so and stops polling, and another instance still opens', async () => {
  grants = { a: 'manage', b: 'view' };
  const router = open('/instances/a/files');
  await screen.findByRole('heading', { level: 1, name: '服务器-a' });
  await settle();

  grants = { b: 'view' };
  await pollNow();
  expect(await screen.findByText('实例不存在，或你没有访问权限')).toBeTruthy();
  expect(screen.queryByText('服务器-a')).toBeNull();
  expect(screen.getByRole('link', { name: '返回实例列表' }).getAttribute('href')).toBe('/instances');

  requests = [];
  await pollNow();
  await settle();
  expect(requests.filter((url) => url.startsWith('/api/instances/a'))).toEqual([]);

  await act(async () => { await router.navigate('/instances/b'); });
  expect(await screen.findByRole('heading', { level: 1, name: '服务器-b' })).toBeTruthy();
  // Granted again meanwhile: the earlier answer is not held against it.
  grants = { a: 'view', b: 'view' };
  await act(async () => { await router.navigate('/instances/a'); });
  expect(await screen.findByRole('heading', { level: 1, name: '服务器-a' })).toBeTruthy();
});

test('an instance that fails to load for another reason keeps the retry, not the no-access notice', async () => {
  const answering = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => (
    url === '/api/instances/a' ? refusal(404, 'server.frp.instanceNotFound') : answering(url, options)
  )));
  open('/instances/a');
  expect(await screen.findByRole('button', { name: '重新加载' })).toBeTruthy();
  expect(screen.queryByText('实例不存在，或你没有访问权限')).toBeNull();
});

test.each([
  [403, 'server.common.forbidden', true],
  [404, 'server.instance.notFound', true],
  [409, 'server.instance.busy', false],
] as const)('a console ticket refused with %s %s stops reconnecting: %s', async (status, code, stops) => {
  refuseTicket = { status, code: code as ServerMessageKey };
  open('/instances/a');
  await waitFor(() => expect(terminalText).toContain(stops ? '已停止重连' : '秒后重连'));
  expect(Boolean(screen.queryByRole('button', { name: '重新连接' }))).toBe(stops);
  const tickets = () => requests.filter((url) => url.endsWith('/console-ticket')).length;
  const before = tickets();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1300)); });
  expect(tickets() > before).toBe(!stops);
});

test('members tell runtimes of the same major version apart by full version, without paths, scans or downloads', async () => {
  const runtime = (id: string, version: string) => ({ id, path: null, version, majorVersion: 21, source: 'scan', verifiedAt: '', available: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => json(url === '/api/system/java'
    ? { available: false }
    : { runtimes: [runtime('r1', '21.0.5'), runtime('r2', '21.0.2'), runtime('r3', '21.0.5')], installable: [25] })));
  render(<JavaRuntimeSelect value={null} onChange={() => {}} mcVersion="26.3" isAdmin={false} />);
  await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(4));
  expect(screen.getAllByRole('option').slice(1).map((option) => option.textContent)).toEqual([
    'Java 21 · 21.0.5 (1)', 'Java 21 · 21.0.2', 'Java 21 · 21.0.5 (2)',
  ]);
  expect(screen.queryAllByRole('button')).toEqual([]);
  expect(screen.queryAllByRole('link')).toEqual([]);
});

test('only administrators can delete an instance from its settings', async () => {
  grants = { a: 'manage' };
  open('/instances/a/settings');
  await screen.findByRole('heading', { name: '运行环境' });
  expect(screen.queryByRole('button', { name: '删除实例' })).toBeNull();
  cleanup();
  role = 'admin';
  grants = { a: 'admin' };
  open('/instances/a/settings');
  expect(await screen.findByRole('button', { name: '删除实例' })).toBeTruthy();
});

test('an instance waiting for its migration sends a member to an administrator, on its page and in the list', async () => {
  extra = { status: 'stopped', requiresMigration: true };
  grants = { a: 'manage' };
  const router = open('/instances/a');
  expect(await screen.findByRole('heading', { level: 2, name: '迁移到面板数据目录后才能启动' })).toBeTruthy();
  expect(main().getByText('请联系管理员处理。')).toBeTruthy();
  expect(main().queryAllByRole('button')).toEqual([]);
  await act(async () => { await router.navigate('/instances'); });
  expect(await screen.findByRole('link', { name: '服务器-a' })).toBeTruthy();
  expect(screen.queryByText('去迁移')).toBeNull();
});

test.each([
  ['view', 'alive', '强制停止', false],
  ['view', 'unknown', '不是该服务器', false],
  ['operate', 'alive', '强制停止', true],
  ['operate', 'unknown', '不是该服务器', true],
] as const)('at %s a server left running by an earlier panel (%s) is reported, and "%s" is offered: %s', async (level, state, action, shown) => {
  extra = { status: 'stopped', orphanProcess: { pid: 42, startedAt: '2026-12-18T01:02:03.000Z', canGracefulStop: false, state } };
  grants = { a: level };
  const router = open('/instances/a');
  await screen.findByRole('heading', { level: 1, name: '服务器-a' });
  await settle();
  expect(Boolean(main().queryByText('请联系管理员处理。'))).toBe(!shown);
  expect(main().queryAllByRole('button', { name: action }).length > 0).toBe(shown);
  await act(async () => { await router.navigate('/instances'); });
  await screen.findByRole('link', { name: '服务器-a' });
  expect(Boolean(screen.queryByText('处理进程'))).toBe(shown);
});

test('a stopped instance whose EULA is not accepted offers to accept it only from manage up', async () => {
  extra = { status: 'stopped', acceptEula: false, startIssue: { kind: 'eula' } };
  grants = { a: 'operate', b: 'manage' };
  open('/instances');
  await screen.findByRole('link', { name: '服务器-a' });
  const row = (name: string) => within(screen.getByRole('link', { name }).closest('li') as HTMLElement);
  expect(row('服务器-a').queryByText('查看并同意')).toBeNull();
  expect(row('服务器-b').getByText('查看并同意')).toBeTruthy();
});

test.each([['view', false], ['operate', true]] as const)('direct connection at %s offers to start a stopped server: %s', async (level, shown) => {
  extra = { status: 'stopped' };
  grants = { a: level };
  open('/multiplayer?method=direct');
  expect(await screen.findByText('play.example.com:25565')).toBeTruthy();
  expect(Boolean(main().queryByRole('button', { name: '启动' }))).toBe(shown);
});

test('the relay peers of the virtual LAN are for administrators, and until it runs a member only waits for the address', async () => {
  grants = { a: 'manage' };
  answers = { '/lan': { status: 'starting', joinAddress: null, detail: { key: 'server.lan.waitingForAddress' } } };
  open('/multiplayer?method=lan');
  const detail = await screen.findByText(/虚拟局域网还在等待地址/);
  // It passes by itself, so nobody is sent to an administrator for it.
  expect(detail.textContent).not.toContain('请联系管理员处理。');
  expect(screen.queryByText('中继节点')).toBeNull();
  expect(main().queryByRole('button', { name: '复制加入说明' })).toBeNull();
});

test.each([
  ['view', 'lan', 'server.lan.needsAdminWindows', true],
  ['manage', 'lan', 'server.lan.needsAdminWindows', true],
  ['view', 'lan', 'server.lan.serverIpBlocked', true],
  ['manage', 'lan', 'server.lan.serverIpBlocked', false],
  ['manage', 'tunnel', 'server.frp.exited', true],
  ['view', 'tunnel', 'server.frp.notRunning', false],
  ['admin', 'lan', 'server.lan.exited', false],
  ['admin', 'tunnel', 'server.frp.exited', false],
] as const)('at %s the %s problem %s names an administrator: %s', async (level, kind, key, asks) => {
  if (level === 'admin') role = 'admin';
  grants = { a: level };
  answers = { [`/${kind}`]: { status: 'error', joinAddress: null, detail: { key } } };
  open(`/multiplayer?method=${kind === 'lan' ? 'lan' : 'frp'}`);
  await screen.findByRole('switch', { name: '对玩家开放这个实例' });
  const shown = await main().findByText((_, element) => element?.matches('p.callout') === true && element.textContent!.startsWith(translateNow(key).slice(0, 12)));
  expect(shown.textContent?.includes('请联系管理员处理。')).toBe(asks);
});

test.each(['lan', 'tunnel'])('a member is not told what stands in the way of a %s that is off', async (kind) => {
  answers = { [`/${kind}`]: { enabled: false, status: 'disabled', joinAddress: null, detail: { key: `server.${kind === 'lan' ? 'lan' : 'frp'}.serverIpBlocked` } } };
  open(`/multiplayer?method=${kind === 'lan' ? 'lan' : 'frp'}`);
  await screen.findByRole('switch', { name: '对玩家开放这个实例' });
  expect(main().queryByText(/server-ip/)).toBeNull();
});

test.each([['view', true], ['manage', false]] as const)('direct connection at %s: a server-ip to clear names an administrator: %s', async (level, asks) => {
  grants = { a: level };
  answers = { '/local-network': { serverIpBlocked: true, addresses: [], publicHost: null } };
  open('/multiplayer?method=direct');
  expect((await screen.findByText(/server-ip 填了具体地址/)).textContent?.includes('请联系管理员处理。')).toBe(asks);
  // With nothing left to show, the empty card goes too.
  expect(screen.queryByText('同一网络的加入地址')).toBeNull();
});

test('a member whose instance uses a Java that is gone is not told to press a button only administrators have', async () => {
  const java = { runtimes: [{ id: 'r1', path: null, version: '21.0.5', majorVersion: 21, source: 'scan', verifiedAt: '', available: true }], installable: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => json(url === '/api/system/java' ? { available: false } : java)));
  const { rerender } = render(<JavaRuntimeSelect value="gone" onChange={() => {}} mcVersion="1.21.1" isAdmin={false} />);
  expect((await screen.findByRole('alert')).textContent).toContain('请换一个');
  rerender(<JavaRuntimeSelect value={null} onChange={() => {}} mcVersion="1.21.1" isAdmin={false} />);
  expect(await screen.findByText(/未找到系统默认 Java/)).toBeTruthy();
  expect(document.body.textContent).not.toContain('重新扫描');
  expect(screen.queryAllByRole('link')).toEqual([]);
});

test('an instance found missing while it is being deleted keeps the dialog, which shows what could not be removed', async () => {
  role = 'admin';
  grants = { a: 'admin' };
  extra = { status: 'stopped' };
  let finishDelete!: (response: Response) => void;
  const answering = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === 'DELETE') return new Promise<Response>((resolve) => { finishDelete = resolve; });
    return answering(url, options);
  }));
  open('/instances/a/settings');
  await press('删除实例');
  fireEvent.change(await screen.findByRole('textbox', { name: /请输入/ }), { target: { value: '服务器-a' } });
  await press('永久删除');
  expect(finishDelete).toBeTypeOf('function');
  grants = {};
  await pollNow();
  await settle();
  expect(screen.getByRole('dialog')).toBeTruthy();
  const reason = 'EBUSY';
  await act(async () => finishDelete(json({ error: 'x', code: 'server.backups.deleteWithInstanceFailed', params: { reason } }, 500)));
  expect(await screen.findByText(/备份没能删除：EBUSY/)).toBeTruthy();

  await act(async () => { within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }).click(); });
  await pollNow();
  expect(await screen.findByText('实例不存在，或你没有访问权限')).toBeTruthy();
});

test('an answer that arrives after the one that found the instance missing brings the page back', async () => {
  const answering = globalThis.fetch;
  const held: Array<(response: Response) => void> = [];
  open('/instances/a');
  await screen.findByRole('heading', { level: 1, name: '服务器-a' });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => (
    url === '/api/instances/a' ? new Promise<Response>((resolve) => { held.push(resolve); }) : answering(url, options)
  )));
  await pollNow();
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  if (held.length < 2) throw new Error(`only ${held.length} read(s) under way`);
  await act(async () => held[1](refusal(404, 'server.instance.notFound')));
  expect(await screen.findByText('实例不存在，或你没有访问权限')).toBeTruthy();
  await act(async () => held[0](json(instanceInfo('a'))));
  expect(await screen.findByRole('heading', { level: 1, name: '服务器-a' })).toBeTruthy();
});

test('an open restart confirmation closes when the level no longer allows it', async () => {
  grants = { a: 'operate' };
  open('/instances/a');
  await press('重启');
  expect(await screen.findByRole('button', { name: '确认重启' })).toBeTruthy();
  grants = { a: 'view' };
  await pollNow();
  await waitFor(() => expect(screen.queryByRole('button', { name: '确认重启' })).toBeNull());
});

test('an empty Task Center does not point a member to pages only administrators have', async () => {
  open('/');
  await screen.findByRole('heading', { level: 2, name: '本机' });
  await act(async () => { screen.getByRole('button', { name: /打开活动/ }).click(); });
  const panel = (await screen.findByRole('heading', { name: '活动' })).closest('[aria-labelledby]') as HTMLElement;
  expect(await within(panel).findByText('备份和还原的进度会显示在这里。')).toBeTruthy();
  expect(panel.textContent).not.toMatch(/部署|导入/);
});

test.each([['view', false], ['operate', true]] as const)('at %s a stop that takes long offers to force it: %s', async (level, shown) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  extra = { status: 'stopping' };
  grants = { a: level };
  open('/instances/a');
  await screen.findByRole('heading', { level: 1, name: '服务器-a' });
  await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
  expect(Boolean(main().queryByText(/服务器仍在保存数据/))).toBe(shown);
});

test('the Windows firewall steps, done on the panel\'s computer, are for administrators', async () => {
  open('/multiplayer?method=direct');
  expect(await screen.findByText('192.168.1.5:25565')).toBeTruthy();
  expect(main().queryByText(/Windows/)).toBeNull();
  cleanup();
  role = 'admin';
  grants = { a: 'admin' };
  open('/multiplayer?method=direct');
  expect(await screen.findByText('192.168.1.5:25565')).toBeTruthy();
  expect(main().queryAllByText(/Windows/).length).toBeGreaterThan(0);
});

test('a member who copies a public address is told so when there is no local address to show', async () => {
  answers = { '/local-network': { serverIpBlocked: true, addresses: [] } };
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText: async () => {} } } }));
  open('/multiplayer?method=direct');
  await press('复制 play.example.com:25565');
  expect(await main().findByText(/已复制/)).toBeTruthy();
});

test('with an invalid port there is no address to give a member, so neither address card shows', async () => {
  answers = { '/local-network': { port: null } };
  open('/multiplayer?method=direct');
  expect(await screen.findByText(/server-port 不是有效端口/)).toBeTruthy();
  expect(screen.queryByText('同一网络的加入地址')).toBeNull();
  expect(screen.queryByText('公网加入地址')).toBeNull();
});

test('without a local address a member is sent to an administrator only when there is no public one either', async () => {
  answers = { '/local-network': { addresses: [], publicHost: null } };
  open('/multiplayer?method=direct');
  expect((await screen.findByText(/没找到可用的地址/)).textContent).toContain('请联系管理员处理。');
  expect(main().queryByText(/127\.0\.0\.1/)).toBeNull();
  cleanup();
  answers = { '/local-network': { addresses: [] } };
  open('/multiplayer?method=direct');
  expect((await screen.findByText(/没找到可用的地址/)).textContent).not.toContain('请联系管理员处理。');
});

test('a restart confirmation left open when access was withdrawn does not come back on another instance', async () => {
  grants = { a: 'operate', b: 'operate' };
  const router = open('/instances/a');
  await press('重启');
  expect(await screen.findByRole('button', { name: '确认重启' })).toBeTruthy();
  grants = { b: 'operate' };
  await pollNow();
  expect(await screen.findByText('实例不存在，或你没有访问权限')).toBeTruthy();
  await act(async () => { await router.navigate('/instances/b'); });
  expect(await screen.findByRole('heading', { level: 1, name: '服务器-b' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '确认重启' })).toBeNull();
});
