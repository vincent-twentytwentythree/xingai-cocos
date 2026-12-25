import type { CampaignState } from '../../state/records/campaign';

const ACCUMULATORS = 0x4930c8;
const DECKS = 0x508998;
const DECK_CURSOR = 0x501bf6;

export function hitCurve(a: number, d: number): number {
  if (a >= 2 * d) return 100;
  if (a >= d) return 90 + Math.trunc(((a - d) * 10) / d);
  const half = Math.trunc(d / 2);
  if (a >= half && half > 0) return 60 + Math.trunc(((a - half) * 30) / half);
  const third = Math.trunc(d / 3);
  return third === 0
    ? 30
    : 30 + Math.trunc((Math.max(a - third, 0) * 30) / third);
}

export class CombatRolls {
  constructor(private readonly game: CampaignState) {}

  deck(cursor: number, row: number): number {
    const { memory } = this.game;
    const position = memory.r8(cursor);
    const value = memory.r8(DECKS + row * 52 + position);
    memory.w8(cursor, position < 51 ? position + 1 : 0);
    return value;
  }

  chance(rate: number, purpose: string): boolean {
    return this.game.random.draw(100, purpose) < rate >>> 0;
  }

  refillDecks(): void {
    for (let index = 0; index < 104; ++index)
      this.game.memory.w8(
        DECKS + index,
        this.game.random.draw(100, 'phase-deck') + 1,
      );
  }

  chance2(rate: number, purpose: string, fade = false): boolean {
    const row = this.game.variables.ev(4077) & 0xff;
    if (row >= 2) return this.chance(rate, purpose);
    const card = this.deck(DECK_CURSOR + row, row);
    const capped = Math.min(rate, 100);
    return fade ? card >= 100 - capped : capped >= card;
  }

  roll(
    rate: number,
    slot: number,
    mode: 0 | 1 | 2 | 3,
    purpose: string,
  ): boolean {
    const { memory, variables } = this.game;
    if (variables.ev(4087) === 0) {
      const address = ACCUMULATORS + slot * 4 + mode;
      let accumulated =
        (memory.r8(address) + ((mode & 1) !== 0 ? 100 - rate : rate)) & 0xff;
      const reached = accumulated >= 100;
      if (reached) accumulated -= 100;
      if (mode !== 0 || memory.r8(0x492df8) === 0)
        memory.w8(address, accumulated);
      if (variables.ev(4018) === 1)
        return (mode & 1) !== 0 ? !reached : reached;
    }
    return this.chance2(rate, purpose);
  }

  hit(rate: number, target: number, mode: 1 | 3 = 1): boolean {
    if ((rate & 0xff) >= 100) return true;
    const option = this.game.variables.ev(4018);
    if (option > 1) {
      if (rate >= option) return true;
      if (rate < this.game.variables.ev(4017)) return false;
    }
    const purpose = mode === 1 ? 'physical-hit' : 'strategy-hit';
    const hit = this.roll(rate, target, mode, purpose);
    return (
      hit ||
      (option !== 1 &&
        rate >= 85 &&
        this.roll(rate - 10, target, mode, purpose + '-retry'))
    );
  }
}
