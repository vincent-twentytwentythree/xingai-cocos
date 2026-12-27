import {
  HEAP_BASE,
  HEAP_SIZE,
  IMAGE_BASE,
  IMAGE_END,
  IMAGE_SIZE,
  isImageChangeRange,
  isSparsePage,
  LAST_PERSON_PTR,
  MAP_BUFFER,
  MAP_BUFFER_SIZE,
  MAP_OBJECT,
  PAGE_SIZE,
  PERSON_COUNT,
  PERSON_PTR,
  PERSON_SIZE,
  SAVE_RANGES,
  SHOP_PTR,
} from './layout';

const ADDRESS_SPACE = 0x100000000;
const HEAP_END = HEAP_BASE + HEAP_SIZE;

export interface MemorySnapshot {
  readonly ranges: readonly [Uint8Array, Uint8Array];
  readonly heap: Uint8Array;
  readonly pages: ReadonlyMap<number, Uint8Array>;
  readonly imageChanges?: readonly (readonly [number, Uint8Array])[];
}

function integer(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer`);
  }
  return value;
}

function address32(address: number): number {
  return integer(address, 'Memory address') >>> 0;
}

function checkedLength(length: number): number {
  if (integer(length, 'Memory length') < 0 || length >= ADDRESS_SPACE) {
    throw new RangeError('Memory length is outside the 32-bit address space');
  }
  return length;
}

function checkedBytes(
  value: unknown,
  length: number,
  label: string,
): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new RangeError(`${label} must contain exactly ${length} bytes`);
  }
  return value;
}

export class XingaiMemory {
  readonly #initialImage: Uint8Array;
  #image: Uint8Array;
  #heap: Uint8Array;
  #pages = new Map<number, Uint8Array>();
  #journal: Map<number, number> | undefined;

  constructor(image: Uint8Array) {
    this.#image = Uint8Array.from(
      checkedBytes(image, IMAGE_SIZE, 'Memory image'),
    );
    this.#heap = new Uint8Array(HEAP_SIZE);
    this.#initializePointers();
    this.#initialImage = this.#image.slice();
  }

  reset(): void {
    this.#journal = undefined;
    this.#image.set(this.#initialImage);
    this.#heap.fill(0);
    this.#pages.clear();
  }

  #initializePointers(): void {
    this.w32(PERSON_PTR, HEAP_BASE);
    this.w32(SHOP_PTR, HEAP_BASE + PERSON_COUNT * PERSON_SIZE);
    this.w32(LAST_PERSON_PTR, HEAP_BASE + (PERSON_COUNT - 1) * PERSON_SIZE);
    this.w8(MAP_OBJECT, 1);
    this.w32(MAP_OBJECT + 4, MAP_BUFFER_SIZE);
    this.w32(MAP_OBJECT + 0xc, MAP_BUFFER);
  }

  r8(address: number): number {
    return this.#readByte(address32(address));
  }

  r16(address: number): number {
    return this.#readWord(address32(address), 2);
  }

  r32(address: number): number {
    return this.#readWord(address32(address), 4);
  }

  hasSparsePages(address: number, length: number): boolean {
    const first = address32(address);
    const end = first + length;
    if (!Number.isSafeInteger(length) || length < 0 || end > ADDRESS_SPACE)
      return false;
    if (length === 0) return true;
    for (
      let page = Math.floor(first / PAGE_SIZE);
      page * PAGE_SIZE < end;
      ++page
    )
      if (!this.#pages.has(page)) return false;
    return true;
  }

  clearSparsePage(address: number): boolean {
    const index = address32(address) / PAGE_SIZE;
    if (!isSparsePage(index))
      throw new RangeError('Invalid sparse memory page address');
    return this.#pages.delete(index);
  }

  r8s(address: number): number {
    return (this.r8(address) << 24) >> 24;
  }

  r16s(address: number): number {
    return (this.r16(address) << 16) >> 16;
  }

  r32s(address: number): number {
    return this.r32(address) | 0;
  }

  w8(address: number, value: number): void {
    this.#writeWord(address32(address), integer(value, 'Memory value'), 1);
  }

  w16(address: number, value: number): void {
    this.#writeWord(address32(address), integer(value, 'Memory value'), 2);
  }

  w32(address: number, value: number): void {
    this.#writeWord(address32(address), integer(value, 'Memory value'), 4);
  }

  #readByte(address: number): number {
    if (address >= IMAGE_BASE && address < IMAGE_END) {
      return this.#image[address - IMAGE_BASE];
    }
    if (address >= HEAP_BASE && address < HEAP_END) {
      return this.#heap[address - HEAP_BASE];
    }
    return this.#pages.get(address >>> 12)?.[address & (PAGE_SIZE - 1)] ?? 0;
  }

  #writeByte(address: number, value: number): void {
    if (this.#journal && !this.#journal.has(address)) {
      this.#journal.set(address, this.#readByte(address));
    }
    if (address >= IMAGE_BASE && address < IMAGE_END) {
      this.#image[address - IMAGE_BASE] = value;
      return;
    }
    if (address >= HEAP_BASE && address < HEAP_END) {
      this.#heap[address - HEAP_BASE] = value;
      return;
    }
    const index = address >>> 12;
    let page = this.#pages.get(index);
    if (!page) {
      page = new Uint8Array(PAGE_SIZE);
      this.#pages.set(index, page);
    }
    page[address & (PAGE_SIZE - 1)] = value;
  }

  #readWord(address: number, width: number): number {
    let value = 0;
    for (let byte = 0; byte < width; ++byte) {
      value |= this.#readByte((address + byte) >>> 0) << (byte * 8);
    }
    return value >>> 0;
  }

  #writeWord(address: number, value: number, width: number): void {
    for (let byte = 0; byte < width; ++byte) {
      this.#writeByte((address + byte) >>> 0, (value >>> (byte * 8)) & 0xff);
    }
  }

  slice(address: number, length: number): Uint8Array {
    const start = address32(address);
    const end = start + checkedLength(length);
    if (start >= IMAGE_BASE && end <= IMAGE_END) {
      return this.#image.slice(start - IMAGE_BASE, end - IMAGE_BASE);
    }
    if (start >= HEAP_BASE && end <= HEAP_END) {
      return this.#heap.slice(start - HEAP_BASE, end - HEAP_BASE);
    }
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; ++i) {
      bytes[i] = this.#readByte((start + i) >>> 0);
    }
    return bytes;
  }

  write(address: number, bytes: Uint8Array): void {
    const start = address32(address);
    checkedLength(bytes.length);
    for (let i = 0; i < bytes.length; ++i) {
      this.#writeByte((start + i) >>> 0, bytes[i]);
    }
  }

  fill(address: number, length: number, value: number): void {
    const start = address32(address);
    checkedLength(length);
    const byte = integer(value, 'Memory value') & 0xff;
    for (let i = 0; i < length; ++i) {
      this.#writeByte((start + i) >>> 0, byte);
    }
  }

  // Godot copies forward one byte at a time, including overlapping ranges.
  copy(destination: number, source: number, length: number): void {
    const dst = address32(destination);
    const src = address32(source);
    checkedLength(length);
    for (let i = 0; i < length; ++i) {
      this.#writeByte((dst + i) >>> 0, this.#readByte((src + i) >>> 0));
    }
  }

  journalStart(): void {
    this.#journal = new Map();
  }

  journalStop(): boolean {
    return this.journalStopDiff().size > 0;
  }

  journalStopDiff(): ReadonlyMap<number, readonly [number, number]> {
    const diff = new Map<number, readonly [number, number]>();
    this.#journal?.forEach((before, address) => {
      const after = this.#readByte(address);
      if (before !== after) diff.set(address, [before, after]);
    });
    this.#journal = undefined;
    return diff;
  }

  snapshot(includeImageChanges = false): MemorySnapshot {
    const pages = new Map<number, Uint8Array>();
    this.#pages.forEach((bytes, index) => pages.set(index, bytes.slice()));
    return {
      ranges: [
        this.#snapshotRange(SAVE_RANGES[0]),
        this.#snapshotRange(SAVE_RANGES[1]),
      ],
      heap: this.#heap.slice(),
      pages,
      ...(includeImageChanges ? { imageChanges: this.#imageChanges() } : {}),
    };
  }

  #imageChanges(): Array<readonly [number, Uint8Array]> {
    const changes: Array<readonly [number, Uint8Array]> = [];
    let offset = 0;
    for (const [first, last] of [...SAVE_RANGES, [IMAGE_END, IMAGE_END]]) {
      const limit = first - IMAGE_BASE;
      while (offset < limit) {
        if (this.#image[offset] === this.#initialImage[offset]) {
          ++offset;
          continue;
        }
        const start = offset++;
        while (
          offset < limit &&
          this.#image[offset] !== this.#initialImage[offset]
        )
          ++offset;
        changes.push([IMAGE_BASE + start, this.#image.slice(start, offset)]);
      }
      offset = last - IMAGE_BASE;
    }
    return changes;
  }

  #snapshotRange([start, end]: readonly [number, number]): Uint8Array {
    return this.slice(start, end - start);
  }

  restore(snapshot: unknown): void {
    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      !('ranges' in snapshot) ||
      !('heap' in snapshot) ||
      !('pages' in snapshot) ||
      !Array.isArray(snapshot.ranges) ||
      snapshot.ranges.length !== SAVE_RANGES.length ||
      !(snapshot.pages instanceof Map)
    ) {
      throw new TypeError('Invalid memory snapshot');
    }
    const { ranges: savedRanges } = snapshot;
    const ranges = SAVE_RANGES.map(([start, end], index) =>
      checkedBytes(savedRanges[index], end - start, `Memory range ${index}`),
    );
    const heap = checkedBytes(snapshot.heap, HEAP_SIZE, 'Memory heap');
    const pages = new Map<number, Uint8Array>();
    snapshot.pages.forEach((bytes, index) => {
      if (!isSparsePage(index))
        throw new RangeError('Invalid sparse memory page index');
      pages.set(
        index,
        Uint8Array.from(checkedBytes(bytes, PAGE_SIZE, `Memory page ${index}`)),
      );
    });
    const changes: Array<readonly [number, Uint8Array]> = [];
    if ('imageChanges' in snapshot) {
      if (!Array.isArray(snapshot.imageChanges))
        throw new TypeError('Invalid memory image changes');
      let previousEnd = IMAGE_BASE;
      for (const entry of snapshot.imageChanges) {
        if (!Array.isArray(entry) || entry.length !== 2)
          throw new TypeError('Invalid memory image change');
        const [start, bytes] = entry;
        if (
          !(bytes instanceof Uint8Array) ||
          start < previousEnd ||
          !isImageChangeRange(start, bytes.length)
        )
          throw new RangeError('Invalid memory image change range');
        previousEnd = start + bytes.length;
        changes.push([start, bytes]);
      }
    }

    this.reset();
    SAVE_RANGES.forEach(([start], index) => {
      this.#image.set(ranges[index], start - IMAGE_BASE);
    });
    this.#heap.set(heap);
    this.#pages = pages;
    for (const [start, bytes] of changes)
      this.#image.set(bytes, start - IMAGE_BASE);
  }
}
