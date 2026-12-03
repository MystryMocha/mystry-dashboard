import { lazy, useState, type ComponentType } from 'react';

/**
 * Props for every router, the app's and the tests'. React Router 7 wraps navigations in startTransition by default,
 * which keeps the old page on screen and usable until the new page's code arrives. Pages are swapped at once instead,
 * with "Loading page…" while their code loads.
 */
export const ROUTER_WITHOUT_TRANSITIONS = { useTransitions: false } as const;

/**
 * A page whose code loads on first use. Once the code is there the page renders it directly instead of through
 * React.lazy, so it does not suspend: after React has shown a Suspense fallback it holds the real content back for at
 * least 300 ms, even when the code arrives a few milliseconds later.
 */
export function lazyPage(load: () => Promise<ComponentType>) {
  let loaded: ComponentType | null = null;
  let loading: Promise<ComponentType> | null = null;
  function preload(): Promise<ComponentType> {
    // A failed download is not kept, so the next preload, or the page's first render, tries again. Once the page has
    // rendered through Lazy, React keeps that render's failure.
    loading ??= load().then(
      (component) => (loaded = component),
      (error: unknown) => {
        loading = null;
        throw error;
      },
    );
    return loading;
  }
  const Lazy = lazy(() => preload().then((component) => ({ default: component })));
  function Page() {
    // Chosen once per mount: a page that mounted through Lazy keeps it, because switching to the loaded component the
    // next time Page renders would mount the page a second time.
    const [Loaded] = useState(() => loaded);
    return Loaded ? <Loaded /> : <Lazy />;
  }
  return { Page, preload };
}
