import type { XingaiMemory } from '../../state/memory/memory';
import type { UnitPosition } from '../../state/records/unit';
import { BattleMap } from './map';

const RANGE_TABLE = 0x4d1400;

export function shapeCells(
  memory: XingaiMemory,
  map: BattleMap,
  entry: number,
  { x, y }: UnitPosition,
): UnitPosition[] {
  const cells: UnitPosition[] = [];
  for (
    let count = 0;
    count < 64 && memory.r16(entry) !== 0xffff;
    ++count, entry += 2
  ) {
    const a = memory.r8(entry);
    const b = memory.r8(entry + 1);
    const reach = Math.max(a, b);
    if (reach === 0) continue;
    const offsets =
      a && b
        ? [
            [a, -b],
            [-a, -b],
            [-a, b],
            [a, b],
          ]
        : [
            [reach, 0],
            [-reach, 0],
            [0, -reach],
            [0, reach],
          ];
    for (const [dx, dy] of offsets) {
      const cell = { x: x + dx, y: y + dy };
      if (map.inBounds(cell)) cells.push(cell);
    }
  }
  return cells;
}

export function rangeCells(
  memory: XingaiMemory,
  map: BattleMap,
  codes: readonly number[],
  origin: UnitPosition,
  includeOrigin = false,
): UnitPosition[] {
  const cells: UnitPosition[] = [];
  if (codes.length === 0 || codes[0] === 0xff) return cells;
  if (includeOrigin && map.inBounds(origin)) cells.push(origin);

  for (let index = 0; index < Math.min(codes.length, 4); ++index) {
    const code = codes[index];
    if (code < 0 || code >= 0x26 || code === 11 || (code === 0 && index > 0))
      continue;
    if (code === 10) {
      for (let row = 0; row < map.height; ++row)
        for (let column = 0; column < map.width; ++column)
          cells.push({ x: column, y: row });
      break;
    }
    const entry = memory.r32(RANGE_TABLE + 4 * (code > 10 ? code - 2 : code));
    cells.push(...shapeCells(memory, map, entry, origin));
  }
  return cells;
}

export function areaCells(
  memory: XingaiMemory,
  map: BattleMap,
  area: number,
  target: UnitPosition,
  source: UnitPosition,
): UnitPosition[] {
  if (area === 0 || area >= 0xb) return [];
  const key = memory.r8(0x406235 + area);
  const dx = Math.sign(target.x - source.x);
  const dy = Math.sign(target.y - source.y);
  if (key === 0x60) {
    const [x, y] = dx === 0 ? [1, 0] : dy === 0 ? [0, 1] : [-dx * dy, 1];
    return [
      { x: target.x + x, y: target.y + y },
      { x: target.x - x, y: target.y - y },
    ].filter((cell) => map.inBounds(cell));
  }
  if (key === 0x61) {
    const length = area === 5 ? 5 : area === 4 ? 1 : 2;
    return Array.from({ length }, (_, index) => ({
      x: target.x + dx * (index + 1),
      y: target.y + dy * (index + 1),
    })).filter((cell) => map.inBounds(cell));
  }
  return shapeCells(
    memory,
    map,
    memory.r32(0x4d13a0 + 4 * key),
    area === 10 ? source : target,
  );
}
