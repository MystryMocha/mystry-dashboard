// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { InstanceGrant, InstanceInfo, ServerMessageKey, UserRole, UserSummary } from '@mystry/shared';
import { AuthProvider } from '../src/auth';
import { ROUTER_WITHOUT_TRANSITIONS } from '../src/lazyPage';
import { SettingsPage } from '../src/pages/SettingsPage';
import { setupFormTestEnv } from './form-test-env';

beforeEach(setupFormTestEnv);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const account = (id: string, username: string, extra: Partial<UserSummary> = {}): UserSummary => ({
  id, username, role: 'admin', disabled: false, mustChangePassword: false, grantCount: 0, createdAt: '2026-11-01T00:00:00.000Z', ...extra,
});

const instance = (id: string, name: string, coreType: InstanceInfo['coreType'], mcVersion: string): InstanceInfo => ({
  id,
  name,
  coreType,
  mcVersion,
  jarFile: 'server.jar',
  jvmArgs: '',
  status: 'stopped',
  eulaAccepted: true,
  nodeId: 'local',
  javaRuntimeId: null,
  installPath: null,
  access: 'admin',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
});

const INSTANCES: InstanceInfo[] = [
  instance('survival', '生存服 1.21', 'paper', '1.21.4'),
  instance('creative', '建筑创造服', 'vanilla', '1.21.4'),
  instance('custom-box', '自建服务端', 'custom', ''),
];

/** The signed-in administrator, one who has not chosen a password yet, a disabled one, and one with a slash in its id to check the encoding. */
const ACCOUNTS = [
  account('u-owner', 'owner'),
  account('u-alice', 'alice', { mustChangePassword: true }),
  account('u-bob', 'bob', { disabled: true }),
  account('c/1', 'carol'),
];

type Call = { method: string; url: string; body?: unknown };

type Backend = {
  users: UserSummary[];
  instances: InstanceInfo[];
  grants: Record<string, InstanceGrant[]>;
  calls: Call[];
  /** Answers the next change instead of the fake server, once; it can also change the accounts first, as another administrator would. */
  refuseNext: ((call: Call) => Response) | null;
  /** Holds every change until released, to see the dialog while it waits. */
  gate: Promise<void> | null;
  failList: boolean;
  failGrantsLoad: boolean;
};

const refusal = (status: number, code: ServerMessageKey, error: string) =>
  new Response(JSON.stringify({ error, code }), { status });

