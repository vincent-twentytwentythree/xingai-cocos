import { SHOP_COUNT, SHOP_PTR, SHOP_SIZE } from '../memory/layout';
import type { XingaiMemory } from '../memory/memory';
import { indexIn } from './layout';

export interface ShopData {
  readonly id: number;
  readonly raw: string;
}

function shopFileBytes(raw: string): Uint8Array {
  if (typeof raw !== 'string' || !/^[0-9a-f]{72}$/iu.test(raw)) {
    throw new RangeError('Shop record must contain 36 hexadecimal bytes');
  }
  const bytes = new Uint8Array(36);
  for (let index = 0; index < bytes.length; ++index) {
    bytes[index] = Number.parseInt(raw.slice(2 * index, 2 * index + 2), 16);
  }
  return bytes;
}

/** Menu record loaded from the source data table. */
export class ShopRecord {
  readonly #bytes: Uint8Array;

  constructor(data: ShopData) {
    indexIn(data.id, SHOP_COUNT, 'Shop');
    this.#bytes = shopFileBytes(data.raw);
  }

  keeper(index: number): number {
    const offset = 2 * indexIn(index, 2, 'Shop keeper');
    return this.#bytes[offset] | (this.#bytes[offset + 1] << 8);
  }

  equipment(index: number): number {
    return this.#bytes[4 + indexIn(index, 16, 'Shop equipment')];
  }

  item(index: number): number {
    return this.#bytes[20 + indexIn(index, 16, 'Shop item')];
  }
}

/** View of the shop region allocated by the compatibility memory. */
export class ShopView {
  constructor(
    private readonly memory: XingaiMemory,
    readonly id: number,
  ) {
    indexIn(id, SHOP_COUNT, 'Shop');
  }

  get address(): number {
    return (this.memory.r32(SHOP_PTR) + this.id * SHOP_SIZE) >>> 0;
  }

  keeper(index: number): number {
    return this.memory.r32(this.address + 4 * indexIn(index, 2, 'Shop keeper'));
  }

  setKeeper(index: number, personId: number): void {
    this.memory.w32(
      this.address + 4 * indexIn(index, 2, 'Shop keeper'),
      personId,
    );
  }

  equipment(index: number): number {
    return this.memory.r8(
      this.address + 8 + indexIn(index, 16, 'Shop equipment'),
    );
  }

  setEquipment(index: number, id: number): void {
    this.memory.w8(this.address + 8 + indexIn(index, 16, 'Shop equipment'), id);
  }

  item(index: number): number {
    return this.memory.r8(
      this.address + 0x18 + indexIn(index, 16, 'Shop item'),
    );
  }

  setItem(index: number, id: number): void {
    this.memory.w8(this.address + 0x18 + indexIn(index, 16, 'Shop item'), id);
  }
}
