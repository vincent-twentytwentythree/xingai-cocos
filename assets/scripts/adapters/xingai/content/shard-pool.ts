import { ContentError } from '../../../application/xingai/content';
import type { ShardEntry } from './index-format';

export interface ShardAsset {
  readonly bytes: Uint8Array;
  release(): void;
}

interface Slot {
  readonly info: ShardEntry;
  users: number;
  asset?: ShardAsset;
  loading?: Promise<Uint8Array | undefined>;
}

const MAX_DOWNLOADS = 4;

export class ShardPool {
  private readonly slots = new Map<string, Slot>();
  private readonly queue: (() => void)[] = [];
  private active = 0;
  private residentShards = 0;
  private residentBytes = 0;

  public constructor(
    private readonly load: (path: string) => Promise<ShardAsset>,
    private readonly generation: string,
  ) {}

  public diagnostics() {
    return {
      residentShards: this.residentShards,
      residentBytes: this.residentBytes,
      inFlightShards: this.active,
      queuedShards: this.queue.length,
    };
  }

  public reserve(path: string, info: ShardEntry) {
    const slot = this.slots.get(path) ?? { info, users: 0 };
    if (slot.info.bytes !== info.bytes || slot.info.sha256 !== info.sha256) {
      throw new ContentError(
        'invalid-index',
        path,
        this.generation,
        'conflicting shard metadata',
      );
    }
    this.slots.set(path, slot);
    slot.users += 1;
    const bytes = slot.asset
      ? Promise.resolve(slot.asset.bytes)
      : (slot.loading ??= this.download(path, slot));
    let released = false;
    return {
      bytes,
      release: () => {
        if (released) return;
        released = true;
        slot.users -= 1;
        this.disposeUnused(path, slot);
      },
    };
  }

  private async download(
    path: string,
    slot: Slot,
  ): Promise<Uint8Array | undefined> {
    await new Promise<void>((resume) => {
      if (this.active >= MAX_DOWNLOADS) {
        this.queue.push(resume);
      } else {
        this.active += 1;
        resume();
      }
    });
    try {
      if (slot.users === 0) return undefined;
      const asset = await this.load(path);
      if (slot.users === 0) {
        asset.release();
        return undefined;
      }
      if (asset.bytes.byteLength !== slot.info.bytes) {
        const actual = asset.bytes.byteLength;
        asset.release();
        throw new ContentError(
          'corrupt-shard',
          path,
          this.generation,
          `expected ${slot.info.bytes} bytes, got ${actual}`,
        );
      }
      slot.asset = asset;
      this.residentShards += 1;
      this.residentBytes += asset.bytes.byteLength;
      return asset.bytes;
    } finally {
      slot.loading = undefined;
      this.disposeUnused(path, slot);
      const next = this.queue.shift();
      if (next) next();
      else this.active -= 1;
    }
  }

  private disposeUnused(path: string, slot: Slot): void {
    if (slot.users || slot.loading) return;
    this.slots.delete(path);
    if (slot.asset) {
      const asset = slot.asset;
      slot.asset = undefined;
      this.residentShards -= 1;
      this.residentBytes -= asset.bytes.byteLength;
      asset.release();
    }
  }
}
