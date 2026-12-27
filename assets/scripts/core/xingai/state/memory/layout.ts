export const IMAGE_BASE = 0x400000;
export const IMAGE_SIZE = 0x142800;
export const IMAGE_END = IMAGE_BASE + IMAGE_SIZE;

export const HEAP_BASE = 0x01000000;
export const PERSON_SIZE = 0x48;
export const PERSON_COUNT = 1024;
export const SHOP_SIZE = 0x28;
export const SHOP_COUNT = 128;
export const HEAP_SIZE = PERSON_COUNT * PERSON_SIZE + SHOP_COUNT * SHOP_SIZE;
export const PERSON_PTR = 0x4cea00;
export const SHOP_PTR = 0x4cea04;
export const LAST_PERSON_PTR = 0x4cea08;

export const MAP_OBJECT = 0x48b140;
export const MAP_BUFFER = 0x02000000;
export const MAP_BUFFER_SIZE = 0x19000;
export const PAGE_SIZE = 0x1000;

export const SAVE_RANGES = [
  [0x48b000, 0x4be000],
  [0x501000, 0x531000],
] as const;

export function isImageChangeRange(start: number, length: number): boolean {
  const end = start + length;
  return (
    Number.isInteger(start) &&
    Number.isInteger(length) &&
    length > 0 &&
    start >= IMAGE_BASE &&
    end <= IMAGE_END &&
    SAVE_RANGES.every(([first, last]) => end <= first || start >= last)
  );
}

export function isSparsePage(index: number): boolean {
  const start = index * PAGE_SIZE;
  const end = start + PAGE_SIZE;
  return (
    Number.isInteger(index) &&
    start >= 0 &&
    end <= 0x100000000 &&
    !(start >= IMAGE_BASE && end <= IMAGE_END) &&
    !(start >= HEAP_BASE && end <= HEAP_BASE + HEAP_SIZE)
  );
}