/** A small stand-in for the users and grants API: it keeps the accounts and grants, so a read after a change shows what the change did. */
function renderSettings(options: {
  role?: UserRole;
  users?: UserSummary[];
  instances?: InstanceInfo[];
  grants?: Record<string, InstanceGrant[]>;
  failList?: boolean;
  failGrantsLoad?: boolean;
} = {}): Backend {
  const backend: Backend = {
    users: (options.users ?? ACCOUNTS).map((user) => ({ ...user })),
    instances: (options.instances ?? INSTANCES).map((entry) => ({ ...entry })),
    grants: Object.fromEntries(Object.entries(options.grants ?? {}).map(([id, list]) => [id, list.map((g) => ({ ...g }))])),
    calls: [],
    refuseNext: null,
    gate: null,
    failList: options.failList ?? false,
    failGrantsLoad: options.failGrantsLoad ?? false,
  };
  const me = { id: 'u-owner', username: 'owner', role: options.role ?? 'admin', mustChangePassword: false };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? 'GET', url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
    backend.calls.push(call);
    const json = (data: unknown) => new Response(JSON.stringify(data));
    if (url === '/api/auth/status') return json({ needsSetup: false });
    if (url === '/api/auth/me') return json({ user: me });
    if (url === '/api/instances' && call.method === 'GET') return json(backend.instances);
    if (url === '/api/users' && call.method === 'GET') {
      // An unexpected failure carries no message key, so its text is shown as it is.
      return backend.failList ? new Response(JSON.stringify({ error: 'database is locked' }), { status: 500 }) : json(backend.users);
    }
    if (!url.startsWith('/api/users')) return json({});

    const grantsMatch = /^\/api\/users\/([^/]+)\/grants$/.exec(url);
    if (grantsMatch && call.method === 'GET') {
      if (backend.failGrantsLoad) return new Response(JSON.stringify({ error: 'grants unavailable' }), { status: 500 });
      const targetId = decodeURIComponent(grantsMatch[1]!);
      if (!backend.users.some((user) => user.id === targetId)) return refusal(404, 'server.users.notFound', 'The account was not found.');
      return json(backend.grants[targetId] ?? []);
    }

    if (backend.gate) await backend.gate;
    if (backend.refuseNext) {
      const refuse = backend.refuseNext;
      backend.refuseNext = null;
      return refuse(call);
    }
    const body = call.body as Record<string, unknown> | undefined;
    if (grantsMatch && call.method === 'PUT') {
      const targetId = decodeURIComponent(grantsMatch[1]!);
      const target = backend.users.find((user) => user.id === targetId);
      if (!target) return refusal(404, 'server.users.notFound', 'The account was not found.');
      const submitted = (body?.grants ?? []) as InstanceGrant[];
      for (const grant of submitted) {
        if (!backend.instances.some((entry) => entry.id === grant.instanceId)) {
          return new Response(JSON.stringify({
            error: `Instance ${grant.instanceId} was not found.`,
            code: 'server.users.grantInstanceNotFound',
            params: { instanceId: grant.instanceId },
          }), { status: 400 });
        }
      }
      backend.grants[targetId] = submitted;
      target.grantCount = submitted.length;
      return json(submitted);
    }
    if (url === '/api/users') {
      const created = account(`u-${String(body?.username)}`, String(body?.username), { role: body?.role as UserRole, mustChangePassword: true });
      backend.users.push(created);
      return json(created);
    }
    const [, id, password] = /^\/api\/users\/([^/]+)(\/password)?$/.exec(url) ?? [];
    const target = backend.users.find((user) => user.id === decodeURIComponent(id ?? ''));
    if (!target) return refusal(404, 'server.users.notFound', 'The account was not found.');
    if (password) target.mustChangePassword = true;
    else if (call.method === 'PATCH') Object.assign(target, body);
    else if (call.method === 'DELETE') backend.users = backend.users.filter((user) => user !== target);
    return json(password || call.method === 'DELETE' ? { ok: true } : target);
  }));
  localStorage.setItem('mystry_token', 'test-only');
  render(<MemoryRouter {...ROUTER_WITHOUT_TRANSITIONS}><AuthProvider><SettingsPage /></AuthProvider></MemoryRouter>);
  return backend;
}

const changes = (backend: Backend) => backend.calls.filter((call) => call.url.startsWith('/api/users') && call.method !== 'GET');
const listReads = (backend: Backend) => backend.calls.filter((call) => call.url === '/api/users' && call.method === 'GET').length;

async function usersSection(): Promise<HTMLElement> {
  const section = await screen.findByRole('region', { name: '用户' });
  await within(section).findByText('owner');
  return section;
}

function rowOf(section: HTMLElement, username: string): HTMLElement {
  return within(section).getByText(username).closest('.list-row') as HTMLElement;
}

async function choose(username: string, item: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: `${username} 的操作` }));
  await user.click(screen.getByRole('menuitem', { name: item }));
}

test('administrators see every account after Account: their own is marked You with no menu, and Disabled and Must change password are tagged', async () => {
  renderSettings();
  const section = await usersSection();
  const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
  expect(headings.slice(headings.indexOf('账号'), headings.indexOf('账号') + 3)).toEqual(['账号', '用户', '运行信息']);

  const own = rowOf(section, 'owner');
  expect(within(own).getByText('你')).toBeTruthy();
  expect(within(own).getByText('管理员')).toBeTruthy();
  expect(within(own).queryByRole('button')).toBeNull();

  const alice = rowOf(section, 'alice');
  expect(within(alice).getByText('需改密码').closest('.status-pill')!.classList.contains('warning')).toBe(true);
  expect(within(alice).queryByText('已停用')).toBeNull();
  expect(within(alice).queryByText('你')).toBeNull();

  const bob = rowOf(section, 'bob');
  const disabled = within(bob).getByText('已停用').closest('.status-pill')!;
  expect(['warning', 'crashed', 'running'].some((tone) => disabled.classList.contains(tone))).toBe(false);
  expect(within(bob).queryByText('需改密码')).toBeNull();

  const carol = rowOf(section, 'carol');
  expect(within(carol).queryByText('已停用')).toBeNull();
  expect(within(carol).queryByText('需改密码')).toBeNull();
  expect(within(carol).getByRole('button', { name: 'carol 的操作' })).toBeTruthy();
});

