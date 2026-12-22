// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ROUTER_WITHOUT_TRANSITIONS } from '../src/lazyPage';

type Gate = {
  requested: boolean;
  done: boolean;
  attempts: number;
  /** The next download fails once released, like a dropped connection. */
  failOnce: boolean;
  release: () => void;
  load: (importOriginal: () => Promise<unknown>) => Promise<unknown>;
};

/** Holds a page's code back until the test releases it, like a page chunk that is still downloading. */
function gate(): Gate {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const state: Gate = {
    requested: false,
    done: false,
    attempts: 0,
    failOnce: false,
    release: () => release(),
    load: async (importOriginal) => {
      state.requested = true;
      state.attempts += 1;
      await released;
      if (state.failOnce) {
        state.failOnce = false;
        throw new Error('network down');
      }
      const page = await importOriginal();
      state.done = true;
      return page;
    },
  };
  return state;
}
let gates: { home: Gate; settings: Gate; multiplayer: Gate; deploy: Gate };

vi.mock('@xterm/xterm', () => ({ Terminal: class {
  // ConsolePanel writes xterm's global screen reader strings before creating the terminal, so the mock class must have this static object.
  static strings = { promptLabel: '', tooMuchOutput: '' };
  options = { screenReaderMode: false };
  loadAddon() {} open() {} dispose() {} clear() {} selectAll() {} write() {} writeln() {} reset() {}
  getSelection() { return ''; }
  clearSelection() {}
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));

/** Waits until a released page's code has been loaded by the panel's own preloading, not by a visit. */
async function preloaded(gate: { done: boolean; release: () => void }) {
  gate.release();
  await waitFor(() => expect(gate.done).toBe(true), { timeout: 10_000 });
  await new Promise((resolve) => setTimeout(resolve, 0));
}

let signedIn: boolean;

/**
 * Records every state of the screen that must not appear while a page's code loads:
 * - nothing on screen at all;
 * - content that Suspense hid (inline `display: none !important`) to show its fallback instead. Once React has shown a
 *   fallback it holds the real page back for at least 300 ms, even when the page's code is already there;
 * - the content area without the page's own heading, that is a loading placeholder inside the shell.
 * It also collects each splash element, so a splash that starts over shows up as a second one.
 */
function watchScreen(container: HTMLElement) {
  const seen: string[] = [];
  const splashes = new Set<Element>();
  const observer = new MutationObserver(() => {
    if (!container.firstElementChild) seen.push('nothing on screen');
    const hidden = [...container.querySelectorAll<HTMLElement>('[style]')].find(
      (el) => el.style.display === 'none' && el.style.getPropertyPriority('display') === 'important',
    );
    if (hidden) seen.push(`hidden behind a fallback: ${hidden.className || hidden.tagName}`);
    const main = container.querySelector('main.content-container');
    if (main && !main.querySelector('h1')) seen.push(`content area without a heading: ${main.textContent}`);
    const splash = container.querySelector('.splash');
    if (splash) splashes.add(splash);
  });
  observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'hidden'] });
  return { seen, splashes, stop: () => observer.disconnect() };
}

let stopWatching: (() => void) | undefined;

/**
 * Starts the panel at `path`, with `history` as the entries before it, with its modules loaded afresh, so no page's
 * code is left over from an earlier test, and under StrictMode and without router transitions as in main.tsx.
 */
async function mountApp(path: string, history: string[] = []) {
  const [{ App }, { AuthProvider }, { createMemoryRouter, RouterProvider }] = await Promise.all([
    import('../src/App'), import('../src/auth'), import('react-router-dom'),
  ]);
  const container = document.body.appendChild(document.createElement('div'));
  const watch = watchScreen(container);
  stopWatching = watch.stop;
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], {
    initialEntries: [...history, path],
    initialIndex: history.length,
  });
  render(<StrictMode><RouterProvider {...ROUTER_WITHOUT_TRANSITIONS} router={router} /></StrictMode>, { container });
  return { container, watch, goBack: () => act(() => router.navigate(-1)) };
}

