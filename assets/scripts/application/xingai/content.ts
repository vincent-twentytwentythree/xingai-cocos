export interface ContentSource {
  /** Return owned bytes that remain valid after the stage closes. */
  read(key: string): Promise<Uint8Array>;
}

export interface ContentLease {
  readonly key: string;
  /** Borrowed package bytes. Treat the view as read-only and release it after use. */
  readonly bytes: Readonly<Uint8Array>;
  release(): void;
}

export interface ContentStage extends ContentSource {
  acquire(key: string): Promise<ContentLease>;
  close(): void;
}

export type ContentFailure =
  | 'invalid-key'
  | 'missing-key'
  | 'unavailable'
  | 'invalid-index'
  | 'stale-generation'
  | 'corrupt-shard'
  | 'stage-closed'
  | 'lease-released';

export class ContentError extends Error {
  public constructor(
    public readonly code: ContentFailure,
    public readonly key: string,
    public readonly generation: string | undefined,
    message: string,
    cause?: unknown,
  ) {
    super(`${key} [${generation ?? 'boot'}] ${message}`, { cause });
    this.name = 'ContentError';
  }
}
