import type { CampaignState } from '../../state/records/campaign';
import { MAP_BUFFER } from '../../state/memory/layout';
import { UNIT_COUNT } from '../../state/records/layout';
import {
  UNIT_ON_MAP,
  type UnitPosition,
  type UnitView,
} from '../../state/records/unit';
import { BattleEffects } from '../rules/effects';
import { equipmentStat, specialValue } from '../rules/equipment';
import { selectedBattleSkill } from '../rules/skills';
import type { DeploymentRules } from './deployment';
import { BattleMap, EMPTY_MAP_CELL } from './map';
import { rangeCells } from './range';
import { battleFamily, battleFamilyByte, FORCED_MOVE } from './terrain';

const DIRECTIONS = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];
const UNREACHED = 0xff;
const SCRIPTED = 0x80;
const MOVE_RECT = 0x501bf0;
const CANDIDATE_CELL = 0x48e8c2;
const COST_GRID = MAP_BUFFER + 0x12c0;
const PATH = MAP_BUFFER + 0x1900;
const PROBE_GRID = MAP_BUFFER + 0x9c50;
const PROBE = 0x500ace;

export interface BattleMoveCell {
  readonly cell: UnitPosition;
  readonly cost: number;
  readonly legal: boolean;
}

export interface BattleMoveStep {
  readonly cell: UnitPosition;
  readonly facing: number;
}

export interface BattleMoveRange {
  readonly cells: readonly BattleMoveCell[];
  pathTo(cell: UnitPosition, record?: boolean): readonly BattleMoveStep[];
  approach(
    from: UnitPosition,
    points: number,
    goal?: UnitPosition,
  ): { cell: UnitPosition; bonus: number };
}

export interface BattleMoveOptions {
  readonly points?: number;
  readonly zones?: 0 | 1 | 2 | 3;
  readonly restrictActivityArea?: boolean;
  readonly target?: UnitPosition;
  readonly origin?: UnitPosition;
  readonly onReach?: (cell: UnitPosition) => boolean | void;
}

function offset(cell: UnitPosition, delta: UnitPosition): UnitPosition {
  return { x: cell.x + delta.x, y: cell.y + delta.y };
}

function sameCell(a: UnitPosition, b: UnitPosition): boolean {
  return a.x === b.x && a.y === b.y;
}

function insideActivityArea(unit: UnitView, cell: UnitPosition): boolean {
  if (unit.ai === 7 || (unit.ai & 1) === 0) return true;
  const first = unit.point;
  const last = unit.point2;
  const inArea = ({ x, y }: UnitPosition) =>
    x >= first.x && x <= last.x && y >= first.y && y <= last.y;
  return (
    (last.x === 0xff && last.y === 0xff) ||
    !inArea(unit.position) ||
    inArea(cell)
  );
}

export function facingToward(from: UnitPosition, to: UnitPosition): number {
  if (from.x !== to.x) return to.x > from.x ? 1 : 3;
  return to.y > from.y ? 2 : 0;
}

