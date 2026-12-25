import { MediaError, type MediaLease } from './assets';

export type AudioPlayback = {
  readonly ended: Promise<'completed' | 'stopped'>;
  stop(): void;
};

export class WebAudioMixer {
  private readonly musicGain: GainNode;
  private readonly effectGain: GainNode;
  private currentMusic?: AudioPlayback;
  private readonly effects = new Set<AudioPlayback>();
  private closed = false;

  public constructor(
    public readonly context: AudioContext = new AudioContext(),
  ) {
    this.musicGain = context.createGain();
    this.effectGain = context.createGain();
    this.musicGain.connect(context.destination);
    this.effectGain.connect(context.destination);
  }

  /** Call directly from a trusted pointer or keyboard handler. */
  public async unlock(): Promise<void> {
    this.checkOpen();
    if (this.context.state === 'running') return;
    if (navigator.userActivation?.hasBeenActive === false)
      throw new MediaError(
        'gesture-required',
        'audio',
        'browser requires a user gesture',
      );
    await this.context.resume();
  }

  public setVolume(channel: 'music' | 'effects', volume: number): void {
    this.checkOpen();
    if (!Number.isFinite(volume) || volume < 0 || volume > 1)
      throw new RangeError('volume must be between 0 and 1');
    const gain = channel === 'music' ? this.musicGain : this.effectGain;
    gain.gain.setValueAtTime(volume, this.context.currentTime);
  }

  public playMusic(lease: MediaLease<AudioBuffer>, loop = true): AudioPlayback {
    const playback = this.play(lease, this.musicGain, loop, () => {
      if (this.currentMusic === playback) this.currentMusic = undefined;
    });
    this.currentMusic?.stop();
    this.currentMusic = playback;
    return playback;
  }

  public playEffect(
    lease: MediaLease<AudioBuffer>,
    loop = false,
  ): AudioPlayback {
    const playback = this.play(lease, this.effectGain, loop, () => {
      this.effects.delete(playback);
    });
    this.effects.add(playback);
    return playback;
  }

  public diagnostics() {
    return {
      music: this.currentMusic !== undefined,
      effects: this.effects.size,
    };
  }

  public async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.currentMusic?.stop();
    for (const effect of this.effects) effect.stop();
    this.musicGain.disconnect();
    this.effectGain.disconnect();
    if (this.context.state !== 'closed') await this.context.close();
  }

  private checkOpen(): void {
    if (this.closed || this.context.state === 'closed')
      throw new MediaError('stage-closed', 'audio', 'audio mixer is closed');
  }

  private play(
    lease: MediaLease<AudioBuffer>,
    gain: GainNode,
    loop: boolean,
    remove: () => void,
  ): AudioPlayback {
    this.checkOpen();
    if (this.context.state !== 'running')
      throw new MediaError(
        'gesture-required',
        lease.key,
        'unlock audio before playing',
      );
    const buffer = lease.value;
    const node = this.context.createBufferSource();
    node.buffer = buffer;
    node.loop = loop;
    node.connect(gain);

    let resolve!: (result: 'completed' | 'stopped') => void;
    const ended = new Promise<'completed' | 'stopped'>((done) => {
      resolve = done;
    });
    let playing = true;
    const finish = (result: 'completed' | 'stopped') => {
      if (!playing) return;
      playing = false;
      node.onended = null;
      if (result === 'stopped') node.stop();
      node.disconnect();
      lease.signal.removeEventListener('abort', stop);
      remove();
      resolve(result);
    };
    const stop = () => finish('stopped');
    node.onended = () => finish('completed');
    lease.signal.addEventListener('abort', stop, { once: true });
    node.start();
    return { ended, stop };
  }
}
