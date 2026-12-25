export interface BattleFamily {
  readonly id: number;
  readonly terrain_effect: readonly number[];
  readonly move_cost: readonly (number | null)[];
}

export const FORCED_MOVE = 0x500ad3;

export function battleFamily(classId: number): number {
  if (classId < 60) return Math.floor(classId / 3);
  if (classId < 80) return classId - 40;
  return 40;
}

export function battleFamilyByte(
  families: ReadonlyMap<number, BattleFamily>,
  family: number,
  offset: number,
): number {
  // Extended terrain IDs continue into the following bytes of the family table.
  const row = families.get(family + Math.floor(offset / 60));
  const column = offset % 60;
  if (!row) return 0;
  return column < 30
    ? (row.terrain_effect[column] ?? 0)
    : (row.move_cost[column - 30] ?? 0xff);
}