export class BattleMovement {
  readonly map: BattleMap;
  readonly effects: BattleEffects;

  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
  ) {
    this.map = new BattleMap(game.memory);
    this.effects = new BattleEffects(game, rules.items, this.map);
  }

  face(unit: UnitView, cell: UnitPosition): void {
    if (!sameCell(unit.position, cell))
      unit.facing = facingToward(unit.position, cell);
  }

  movePoints(unit: UnitView): number {
    if (unit.personId < 0 || unit.statusTurns(0) !== 0) return 0;
    const person = this.game.person(unit.personId);
    let points = this.rules.classes.get(person.classId)?.move ?? 4;
    if ((this.game.variables.ev(4046) & 0xff) !== 0 && person.kills >= 100)
      ++points;
    for (let slot = 0; slot < 3; ++slot) {
      const equip = person.rawEquipment(slot);
      const item = equip && this.rules.items.get(equip.id);
      if (!equip || !item) continue;
      if (equipmentStat(this.game.memory, item.type ?? 0xff) === 7) {
        points += item.value ?? 0;
        if (slot < 2) points += (item.growth ?? 0) * ((equip.level - 1) & 0xff);
      }
      if (
        slot < 2 &&
        item.treasure &&
        item.special != null &&
        equipmentStat(this.game.memory, item.special) === 7
      )
        points += specialValue(this.game.memory, item, equip.level);
    }
    const buff = unit.buff(5);
    points = Math.min(points, 0x7f);
    if (buff >= 4) return Math.min(points + 2, 0xff);
    return buff === 3 ? points : Math.max(points - 2, 0);
  }

  terrainAt(cell: UnitPosition): number {
    const terrain = this.map.rawTerrainAt(cell);
    if (terrain === EMPTY_MAP_CELL) return terrain;
    const occupant = this.#unitAt(cell);
    return occupant &&
      (this.effects.query(occupant, 0xab, 0x2a, 0, 0) & 4) !== 0
      ? 0x13
      : terrain;
  }

  terrainProfile(
    unit: UnitView,
    terrain: number,
  ): { cost: number; effect: number } {
    if (this.game.variables.ev(4087) !== 0)
      return { cost: UNREACHED, effect: 100 };
    const family = this.#family(unit);
    if (family >= 40 || terrain < 0 || terrain === EMPTY_MAP_CELL)
      return { cost: UNREACHED, effect: 0 };

    let cost = battleFamilyByte(this.rules.families, family, 30 + terrain);
    let effect = battleFamilyByte(this.rules.families, family, terrain);
    if ((unit.flags & SCRIPTED) === 0 && this.#adjacentPin(unit, unit.position))
      cost = Math.max(cost, 0x80);
    if (cost !== UNREACHED) {
      const dragon = this.effects.query(unit, 0xa9, 0x2a, 0, 0);
      const tiger = this.effects.query(unit, 0xaa, 0x2a, 0, 0);
      const classification =
        terrain < 30 ? this.game.memory.r8(0x435bf2 + terrain) : 0;
      if (((dragon | tiger) & classification) !== 0)
        effect = Math.max(effect, 120);
      if (dragon || tiger) cost = 1;
    }
    if (this.effects.query(unit, 0x3e, 0x2a, 1, 1))
      effect = Math.max(effect, 110);
    if (cost !== UNREACHED && this.effects.query(unit, 0x3f, 0x2a, 1, 1))
      cost = 1;
    if (this.#passes(unit)) {
      if (cost >= 0x80) cost = 1;
      else if (cost > 1) --cost;
    }
    return { cost, effect };
  }

  attackCodes(unit: UnitView, origin?: UnitPosition): readonly number[] {
    if (unit.personId < 0 || unit.statusTurns(1) !== 0)
      return [11, 0xff, 0xff, 0xff];
    const person = this.game.person(unit.personId);
    let base =
      selectedBattleSkill(this.game, unit, this.rules.skills)?.range_code ??
      0xff;
    if (base === 0xff)
      base = this.rules.classes.get(person.classId)?.attack_range ?? 0;
    if ((this.effects.query(unit, 0x5b, 0x76, 3, 0) & 1) !== 0)
      base = this.game.memory.r8(0x41ceab + (base & 0xff));
    const codes = [base, 0xff, 0xff, 0xff];
    const itemRange = this.effects.itemValue(person, 0x32, 5);
    if (itemRange !== 0) codes[1] = itemRange;
    if (this.effects.hasItemEffect(person, 0x2c)) codes[2] = 0x14;
    if (this.effects.hasItemEffect(person, 0x54)) codes[3] = 0x0c;
    const candidate = this.game.memory.r16(CANDIDATE_CELL);
    const pinCell =
      origin ??
      (unit.ai === 7 || candidate === 0xffff
        ? unit.position
        : { x: candidate & 0xff, y: candidate >>> 8 });
    if (this.#adjacentPin(unit, pinCell))
      return base === 11 ? [11, 0xff, 0xff, 0xff] : [0, 0, 0, 0];
    return codes;
  }

  attackRange(unit: UnitView, origin = unit.position): UnitPosition[] {
    return rangeCells(
      this.game.memory,
      this.map,
      this.attackCodes(
        unit,
        sameCell(origin, unit.position) ? undefined : origin,
      ),
      origin,
    );
  }

  interceptors(unit: UnitView, cell: UnitPosition): UnitView[] {
    return this.#interceptionUnits(unit).filter((enemy) =>
      this.attackRange(enemy).some((target) => sameCell(target, cell)),
    );
  }

  #interceptionUnits(unit: UnitView): UnitView[] {
    const enemies: UnitView[] = [];
    if (unit.ai !== 7 || (unit.flags & SCRIPTED) !== 0) return enemies;
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const enemy = this.game.unit(slot);
      if (enemy.state !== UNIT_ON_MAP || enemy.side === unit.side || !enemy.hp)
        continue;
      const limit = this.effects.query(enemy, 0x52, 0x51, 0, 0) & 0xff;
      if (enemy.byte(0x22) < limit) enemies.push(enemy);
    }
    return enemies;
  }

  canLand(unit: UnitView, cell: UnitPosition): boolean {
    const occupant = this.#unitAt(cell);
    return (
      (!occupant || occupant.state === 1) &&
      this.terrainProfile(unit, this.terrainAt(cell)).cost !== UNREACHED
    );
  }

  clearCostGrid(): void {
    this.game.memory.fill(COST_GRID, PATH - COST_GRID, UNREACHED);
  }

  moveRange(
    unit: UnitView,
    {
      points = this.movePoints(unit),
      zones = 1,
      target,
      origin: start = unit.position,
      onReach,
      restrictActivityArea = false,
    }: BattleMoveOptions = {},
  ): BattleMoveRange {
    if (!Number.isInteger(points) || points < 0 || points > 0xff)
      throw new RangeError('Movement points must be a byte');
    const { width, height } = this.map;
    const size = width * height;
    const inBounds = ({ x, y }: UnitPosition) =>
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x >= 0 &&
      y >= 0 &&
      x < width &&
      y < height;
    const indexOf = ({ x, y }: UnitPosition) => x + y * width;
    const cellAt = (index: number) => ({
      x: index % width,
      y: Math.floor(index / width),
    });
    const grid = new Uint8Array(size).fill(UNREACHED);
    const cells: BattleMoveCell[] = [];
    if (!inBounds(start))
      return {
        cells,
        pathTo: () => [],
        approach: (cell) => ({ cell, bonus: 0 }),
      };

    const startIndex = indexOf(start);
    grid[startIndex] = 0;
    const { memory } = this.game;
    const probe = memory.r8(PROBE) !== 0;
    const costGrid = probe ? PROBE_GRID : COST_GRID;
    const writeGrid = !target || !sameCell(start, target);
    if (writeGrid) {
      if (!probe) memory.w8(PATH, UNREACHED);
      memory.write(costGrid, grid);
    }
    const recordPath = (steps: readonly BattleMoveStep[]) => {
      if (!steps.length) memory.w8(PATH, UNREACHED);
      else
        memory.write(
          PATH,
          Uint8Array.from(steps, ({ facing }) => facing),
        );
    };
    const terrainCosts = new Uint8Array(size);
    const costs = new Map<number, number>();
    const occupancy = new Uint8Array(size);
    for (let i = 0; i < size; ++i) {
      const cell = cellAt(i);
      occupancy[i] = this.map.slotAt(cell);
      const terrain = this.terrainAt(cell);
      let cost = costs.get(terrain);
      if (cost === undefined) {
        cost = this.terrainProfile(unit, terrain).cost;
        costs.set(terrain, cost);
      }
      terrainCosts[i] = cost;
    }
    const zoc = (zones & 1) !== 0;
    const scripted = (unit.flags & SCRIPTED) !== 0;
    const passing = this.#passes(unit);
    const stops = this.#stopCells(
      unit,
      occupancy,
      cellAt,
      indexOf,
      false,
      passing,
    );
    const rectangle = this.game.memory.r32(MOVE_RECT);
    const left = rectangle & 0xff;
    const top = (rectangle >>> 8) & 0xff;
    const right = (left + ((rectangle >>> 16) & 0xff)) & 0xff;
    const bottom = (top + (rectangle >>> 24)) & 0xff;
    const inRect = ({ x, y }: UnitPosition) =>
      rectangle === 0 || (x >= left && x < right && y >= top && y < bottom);
    const restrictArea = points !== 0xff && zones !== 3 && restrictActivityArea;

    // Each cost level scans rows, then columns. The first cost to reach a cell sticks.
    let next = 0;
    let changed = writeGrid && terrainCosts[startIndex] !== UNREACHED;
    flood: while (changed && next < points) {
      const level = next;
      next = UNREACHED;
      changed = false;
      let above = UNREACHED;
      for (let y = 0; y < height; ++y) {
        for (let x = 0; x < width; ++x) {
          const index = x + y * width;
          const current = grid[index];
          if (current > level && current < above) above = current;
          if (
            current !== level ||
            (index !== startIndex && zoc && stops[index])
          )
            continue;
          for (const direction of DIRECTIONS) {
            const cell = offset({ x, y }, direction);
            if (!inBounds(cell) || !inRect(cell)) continue;
            const candidate = indexOf(cell);
            const moveCost = terrainCosts[candidate];
            const total = current + moveCost;
            if (
              grid[candidate] !== UNREACHED ||
              moveCost === UNREACHED ||
              total > points
            )
              continue;
            if (restrictArea && !insideActivityArea(unit, cell)) continue;
            const occupant = occupancy[candidate];
            if (
              occupant !== EMPTY_MAP_CELL &&
              zones !== 2 &&
              !passing &&
              this.#hostile(unit, this.game.unit(occupant), false) &&
              (zoc || !scripted)
            )
              continue;
            grid[candidate] = total;
            memory.w8(costGrid + candidate, total);
            if (onReach?.(cell) || (target && sameCell(cell, target)))
              break flood;
            changed = true;
            if (total < next && (!zoc || scripted || !stops[candidate]))
              next = zoc && !scripted ? Math.min(total, above) : total;
          }
        }
        // The original uses previously seen higher levels at each row boundary.
        if (changed || above !== UNREACHED) {
          next = Math.min(next, above);
          changed = true;
        }
      }
    }
    for (let i = 0; i < size; ++i) {
      if (grid[i] === UNREACHED) continue;
      const occupant = occupancy[i];
      cells.push({
        cell: cellAt(i),
        cost: grid[i],
        legal:
          terrainCosts[i] !== UNREACHED &&
          (occupant === EMPTY_MAP_CELL || this.game.unit(occupant).state === 1),
      });
    }
    const pathStops =
      this.game.variables.ev(4019) === 0
        ? stops
        : this.#stopCells(unit, occupancy, cellAt, indexOf, true, passing);
    const descend = (
      current: UnitPosition,
      remaining: number,
      area: boolean,
      firstDirection = 0,
      goalIndex = startIndex,
    ) => {
      let best = grid[indexOf(current)];
      let previous: UnitPosition | undefined;
      for (let i = firstDirection; i < DIRECTIONS.length; ++i) {
        const direction = DIRECTIONS[i];
        const candidate = offset(current, direction);
        if (
          !inBounds(candidate) ||
          (area && !insideActivityArea(unit, candidate))
        )
          continue;
        const index = indexOf(candidate);
        if (pathStops[index] && !scripted && index !== goalIndex) continue;
        if (grid[index] < best && terrainCosts[index] <= remaining) {
          best = grid[index];
          previous = candidate;
        }
      }
      return previous;
    };
    return {
      cells,
      approach: (from, points, goal = start) => {
        const blocked = new Map<number, number>();
        const goalIndex = indexOf(goal);
        try {
          for (let retry = 4; retry >= 0; --retry) {
            let current = from;
            let remaining = points;
            const steps: BattleMoveStep[] = [];
            while (!sameCell(current, goal)) {
              const next = descend(
                current,
                remaining,
                points !== 0xff,
                retry === 4 ? 0 : retry,
                goalIndex,
              );
              if (!next) break;
              steps.push({
                cell: current,
                facing: facingToward(next, current),
              });
              remaining -= terrainCosts[indexOf(next)];
              current = next;
            }
            recordPath(steps.reverse());
            if (sameCell(current, goal)) return { cell: current, bonus: 0 };
            const index = indexOf(current);
            const canDescend =
              remaining !== 0 &&
              DIRECTIONS.some((step) => {
                const neighbor = offset(current, step);
                if (!inBounds(neighbor)) return false;
                const next = indexOf(neighbor);
                return (
                  grid[next] < grid[index] && terrainCosts[next] <= remaining
                );
              });
            if (occupancy[index] === EMPTY_MAP_CELL && !canDescend)
              return { cell: current, bonus: 10 };
            if ((unit.ai !== 0 && unit.ai !== 4) || retry === 0)
              return { cell: current, bonus: 20 };
            if (!blocked.has(index)) blocked.set(index, grid[index]);
            grid[index] = UNREACHED;
            memory.w8(costGrid + index, UNREACHED);
          }
        } finally {
          for (const [index, value] of blocked) grid[index] = value;
        }
        return { cell: from, bonus: 0 };
      },
      pathTo: (destination, record = true) => {
        if (
          !inBounds(destination) ||
          (grid[indexOf(destination)] === UNREACHED && !(scripted && target))
        )
          return [];
        const steps: BattleMoveStep[] = [];
        let remaining = 0xff;
        let current = destination;
        while (!sameCell(current, start)) {
          const previous = descend(current, remaining, false);
          if (!previous) {
            if (record && !sameCell(destination, start))
              recordPath(steps.reverse());
            return [];
          }
          steps.push({
            cell: current,
            facing: facingToward(previous, current),
          });
          remaining -= terrainCosts[indexOf(previous)];
          current = previous;
        }
        steps.reverse();
        if (record && steps.length) recordPath(steps);
        return steps;
      },
    };
  }

  #family(unit: UnitView): number {
    return unit.personId < 0
      ? 40
      : battleFamily(this.game.person(unit.personId).classId);
  }

  #unitAt(cell: UnitPosition): UnitView | undefined {
    const slot = this.map.slotAt(cell);
    return slot === EMPTY_MAP_CELL ? undefined : this.game.unit(slot);
  }

  #passes(unit: UnitView): boolean {
    return (
      this.game.memory.r8(FORCED_MOVE) === 1 ||
      this.effects.query(unit, 0x36, 0x5d, 1, 1) !== 0
    );
  }

  #hostile(unit: UnitView, other: UnitView, currentSide: boolean): boolean {
    if (currentSide || this.game.variables.ev(4019) === 0)
      return unit.side !== other.side;
    return battleHomeSide(this.game, unit) !== battleHomeSide(this.game, other);
  }

  #adjacentPin(unit: UnitView, cell: UnitPosition): boolean {
    return DIRECTIONS.some((direction) => {
      const other = this.#unitAt(offset(cell, direction));
      return (
        other &&
        other.side !== unit.side &&
        this.effects.query(other, 0x60, 0x7a, 1, 1) !== 0
      );
    });
  }

  #stopCells(
    unit: UnitView,
    occupancy: Uint8Array,
    cellAt: (index: number) => UnitPosition,
    indexOf: (cell: UnitPosition) => number,
    currentSide: boolean,
    passing: boolean,
  ): Uint8Array {
    const stops = new Uint8Array(occupancy.length);
    for (const enemy of this.#interceptionUnits(unit)) {
      for (const cell of this.attackRange(enemy)) {
        const index = indexOf(cell);
        if (occupancy[index] === EMPTY_MAP_CELL) stops[index] = 1;
      }
    }
    const vulnerableToMines = unit.kind === 0 && this.#family(unit) !== 0x19;
    const ignoreZones =
      passing || this.effects.query(unit, 0x37, 0x29, 1, 1) !== 0;
    for (let i = 0; i < occupancy.length; ++i) {
      const cell = cellAt(i);
      const slot = occupancy[i];
      if (
        vulnerableToMines &&
        (slot === EMPTY_MAP_CELL || slot === unit.slot)
      ) {
        const record = this.map.mineAddress(cell);
        const item = this.game.memory.r8(record);
        if (
          item !== 0 &&
          (this.rules.items.get(item)?.unk_13 ?? 0) === 0 &&
          this.game.memory.r8(record + 1) !== 2
        )
          stops[i] = 1;
      }
      if (
        ignoreZones ||
        slot === EMPTY_MAP_CELL ||
        !this.#hostile(unit, this.game.unit(slot), currentSide)
      )
        continue;
      for (const direction of DIRECTIONS) {
        const neighbor = offset(cell, direction);
        if (this.map.inBounds(neighbor)) stops[indexOf(neighbor)] = 1;
      }
    }
    return stops;
  }
}
export function battleHomeSide(game: CampaignState, unit: UnitView): number {
  let kind = unit.kind;
  if (unit.slot < 20) kind = 0;
  else if (unit.slot < 60) kind = 1;
  else {
    const controlled = game.memory.r8(0x501ad8 + unit.slot) !== 0;
    if (kind === 5 && !controlled) kind = 2;
    if (kind === 3 || (kind === 6 && !controlled))
      kind = (game.variables.ev(4053) & 0xff) !== 0 ? 4 : 3;
  }
  return game.memory.r8(0x40672d + kind);
}
