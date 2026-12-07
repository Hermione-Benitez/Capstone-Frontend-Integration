import { useEffect, useState } from 'react';
import { lockoutSecondsLeft } from '../utils/rateLimiter';

/**
 * Seconds left until deadlineMs (0 when there is none). Computed from the clock on every
 * render, so it never drifts; a 1 s tick re-renders until the deadline passes, then stops.
 * No network polling.
 */
export function useLockoutCountdown(deadlineMs: number | null | undefined): number {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!deadlineMs || lockoutSecondsLeft(deadlineMs) === 0) return;
    const timer = setInterval(() => {
      setTick((t) => t + 1);
      if (lockoutSecondsLeft(deadlineMs) === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [deadlineMs]);

  return deadlineMs ? lockoutSecondsLeft(deadlineMs) : 0;
}
