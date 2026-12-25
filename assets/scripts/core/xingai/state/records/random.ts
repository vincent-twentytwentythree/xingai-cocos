import type { XingaiMemory } from '../memory/memory';
import { RNG_SEED } from './layout';

export interface RandomDraw {
  readonly ordinal: number;
  readonly bound: number;
  readonly purpose: string;
  readonly value: number;
}

export interface RandomSnapshot {
  readonly seed: number;
  readonly ordinal: number;
}

export class RandomDivergence extends Error {
  constructor(
    readonly ordinal: number,
    readonly expected: RandomDraw | undefined,
    readonly actual: RandomDraw | undefined,
  ) {
    super(
      `Random draw ${ordinal} diverged: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
    this.name = 'RandomDivergence';
  }
}

export class CampaignRandom {
  #ordinal = 0;
  #recording: RandomDraw[] | undefined;
  #replay: { readonly draws: RandomDraw[]; index: number } | undefined;

  constructor(private readonly memory: XingaiMemory) {}

  get seed(): number {
    return this.memory.r32(RNG_SEED);
  }
  set seed(value: number) {
    this.memory.w32(RNG_SEED, value);
  }

  draw(bound: number, purpose: string): number {
    if (!Number.isSafeInteger(bound) || !purpose) {
      throw new RangeError(
        'Random draw requires an integer bound and a purpose',
      );
    }
    const seed = this.seed;
    const next =
      bound < 2 ? seed : (Math.imul(seed, 0x41c64e6d) + 0x3039) >>> 0;
    const draw: RandomDraw = {
      ordinal: this.#ordinal,
      bound,
      purpose,
      value: bound < 2 ? 0 : ((next >>> 16) & 0x7fff) % bound,
    };

    if (this.#replay) {
      const expected = this.#replay.draws[this.#replay.index];
      if (
        !expected ||
        draw.ordinal !== expected.ordinal ||
        bound !== expected.bound ||
        purpose !== expected.purpose ||
        draw.value !== expected.value
      ) {
        throw new RandomDivergence(draw.ordinal, expected, draw);
      }
      ++this.#replay.index;
    }
    if (bound >= 2) this.seed = next;
    ++this.#ordinal;
    this.#recording?.push(draw);
    return draw.value;
  }

  startRecording(): void {
    this.#recording = [];
  }

  stopRecording(): readonly RandomDraw[] {
    const draws = this.#recording ?? [];
    this.#recording = undefined;
    return draws;
  }

  startReplay(draws: readonly RandomDraw[]): void {
    this.#replay = { draws: draws.map((draw) => ({ ...draw })), index: 0 };
  }

  finishReplay(): void {
    if (!this.#replay) return;
    const expected = this.#replay.draws[this.#replay.index];
    if (expected)
      throw new RandomDivergence(this.#ordinal, expected, undefined);
    this.#replay = undefined;
  }

  snapshot(): RandomSnapshot {
    return { seed: this.seed, ordinal: this.#ordinal };
  }

  restore({ seed, ordinal }: RandomSnapshot): void {
    if (
      !Number.isSafeInteger(seed) ||
      seed < 0 ||
      seed > 0xffffffff ||
      !Number.isSafeInteger(ordinal) ||
      ordinal < 0
    ) {
      throw new RangeError('Invalid random snapshot');
    }
    this.seed = seed;
    this.resetTracking();
    this.#ordinal = ordinal;
  }

  resetTracking(): void {
    this.#ordinal = 0;
    this.#recording = undefined;
    this.#replay = undefined;
  }
}
