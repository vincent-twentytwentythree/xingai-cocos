import { AudioClip, AudioSource, Node } from 'cc';
import type { DomainEvent } from '../../core/events/domain';

export interface CueClips {
  readonly move: AudioClip;
  readonly attack: AudioClip;
  readonly signal: AudioClip;
}

export class AudioCues {
  private readonly source: AudioSource;
  private audible = true;

  constructor(
    readonly node: Node,
    private readonly clips: CueClips,
  ) {
    this.source = node.addComponent(AudioSource);
    this.source.playOnAwake = false;
    this.source.volume = 0.5;
  }

  setEnabled(enabled: boolean): void {
    this.audible = enabled;
    if (!enabled) this.source.stop();
  }

  play(events: readonly DomainEvent[]): void {
    if (!this.audible) return;
    const cue = events.some((event) => event.type === 'attack-resolved')
      ? 'attack'
      : events.some((event) => event.type === 'unit-moved')
        ? 'move'
        : events.some(
              (event) =>
                event.type === 'battle-started' ||
                event.type === 'battle-ended',
            )
          ? 'signal'
          : undefined;
    if (!cue) return;
    this.source.stop();
    this.source.clip = this.clips[cue];
    this.source.play();
  }

  stop(): void {
    this.source.stop();
  }
}
