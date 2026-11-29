import { useEffect, useMemo, useState } from 'react';
import { useBlocker, type Blocker } from 'react-router-dom';

const UNBLOCKED: Blocker = { state: 'unblocked', proceed: undefined, reset: undefined, location: undefined };

/**
 * Blocks in-app navigation and closing the page while there are unsaved changes or a save is in progress.
 * A navigation blocked during a save continues automatically once the save succeeds.
 */
export function useUnsavedGuard(dirty: boolean, saving: boolean): Blocker {
  const routerBlocker = useBlocker(dirty || saving);
  // Route changes render as transitions (see router-future.ts), so after the prompt is answered the blocker shown here
  // stays "blocked" until the destination page's code has loaded. The answer is recorded at once so the prompt closes
  // straight away and is not answered a second time, which the router rejects.
  const [answered, setAnswered] = useState<{ blocker: Blocker; leaving: boolean } | null>(null);

  const blocker = useMemo<Blocker>(() => {
    if (routerBlocker.state !== 'blocked') return routerBlocker;
    if (answered?.blocker === routerBlocker) {
      return answered.leaving
        ? { state: 'proceeding', proceed: undefined, reset: undefined, location: routerBlocker.location }
        : UNBLOCKED;
    }
    return {
      state: 'blocked',
      location: routerBlocker.location,
      proceed: () => {
        setAnswered({ blocker: routerBlocker, leaving: true });
        routerBlocker.proceed();
      },
      reset: () => {
        setAnswered({ blocker: routerBlocker, leaving: false });
        routerBlocker.reset();
      },
    };
  }, [routerBlocker, answered]);

  useEffect(() => {
    if (blocker.state === 'blocked' && !dirty && !saving) blocker.proceed();
  }, [blocker, dirty, saving]);

  useEffect(() => {
    if (!dirty) return;
    function preventUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', preventUnload);
    return () => window.removeEventListener('beforeunload', preventUnload);
  }, [dirty]);

  return blocker;
}
