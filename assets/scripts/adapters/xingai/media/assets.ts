import type { ContentSource } from '../../../application/xingai/content';

export type MediaFailure =
  | 'stage-closed'
  | 'lease-released'
  | 'unsupported'
  | 'decode-failed'
  | 'gesture-required'
  | 'playback-failed';

export class MediaError extends Error {
  public constructor(
    public readonly code: MediaFailure,
    public readonly key: string,
    message: string,
    cause?: unknown,
  ) {
    super(`${key} [${code}] ${message}`, { cause });
    this.name = 'MediaError';
  }
}

export interface MediaLease<T> {
  readonly key: string;
  readonly value: T;
  readonly signal: AbortSignal;
  release(): void;
}

export interface MovieVariant {
  readonly key: string;
  readonly type: string;
}

export interface FontAsset {
  readonly face: FontFace;
  readonly notice: string;
}

const videoTypes = {
  ogv: 'video/ogg; codecs="theora, vorbis"',
  mp4: 'video/mp4',
  webm: 'video/webm',
};

/** One service per visual stage. Its source can be a packaged ContentStage. */
export class WebMediaAssets {
  private readonly releases = new Set<() => void>();
  private closed = false;

  public constructor(
    private readonly source: ContentSource,
    private readonly audio: BaseAudioContext,
    private readonly variants: Readonly<
      Record<string, readonly MovieVariant[]>
    > = {},
  ) {}

  public audioClip(key: string): Promise<MediaLease<AudioBuffer>> {
    return this.acquire(key, key, (bytes) => this.audio.decodeAudioData(bytes));
  }

  public texture(key: string): Promise<MediaLease<ImageBitmap>> {
    return this.acquire(
      key,
      key,
      (bytes) => createImageBitmap(new Blob([bytes])),
      (image) => image.close(),
    );
  }

  public async font(
    key: string,
    family: string,
    noticeKey: string,
  ): Promise<MediaLease<FontAsset>> {
    this.checkOpen(key);
    const notice = new TextDecoder().decode(await this.source.read(noticeKey));
    if (!notice.trim())
      throw new MediaError(
        'decode-failed',
        noticeKey,
        'empty font license notice',
      );
    return this.acquire(
      key,
      key,
      async (bytes) => {
        const face = await new FontFace(family, bytes).load();
        document.fonts.add(face);
        return { face, notice };
      },
      ({ face }) => document.fonts.delete(face),
    );
  }

  public async movie(
    key: string,
    element: HTMLVideoElement,
  ): Promise<MediaLease<string>> {
    this.checkOpen(key);
    const extension = key.slice(key.lastIndexOf('.') + 1);
    const defaultType = videoTypes[extension as keyof typeof videoTypes];
    const candidates = [
      ...(Object.hasOwn(this.variants, key) ? this.variants[key] : []),
    ];
    if (defaultType) candidates.push({ key, type: defaultType });
    const chosen = candidates.find(
      ({ type }) => element.canPlayType(type) !== '',
    );
    if (!chosen)
      throw new MediaError(
        'unsupported',
        key,
        'no packaged video encoding is playable',
      );
    return this.acquire(
      key,
      chosen.key,
      (bytes) =>
        URL.createObjectURL(
          new Blob([bytes], { type: chosen.type.split(';')[0] }),
        ),
      (url) => URL.revokeObjectURL(url),
    );
  }

  public close(): void {
    this.closed = true;
    for (const release of this.releases) release();
  }

  private checkOpen(key: string): void {
    if (this.closed)
      throw new MediaError('stage-closed', key, 'media stage has closed');
  }

  private async acquire<T>(
    key: string,
    sourceKey: string,
    decode: (bytes: ArrayBuffer) => T | Promise<T>,
    dispose?: (value: T) => void,
  ): Promise<MediaLease<T>> {
    this.checkOpen(key);
    const bytes = new Uint8Array(await this.source.read(sourceKey)).buffer;
    this.checkOpen(key);
    let resource: T;
    try {
      resource = await decode(bytes);
    } catch (cause) {
      this.checkOpen(key);
      throw new MediaError(
        'decode-failed',
        key,
        'failed to decode media',
        cause,
      );
    }
    const lifetime = new AbortController();
    let current: T | undefined = resource;
    const release = () => {
      if (current === undefined) return;
      const value = current;
      current = undefined;
      this.releases.delete(release);
      lifetime.abort();
      dispose?.(value);
    };
    if (this.closed) {
      release();
      this.checkOpen(key);
    }
    this.releases.add(release);
    return {
      key,
      get value() {
        if (current === undefined)
          throw new MediaError(
            'lease-released',
            key,
            'media lease has been released',
          );
        return current;
      },
      signal: lifetime.signal,
      release,
    };
  }
}

export function musicKey(track: number): string {
  if (!Number.isInteger(track) || track < 0 || track > 255)
    throw new RangeError('music track must be an unsigned byte');
  return `audio/bgm/${String(track).padStart(2, '0')}.mp3`;
}

export function effectKey(id: number, bank: '' | 'e' | 'm' | 'v' = ''): string {
  const width = bank === 'v' ? 3 : 2;
  if (!Number.isInteger(id) || id < 0 || id >= 10 ** width)
    throw new RangeError(`sound effect requires a ${width}-digit index`);
  return `audio/se/se${bank && `_${bank}_`}${String(id).padStart(width, '0')}.wav`;
}
