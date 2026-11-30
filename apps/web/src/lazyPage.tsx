import { lazy, useState, type ComponentType } from 'react';

/**
 * A page whose code loads on first use. Once the code is there the page renders it directly instead of through
 * React.lazy, so it does not suspend: after React has shown a Suspense fallback it holds the real content back for at
 * least 300 ms, even when the code arrives a few milliseconds later.
 */
export function lazyPage(load: () => Promise<ComponentType>) {
  let loaded: ComponentType | null = null;
  let loading: Promise<ComponentType> | null = null;
  function preload(): Promise<ComponentType> {
    // A failed download is not kept, so opening the page tries again.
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
    // Chosen once per mount. React can finish a suspended render by replaying only Lazy, without rendering Page again
    // (it does so in transitions); if Page later switched to the loaded component, the page would mount a second time.
    const [Loaded] = useState(() => loaded);
    return Loaded ? <Loaded /> : <Lazy />;
  }
  return { Page, preload };
}
