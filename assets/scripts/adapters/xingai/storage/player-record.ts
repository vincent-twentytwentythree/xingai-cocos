import {
  DISPLAY_OPTION_COUNT,
  PERMANENT_SIZE,
  PermanentRecord,
  type PermanentSnapshot,
} from '../../../core/xingai/state/records/settings';

export const PLAYER_RECORD_KEY = 'xingai.player-record';
const LEGACY_ENDINGS_KEY = 'xingai.ending-emblems';
const VERSION = 1;

type RecordStatus = 'ready' | 'read-failed' | 'write-failed';
interface StorageAccess {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function byteArray(value: unknown, length: number): Uint8Array {
  if (
    !Array.isArray(value) ||
    value.length !== length ||
    !value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  )
    throw new TypeError('Invalid Xingai player record bytes');
  return Uint8Array.from(value);
}

function decode(text: string): PermanentSnapshot {
  const data: unknown = JSON.parse(text);
  if (
    typeof data !== 'object' ||
    data === null ||
    !('version' in data) ||
    data.version !== VERSION
  )
    throw new TypeError('Unsupported Xingai player record version');
  const { bytes, acceleration, displayOptions } = data as Record<
    string,
    unknown
  >;
  const raw = byteArray(bytes, PERMANENT_SIZE);
  if (
    raw[3] > 4 ||
    raw[5] > 2 ||
    raw[6] > 2 ||
    raw[7] > 100 ||
    typeof acceleration !== 'number' ||
    !Number.isInteger(acceleration) ||
    acceleration < 0 ||
    acceleration > 4
  )
    throw new TypeError('Invalid Xingai player settings');
  return {
    bytes: raw,
    acceleration,
    displayOptions: byteArray(displayOptions, DISPLAY_OPTION_COUNT),
  };
}

/**
 * The Web player record lives at a single key, independent of campaign slots.
 * A failed write leaves the previous durable record intact and play continues in memory.
 */
export class WebPlayerRecord {
  readonly record: PermanentRecord;
  private storage?: StorageAccess;
  private statusValue: RecordStatus = 'ready';

  constructor(access: () => StorageAccess) {
    let snapshot: PermanentSnapshot | undefined;
    let migrated = false;
    try {
      const storage = access();
      const current = storage.getItem(PLAYER_RECORD_KEY);
      if (current !== null) snapshot = decode(current);
      else {
        const legacy = storage.getItem(LEGACY_ENDINGS_KEY);
        if (legacy !== null && /^[0-7]$/.test(legacy)) {
          const mask = Number(legacy);
          snapshot = new PermanentRecord().playerSnapshot();
          for (let index = 0; index < 3; ++index)
            snapshot.bytes[index] = (mask >> index) & 1;
          migrated = true;
        }
      }
      this.storage = storage;
    } catch {
      this.statusValue = 'read-failed';
    }

    this.record = new PermanentRecord(snapshot?.bytes, {
      settings: snapshot,
      changed: (next) => this.persist(next),
    });
    if (migrated) this.persist(this.record.playerSnapshot());
  }

  get status(): RecordStatus {
    return this.statusValue;
  }

  retryWrite(): void {
    if (this.statusValue === 'write-failed')
      this.persist(this.record.playerSnapshot());
  }

  private persist({
    bytes,
    acceleration,
    displayOptions,
  }: PermanentSnapshot): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(
        PLAYER_RECORD_KEY,
        JSON.stringify({
          version: VERSION,
          bytes: Array.from(bytes),
          acceleration,
          displayOptions: Array.from(displayOptions),
        }),
      );
      this.statusValue = 'ready';
    } catch {
      this.statusValue = 'write-failed';
    }
  }
}
