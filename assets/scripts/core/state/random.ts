import { integer } from '../model/validation';

export const maxSeed = 0xffffffff;

export function parseSeed(value: unknown): number {
  return integer(value, 'rng', 0, maxSeed);
}

/** A deterministic gameplay draw with a serializable next state. */
export function drawRandom(seed: number): { value: number; seed: number } {
  const next = (Math.imul(parseSeed(seed), 1664525) + 1013904223) >>> 0;
  return { value: next / (maxSeed + 1), seed: next };
}
