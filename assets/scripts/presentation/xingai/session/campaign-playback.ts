import type { CommonEffect } from '../../../core/xingai/eex/handlers/protocol';

interface Clip {
  readonly value: { readonly duration: number };
  release(): void;
}

interface Playing {
  readonly ended: Promise<unknown>;
  stop(): void;
}

type MediaEffect = Extract<CommonEffect, { kind: 'audio' | 'movie' }>;

export interface CampaignMediaPorts<T extends Clip> {
  clip(key: string): Promise<T | undefined>;
  music(clip: T): Playing;
  effect(clip: T, loop: boolean): Playing;
  movie(key: string, skippable: boolean, signal: AbortSignal): Promise<unknown>;
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
}

const fileNumber = (id: number) => String(id).padStart(2, '0');
const effectBanks = ['se', 'se_m_', 'se_e_'];

/** Mixer ownership follows the campaign. Blocking effects follow the current script wait. */
export class CampaignPlayback<T extends Clip> {
  private music?: { track: number; stop: () => void };
  private loop?: () => void;
  private readonly owned = new Set<() => void>();
  private closed = false;

  constructor(private readonly ports: CampaignMediaPorts<T>) {}

  get currentTrack(): number | undefined {
    return this.music?.track;
  }

  async apply(
    effect: MediaEffect,
    signal: AbortSignal,
    scoped = false,
  ): Promise<void> {
    if (this.closed || signal.aborted) return;
    if (effect.kind === 'movie') {
      this.stopMusic();
      this.stopLoop();
      const name =
        ['logo', 'open', 'end', 'press'][effect.id] ??
        `mov${String(effect.id - 3).padStart(3, '0')}`;
      await this.ports.movie(`video/${name}.ogv`, effect.id !== 1, signal);
    } else if (effect.channel === 'bgm') {
      if (effect.id === 255) {
        this.stopMusic();
        return;
      }
      if (this.music?.track === effect.id) return;
      const clip = await this.ports.clip(
        `audio/bgm/${fileNumber(effect.id)}.mp3`,
      );
      if (this.cancelled(clip, signal)) return;
      this.stopMusic();
      if (clip)
        this.music = {
          track: effect.id,
          stop: this.own(clip, () => this.ports.music(clip)),
        };
    } else {
      const mode = effect.mode ?? 1;
      if (mode === 255) {
        this.stopLoop();
        return;
      }
      if (
        this.loop ||
        (effect.id & 255) === 255 ||
        effect.id < 0 ||
        effect.id >= 300
      )
        return;
      const bank = effectBanks[Math.floor(effect.id / 100)];
      const clip = await this.ports.clip(
        `audio/se/${bank}${fileNumber(effect.id % 100)}.wav`,
      );
      if (this.cancelled(clip, signal) || !clip) return;
      if (mode <= 1) {
        const stop = this.own(
          clip,
          () => this.ports.effect(clip, mode === 0),
          scoped ? signal : undefined,
        );
        if (mode === 0) this.loop = stop;
        return;
      }
      let current: Playing | undefined;
      const stop = () => {
        if (!this.owned.delete(stop)) return;
        current?.stop();
        current = undefined;
        clip.release();
      };
      this.owned.add(stop);
      signal.addEventListener('abort', stop, { once: true });
      try {
        for (
          let count = 0;
          count < Math.min(mode, 50) && !signal.aborted && !this.closed;
          count++
        ) {
          current = this.ports.effect(clip, false);
          await this.ports.wait(
            Math.max(clip.value.duration, 0.05) * 1000,
            signal,
          );
          current?.stop();
          current = undefined;
        }
      } finally {
        signal.removeEventListener('abort', stop);
        stop();
      }
    }
  }

  close(): void {
    this.closed = true;
    this.reset();
  }

  reset(): void {
    this.stopMusic();
    this.stopLoop();
    for (const stop of Array.from(this.owned)) stop();
  }

  private stopMusic(): void {
    this.music?.stop();
    this.music = undefined;
  }

  private stopLoop(): void {
    this.loop?.();
    this.loop = undefined;
  }

  private cancelled(clip: T | undefined, signal: AbortSignal): boolean {
    if (!signal.aborted && !this.closed) return false;
    clip?.release();
    return true;
  }

  private own(clip: T, play: () => Playing, signal?: AbortSignal): () => void {
    let playback: Playing;
    try {
      playback = play();
    } catch (error) {
      clip.release();
      throw error;
    }
    const stop = () => {
      if (!this.owned.delete(stop)) return;
      signal?.removeEventListener('abort', stop);
      playback.stop();
      clip.release();
    };
    this.owned.add(stop);
    signal?.addEventListener('abort', stop, { once: true });
    void playback.ended.then(stop);
    return stop;
  }
}
