import { describe, expect, it } from 'vitest';
import {
  HEAP_BASE,
  HEAP_SIZE,
  IMAGE_BASE,
  IMAGE_END,
  IMAGE_SIZE,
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
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { XingaiMemory } from '../../../assets/scripts/core/xingai/state/memory/memory';
import {
  GbkCodec,
  GBK_TABLE_SIZE,
} from '../../../assets/scripts/core/xingai/state/memory/gbk';

function makeMemory() {
  return new XingaiMemory(new Uint8Array(IMAGE_SIZE));
}

describe('Xingai memory', () => {
  it('owns the initial image and installs the source pointers in fresh instances', () => {
    const bytes = Buffer.alloc(IMAGE_SIZE + 1);
    bytes[1] = 0x4d;
    const image = bytes.subarray(1);
    const left = new XingaiMemory(image);
    const right = new XingaiMemory(image);
    image[0] = 0;
    expect(left.r8(IMAGE_BASE)).toBe(0x4d);
    expect(left.r32(PERSON_PTR)).toBe(HEAP_BASE);
    expect(left.r32(SHOP_PTR)).toBe(HEAP_BASE + PERSON_COUNT * PERSON_SIZE);
    expect(left.r32(LAST_PERSON_PTR)).toBe(
      HEAP_BASE + (PERSON_COUNT - 1) * PERSON_SIZE,
    );
    expect(left.r8(MAP_OBJECT)).toBe(1);
    expect(left.r32(MAP_OBJECT + 4)).toBe(MAP_BUFFER_SIZE);
    expect(left.r32(MAP_OBJECT + 0xc)).toBe(MAP_BUFFER);

    const target = left.r32(LAST_PERSON_PTR);
    left.w32(target + 1, 0xa1b2c3d4);
    expect(
      left.r32(left.r32(PERSON_PTR) + (PERSON_COUNT - 1) * PERSON_SIZE + 1),
    ).toBe(0xa1b2c3d4);
    left.w32(PERSON_PTR, MAP_BUFFER);
    left.w8(left.r32(PERSON_PTR), 0xab);
    expect(left.r8(left.r32(MAP_OBJECT + 0xc))).toBe(0xab);
    expect(right.r32(target + 1)).toBe(0);
    expect(right.r8(MAP_BUFFER)).toBe(0);

    left.reset();
    expect(left.r8(IMAGE_BASE)).toBe(0x4d);
    expect(left.r32(PERSON_PTR)).toBe(HEAP_BASE);
    expect(left.r32(target + 1)).toBe(0);
    expect(left.snapshot().pages.size).toBe(0);
  });

  it('truncates writes and reads signed or unsigned values across region boundaries', () => {
    const mem = makeMemory();
    for (const address of [
      IMAGE_BASE + 1,
      IMAGE_BASE - 1,
      IMAGE_END - 2,
      HEAP_BASE - 1,
      HEAP_BASE + HEAP_SIZE - 2,
      MAP_BUFFER + PAGE_SIZE - 1,
      -2,
    ]) {
      mem.w32(address, 0x1807f80ff);
      expect(mem.slice(address, 4)).toEqual(
        Uint8Array.of(0xff, 0x80, 0x7f, 0x80),
      );
      expect(mem.r8s(address)).toBe(-1);
      expect(mem.r16(address)).toBe(0x80ff);
      expect(mem.r16s(address)).toBe(-32513);
      expect(mem.r32(address)).toBe(0x807f80ff);
      expect(mem.r32s(address)).toBe(0x807f80ff - 0x100000000);
    }
    expect(mem.r16(0xfffffffe)).toBe(0x80ff);
    expect(mem.r16(0x100000000)).toBe(0x807f);
    mem.w8(12, -129);
    mem.w16(13, -32769);
    expect(mem.r8s(12)).toBe(127);
    expect(mem.r16s(13)).toBe(32767);
    mem.w32(16, -1);
    expect(mem.r32(16)).toBe(0xffffffff);
    expect(mem.r32s(16)).toBe(-1);
  });

  it('allocates pages only on writes and copies forward through aliases', () => {
    const mem = makeMemory();
    const address = MAP_BUFFER + PAGE_SIZE - 2;
    expect(mem.slice(address, 6)).toEqual(new Uint8Array(6));
    expect(mem.snapshot().pages.size).toBe(0);
    mem.write(address, Uint8Array.of(1, 2, 3, 4));
    mem.copy(address + 1, address, 4);
    expect(mem.slice(address, 6)).toEqual(Uint8Array.of(1, 1, 1, 1, 1, 0));
    mem.fill(address + 2, 2, -1);
    const copy = mem.slice(address, 6);
    expect(copy).toEqual(Uint8Array.of(1, 1, 0xff, 0xff, 1, 0));
    copy.fill(0);
    expect(mem.r8(address)).toBe(1);
    expect([...mem.snapshot().pages.keys()]).toEqual([0x2000, 0x2001]);
  });

  it('restores only the source save ranges, heap and pages with independent copies', () => {
    const mem = makeMemory();
    const [[first], [second]] = SAVE_RANGES;
    mem.w32(first, 0x01020304);
    mem.w8(second, 0x66);
    mem.w8(HEAP_BASE, 0x71);
    mem.w16(IMAGE_END - 1, 0x7755);
    mem.w32(PERSON_PTR, 0x1234);
    mem.w32(MAP_OBJECT + 0xc, 0x5678);
    const save = mem.snapshot();
    mem.w8(first, 0xee);
    mem.w8(IMAGE_END, 0xee);
    expect(save.ranges[0][0]).toBe(4);
    expect(save.pages.get(IMAGE_END >>> 12)?.[IMAGE_END & 0xfff]).toBe(0x77);

    mem.restore(save);
    expect(mem.r32(first)).toBe(0x01020304);
    expect(mem.r8(second)).toBe(0x66);
    expect(mem.r8(HEAP_BASE)).toBe(0x71);
    expect(mem.r16(IMAGE_END - 1)).toBe(0x7700);
    expect(mem.r32(PERSON_PTR)).toBe(HEAP_BASE);
    expect(mem.r32(MAP_OBJECT + 0xc)).toBe(0x5678);
    save.ranges[0].fill(0);
    save.heap.fill(0);
    save.pages.get(IMAGE_END >>> 12)?.fill(0);
    expect(mem.r8(first)).toBe(4);
    expect(mem.r8(HEAP_BASE)).toBe(0x71);
    expect(mem.r8(IMAGE_END)).toBe(0x77);
  });

  it('journals the first value for each aliased byte and returns the final changes', () => {
    const mem = makeMemory();
    mem.w8(0xffffffff, 3);
    mem.journalStart();
    mem.w32(-1, 0x01234567);
    mem.w8(0xffffffff, 3);
    mem.w8(0x100000001, 8);
    expect([...mem.journalStopDiff()]).toEqual([
      [0, [0, 0x45]],
      [1, [0, 8]],
      [2, [0, 1]],
    ]);
    mem.journalStart();
    mem.w8(0, 5);
    mem.w8(0, 0x45);
    expect(mem.journalStop()).toBe(false);
    mem.journalStart();
    mem.w8(0, 5);
    mem.reset();
    expect(mem.journalStop()).toBe(false);
  });

  it('rejects invalid inputs and checks every snapshot component before restoring', () => {
    expect(() => new XingaiMemory(new Uint8Array(IMAGE_SIZE - 1))).toThrow(
      /image/,
    );
    const mem = makeMemory();
    expect(() => mem.r8(Number.MAX_SAFE_INTEGER + 1)).toThrow(/address/);
    expect(() => mem.w32(0, Infinity)).toThrow(/value/);
    expect(() => mem.w16(0.5, 1)).toThrow(/address/);
    expect(() => mem.slice(0, 0x100000000)).toThrow(/length/);
    expect(() => mem.fill(0, -1, 1)).toThrow(/length/);
    expect(() => mem.copy(0, 0, NaN)).toThrow(/length/);
    const save = mem.snapshot();
    mem.w8(HEAP_BASE, 0x7e);
    mem.w8(MAP_BUFFER, 0x22);
    for (const bad of [
      null,
      { ...save, ranges: [] },
      { ...save, ranges: [save.ranges[0], new Uint8Array(3)] },
      { ...save, heap: new Uint8Array(HEAP_SIZE + 1) },
      { ...save, pages: new Map([[0x100000, new Uint8Array(PAGE_SIZE)]]) },
      {
        ...save,
        pages: new Map([[HEAP_BASE >>> 12, new Uint8Array(PAGE_SIZE)]]),
      },
      { ...save, pages: new Map([[0x2000, new Uint8Array(3)]]) },
    ]) {
      expect(() => mem.restore(bad)).toThrow();
      expect(mem.r8(HEAP_BASE)).toBe(0x7e);
      expect(mem.r8(MAP_BUFFER)).toBe(0x22);
    }
  });
});

function setPair(table: Uint8Array, lead: number, trail: number, cp: number) {
  const index = (lead - 0x81) * 191 + trail - 0x40;
  new DataView(table.buffer, table.byteOffset).setUint16(index * 2, cp, true);
}

describe('Xingai GBK', () => {
  it('decodes C strings and mirrors the source fallback and pair consumption', () => {
    const table = new Uint8Array(GBK_TABLE_SIZE + 2).subarray(1, -1);
    setPair(table, 0xd6, 0xd0, '中'.charCodeAt(0));
    setPair(table, 0xfe, 0xfe, '文'.charCodeAt(0));
    setPair(table, 0xff - 1, 0xfd, '中'.charCodeAt(0));
    const gbk = new GbkCodec(table);
    table.fill(0);

    expect(
      gbk.decode(Uint8Array.of(0x41, 0xd6, 0xd0, 0xfe, 0xfe, 0, 0x42)),
    ).toBe('A中文');
    expect(
      gbk.decode(Uint8Array.of(0x81, 0x7f, 0x81, 0x21, 0xff, 0x80, 0x81)),
    ).toBe('??!???');
    expect(gbk.decode(Uint8Array.of(0x81, 0, 0x42))).toBe('?');
    expect(gbk.decode(Uint8Array.of(0xfe, 0xfd))).toBe('中');
    expect(gbk.encode('A中文🙂\0Z')).toEqual(
      Uint8Array.of(0x41, 0xd6, 0xd0, 0xfe, 0xfe, 0x3f, 0, 0x5a),
    );
    expect(gbk.encode('')).toEqual(new Uint8Array());
  });

  it('rejects truncated or invalid mapping tables', () => {
    expect(() => new GbkCodec(new Uint8Array(GBK_TABLE_SIZE - 1))).toThrow(
      /GBK table/,
    );
    for (const [trail, cp] of [
      [0x40, 0x41],
      [0x40, 0xd800],
      [0x7f, 0x4e00],
    ]) {
      const table = new Uint8Array(GBK_TABLE_SIZE);
      setPair(table, 0x81, trail, cp);
      expect(() => new GbkCodec(table)).toThrow(/GBK mapping/);
    }
  });
});
