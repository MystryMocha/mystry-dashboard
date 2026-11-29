// @vitest-environment jsdom
import { lazy, Suspense, useState, type ComponentType } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Link, RouterProvider, useLocation } from 'react-router-dom';
import { UnsavedChangesDialog } from '../src/components/UnsavedChangesDialog';
import { useUnsavedGuard } from '../src/hooks/useUnsavedGuard';
import { ROUTER_FUTURE } from '../src/router-future';

function Editor() {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const blocker = useUnsavedGuard(dirty, saving);
  return (
    <>
      <h1>Editor</h1>
      <button type="button" onClick={() => setDirty(true)}>Edit</button>
      <button type="button" onClick={() => setSaving(true)}>Save</button>
      <button type="button" onClick={() => { setSaving(false); setDirty(false); }}>Finish Saving</button>
      <Link to="/next">Leave</Link>
      <UnsavedChangesDialog blocker={blocker} saving={saving} title="Discard changes?" savingTitle="Saving…" description="Unsaved changes will be lost." />
    </>
  );
}

/**
 * Renders the editor with the app's router settings. The page it leaves for is code that arrives only when the test
 * releases it, like a page chunk that is still downloading.
 */
function mount() {
  let release!: () => void;
  const NextPage = lazy(() => new Promise<{ default: ComponentType }>((resolve) => {
    release = () => resolve({ default: () => <h1>Next Page</h1> });
  }));
  function Screen() {
    const { pathname } = useLocation();
    return <Suspense fallback={null}>{pathname === '/next' ? <NextPage /> : <Editor />}</Suspense>;
  }
  const router = createMemoryRouter([{ path: '*', element: <Screen /> }]);
  render(<RouterProvider router={router} future={ROUTER_FUTURE} />);
  return { router, release: () => release() };
}

const dialogOpen = () => document.querySelector('dialog')?.open ?? false;
const button = (name: string) => screen.getByRole('button', { name, hidden: true });

beforeEach(() => {
  document.documentElement.lang = 'en'; document.documentElement.dataset.localePreference = 'en';
  // jsdom has no native modal layer; this only tracks the open state.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  // Route navigation constructs Node's own Request with jsdom's AbortSignal, which Node rejects unless stubbed.
  vi.stubGlobal('Request', class {
    method = 'GET';
    headers = new Headers();
    signal: AbortSignal | undefined;
    constructor(public url: string, init?: { signal?: AbortSignal }) { this.signal = init?.signal; }
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('discarding closes the prompt at once while the next page is still loading, and a second click does nothing', async () => {
  const user = userEvent.setup();
  const { router, release } = mount();
  await user.click(button('Edit'));
  await user.click(screen.getByRole('link', { name: 'Leave' }));
  await waitFor(() => expect(dialogOpen()).toBe(true));

  await user.click(button('Discard and Leave'));
  await waitFor(() => expect(dialogOpen()).toBe(false));
  // Before the fix this threw "Invalid blocker state transition".
  await user.click(button('Discard and Leave'));
  expect(screen.getByRole('heading', { name: 'Editor' })).toBeTruthy();

  release();
  await screen.findByRole('heading', { name: 'Next Page' });
  expect(router.state.location.pathname).toBe('/next');
});

test('a save that finishes while the next page is still loading leaves without offering to discard', async () => {
  const user = userEvent.setup();
  const { release } = mount();
  await user.click(button('Edit'));
  await user.click(button('Save'));
  await user.click(screen.getByRole('link', { name: 'Leave' }));
  await waitFor(() => expect(dialogOpen()).toBe(true));
  expect(screen.getByRole('heading', { name: 'Saving…', hidden: true })).toBeTruthy();

  await user.click(button('Finish Saving'));
  await waitFor(() => expect(dialogOpen()).toBe(false));

  release();
  await screen.findByRole('heading', { name: 'Next Page' });
});

test('cancelling keeps the editor, and leaving again asks again', async () => {
  const user = userEvent.setup();
  const { router } = mount();
  await user.click(button('Edit'));
  await user.click(screen.getByRole('link', { name: 'Leave' }));
  await waitFor(() => expect(dialogOpen()).toBe(true));

  await user.click(button('Cancel'));
  await waitFor(() => expect(dialogOpen()).toBe(false));
  expect(router.state.location.pathname).toBe('/');

  await user.click(screen.getByRole('link', { name: 'Leave' }));
  await waitFor(() => expect(dialogOpen()).toBe(true));
  expect(router.state.location.pathname).toBe('/');
});
