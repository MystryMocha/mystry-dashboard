// @vitest-environment jsdom
// Kept in its own file on purpose: lazy() resolves once per module, so only the first render of each page in a file suspends.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { App } from '../src/App';
import { AuthProvider } from '../src/auth';
import { resetRouteFocusForTests } from '../src/hooks/useRouteFocus';
import { ROUTER_FUTURE } from '../src/router-future';

/** Holds a page's code back until the test releases it, like a page chunk that is still downloading. */
const gates = vi.hoisted(() => {
  const gate = () => {
    let release!: () => void;
    const loaded = new Promise<void>((resolve) => { release = resolve; });
    return { requested: false, loaded, release: () => release() };
  };
  return { home: gate(), settings: gate(), multiplayer: gate() };
});
vi.mock('../src/pages/HomePage', async (importOriginal) => {
  gates.home.requested = true;
  await gates.home.loaded;
  return importOriginal();
});
vi.mock('../src/pages/SettingsPage', async (importOriginal) => {
  gates.settings.requested = true;
  await gates.settings.loaded;
  return importOriginal();
});
vi.mock('../src/pages/MultiplayerPage', async (importOriginal) => {
  gates.multiplayer.requested = true;
  await gates.multiplayer.loaded;
  return importOriginal();
});

let signedIn: boolean;

/**
 * Records every state of the screen that must not appear while a page's code loads:
 * - nothing on screen at all;
 * - content that Suspense hid (inline `display: none !important`) to show its fallback instead. Once React has shown a
 *   fallback it holds the real page back for at least 300 ms, even when the page's code is already there;
 * - the content area without the page's own heading, that is a loading placeholder inside the shell.
 */
function watchScreen(container: HTMLElement) {
  const seen: string[] = [];
  const observer = new MutationObserver(() => {
    if (!container.firstElementChild) seen.push('nothing on screen');
    const hidden = [...container.querySelectorAll<HTMLElement>('[style]')].find(
      (el) => el.style.display === 'none' && el.style.getPropertyPriority('display') === 'important',
    );
    if (hidden) seen.push(`hidden behind a fallback: ${hidden.className || hidden.tagName}`);
    const main = container.querySelector('main.content-container');
    if (main && !main.querySelector('h1')) seen.push(`content area without a heading: ${main.textContent}`);
  });
  observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'hidden'] });
  return { seen, stop: () => observer.disconnect() };
}

function mountApp(path: string) {
  const container = document.body.appendChild(document.createElement('div'));
  const watch = watchScreen(container);
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: [path] });
  render(<RouterProvider router={router} future={ROUTER_FUTURE} />, { container });
  return { container, watch };
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  document.documentElement.lang = 'en'; document.documentElement.dataset.localePreference = 'en';
  resetRouteFocusForTests();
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
    const user = { id: 'tester', username: 'tester' };
    const data = url === '/api/auth/status' ? { needsSetup: false }
      : url === '/api/auth/me' ? { user }
      : url === '/api/auth/login' ? { token: 'test-only', user }
      : url === '/api/instances' ? []
      : url === '/api/tasks' ? { tasks: [] }
      : url === '/api/nodes' ? []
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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test('a reload and a first visit keep the current screen up until the page is ready, without a placeholder', async () => {
  const user = userEvent.setup();
  localStorage.setItem('mystry_token', 'test-only');
  const { container, watch } = mountApp('/settings');

  // The sign-in check is done and the settings page's code is still loading: the startup screen stays up.
  await waitFor(() => expect(gates.settings.requested).toBe(true));
  expect(container.querySelector('.splash')).not.toBeNull();
  expect(container.querySelector('.app-shell')).toBeNull();
  gates.settings.release();
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' });

  // The multiplayer page's code is still loading: the settings page stays up, visible.
  await user.click(container.querySelector<HTMLAnchorElement>('.sidebar a[href="/multiplayer"]')!);
  await waitFor(() => expect(gates.multiplayer.requested).toBe(true));
  expect(screen.getByRole('heading', { level: 1, name: 'Panel Settings' })).toBeTruthy();
  expect(container.querySelector('.splash')).toBeNull();
  gates.multiplayer.release();
  await screen.findByRole('heading', { level: 1, name: 'Multiplayer' });

  watch.stop();
  expect(watch.seen).toEqual([]);
});

test('signing in keeps the startup screen up until the home page is ready', async () => {
  const user = userEvent.setup();
  signedIn = false;
  const { container, watch } = mountApp('/login');
  await user.type(await screen.findByLabelText('Username'), 'tester');
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
  await user.click(screen.getByRole('button', { name: 'Sign In' }));

  await waitFor(() => expect(gates.home.requested).toBe(true));
  expect(container.querySelector('.splash')).not.toBeNull();
  gates.home.release();
  await screen.findByRole('heading', { level: 1, name: 'Home' });

  watch.stop();
  expect(watch.seen).toEqual([]);
});
