// @vitest-environment jsdom
// Kept in its own file on purpose: lazy() resolves once per module, so only the first render of each page in a file suspends.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { App, ROUTER_FUTURE } from '../src/App';
import { AuthProvider } from '../src/auth';
import { resetRouteFocusForTests } from '../src/hooks/useRouteFocus';

let signedIn: boolean;

function mountApp(path: string) {
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: [path] });
  return render(<RouterProvider router={router} future={ROUTER_FUTURE} />);
}

/**
 * Records every moment the content area is on screen without the page's own heading. Showing a placeholder there makes
 * React hold the real page back for at least 300 ms after the placeholder appeared, even when the page code is already loaded.
 */
function watchContentArea() {
  const bare: string[] = [];
  const observer = new MutationObserver(() => {
    const main = document.querySelector('main.content-container');
    if (main && !main.querySelector('h1')) bare.push(main.textContent ?? '');
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  return { bare, stop: () => observer.disconnect() };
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

test('a reload and the first visit to a page show the page itself, never a loading placeholder in the content area', async () => {
  const user = userEvent.setup();
  localStorage.setItem('mystry_token', 'test-only');
  const watch = watchContentArea();
  mountApp('/settings');
  await screen.findByRole('heading', { level: 1, name: 'Panel Settings' });

  await user.click(document.querySelector<HTMLAnchorElement>('.sidebar a[href="/multiplayer"]')!);
  await screen.findByRole('heading', { level: 1, name: 'Multiplayer' });
  watch.stop();
  expect(watch.bare).toEqual([]);
});

test('signing in goes straight to the home page without a loading placeholder in the content area', async () => {
  const user = userEvent.setup();
  signedIn = false;
  const watch = watchContentArea();
  mountApp('/login');
  await user.type(await screen.findByLabelText('Username'), 'tester');
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
  await user.click(screen.getByRole('button', { name: 'Sign In' }));
  await screen.findByRole('heading', { level: 1, name: 'Home' });
  watch.stop();
  expect(watch.bare).toEqual([]);
});
