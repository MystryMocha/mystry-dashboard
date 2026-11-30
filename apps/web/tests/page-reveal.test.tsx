// @vitest-environment jsdom
// Kept in its own file on purpose: a page's code, once loaded, stays loaded for the rest of the file.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { App } from '../src/App';
import { AuthProvider } from '../src/auth';
import { resetRouteFocusForTests } from '../src/hooks/useRouteFocus';

/** Holds a page's code back until the test releases it, like a page chunk that is still downloading. */
const gates = vi.hoisted(() => {
  const gate = () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const state = {
      requested: false,
      done: false,
      release: () => release(),
      load: async (importOriginal: () => Promise<unknown>) => {
        state.requested = true;
        await released;
        const page = await importOriginal();
        state.done = true;
        return page;
      },
    };
    return state;
  };
  return { home: gate(), settings: gate(), multiplayer: gate(), deploy: gate() };
});
vi.mock('../src/pages/HomePage', gates.home.load);
vi.mock('../src/pages/SettingsPage', gates.settings.load);
vi.mock('../src/pages/MultiplayerPage', gates.multiplayer.load);
vi.mock('../src/pages/DeployPage', gates.deploy.load);

/** Waits until a released page's code has been loaded by the panel's own preload, not by a visit. */
async function loadedInBackground(gate: { done: boolean; release: () => void }) {
  gate.release();
  await waitFor(() => expect(gate.done).toBe(true), { timeout: 3000 });
  await new Promise((resolve) => setTimeout(resolve, 0));
}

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
  render(<RouterProvider router={router} />, { container });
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

test('a reload keeps the splash up until the page is ready, and a preloaded page opens without a placeholder', async () => {
  const user = userEvent.setup();
  localStorage.setItem('mystry_token', 'test-only');
  const { container, watch } = mountApp('/settings');

  // The settings page's code is still loading: the splash stays up, without the shell.
  await waitFor(() => expect(gates.settings.requested).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(container.querySelector('.splash')).not.toBeNull();
  expect(container.querySelector('.app-shell')).toBeNull();
  gates.settings.release();
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' });

  // The multiplayer page's code loads in the background, so opening it does not wait.
  await loadedInBackground(gates.multiplayer);
  await user.click(container.querySelector<HTMLAnchorElement>('.sidebar a[href="/multiplayer"]')!);
  await screen.findByRole('heading', { level: 1, name: 'Multiplayer' });

  watch.stop();
  expect(watch.seen).toEqual([]);
});

test('opening a page whose code has not arrived shows the placeholder in the content area until it does', async () => {
  const user = userEvent.setup();
  localStorage.setItem('mystry_token', 'test-only');
  const { container } = mountApp('/settings');
  gates.settings.release();
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' });

  await user.click(container.querySelector<HTMLAnchorElement>('.sidebar a[href="/deploy"]')!);
  const main = container.querySelector('main.content-container')!;
  await waitFor(() => expect(main.textContent).toContain('Loading page'));
  expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  expect(container.querySelector('.splash')).toBeNull();
  gates.deploy.release();
  await screen.findByRole('heading', { level: 1, name: 'Quick Deploy' }, { timeout: 3000 });
});

test('signing in opens the home page without a placeholder once its code has loaded in the background', async () => {
  const user = userEvent.setup();
  signedIn = false;
  const { watch } = mountApp('/login');
  await user.type(await screen.findByLabelText('Username'), 'tester');
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
  await loadedInBackground(gates.home);
  await user.click(screen.getByRole('button', { name: 'Sign In' }));
  await screen.findByRole('heading', { level: 1, name: 'Home' });

  watch.stop();
  // The sign-in route redirects with <Navigate>, which renders nothing for one commit, as it always has.
  expect(watch.seen.filter((state) => state !== 'nothing on screen')).toEqual([]);
});
