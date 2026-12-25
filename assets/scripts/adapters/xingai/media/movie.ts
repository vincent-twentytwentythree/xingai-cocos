import { MediaError, type MediaLease } from './assets';

export type MovieResult = 'completed' | 'skipped' | 'cancelled';

export interface MoviePlayback {
  readonly finished: Promise<MovieResult>;
  skip(): void;
  cancel(): void;
}

const active = new WeakMap<HTMLVideoElement, MoviePlayback>();

/** Use a caller-owned element. The caller handles which inputs may skip. */
export function playMovie(
  lease: MediaLease<string>,
  element: HTMLVideoElement,
  { muted = false }: { muted?: boolean } = {},
): MoviePlayback {
  const source = lease.value;
  active.get(element)?.cancel();

  let resolve!: (result: MovieResult) => void;
  let reject!: (error: MediaError) => void;
  const finished = new Promise<MovieResult>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  let settled = false;
  const finish = (result: MovieResult | MediaError) => {
    if (settled) return;
    settled = true;
    active.delete(element);
    element.removeEventListener('ended', ended);
    element.removeEventListener('error', failed);
    lease.signal.removeEventListener('abort', cancel);
    element.pause();
    element.removeAttribute('src');
    element.load();
    if (result instanceof MediaError) reject(result);
    else resolve(result);
  };
  const ended = () => finish('completed');
  const failed = () =>
    finish(
      new MediaError(
        'playback-failed',
        lease.key,
        element.error?.message || 'video element failed',
      ),
    );
  const cancel = () => finish('cancelled');
  const playback = { finished, skip: () => finish('skipped'), cancel };
  active.set(element, playback);
  element.addEventListener('ended', ended, { once: true });
  element.addEventListener('error', failed, { once: true });
  lease.signal.addEventListener('abort', cancel, { once: true });
  element.playsInline = true;
  element.muted = muted;
  element.loop = false;
  element.src = source;
  void element
    .play()
    .catch((cause: unknown) =>
      finish(
        new MediaError(
          cause instanceof DOMException && cause.name === 'NotAllowedError'
            ? 'gesture-required'
            : 'playback-failed',
          lease.key,
          'could not play video',
          cause,
        ),
      ),
    );
  return playback;
}
