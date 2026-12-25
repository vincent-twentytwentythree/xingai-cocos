import type { CampaignState } from '../../state/records/campaign';
import { CURRENT_PERSON } from '../../state/records/layout';
import type { UnitPosition, UnitView } from '../../state/records/unit';
import { EMPTY_MAP_CELL } from '../map/map';
import {
  BattleMovement,
  type BattleMoveOptions,
  type BattleMoveStep,
  type BattleMoveRange,
} from '../map/movement';
import { BattleActions } from '../rules/actions';
import { refreshBattleVisibility } from './upkeep';

const WALKED = 0x500c48;
const ACTION_FLAGS = 6;

export interface ScriptedWalkState {
  readonly ai: number;
  readonly flags: number;
  readonly point: UnitPosition;
  readonly target: number;
}

export function sameCell(a: UnitPosition, b: UnitPosition): boolean {
  return a.x === b.x && a.y === b.y;
}

export class BattleTurnMovement {
  constructor(
    private readonly game: CampaignState,
    private readonly movement: BattleMovement,
    private readonly actions: BattleActions,
  ) {}

  walk(
    unit: UnitView,
    cell: UnitPosition,
    options?: BattleMoveOptions,
  ): 'illegal' | 'interrupted' | 'moved' {
    if (unit.moved || !this.movement.map.inBounds(cell)) return 'illegal';
    const range = this.movement.moveRange(unit, options);
    if (!range.cells.some((entry) => entry.legal && sameCell(entry.cell, cell)))
      return 'illegal';
    return this.followPath(unit, range.pathTo(cell));
  }

  private followPath(
    unit: UnitView,
    path: readonly BattleMoveStep[],
  ): ReturnType<BattleTurnMovement['walk']> {
    if (!path.length) return 'illegal';
    this.game.memory.w8(WALKED, path.length);
    let crossedUnit = false;
    for (const step of path) {
      const empty = this.movement.map.slotAt(step.cell) === EMPTY_MAP_CELL;
      const interceptors = empty
        ? this.movement.interceptors(unit, step.cell)
        : [];
      unit.facing = step.facing;
      unit.position = step.cell;
      if (crossedUnit) this.movement.map.rebuildOccupancy();
      crossedUnit = !empty;
      refreshBattleVisibility(this.game, this.movement);
      for (const enemy of interceptors) {
        if (!unit.active) break;
        if (!enemy.active) continue;
        enemy.setByte(0x22, enemy.byte(0x22) + 1);
        this.actions.attack(enemy, unit);
      }
      const mine = empty && this.actions.items.stepOnMine(unit, step.cell);
      if (interceptors.length || mine) {
        unit.flags |= ACTION_FLAGS;
        return 'interrupted';
      }
    }
    this.movement.map.rebuildOccupancy();
    unit.moved = true;
    return 'moved';
  }

  planScriptedMove(unit: UnitView, goal: UnitPosition) {
    const { map } = this.movement;
    if (!unit.onMap || !map.inBounds(goal) || sameCell(unit.position, goal))
      return;
    if (unit.statusTurns(2)) return { destination: goal, path: [] };
    const { ai, flags } = unit;
    unit.ai = 0;
    unit.flags = (flags & ~ACTION_FLAGS) | 0x80;
    try {
      const free = (cell: UnitPosition) =>
        map.inBounds(cell) &&
        map.slotAt(cell) === EMPTY_MAP_CELL &&
        this.movement.terrainProfile(unit, this.movement.terrainAt(cell)).cost <
          0xfe;
      const flood = (target: UnitPosition, zones: 0 | 1) =>
        this.movement.moveRange(unit, { points: 0xff, zones, target });
      let candidate = goal;
      let destination = goal;
      for (let attempt = 0; attempt < 8; ++attempt) {
        const { cells } = flood(candidate, 0);
        if (
          map.slotAt(candidate) === EMPTY_MAP_CELL &&
          cells.some(({ cell }) => sameCell(cell, candidate))
        ) {
          destination = candidate;
          break;
        }
        const next = nearestScriptedCell(candidate, map, free, cells);
        if (!next) break;
        candidate = next;
      }
      const zoned = flood(destination, 1);
      const range = zoned.cells.some(({ cell }) => sameCell(cell, destination))
        ? zoned
        : flood(destination, 0);
      const path = [...range.pathTo(destination)];
      while (path.length) {
        const { cell } = path[path.length - 1];
        const owner = map.slotAt(cell);
        if (
          (owner === EMPTY_MAP_CELL || owner === unit.slot) &&
          this.movement.terrainProfile(unit, this.movement.terrainAt(cell))
            .cost !== 0xff
        )
          break;
        path.pop();
      }
      return { destination, path };
    } finally {
      unit.ai = ai;
      unit.flags = flags;
    }
  }

