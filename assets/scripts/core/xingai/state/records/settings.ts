import type { XingaiMemory } from '../memory/memory';
import { GS, indexIn } from './layout';

export const PERMANENT_SIZE = 0x10f;
const SETTING_OFFSET = 4;
const DISPLAY_OPTIONS = 0x501a65;
const ACCELERATION = 0x500ad8;
const WINDOW_PATTERN = 0x500fa0;
const DEFAULT_SETTINGS = Uint8Array.of(0x1f, 1, 1, 100);

export const DISPLAY_OPTION_COUNT = 32;
export const AUTO_BATTLE_OVERVIEW = 0x08;

export interface Settings {
  readonly bits: number;
  readonly textSpeed: number;
  readonly moveSpeed: number;
  readonly volume: number;
  readonly acceleration: number;
  readonly pattern: number;
  readonly displayOptions: Uint8Array;
}

export interface PermanentSnapshot {
  readonly bytes: Uint8Array;
  readonly acceleration: number;
  readonly displayOptions: Uint8Array;
}

export function defaultSettings(): Settings {
  const displayOptions = new Uint8Array(DISPLAY_OPTION_COUNT);
  displayOptions[13] = 1;
  return {
    bits: DEFAULT_SETTINGS[0],
    textSpeed: DEFAULT_SETTINGS[1],
    moveSpeed: DEFAULT_SETTINGS[2],
    volume: DEFAULT_SETTINGS[3],
    acceleration: 4,
    pattern: 0,
    displayOptions,
  };
}

function validateSettings(settings: Settings): void {
  indexIn(settings.bits, 256, 'Settings bits');
  indexIn(settings.textSpeed, 3, 'Text speed');
  indexIn(settings.moveSpeed, 3, 'Move speed');
  indexIn(settings.volume, 101, 'Volume');
  indexIn(settings.acceleration, 5, 'Acceleration');
  indexIn(settings.pattern, 5, 'Window pattern');
  if (settings.displayOptions.length !== DISPLAY_OPTION_COUNT)
    throw new RangeError('Expected 32 display option bytes');
}

export class PermanentRecord {
  readonly #bytes = new Uint8Array(PERMANENT_SIZE);
  #acceleration: number;
  #displayOptions: Uint8Array;

  constructor(
    bytes?: Uint8Array,
    options?: {
      readonly settings?: Pick<
        PermanentSnapshot,
        'acceleration' | 'displayOptions'
      >;
      readonly changed?: (snapshot: PermanentSnapshot) => void;
    },
  ) {
    this.#bytes.set(DEFAULT_SETTINGS, SETTING_OFFSET);
    if (bytes) this.#bytes.set(bytes.subarray(0, PERMANENT_SIZE));
    const { acceleration, displayOptions } =
      options?.settings ?? defaultSettings();
    this.#acceleration = acceleration;
    this.#displayOptions = displayOptions.slice();
    this.changed = options?.changed;
  }

  private readonly changed?: (snapshot: PermanentSnapshot) => void;

  read(offset: number): number {
    return this.#bytes[indexIn(offset, PERMANENT_SIZE, 'Permanent record')];
  }

  write(offset: number, value: number): void {
    const index = indexIn(offset, PERMANENT_SIZE, 'Permanent record');
    indexIn(value, 256, 'Permanent record byte');
    if (this.#bytes[index] === value) return;
    this.#bytes[index] = value;
    this.changed?.(this.playerSnapshot());
  }

  get endings(): number {
    return (
      Number(this.#bytes[0] !== 0) |
      (Number(this.#bytes[1] !== 0) << 1) |
      (Number(this.#bytes[2] !== 0) << 2)
    );
  }

  readSettings(): Settings {
    return {
      bits: this.#bytes[4],
      textSpeed: this.#bytes[5],
      moveSpeed: this.#bytes[6],
      volume: this.#bytes[7],
      pattern: this.#bytes[3],
      acceleration: this.#acceleration,
      displayOptions: this.#displayOptions.slice(),
    };
  }

  applySettings(settings: Settings): void {
    validateSettings(settings);
    const {
      pattern,
      bits,
      textSpeed,
      moveSpeed,
      volume,
      acceleration,
      displayOptions,
    } = settings;
    this.#bytes.set(
      Uint8Array.of(pattern, bits, textSpeed, moveSpeed, volume),
      3,
    );
    this.#acceleration = acceleration;
    this.#displayOptions = displayOptions.slice();
    this.changed?.(this.playerSnapshot());
  }

  snapshot(): Uint8Array {
    return this.#bytes.slice();
  }

  playerSnapshot(): PermanentSnapshot {
    return {
      bytes: this.snapshot(),
      acceleration: this.#acceleration,
      displayOptions: this.#displayOptions.slice(),
    };
  }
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
      displayOptions: this.memory.slice(DISPLAY_OPTIONS, DISPLAY_OPTION_COUNT),
    };
  }

  apply(settings: Settings): void {
    const chosenBits = indexIn(settings.bits, 256, 'Settings bits');
    const bits = (this.memory.r8(GS) & ~0x1f) | (chosenBits & 0x1f);
    this.permanent.applySettings({ ...settings, bits });
    this.writeMemory({ ...settings, bits });
  }

  initialize(privateSettings: boolean): void {
    const settings = this.permanent.readSettings();
    this.writeMemory(
      privateSettings
        ? { ...settings, bits: 0x1f, textSpeed: 1, moveSpeed: 1, volume: 0 }
        : settings,
    );
  }

  private writeMemory(settings: Settings): void {
    this.memory.write(
      GS,
      Uint8Array.of(
        settings.bits,
        settings.textSpeed,
        settings.moveSpeed,
        settings.volume,
      ),
    );
    const speed = settings.acceleration;
    this.memory.w16(
      ACCELERATION,
      speed === 4 ? this.memory.r16(ACCELERATION) & 0xff00 : (speed << 8) | 1,
    );
    this.memory.w8(WINDOW_PATTERN, settings.pattern);
    this.memory.write(DISPLAY_OPTIONS, settings.displayOptions);
  }
}
