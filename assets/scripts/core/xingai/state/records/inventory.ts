import type { XingaiMemory } from '../memory/memory';
import {
  BAG,
  BAG_SLOTS,
  CONSUMABLE_COUNT,
  CONSUMABLE_START,
  CONSUMABLES,
  indexIn,
  NO_ITEM,
} from './layout';
import type { Equipment } from './person';

export interface BagEntry extends Equipment {
  readonly slot: number;
}

export class InventoryView {
  constructor(private readonly memory: XingaiMemory) {}

  at(slot: number): BagEntry | null {
    const address = BAG + 3 * indexIn(slot, BAG_SLOTS, 'Bag');
    const id = this.memory.r8(address);
    if (id === NO_ITEM) return null;
    return {
      slot,
      id,
      level: this.memory.r8(address + 1),
      exp: this.memory.r8(address + 2),
    };
  }

  entries(): BagEntry[] {
    const entries: BagEntry[] = [];
    for (let slot = 0; slot < BAG_SLOTS; ++slot) {
      const item = this.at(slot);
      if (item) entries.push(item);
    }
    return entries;
  }

  put(id: number, level: number, exp: number): boolean {
    if (id === NO_ITEM) return false;
    const bytes = Uint8Array.of(
      indexIn(id, NO_ITEM, 'Bag item'),
      indexIn(level, 256, 'Item level'),
      indexIn(exp, 256, 'Item EXP'),
    );
    for (let slot = 0; slot < BAG_SLOTS; ++slot) {
      const address = BAG + 3 * slot;
      if (this.memory.r8(address) === NO_ITEM) {
        this.memory.write(address, bytes);
        return true;
      }
    }
    return false;
  }

  remove(slot: number): void {
    this.memory.fill(BAG + 3 * indexIn(slot, BAG_SLOTS, 'Bag'), 3, NO_ITEM);
  }

  consumables(id: number): number {
    if (id < CONSUMABLE_START) return 0;
    return this.memory.r8(this.#consumableAddress(id));
  }

  changeConsumables(id: number, amount: number): number {
    if (id < CONSUMABLE_START) return 0;
    if (!Number.isSafeInteger(amount))
      throw new RangeError('Invalid consumable amount');
    const address = this.#consumableAddress(id);
    const next = Math.min(255, Math.max(0, this.memory.r8(address) + amount));
    this.memory.w8(address, next);
    return next;
  }

  #consumableAddress(id: number): number {
    return (
      CONSUMABLES +
      indexIn(id - CONSUMABLE_START, CONSUMABLE_COUNT, 'Consumable')
    );
  }

  reset(): void {
    this.memory.fill(BAG, 3 * BAG_SLOTS, NO_ITEM);
    this.memory.fill(CONSUMABLES, CONSUMABLE_COUNT, 0);
  }
}