test('members get no Users section and never ask for the account list', async () => {
  const backend = renderSettings({ role: 'member' });
  // Until the signed-in account arrives nobody is an administrator, so wait for its role before checking.
  await screen.findByText('成员');
  expect(screen.queryByRole('region', { name: '用户' })).toBeNull();
  expect(backend.calls.some((call) => call.url.startsWith('/api/users'))).toBe(false);
});

test('New User defaults to member, lets the administrator pick administrator, waits busy, then closes and lists the new account', async () => {
  const user = userEvent.setup();
  const backend = renderSettings();
  const section = await usersSection();
  await user.click(within(section).getByRole('button', { name: '新建用户' }));
  const dialog = screen.getByRole('dialog', { name: '新建用户' });
  const roleGroup = within(dialog).getByRole('group', { name: '角色' });
  expect(within(roleGroup).getByRole('button', { name: '成员' }).getAttribute('aria-pressed')).toBe('true');
  expect(within(roleGroup).getByRole('button', { name: '管理员' }).getAttribute('aria-pressed')).toBe('false');
  expect(within(dialog).getByText('只能访问你授权的实例，不能修改面板设置。新建后可在菜单里分配实例权限。')).toBeTruthy();

  const create = within(dialog).getByRole('button', { name: '新建' }) as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  await user.type(within(dialog).getByLabelText('用户名'), 'dave');
  await user.type(within(dialog).getByLabelText('初始密码'), 'initial-pass-12');

  let release!: () => void;
  backend.gate = new Promise((resolve) => { release = resolve; });
  await user.click(create);
  const busy = within(dialog).getByRole('button', { name: '处理中…' }) as HTMLButtonElement;
  expect(busy.disabled).toBe(true);
  expect((within(dialog).getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true);
  release();

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes(backend)).toEqual([
    { method: 'POST', url: '/api/users', body: { username: 'dave', password: 'initial-pass-12', role: 'member' } },
  ]);
  const daveRow = rowOf(section, 'dave');
  expect(within(daveRow).getByText('成员，未授权实例')).toBeTruthy();
  expect(within(daveRow).getByText('需改密码')).toBeTruthy();

  // Opened again, it starts empty and back on Member; switching to Administrator sends role: 'admin'.
  await user.click(within(section).getByRole('button', { name: '新建用户' }));
  const again = screen.getByRole('dialog', { name: '新建用户' });
  expect((within(again).getByLabelText('用户名') as HTMLInputElement).value).toBe('');
  expect((within(again).getByLabelText('初始密码') as HTMLInputElement).value).toBe('');
  const againRoleGroup = within(again).getByRole('group', { name: '角色' });
  expect(within(againRoleGroup).getByRole('button', { name: '成员' }).getAttribute('aria-pressed')).toBe('true');
  await user.click(within(againRoleGroup).getByRole('button', { name: '管理员' }));
  expect(within(again).getByText('拥有面板和所有实例的完整权限，包括用户管理与面板设置。')).toBeTruthy();
  await user.type(within(again).getByLabelText('用户名'), 'eve');
  await user.type(within(again).getByLabelText('初始密码'), 'initial-pass-12');
  await user.click(within(again).getByRole('button', { name: '新建' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes(backend).at(-1)).toEqual({
    method: 'POST', url: '/api/users', body: { username: 'eve', password: 'initial-pass-12', role: 'admin' },
  });
  expect(within(rowOf(section, 'eve')).getByText('管理员')).toBeTruthy();
});

test('a taken username is explained in the dialog, which stays open, and the list is read again', async () => {
  const user = userEvent.setup();
  const backend = renderSettings();
  const section = await usersSection();
  await user.click(within(section).getByRole('button', { name: '新建用户' }));
  const dialog = screen.getByRole('dialog', { name: '新建用户' });
  await user.type(within(dialog).getByLabelText('用户名'), 'dave');
  await user.type(within(dialog).getByLabelText('初始密码'), 'initial-pass-12');
  // Another administrator created the same name a moment earlier.
  backend.refuseNext = () => {
    backend.users.push(account('u-other', 'dave'));
    return refusal(409, 'server.users.usernameTaken', 'This username is already taken.');
  };
  const readsBefore = listReads(backend);
  await user.click(within(dialog).getByRole('button', { name: '新建' }));

  expect((await within(dialog).findByRole('alert')).textContent).toBe('用户名已被占用');
  expect(screen.getByRole('dialog', { name: '新建用户' })).toBe(dialog);
  expect(await within(section).findByText('dave')).toBeTruthy();
  expect(listReads(backend)).toBe(readsBefore + 1);
});

test('Reset Password sends only the new password to that account, closes, and the account must then change it', async () => {
  const user = userEvent.setup();
  const backend = renderSettings();
  const section = await usersSection();
  await choose('carol', '重置密码');
  const dialog = screen.getByRole('dialog', { name: '重置 carol 的密码' });
  expect(within(dialog).getByText(/carol 已登录的设备会退出/)).toBeTruthy();
  await user.type(within(dialog).getByLabelText('新密码'), 'replacement-12');
  await user.click(within(dialog).getByRole('button', { name: '重置密码' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes(backend)).toEqual([{ method: 'POST', url: '/api/users/c%2F1/password', body: { password: 'replacement-12' } }]);
  await waitFor(() => expect(within(rowOf(section, 'carol')).queryByText('需改密码')).toBeTruthy());
});

test('Disable asks first and says what happens, sends nothing when cancelled, and sends disabled: true when confirmed', async () => {
  const user = userEvent.setup();
  const backend = renderSettings();
  const section = await usersSection();
  await choose('carol', '停用');
  let dialog = screen.getByRole('dialog', { name: '停用 carol？' });
  expect(dialog.textContent).toContain('carol 会马上退出所有设备，打开的控制台也会断开，之后不能登录。');
  await user.click(within(dialog).getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(changes(backend)).toEqual([]);

  await choose('carol', '停用');
  dialog = screen.getByRole('dialog', { name: '停用 carol？' });
  const confirm = within(dialog).getByRole('button', { name: '停用' });
  // Disabling can be undone with Enable, so it is not styled as an irreversible confirmation.
  expect(confirm.classList.contains('btn-destructive')).toBe(false);
  await user.click(confirm);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes(backend)).toEqual([{ method: 'PATCH', url: '/api/users/c%2F1', body: { disabled: true } }]);
  await waitFor(() => expect(within(rowOf(section, 'carol')).queryByText('已停用')).toBeTruthy());
});

test('Enable needs no confirmation and sends disabled: false right away', async () => {
  const backend = renderSettings();
  const section = await usersSection();
  await choose('bob', '启用');
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(within(rowOf(section, 'bob')).queryByText('已停用')).toBeNull());
  expect(changes(backend)).toEqual([{ method: 'PATCH', url: '/api/users/u-bob', body: { disabled: false } }]);
});

test('while Enable is still out, the menu of another account offers nothing to start', async () => {
  const user = userEvent.setup();
  const backend = renderSettings();
  const section = await usersSection();
  let release!: () => void;
  backend.gate = new Promise((resolve) => { release = resolve; });
  await choose('bob', '启用');

  await user.click(screen.getByRole('button', { name: 'carol 的操作' }));
  const items = screen.getAllByRole('menuitem') as HTMLButtonElement[];
  expect(items.map((item) => item.textContent)).toEqual(['设为成员', '重置密码', '停用', '删除']);
  expect(items.every((item) => item.disabled)).toBe(true);

  release();
  await waitFor(() => expect(within(rowOf(section, 'bob')).queryByText('已停用')).toBeNull());
  expect(changes(backend)).toEqual([{ method: 'PATCH', url: '/api/users/u-bob', body: { disabled: false } }]);
});

test('Delete asks with Delete Permanently, sends DELETE, drops the account and moves focus to New User', async () => {
  const user = userEvent.setup();
  const backend = renderSettings();
  const section = await usersSection();
  await choose('carol', '删除');
  const dialog = screen.getByRole('dialog', { name: '删除 carol？' });
  expect(dialog.textContent).toContain('账号删除后不能恢复，carol 会马上退出所有设备。');
  const confirm = within(dialog).getByRole('button', { name: '永久删除' });
  expect(confirm.classList.contains('btn-destructive')).toBe(true);
  await user.click(confirm);

  await waitFor(() => expect(within(section).queryByText('carol')).toBeNull());
  expect(changes(backend)).toEqual([{ method: 'DELETE', url: '/api/users/c%2F1' }]);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(within(section).getByRole('button', { name: '新建用户' }));
});

test('an account removed elsewhere: Enable says it was not found under the list, and the list drops it', async () => {
  const backend = renderSettings();
  const section = await usersSection();
  backend.refuseNext = () => {
    backend.users = backend.users.filter((user) => user.username !== 'bob');
    return refusal(404, 'server.users.notFound', 'The account was not found.');
  };
  await choose('bob', '启用');
  expect((await within(section).findByRole('alert')).textContent).toBe('找不到这个账号');
  await waitFor(() => expect(within(section).queryByText('bob')).toBeNull());
});

test('a list that cannot be read says why and offers Retry, which recovers', async () => {
  const user = userEvent.setup();
  const backend = renderSettings({ failList: true });
  const section = await screen.findByRole('region', { name: '用户' });
  expect((await within(section).findByRole('alert')).textContent).toBe('database is locked');
  expect(within(section).queryByRole('button', { name: '新建用户' })).toBeNull();

  backend.failList = false;
  await user.click(within(section).getByRole('button', { name: '重试' }));
  expect(await within(section).findByText('alice')).toBeTruthy();
  expect(within(section).queryByRole('alert')).toBeNull();
});

test('role subtitles and menus hide Instance Access on administrators and show it first on members', async () => {
  const user = userEvent.setup();
  renderSettings({
    users: [
      account('u-owner', 'owner'),
      account('u-admin-grants', 'deputy', { role: 'admin', grantCount: 2 }),
      account('u-member-empty', 'fresh', { role: 'member', grantCount: 0 }),
      account('u-member-two', 'helper', { role: 'member', grantCount: 2 }),
    ],
  });
  const section = await usersSection();

  expect(within(rowOf(section, 'deputy')).getByText('管理员')).toBeTruthy();
  expect(within(rowOf(section, 'fresh')).getByText('成员，未授权实例')).toBeTruthy();
  expect(within(rowOf(section, 'helper')).getByText('成员，已授权 2 个实例')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'deputy 的操作' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['设为成员', '重置密码', '停用', '删除']);
  await user.keyboard('{Escape}');

  await user.click(screen.getByRole('button', { name: 'helper 的操作' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['实例授权', '设为管理员', '重置密码', '停用', '删除']);
});

test('changing roles confirms with context-aware copy, updates the row, and reports lastAdministrator errors', async () => {
  const user = userEvent.setup();
  const backend = renderSettings({
    users: [
      account('u-owner', 'owner'),
      account('u-alice', 'alice', { role: 'admin', grantCount: 0 }),
      account('u-deputy', 'deputy', { role: 'admin', grantCount: 2 }),
    ],
  });
  const section = await usersSection();

  await choose('alice', '设为成员');
  const demoteZero = screen.getByRole('dialog', { name: '将 alice 设为成员？' });
  expect(demoteZero.textContent).toContain('当前未授权任何实例，降级后看不到任何实例');
  const demoteBtn = within(demoteZero).getByRole('button', { name: '设为成员' });
  expect(demoteBtn.classList.contains('btn-destructive')).toBe(false);
  await user.click(demoteBtn);
  await waitFor(() => expect(within(rowOf(section, 'alice')).getByText('成员，未授权实例')).toBeTruthy());
  expect(changes(backend).at(-1)).toEqual({ method: 'PATCH', url: '/api/users/u-alice', body: { role: 'member' } });

  await choose('deputy', '设为成员');
  const demoteSaved = screen.getByRole('dialog', { name: '将 deputy 设为成员？' });
  expect(demoteSaved.textContent).toContain('按已保存的 2 个实例授权访问');
  await user.click(within(demoteSaved).getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog')).toBeNull();

  // Promote alice back to administrator.
  await choose('alice', '设为管理员');
  const promoteDialog = screen.getByRole('dialog', { name: '将 alice 设为管理员？' });
  await user.click(within(promoteDialog).getByRole('button', { name: '设为管理员' }));
  await waitFor(() => expect(within(rowOf(section, 'alice')).getByText('管理员')).toBeTruthy());

  // 409 lastAdministrator keeps the dialog open, alerts, and refreshes the list.
  await choose('deputy', '设为成员');
  const guarded = screen.getByRole('dialog', { name: '将 deputy 设为成员？' });
  backend.refuseNext = () => refusal(409, 'server.users.lastAdministrator', 'At least one enabled administrator must remain.');
  const readsBefore = listReads(backend);
  await user.click(within(guarded).getByRole('button', { name: '设为成员' }));
  expect((await within(guarded).findByRole('alert')).textContent).toBe('至少要保留一个启用中的管理员');
  expect(listReads(backend)).toBe(readsBefore + 1);
});

test('Instance Access edits levels, toggles the Manage warning, saves non-empty grants and updates the row count', async () => {
  const user = userEvent.setup();
  const backend = renderSettings({
    users: [
      account('u-owner', 'owner'),
      account('c/1', 'xiaoming', { role: 'member', grantCount: 1 }),
    ],
    grants: {
      'c/1': [{ instanceId: 'survival', level: 'operate' }],
    },
  });
  const section = await usersSection();

  await choose('xiaoming', '实例授权');
  const dialog = await screen.findByRole('dialog', { name: 'xiaoming 的实例授权' });
  const survivalSelect = (await within(dialog).findByLabelText('生存服 1.21')) as HTMLSelectElement;
  const creativeSelect = within(dialog).getByLabelText('建筑创造服') as HTMLSelectElement;
  const customSelect = within(dialog).getByLabelText('自建服务端') as HTMLSelectElement;
  expect(survivalSelect.value).toBe('operate');
  expect(creativeSelect.value).toBe('none');
  expect(customSelect.value).toBe('none');
  expect(within(dialog).getByText('Paper 1.21.4')).toBeTruthy();
  expect(within(dialog).getByText('自定义 Jar')).toBeTruthy();

  const saveBtn = within(dialog).getByRole('button', { name: '保存' }) as HTMLButtonElement;
  expect(saveBtn.disabled).toBe(true);
  expect(within(dialog).queryByRole('note')).toBeNull();

  // Dirty check enables Save; reverting disables it again.
  await user.selectOptions(creativeSelect, 'view');
  expect(saveBtn.disabled).toBe(false);
  await user.selectOptions(creativeSelect, 'none');
  expect(saveBtn.disabled).toBe(true);

  // Manage warning shows with count and disappears once removed.
  await user.selectOptions(survivalSelect, 'manage');
  expect((await within(dialog).findByRole('note')).textContent).toContain('已授予「管理」档（1 个实例）');
  await user.selectOptions(creativeSelect, 'manage');
  expect(within(dialog).getByRole('note').textContent).toContain('已授予「管理」档（2 个实例）');
  await user.selectOptions(creativeSelect, 'view');
  expect(within(dialog).getByRole('note').textContent).toContain('已授予「管理」档（1 个实例）');
  await user.selectOptions(survivalSelect, 'operate');
  expect(within(dialog).queryByRole('note')).toBeNull();

  // Save omits "none" entries and updates the member subtitle count.
  await user.selectOptions(survivalSelect, 'manage');
  await user.click(saveBtn);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes(backend)).toEqual([{
    method: 'PUT',
    url: '/api/users/c%2F1/grants',
    body: {
      grants: [
        { instanceId: 'survival', level: 'manage' },
        { instanceId: 'creative', level: 'view' },
      ],
    },
  }]);
  await waitFor(() => expect(within(rowOf(section, 'xiaoming')).getByText('成员，已授权 2 个实例')).toBeTruthy());
});

test('Instance Access handles empty instances, load failures with retry, deleted account 404 and deleted instance 400', async () => {
  const user = userEvent.setup();
  const backend = renderSettings({
    users: [
      account('u-owner', 'owner'),
      account('u-member', 'xiaoming', { role: 'member', grantCount: 1 }),
    ],
    instances: [],
    failGrantsLoad: true,
  });
  const section = await usersSection();

  // Load failure offers Retry; retrying with no instances shows empty guidance and Close only.
  await choose('xiaoming', '实例授权');
  const dialog = await screen.findByRole('dialog', { name: 'xiaoming 的实例授权' });
  expect((await within(dialog).findByRole('alert')).textContent).toBe('grants unavailable');
  backend.failGrantsLoad = false;
  await user.click(within(dialog).getByRole('button', { name: '重试' }));
  expect(await within(dialog).findByText(/还没有可授权的实例/)).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: '保存' })).toBeNull();
  await user.click(within(dialog).getByRole('button', { name: '关闭' }));
  expect(screen.queryByRole('dialog')).toBeNull();

  // When an instance was deleted after opening, saving alerts, prunes it and preserves remaining edits.
  backend.instances = INSTANCES.slice(0, 2);
  backend.grants['u-member'] = [{ instanceId: 'survival', level: 'view' }];
  await choose('xiaoming', '实例授权');
  const editDialog = await screen.findByRole('dialog', { name: 'xiaoming 的实例授权' });
  await user.selectOptions(await within(editDialog).findByLabelText('建筑创造服'), 'operate');
  // Another administrator deletes "survival" before Save lands.
  backend.instances = [INSTANCES[1]!];
  await user.click(within(editDialog).getByRole('button', { name: '保存' }));
  expect((await within(editDialog).findByRole('alert')).textContent).toContain('找不到实例 survival');
  await waitFor(() => expect(within(editDialog).queryByLabelText('生存服 1.21')).toBeNull());
  expect((within(editDialog).getByLabelText('建筑创造服') as HTMLSelectElement).value).toBe('operate');
  await user.click(within(editDialog).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(rowOf(section, 'xiaoming')).getByText('成员，已授权 1 个实例')).toBeTruthy();

  // 404 when loading grants refreshes the account list.
  backend.users = [account('u-owner', 'owner')];
  const readsBefore = listReads(backend);
  // Open dialog before list is refreshed via stale user row in the DOM.
  await choose('xiaoming', '实例授权');
  const missingDialog = await screen.findByRole('dialog', { name: 'xiaoming 的实例授权' });
  expect((await within(missingDialog).findByRole('alert')).textContent).toBe('找不到这个账号');
  await waitFor(() => expect(listReads(backend)).toBe(readsBefore + 1));
});

test('Instance Access revokes all grants, handles save 404, last-instance deletion 400 and unmount during save', async () => {
  const user = userEvent.setup();
  const backend = renderSettings({
    users: [
      account('u-owner', 'owner'),
      account('u-member', 'xiaoming', { role: 'member', grantCount: 1 }),
    ],
    instances: [INSTANCES[0]!],
    grants: { 'u-member': [{ instanceId: 'survival', level: 'view' }] },
  });
  const section = await usersSection();

  // Revoking every grant sends an empty list and resets the row subtitle.
  await choose('xiaoming', '实例授权');
  let dialog = await screen.findByRole('dialog', { name: 'xiaoming 的实例授权' });
  await user.selectOptions(await within(dialog).findByLabelText('生存服 1.21'), 'none');
  await user.click(within(dialog).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes(backend).at(-1)).toEqual({
    method: 'PUT', url: '/api/users/u-member/grants', body: { grants: [] },
  });
  await waitFor(() => expect(within(rowOf(section, 'xiaoming')).getByText('成员，未授权实例')).toBeTruthy());

  // When the last instance is removed before saving, the dialog switches to empty guidance with Close only and refreshes grant counts.
  backend.grants['u-member'] = [{ instanceId: 'survival', level: 'view' }];
  await choose('xiaoming', '实例授权');
  dialog = await screen.findByRole('dialog', { name: 'xiaoming 的实例授权' });
  await user.selectOptions(await within(dialog).findByLabelText('生存服 1.21'), 'operate');
  backend.instances = [];
  backend.grants['u-member'] = [];
  backend.users.find((entry) => entry.id === 'u-member')!.grantCount = 0;
  const staleReadsBefore = listReads(backend);
  await user.click(within(dialog).getByRole('button', { name: '保存' }));
  expect((await within(dialog).findByRole('alert')).textContent).toContain('找不到实例 survival');
  expect(await within(dialog).findByText(/还没有可授权的实例/)).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: '保存' })).toBeNull();
  await waitFor(() => expect(listReads(backend)).toBe(staleReadsBefore + 1));
  await user.click(within(dialog).getByRole('button', { name: '关闭' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(within(rowOf(section, 'xiaoming')).getByText('成员，未授权实例')).toBeTruthy();

  // 404 when saving grants keeps the dialog open with an alert and refreshes the account list.
  backend.instances = [INSTANCES[0]!];
  await choose('xiaoming', '实例授权');
  dialog = await screen.findByRole('dialog', { name: 'xiaoming 的实例授权' });
  await user.selectOptions(await within(dialog).findByLabelText('生存服 1.21'), 'view');
  backend.users = [account('u-owner', 'owner')];
  const readsBefore = listReads(backend);
  await user.click(within(dialog).getByRole('button', { name: '保存' }));
  expect((await within(dialog).findByRole('alert')).textContent).toBe('找不到这个账号');
  await waitFor(() => expect(listReads(backend)).toBe(readsBefore + 1));
  await user.click(within(dialog).getByRole('button', { name: '取消' }));
  await waitFor(() => expect(within(section).queryByText('xiaoming')).toBeNull());

  // Unmounting while a save is in flight must not trigger a follow-up GET /api/users.
  cleanup();
  const lateBackend = renderSettings({
    users: [
      account('u-owner', 'owner'),
      account('u-member', 'xiaoming', { role: 'member', grantCount: 0 }),
    ],
    instances: [INSTANCES[0]!],
  });
  await usersSection();
  await choose('xiaoming', '实例授权');
  const lateDialog = await screen.findByRole('dialog', { name: 'xiaoming 的实例授权' });
  await user.selectOptions(await within(lateDialog).findByLabelText('生存服 1.21'), 'view');
  let release!: () => void;
  lateBackend.gate = new Promise((resolve) => { release = resolve; });
  const readsBeforeUnmount = listReads(lateBackend);
  await user.click(within(lateDialog).getByRole('button', { name: '保存' }));
  expect(changes(lateBackend)).toEqual([{
    method: 'PUT', url: '/api/users/u-member/grants', body: { grants: [{ instanceId: 'survival', level: 'view' }] },
  }]);
  cleanup();
  release();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(listReads(lateBackend)).toBe(readsBeforeUnmount);
});

test('New User and Reset Password allow short passwords, keep behavioral help visible on byte-limit errors, and drop the 12-character text', async () => {
  const user = userEvent.setup();
  const backend = renderSettings();
  const section = await usersSection();

  await user.click(within(section).getByRole('button', { name: '新建用户' }));
  const createDialog = screen.getByRole('dialog', { name: '新建用户' });
  expect(within(createDialog).getByText('对方第一次登录后要改成自己的密码。')).toBeTruthy();
  expect(within(createDialog).queryByText(/12/)).toBeNull();
  const createPassword = within(createDialog).getByLabelText('初始密码');
  const createSubmit = within(createDialog).getByRole('button', { name: '新建' }) as HTMLButtonElement;
  await user.type(within(createDialog).getByLabelText('用户名'), 'tiny');
  await user.click(createPassword);
  await user.paste('a'.repeat(73));
  await user.tab();
  expect(within(createDialog).getByText('密码最多 72 字节')).toBeTruthy();
  expect(within(createDialog).getByText('对方第一次登录后要改成自己的密码。')).toBeTruthy();
  expect(createSubmit.disabled).toBe(true);
  await user.clear(createPassword);
  await user.type(createPassword, '1');
  expect(within(createDialog).queryByText('密码最多 72 字节')).toBeNull();
  expect(createSubmit.disabled).toBe(false);
  await user.click(createSubmit);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes(backend).at(-1)).toEqual({
    method: 'POST', url: '/api/users', body: { username: 'tiny', password: '1', role: 'member' },
  });

  await choose('carol', '重置密码');
  const resetDialog = screen.getByRole('dialog', { name: '重置 carol 的密码' });
  expect(within(resetDialog).getByText('carol 已登录的设备会退出，下次登录要改成自己的密码。')).toBeTruthy();
  expect(within(resetDialog).queryByText(/12/)).toBeNull();
  const resetPassword = within(resetDialog).getByLabelText('新密码');
  const resetSubmit = within(resetDialog).getByRole('button', { name: '重置密码' }) as HTMLButtonElement;
  await user.click(resetPassword);
  await user.paste('a'.repeat(73));
  await user.tab();
  expect(within(resetDialog).getByText('密码最多 72 字节')).toBeTruthy();
  expect(within(resetDialog).getByText('carol 已登录的设备会退出，下次登录要改成自己的密码。')).toBeTruthy();
  expect(resetSubmit.disabled).toBe(true);
  await user.clear(resetPassword);
  await user.type(resetPassword, 'x');
  expect(within(resetDialog).queryByText('密码最多 72 字节')).toBeNull();
  expect(resetSubmit.disabled).toBe(false);
  await user.click(resetSubmit);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes(backend).at(-1)).toEqual({
    method: 'POST', url: '/api/users/c%2F1/password', body: { password: 'x' },
  });
});
