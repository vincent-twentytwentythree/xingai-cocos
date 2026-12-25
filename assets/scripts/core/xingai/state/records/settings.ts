import type { XingaiMemory } from '../memory/memory';
import { GS, indexIn } from './layout';

const PERMANENT_SIZE = 0x10f;
const SETTING_OFFSET = 4;
const DISPLAY_OPTIONS = 0x501a65;
const ACCELERATION = 0x500ad8;
const WINDOW_PATTERN = 0x500fa0;
const DEFAULT_SETTINGS = Uint8Array.of(0x1f, 1, 1, 100);

export class PermanentRecord {
  readonly #bytes = new Uint8Array(PERMANENT_SIZE);

  constructor(bytes: Uint8Array = new Uint8Array()) {
    if (bytes.length === 0) {
      this.#bytes.set(DEFAULT_SETTINGS, SETTING_OFFSET);
    } else {
      this.#bytes.set(bytes.subarray(0, PERMANENT_SIZE));
    }
  }

  read(offset: number): number {
    return this.#bytes[indexIn(offset, PERMANENT_SIZE, 'Permanent record')];
  }

  write(offset: number, value: number): void {
    this.#bytes[indexIn(offset, PERMANENT_SIZE, 'Permanent record')] = indexIn(
      value,
      256,
      'Permanent record byte',
    );
  }

  snapshot(): Uint8Array {
    return this.#bytes.slice();
  }
}

export interface Settings {
  readonly bits: number;
  readonly textSpeed: number;
  readonly moveSpeed: number;
  readonly volume: number;
  readonly acceleration: number;
  readonly pattern: number;
  readonly displayOptions: Uint8Array;
}

export class SettingsView {
  constructor(
    private readonly memory: XingaiMemory,
    private readonly permanent: PermanentRecord,
  ) {}

  read(): Settings {
    const speed = this.memory.r16(ACCELERATION);
    return {
      bits: this.memory.r8(GS),
      textSpeed: Math.min(this.memory.r8(GS + 1), 2),
      moveSpeed: Math.min(this.memory.r8(GS + 2), 2),
      volume: Math.min(this.memory.r8(GS + 3), 100),
      acceleration: (speed & 0xff) === 0 ? 4 : Math.min(speed >>> 8, 4),
      pattern: Math.min(this.memory.r8(WINDOW_PATTERN), 4),
      displayOptions: this.memory.slice(DISPLAY_OPTIONS, 32),
    };
  }

  apply(settings: Settings): void {
    const bits = indexIn(settings.bits, 256, 'Settings bits');
    const textSpeed = indexIn(settings.textSpeed, 3, 'Text speed');
    const moveSpeed = indexIn(settings.moveSpeed, 3, 'Move speed');
    const volume = indexIn(settings.volume, 101, 'Volume');
    const speed = indexIn(settings.acceleration, 5, 'Acceleration');
    const pattern = indexIn(settings.pattern, 5, 'Window pattern');
    if (settings.displayOptions.length !== 32) {
      throw new RangeError('Expected 32 display option bytes');
    }
    const core = Uint8Array.of(
      (this.memory.r8(GS) & ~0x1f) | (bits & 0x1f),
      textSpeed,
      moveSpeed,
      volume,
    );
    this.memory.write(GS, core);
    this.memory.w16(
      ACCELERATION,
      speed === 4 ? this.memory.r16(ACCELERATION) & 0xff00 : (speed << 8) | 1,
    );
    if (pattern !== this.memory.r8(WINDOW_PATTERN))
      this.permanent.write(3, pattern);
    this.memory.w8(WINDOW_PATTERN, pattern);
    this.memory.write(DISPLAY_OPTIONS, settings.displayOptions);
    core.forEach((value, index) =>
      this.permanent.write(SETTING_OFFSET + index, value),
    );
  }

  initialize(privateSettings: boolean): void {
    const defaults = Uint8Array.of(0x1f, 1, 1, 0);
    if (!privateSettings) {
      for (let byte = 0; byte < defaults.length; ++byte) {
        defaults[byte] = this.permanent.read(SETTING_OFFSET + byte);
      }
    }
    this.memory.write(GS, defaults);
  }
}
