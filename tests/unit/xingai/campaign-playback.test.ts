import { expect, it, vi } from 'vitest';
import { CampaignPlayback } from '../../../assets/scripts/presentation/xingai/session/campaign-playback';

function fixture() {
  const release = vi.fn();
  const stop = vi.fn();
  const clip = vi.fn<
    (
      _key: string,
    ) => Promise<{ value: { duration: number }; release: () => void }>
  >(async () => ({ value: { duration: 0.025 }, release }));
  const ended = new Promise<never>(() => undefined);
  const music = vi.fn(() => ({ ended, stop }));
  const effect = vi.fn(() => ({ ended, stop }));
  const wait = vi.fn(async () => {});
  const movie = vi.fn(async () => {});
  const playback = new CampaignPlayback({ clip, music, effect, wait, movie });
  const stage = new AbortController();
  const bgm = (id: number) =>
    playback.apply({ kind: 'audio', channel: 'bgm', id }, stage.signal);
  const se = (id: number, mode: number) =>
    playback.apply({ kind: 'audio', channel: 'se', id, mode }, stage.signal);
  return {
    playback,
    bgm,
    se,
    stage,
    clip,
    effect,
    music,
    wait,
    movie,
    release,
    stop,
  };
}

it('keeps the current BGM until a new track, movie, or stop', async () => {
  const { playback, stage, bgm, clip, music, movie, stop, release } = fixture();
  await bgm(18);
  await bgm(18);
  expect(clip.mock.calls).toEqual([['audio/bgm/18.mp3']]);
  expect(music).toHaveBeenCalledOnce();
  await playback.apply({ kind: 'movie', id: 1 }, stage.signal);
  expect(movie).toHaveBeenCalledWith('video/open.ogv', false, stage.signal);
  expect(stop).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  await bgm(22);
  await bgm(255);
  expect(stop).toHaveBeenCalledTimes(2);
  await playback.apply({ kind: 'movie', id: 12 }, stage.signal);
  expect(movie).toHaveBeenLastCalledWith(
    'video/mov009.ogv',
    true,
    stage.signal,
  );
});

it('blocks other effect requests while looping and stops by mode before checking the id', async () => {
  const { se, clip, effect, stop, release } = fixture();
  await se(103, 0);
  await se(211, 1);
  await se(255, 255);
  await se(255, 1);
  await se(309, 1);
  expect(clip.mock.calls).toEqual([['audio/se/se_m_03.wav']]);
  expect(effect).toHaveBeenCalledWith(expect.anything(), true);
  expect(stop).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

it('waits for each repetition and leaves absent sounds silent', async () => {
  const { se, clip, effect, wait, stop, release } = fixture();
  await se(203, 3);
  expect(clip.mock.calls).toEqual([['audio/se/se_e_03.wav']]);
  expect(effect).toHaveBeenCalledTimes(3);
  expect(wait).toHaveBeenCalledTimes(3);
  expect(wait).toHaveBeenCalledWith(50, expect.anything());
  expect(stop).toHaveBeenCalledTimes(3);
  expect(release).toHaveBeenCalledOnce();
  const missing = new CampaignPlayback({
    clip: async () => undefined,
    music: effect,
    effect,
    wait,
    movie: async () => {},
  });
  await missing.apply(
    { kind: 'audio', channel: 'se', id: 230, mode: 3 },
    new AbortController().signal,
  );
  expect(effect).toHaveBeenCalledTimes(3);
  expect(wait).toHaveBeenCalledTimes(3);
});

it('releases a clip that completes after the campaign closes', async () => {
  const { bgm, playback, clip, music, release } = fixture();
  let unlock!: () => void;
  clip.mockImplementationOnce(
    () =>
      new Promise((done) => {
        unlock = () => done({ value: { duration: 1 }, release });
      }),
  );
  const pending = bgm(18);
  playback.close();
  unlock();
  await pending;
  expect(music).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it('holds the script wait and stops the current sound when the stage is cancelled', async () => {
  const { se, stage, effect, wait, stop, release } = fixture();
  let finished = false;
  wait.mockImplementation(
    () =>
      new Promise((resolve) => {
        stage.signal.addEventListener('abort', () => resolve(), { once: true });
      }),
  );
  const blocking = se(3, 4).then(() => {
    finished = true;
  });
  await vi.waitFor(() => expect(effect).toHaveBeenCalledOnce());
  expect(finished).toBe(false);
  stage.abort();
  await blocking;
  expect(effect).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

it('releases a scoped duel sound on cancellation and keeps the current BGM', async () => {
  const { playback, bgm, stage, effect, stop, release } = fixture();
  await bgm(10);
  await playback.apply(
    { kind: 'audio', channel: 'se', id: 36 },
    stage.signal,
    true,
  );
  stage.abort();
  expect(effect).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(playback.currentTrack).toBe(10);
});
