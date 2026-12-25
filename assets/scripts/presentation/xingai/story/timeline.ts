export interface StoryClock {
  now(): number;
  request(draw: (time: number) => void): number;
  cancel(id: number): void;
}

export function runStoryTimeline(
  clock: StoryClock,
  duration: number,
  signal: AbortSignal,
  draw: (elapsed: number) => void,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const start = clock.now();
    let pending: number | undefined;
    const finish = () => {
      signal.removeEventListener('abort', finish);
      if (pending !== undefined) clock.cancel(pending);
      resolve();
    };
    const tick = (now: number) => {
      pending = undefined;
      const elapsed = Math.min(Math.max(0, now - start), duration);
      try {
        draw(elapsed);
        if (elapsed >= duration) finish();
        else if (!signal.aborted) pending = clock.request(tick);
      } catch (error) {
        signal.removeEventListener('abort', finish);
        reject(error);
      }
    };
    signal.addEventListener('abort', finish, { once: true });
    tick(start);
  });
}