  scriptedMove(unit: UnitView, goal: UnitPosition, facing: number): void {
    const plan = this.planScriptedMove(unit, goal);
    if (!plan) return;
    const saved = this.beginScriptedWalk(
      unit,
      plan.destination,
      plan.path.length,
    );
    try {
      const mine = this.advanceScriptedWalk(unit, plan.path, false);
      if (mine) unit.flags |= ACTION_FLAGS;
    } finally {
      this.finishScriptedWalk(unit, facing, saved);
    }
  }

  beginScriptedWalk(
    unit: UnitView,
    destination: UnitPosition,
    steps: number,
  ): ScriptedWalkState {
    const { ai, flags, point, target } = unit;
    unit.ai = 0;
    unit.flags = (flags & ~ACTION_FLAGS) | 0x80;
    unit.point = destination;
    unit.target = EMPTY_MAP_CELL;
    const { memory } = this.game;
    memory.w32(0x4b2c1c, 0);
    unit.setByte(0x24, unit.byte(0x24) & 0x7f);
    memory.w16(CURRENT_PERSON, unit.personId);
    memory.w8(0x500ac0, unit.slot);
    memory.w8(0x501bf9, 0xff);
    memory.w8(WALKED, steps);
    return { ai, flags, point, target };
  }

  advanceScriptedWalk(
    unit: UnitView,
    path: readonly BattleMoveStep[],
    deferBlast: boolean,
  ): UnitPosition | undefined {
    let crossedUnit = false;
    for (const step of path) {
      const occupied = this.movement.map.slotAt(step.cell) !== EMPTY_MAP_CELL;
      unit.facing = step.facing;
      unit.position = step.cell;
      if (crossedUnit && !occupied) this.movement.map.rebuildOccupancy();
      crossedUnit = occupied;
      refreshBattleVisibility(this.game, this.movement);
      const mine = deferBlast
        ? this.actions.items.beginMineStep(unit, step.cell)
        : this.actions.items.stepOnMine(unit, step.cell);
      if (mine) return step.cell;
    }
    if (crossedUnit) this.movement.map.rebuildOccupancy();
  }

  finishScriptedWalk(
    unit: UnitView,
    facing: number,
    saved: ScriptedWalkState,
  ): void {
    unit.ai = saved.ai;
    unit.flags = (unit.flags & ~0x80) | (saved.flags & 0xf7);
    if (this.movement.map.inBounds(saved.point)) unit.point = saved.point;
    unit.target = saved.target;
    if (facing >= 0 && facing < 4) unit.facing = facing;
    this.game.memory.w8(WALKED, 0);
    refreshBattleVisibility(this.game, this.movement);
  }
}

const DIRECTIONS = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

function nearestScriptedCell(
  goal: UnitPosition,
  map: BattleMovement['map'],
  free: (cell: UnitPosition) => boolean,
  reachable: BattleMoveRange['cells'],
): UnitPosition | undefined {
  const offset = (cell: UnitPosition, delta: UnitPosition) => ({
    x: cell.x + delta.x,
    y: cell.y + delta.y,
  });
  let probe = goal;
  for (const direction of DIRECTIONS) {
    if (map.inBounds(probe)) {
      if (free(probe)) break;
      const nearby = DIRECTIONS.map((delta) => offset(probe, delta)).find(free);
      if (nearby) return nearby;
    }
    probe = offset(probe, direction);
  }
  const distance = ({ x, y }: UnitPosition) =>
    Math.abs(goal.x - x) + Math.abs(goal.y - y);
  return reachable.reduce<UnitPosition | undefined>(
    (best, { cell }) =>
      free(cell) && (!best || distance(cell) < distance(best)) ? cell : best,
    undefined,
  );
}