// The first import of each page compiles it, which can take longer than the splash waits for a page's code. Compiling them
// up front keeps that wait from running out while a test is checking it; each test still loads the modules afresh.
beforeAll(async () => {
  await Promise.all([
    import('../src/App'), import('../src/pages/HomePage'), import('../src/pages/DashboardPage'), import('../src/pages/InstancePage'),
    import('../src/pages/DeployPage'), import('../src/pages/ImportPage'), import('../src/pages/MultiplayerPage'),
    import('../src/pages/SettingsPage'),
  ]);
}, 60_000);

beforeEach(() => {
  // vi.mock keeps a factory's result across vi.resetModules, so the gated pages are registered afresh for every test.
  vi.resetModules();
  gates = { home: gate(), settings: gate(), multiplayer: gate(), deploy: gate() };
  vi.doMock('../src/pages/HomePage', (importOriginal) => gates.home.load(importOriginal));
  vi.doMock('../src/pages/SettingsPage', (importOriginal) => gates.settings.load(importOriginal));
  vi.doMock('../src/pages/MultiplayerPage', (importOriginal) => gates.multiplayer.load(importOriginal));
  vi.doMock('../src/pages/DeployPage', (importOriginal) => gates.deploy.load(importOriginal));
  localStorage.clear(); sessionStorage.clear();
  document.documentElement.lang = 'en'; document.documentElement.dataset.localePreference = 'en';
  signedIn = true;
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  // Route navigation constructs Node's own Request with jsdom's AbortSignal, which Node rejects unless stubbed.
  vi.stubGlobal('Request', class {
    method = 'GET';
    headers = new Headers();
    signal: AbortSignal | undefined;
    constructor(public url: string, init?: { signal?: AbortSignal }) { this.signal = init?.signal; }
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/auth/me' && !signedIn) return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    const user = { id: 'tester', username: 'tester', role: 'admin', mustChangePassword: false };
    const data = url === '/api/auth/status' ? { needsSetup: false }
      : url === '/api/auth/me' ? { user }
      : url === '/api/auth/login' ? { token: 'test-only', user }
      : url === '/api/instances' ? []
      : url === '/api/tasks' ? { tasks: [] }
      : url === '/api/events' || String(url).startsWith('/api/events?') ? { events: [], unreadCount: 0, latestId: 0, hasMore: false }
      : url === '/api/events/read' ? { lastReadId: 0, unreadCount: 0 }
      : url === '/api/nodes' ? []
      : url === '/api/users' ? [{ ...user, disabled: false, grantCount: 0, createdAt: '2026-11-01T00:00:00.000Z' }]
      : String(url).startsWith('/api/stats/overview') ? {
        range: '7d', from: '2026-11-19T12:00:00.000Z', to: '2026-11-26T12:00:00.000Z', bucketSeconds: 3600,
        processMetricsSupported: true, ioMetricsSupported: true, ioReadFailed: { network: false, disk: false }, buckets: [], runs: [],
        host: { osName: 'Windows 11', cpuModel: 'Test CPU', cpuThreads: 8, totalMemoryBytes: 16 * 1024 ** 3, bootedAt: '2026-11-25T12:00:00.000Z' },
        diskBreakdown: { instancesBytes: 0, backupsBytes: 0, backupsOnSameVolume: true },
      }
      : String(url).includes('/import/sources') ? { sources: [] }
      : {};
    return new Response(JSON.stringify(data));
  }));
  vi.stubGlobal('WebSocket', class { close() {} });
});
afterEach(() => { stopWatching?.(); stopWatching = undefined; cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test('a reload keeps the splash up until the page is ready, and a preloaded page opens without a placeholder', async () => {
  const user = userEvent.setup();
  localStorage.setItem('mystry_token', 'test-only');
  // Pages are preloaded one at a time, so the pages listed before the multiplayer page must be able to arrive.
  gates.home.release(); gates.deploy.release();
  // jsdom has no requestIdleCallback; browsers do, so the preloading here goes through it.
  const idle = vi.fn((callback: () => void) => window.setTimeout(callback, 0));
  vi.stubGlobal('requestIdleCallback', idle);
  vi.stubGlobal('cancelIdleCallback', (id: number) => window.clearTimeout(id));
  const { container, watch } = await mountApp('/settings');

  // The settings page's code is still loading: the splash stays up, without the shell.
  await waitFor(() => expect(gates.settings.requested).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(container.querySelector('.splash')).not.toBeNull();
  expect(container.querySelector('.app-shell')).toBeNull();
  gates.settings.release();
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' }, { timeout: 5000 });

  // The multiplayer page's code loads in the background, so opening it does not wait.
  await preloaded(gates.multiplayer);
  expect(idle).toHaveBeenCalled();
  await user.click(container.querySelector<HTMLAnchorElement>('.sidebar a[href="/multiplayer"]')!);
  await screen.findByRole('heading', { level: 1, name: 'Multiplayer' }, { timeout: 5000 });

  watch.stop();
  expect(watch.seen).toEqual([]);
  // The sign-in check and the wait for the page's code share one splash.
  expect(watch.splashes.size).toBe(1);
}, 15_000);

test('opening a page whose code has not arrived shows the placeholder in the content area until it does', async () => {
  const user = userEvent.setup();
  localStorage.setItem('mystry_token', 'test-only');
  const { container } = await mountApp('/settings');
  gates.settings.release();
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' }, { timeout: 5000 });

  await user.click(container.querySelector<HTMLAnchorElement>('.sidebar a[href="/deploy"]')!);
  const main = container.querySelector('main.content-container')!;
  await waitFor(() => expect(main.textContent).toContain('Loading page'));
  expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  expect(container.querySelector('.splash')).toBeNull();
  gates.deploy.release();
  await screen.findByRole('heading', { level: 1, name: 'Quick Deploy' }, { timeout: 5000 });
}, 15_000);

test('signing in opens the home page without a placeholder once its code has loaded', async () => {
  const user = userEvent.setup();
  signedIn = false;
  const { watch } = await mountApp('/login');
  await user.type(await screen.findByLabelText('Username', undefined, { timeout: 5000 }), 'tester');
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
  await preloaded(gates.home);
  await user.click(screen.getByRole('button', { name: 'Sign In' }));
  await screen.findByRole('heading', { level: 1, name: 'Home' }, { timeout: 5000 });

  watch.stop();
  // The sign-in route redirects with <Navigate>, which renders nothing for one commit, as it always has.
  expect(watch.seen.filter((state) => state !== 'nothing on screen')).toEqual([]);
}, 15_000);

test('signing in after opening another page with an expired session opens the home page without a placeholder', async () => {
  const user = userEvent.setup();
  signedIn = false;
  localStorage.setItem('mystry_token', 'expired');
  const { watch } = await mountApp('/settings');
  await user.type(await screen.findByLabelText('Username', undefined, { timeout: 5000 }), 'tester');
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
  // Signing in lands on the home page, so its code loads even though the settings page was opened.
  await preloaded(gates.home);
  await user.click(screen.getByRole('button', { name: 'Sign In' }));
  await screen.findByRole('heading', { level: 1, name: 'Home' }, { timeout: 5000 });

  watch.stop();
  expect(watch.seen.filter((state) => state !== 'nothing on screen')).toEqual([]);
}, 15_000);

test('a signed-out visitor gets the sign-in page without waiting for the page code', async () => {
  signedIn = false;
  await mountApp('/');
  // Well before the 2-second limit on the splash, so this fails if the visitor waits for the page's code.
  await screen.findByLabelText('Username', undefined, { timeout: 1500 });
  expect(gates.home.requested).toBe(true);
}, 15_000);

test('reloading the sign-in page while signed in keeps the splash up until the home page is ready', async () => {
  localStorage.setItem('mystry_token', 'test-only');
  const { container, watch } = await mountApp('/login');
  await waitFor(() => expect(gates.home.requested).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(container.querySelector('.splash')).not.toBeNull();
  expect(container.querySelector('.app-shell')).toBeNull();
  gates.home.release();
  await screen.findByRole('heading', { level: 1, name: 'Home' }, { timeout: 5000 });

  watch.stop();
  // As above, the redirect from the sign-in route renders nothing for one commit.
  expect(watch.seen.filter((state) => state !== 'nothing on screen')).toEqual([]);
}, 15_000);

test('a page whose code is slow to arrive gets the shell and the placeholder after a while, ahead of other pages', async () => {
  localStorage.setItem('mystry_token', 'test-only');
  const { container } = await mountApp('/settings');
  await waitFor(() => expect(container.querySelector('.app-shell')).not.toBeNull(), { timeout: 6000 });
  expect(container.querySelector('.splash')).toBeNull();
  expect(container.querySelector('main.content-container')!.textContent).toContain('Loading page');

  // The other pages wait in the background until the open page's code is there, so they do not compete with it.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(gates.home.requested).toBe(false);
  gates.settings.release();
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' }, { timeout: 5000 });
  await waitFor(() => expect(gates.home.requested).toBe(true), { timeout: 5000 });
}, 15_000);

test('going back while the splash waits loads the page now open and waits for it instead', async () => {
  localStorage.setItem('mystry_token', 'test-only');
  const { watch, goBack } = await mountApp('/settings', ['/deploy']);
  await waitFor(() => expect(gates.settings.requested).toBe(true));
  await goBack();
  // Well before the 2-second limit on the splash, so this fails if the splash still waits for the settings page.
  await waitFor(() => expect(gates.deploy.requested).toBe(true), { timeout: 1000 });
  gates.deploy.release();
  await screen.findByRole('heading', { level: 1, name: 'Quick Deploy' }, { timeout: 5000 });

  watch.stop();
  expect(watch.seen).toEqual([]);
  expect(watch.splashes.size).toBe(1);
}, 15_000);

test('the splash waits 2 seconds at most in all, however the page changes meanwhile', async () => {
  localStorage.setItem('mystry_token', 'test-only');
  const { container, goBack } = await mountApp('/settings', ['/deploy']);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  await goBack();
  // A fresh wait for the page now open would hold the splash for another 2 seconds.
  await waitFor(() => expect(container.querySelector('.app-shell')).not.toBeNull(), { timeout: 1500 });
  expect(container.querySelector('main.content-container')!.textContent).toContain('Loading page');
}, 15_000);

test('a page whose code fails to download on a reload gets the shell at once, and loads when it renders', async () => {
  localStorage.setItem('mystry_token', 'test-only');
  gates.settings.failOnce = true;
  gates.settings.release();
  const { watch } = await mountApp('/settings');
  // Well before the 2-second limit on the splash, so this fails if the splash still waits after the download failed.
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' }, { timeout: 1500 });

  watch.stop();
  // The page tried again behind the placeholder in the content area, and the splash did not start over.
  expect(watch.seen).toContainEqual(expect.stringMatching(/^content area without a heading: Loading page/));
  expect(watch.splashes.size).toBe(1);
  expect(gates.settings.attempts).toBe(2);
}, 15_000);

test('a background download that stalls holds up the ones after it only for a while', async () => {
  localStorage.setItem('mystry_token', 'test-only');
  // The home page comes first in the background downloads, and its download never finishes.
  gates.settings.release();
  await mountApp('/settings');
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' }, { timeout: 5000 });
  await waitFor(() => expect(gates.home.requested).toBe(true), { timeout: 5000 });
  await waitFor(() => expect(gates.deploy.requested).toBe(true), { timeout: 10_000 });
}, 20_000);

test('a first page whose download stalls holds up the background downloads only for a while', async () => {
  localStorage.setItem('mystry_token', 'test-only');
  // The settings page's download never finishes; the user may well have moved on to another page meanwhile.
  const { container } = await mountApp('/settings');
  await waitFor(() => expect(container.querySelector('.app-shell')).not.toBeNull(), { timeout: 6000 });
  await waitFor(() => expect(gates.home.requested).toBe(true), { timeout: 10_000 });
}, 25_000);

test('after a background download fails, the pages after it load only when opened', async () => {
  const user = userEvent.setup();
  localStorage.setItem('mystry_token', 'test-only');
  gates.settings.release();
  // The home page comes first in the background downloads, and its download fails.
  gates.home.failOnce = true;
  gates.home.release();
  const { container } = await mountApp('/settings');
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' }, { timeout: 5000 });
  await waitFor(() => expect(gates.home.requested).toBe(true), { timeout: 5000 });
  // The deploy page follows the home page after two pages whose code arrives at once.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(gates.deploy.requested).toBe(false);

  gates.multiplayer.release();
  await user.click(container.querySelector<HTMLAnchorElement>('.sidebar a[href="/multiplayer"]')!);
  await screen.findByRole('heading', { level: 1, name: 'Multiplayer' }, { timeout: 5000 });
}, 15_000);

test('a background download that fails after the queue moved on still stops the rest', async () => {
  localStorage.setItem('mystry_token', 'test-only');
  gates.settings.release();
  // The home page's download stalls past its turn and then fails.
  gates.home.failOnce = true;
  await mountApp('/settings');
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' }, { timeout: 5000 });
  await waitFor(() => expect(gates.deploy.requested).toBe(true), { timeout: 10_000 });
  gates.home.release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // The multiplayer page follows the deploy page after one whose code arrives at once.
  await preloaded(gates.deploy);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(gates.multiplayer.requested).toBe(false);
}, 20_000);

test('stylesheets load with the entry, not with a page', () => {
  // Vite's preloader marks a page's stylesheet as loaded before it is, so when a failed download is tried again the
  // stylesheet is skipped and the page opens without it.
  // Under jsdom, new URL() does not resolve against this file's file: URL, so the path starts from its directory.
  const srcDir = join(import.meta.dirname, '../src');
  const importers = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .filter((file) => /^import\s[^;]*?['"][^'"]+\.css['"]/m.test(readFileSync(join(srcDir, file), 'utf8')))
    .map((file) => file.split(sep).join('/'));
  expect(importers).toEqual(['main.tsx']);
});

test('every router, in the app and in the tests, swaps pages without a transition', () => {
  // A router left with React Router's default keeps the old page while the new page's code loads, so a test with one
  // checks behaviour the app does not have.
  const bare: string[] = [];
  for (const dir of ['../src', '.']) {
    const root = join(import.meta.dirname, dir);
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name))) {
      readFileSync(join(root, file), 'utf8').split('\n').forEach((line, index) => {
        if (/<(?:MemoryRouter|RouterProvider)\b(?!\s+\{\.\.\.ROUTER_WITHOUT_TRANSITIONS\})/.test(line)) {
          bare.push(`${join(dir, file).split(sep).join('/')}:${index + 1}`);
        }
      });
    }
  }
  expect(bare).toEqual([]);
});

test('a failed download is not kept, so the next preload tries again', async () => {
  const { lazyPage } = await import('../src/lazyPage');
  function Loaded() { return null; }
  const load = vi.fn<() => Promise<typeof Loaded>>()
    .mockRejectedValueOnce(new Error('network down'))
    .mockResolvedValueOnce(Loaded);
  const page = lazyPage(load);
  await expect(page.preload()).rejects.toThrow('network down');
  await expect(page.preload()).resolves.toBe(Loaded);
  await expect(page.preload()).resolves.toBe(Loaded);
  expect(load).toHaveBeenCalledTimes(2);
});
