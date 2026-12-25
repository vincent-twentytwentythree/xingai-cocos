import {
  MediaError,
  type WebMediaAssets,
} from '../../../adapters/xingai/media/assets';
import type { WebAudioMixer } from '../../../adapters/xingai/media/audio';
import {
  playMovie,
  type MoviePlayback,
  type MovieResult,
} from '../../../adapters/xingai/media/movie';

export function playOpeningLogo(
  media: WebMediaAssets,
  audio: WebAudioMixer,
  signal: AbortSignal,
): Promise<MovieResult> {
  return playPresentedMovie(media, audio, signal, {
    key: 'video/logo.ogv',
    intro: true,
    skippable: true,
  });
}

export async function playPresentedMovie(
  media: WebMediaAssets,
  audio: WebAudioMixer,
  signal: AbortSignal,
  {
    key: resource,
    intro = false,
    skippable,
  }: { key: string; intro?: boolean; skippable: boolean },
): Promise<MovieResult> {
  const video = document.createElement('video');
  video.setAttribute('aria-label', intro ? 'Opening movie' : 'Movie');
  video.style.cssText =
    'width:100%;height:100%;object-fit:contain;display:block';
  const lease = await media.movie(resource, video);
  const overlay = document.createElement('section');
  const state = intro ? 'xingaiIntro' : 'xingaiMovie';
  overlay.dataset[state] = 'playing';
  overlay.setAttribute(
    'aria-label',
    intro ? 'Opening movie controls' : 'Movie controls',
  );
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:1000;background:black;display:grid;place-items:center';
  const frame = document.createElement('div');
  frame.style.cssText =
    'position:relative;width:min(100vw,calc(100vh * 4 / 3));height:min(100vh,calc(100vw * 3 / 4))';
  const buttons = document.createElement('div');
  buttons.style.cssText =
    'position:absolute;bottom:12px;right:12px;display:flex;gap:8px';
  const play = document.createElement('button');
  play.type = 'button';
  play.textContent = intro ? 'Play intro' : 'Play movie';
  play.hidden = true;
  const skip = document.createElement('button');
  skip.type = 'button';
  skip.textContent = intro ? 'Skip intro' : 'Skip movie';
  buttons.append(play);
  if (skippable) buttons.append(skip);
  frame.append(video, buttons);
  overlay.append(frame);
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  try {
    if (signal.aborted) return 'cancelled';
    document.body.append(overlay);
    return await new Promise<MovieResult>((resolve, reject) => {
      let playback: MoviePlayback | undefined;
      const start = () => {
        play.hidden = true;
        overlay.dataset[state] = 'playing';
        playback = playMovie(lease, video);
        void playback.finished.then(resolve, (error: unknown) => {
          playback = undefined;
          if (
            error instanceof MediaError &&
            error.code === 'gesture-required'
          ) {
            overlay.dataset[state] = 'waiting-for-gesture';
            play.hidden = false;
            play.focus();
          } else reject(error);
        });
      };
      const activate = () => {
        void audio.unlock().catch(() => undefined);
      };
      const dismiss = (event: Event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        activate();
        if (playback) playback.skip();
        else resolve('skipped');
      };
      const key = (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        if (!skippable && event.key === 'Enter' && event.target === play)
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type === 'keyup' && skippable) dismiss(event);
      };
      play.addEventListener(
        'click',
        () => {
          activate();
          start();
        },
        options,
      );
      if (skippable) {
        skip.addEventListener('click', dismiss, options);
        video.addEventListener('click', dismiss, options);
      }
      window.addEventListener('keydown', key, options);
      window.addEventListener('keyup', key, options);
      signal.addEventListener(
        'abort',
        () => {
          if (playback) playback.cancel();
          else resolve('cancelled');
        },
        { once: true, signal: events.signal },
      );
      start();
    });
  } finally {
    events.abort();
    overlay.remove();
    lease.release();
  }
}
