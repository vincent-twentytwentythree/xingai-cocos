import { cellKey } from '../model/catalog';
import type { BattleMap, Cell, Terrain } from '../model/types';

export interface Route {
  readonly to: Cell;
  readonly cost: number;
  readonly path: readonly Cell[];
}

interface Visit {
  cell: Cell;
  cost: number;
  previous: Visit | null;
}

export function distance(a: Cell, b: Cell): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

const offsets: readonly Cell[] = [
  { x: 0, y: -1 },
  { x: -1, y: 0 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
];

export function routesFrom(
  map: BattleMap,
  terrain: readonly Terrain[],
  origin: Cell,
  budget: number,
  occupied: ReadonlySet<string>,
): readonly Route[] {
  const costs = new Map(terrain.map((tile) => [tile.id, tile.cost]));
  const first = { cell: origin, cost: 0, previous: null };
  const visits = new Map<string, Visit>([[cellKey(origin), first]]);
  const queues: Visit[][] = Array.from({ length: budget + 1 }, () => []);
  queues[0].push(first);

  for (let cost = 0; cost <= budget; cost++) {
    for (const visit of queues[cost]) {
      if (visits.get(cellKey(visit.cell)) !== visit) continue;
      for (const offset of offsets) {
        const cell = { x: visit.cell.x + offset.x, y: visit.cell.y + offset.y };
        const price = costs.get(map.tiles[cell.y]?.[cell.x]);
        const key = cellKey(cell);
        if (price == null || occupied.has(key)) continue;
        const total = cost + price;
        if (total > budget || total >= (visits.get(key)?.cost ?? Infinity))
          continue;
        const next = { cell, cost: total, previous: visit };
        visits.set(key, next);
        queues[total].push(next);
      }
    }
  }
  return Array.from(visits.values())
    .filter((visit) => visit !== first)
    .map((visit) => {
      const path: Cell[] = [];
      for (let step: Visit | null = visit; step !== null; step = step.previous)
        path.push(step.cell);
      return { to: visit.cell, cost: visit.cost, path: path.reverse() };
    });
}
