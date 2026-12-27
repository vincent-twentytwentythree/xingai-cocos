import { describe, expect, it } from 'vitest';
import {
  BattlePictures,
  PICTURE_RECORDS,
} from '../../../assets/scripts/core/xingai/battle/map/pictures';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { XingaiMemory } from '../../../assets/scripts/core/xingai/state/memory/memory';

function fixture() {
  const memory = new XingaiMemory(new Uint8Array(IMAGE_SIZE));
  const pictures = new BattlePictures(memory);
  const address = PICTURE_RECORDS + 32;
  memory.w16(address + 18, 3);
  memory.w8(address + 8, 1);
  return { memory, pictures, address };
}

describe('map picture timers', () => {
  it('uses the delivered wall time and stores the frame of each slot independently', () => {
    const { memory, pictures, address } = fixture();
    memory.w16(PICTURE_RECORDS + 18, 1);
    for (const time of [5783, 5783, 5783, 5784, 5785, 5838])
      pictures.step(1, time, 6);
    expect(pictures.read(1)).toMatchObject({ frame: 4, id: 2 });
    expect(memory.r8(address + 7)).toBe(4);
    expect(pictures.read(0)?.frame).toBe(0);
    const restored = new BattlePictures(memory);
    restored.step(1, 1, 6);
    expect(restored.read(1)?.frame).toBe(5);
    restored.step(1, 100, 6);
    expect(restored.read(1)?.frame).toBe(0);
  });

  it('respects fixed frames, signed slide coordinates, layering and a custom loop end', () => {
    const { memory: m, pictures: p, address: a } = fixture();
    m.w8(a + 8, 255);
    m.w8(a + 6, 1);
    m.w16(a + 4, 65535);
    m.w16(a + 20, 65530);
    m.w16(a + 22, 5);
    p.step(1, 500, 8);
    expect(p.read(1)).toEqual({
      id: 2,
      frame: 0,
      overUnits: true,
      sliding: true,
      x: -6,
      y: 5,
    });
    m.w8(a + 8, 0);
    m.w8(a + 9, 1);
    m.w8(a + 17, 3);
    for (let t = 0; t < 3; ++t) p.step(1, t, 8);
    expect(p.read(1)?.frame).toBe(1);
    expect(() => p.read(40)).toThrow(RangeError);
  });

  it.each([1, 255])('holds the final frame before stop action %i', (stop) => {
    const { memory: m, pictures: p, address: a } = fixture();
    m.w8(a + 14, 2);
    m.w8(a + 16, stop);
    for (let t = 1; t <= 6; ++t) p.step(1, t, 3);
    expect(m.r8(a + 15)).toBe(2);
    expect(p.read(1)?.frame).toBe(2);
    p.step(1, 7, 3);
    expect(p.read(1)?.frame).toBe(stop === 255 ? undefined : stop);
  });
});
