import { useEffect, useState } from 'react';

/**
 * A large world can take longer to save than the server waits before answering a stop request,
 * so a stop that is still running is normal for a while. Only after this long does the page
 * mention it and offer a force stop.
 */
const SLOW_STOP_NOTICE_MS = 60_000;

/**
 * True once the instance named by `stoppingId` has been stopping for a minute, counted from when this page first saw it stopping.
 * Pass null while nothing is stopping; a different id starts the count again.
 */
export function useSlowStop(stoppingId: string | null): boolean {
  // Holds the id the timer fired for, so the render that sees the stop end, or another instance stopping, is already false.
  const [slowId, setSlowId] = useState<string | null>(null);

  useEffect(() => {
    // Cleared on every change, so the next stop of the same instance counts its own minute.
    setSlowId(null);
    if (!stoppingId) return;
    const timer = window.setTimeout(() => setSlowId(stoppingId), SLOW_STOP_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [stoppingId]);

  return stoppingId !== null && slowId === stoppingId;
}
