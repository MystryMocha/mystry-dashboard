// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ServerMessageKey, UserRole, UserSummary } from '@mystry/shared';
import { AuthProvider } from '../src/auth';
import { ROUTER_WITHOUT_TRANSITIONS } from '../src/lazyPage';
import { SettingsPage } from '../src/pages/SettingsPage';
import { setupFormTestEnv } from './form-test-env';

beforeEach(setupFormTestEnv);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const account = (id: string, username: string, extra: Partial<UserSummary> = {}): UserSummary => ({
  id, username, role: 'admin', disabled: false, mustChangePassword: false, createdAt: '2026-11-01T00:00:00.000Z', ...extra,
});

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
  calls: Call[];
  /** Answers the next change instead of the fake server, once; it can also change the accounts first, as another administrator would. */
  refuseNext: ((call: Call) => Response) | null;
  /** Holds every change until released, to see the dialog while it waits. */
  gate: Promise<void> | null;
  failList: boolean;
};

const refusal = (status: number, code: ServerMessageKey, error: string) =>
  new Response(JSON.stringify({ error, code }), { status });

/** A small stand-in for the users API: it keeps the accounts, so a list read after a change shows what the change did. */
function renderSettings(options: { role?: UserRole; failList?: boolean } = {}): Backend {
  const backend: Backend = { users: ACCOUNTS.map((user) => ({ ...user })), calls: [], refuseNext: null, gate: null, failList: options.failList ?? false };
  const me = { id: 'u-owner', username: 'owner', role: options.role ?? 'admin', mustChangePassword: false };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? 'GET', url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
    backend.calls.push(call);
    const json = (data: unknown) => new Response(JSON.stringify(data));
    if (url === '/api/auth/status') return json({ needsSetup: false });
    if (url === '/api/auth/me') return json({ user: me });
    if (url === '/api/users' && call.method === 'GET') {
      // An unexpected failure carries no message key, so its text is shown as it is.
      return backend.failList ? new Response(JSON.stringify({ error: 'database is locked' }), { status: 500 }) : json(backend.users);
    }
    if (!url.startsWith('/api/users')) return json({});

    if (backend.gate) await backend.gate;
    if (backend.refuseNext) {
      const refuse = backend.refuseNext;
      backend.refuseNext = null;
      return refuse(call);
    }
    const body = call.body as Record<string, unknown> | undefined;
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

test('New User sends the username, the password and the administrator role, waits busy, then closes and lists the new account', async () => {
  const user = userEvent.setup();
  const backend = renderSettings();
  const section = await usersSection();
  await user.click(within(section).getByRole('button', { name: '新建用户' }));
  const dialog = screen.getByRole('dialog', { name: '新建用户' });
  // No role to pick: every new account is an administrator for now.
  expect(within(dialog).queryByRole('combobox')).toBeNull();
  expect(within(dialog).queryByRole('radio')).toBeNull();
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
    { method: 'POST', url: '/api/users', body: { username: 'dave', password: 'initial-pass-12', role: 'admin' } },
  ]);
  const dave = await within(section).findByText('dave');
  expect(within(dave.closest('.list-row') as HTMLElement).getByText('需改密码')).toBeTruthy();

  // Opened again, it starts empty: the password typed last time is gone.
  await user.click(within(section).getByRole('button', { name: '新建用户' }));
  const again = screen.getByRole('dialog', { name: '新建用户' });
  expect((within(again).getByLabelText('用户名') as HTMLInputElement).value).toBe('');
  expect((within(again).getByLabelText('初始密码') as HTMLInputElement).value).toBe('');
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
  expect(items.map((item) => item.textContent)).toEqual(['重置密码', '停用', '删除']);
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
