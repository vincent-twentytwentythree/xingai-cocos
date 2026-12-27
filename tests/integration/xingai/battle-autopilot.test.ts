import { readFile, writeFile } from 'node:fs/promises';
import { it, vi } from 'vitest';
import type { BattleBoardSnapshot } from '../../../assets/scripts/application/xingai/session/battle-board';
import { createCampaignSession } from '../../../assets/scripts/application/xingai/session/campaign';
import type { SessionUpdate } from '../../../assets/scripts/application/xingai/session/session';
import { PhysicalBattleAi } from '../../../assets/scripts/core/xingai/battle/ai/physical';
import { BATTLE_STATE } from '../../../assets/scripts/core/xingai/battle/map/deployment';
import { BattleMap } from '../../../assets/scripts/core/xingai/battle/map/map';
import {
  BattleMovement,
  type BattleMoveRange,
} from '../../../assets/scripts/core/xingai/battle/map/movement';
import { BattleActions } from '../../../assets/scripts/core/xingai/battle/rules/actions';
import { BattleStrategies } from '../../../assets/scripts/core/xingai/battle/rules/strategies';
import { BattleTurnPhases } from '../../../assets/scripts/core/xingai/battle/turns/phases';
import type {
  BattleTurnCommand,
  BattleTurnOptions,
} from '../../../assets/scripts/core/xingai/battle/turns/player';
import type { CommonEexProtocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import { EexMachine } from '../../../assets/scripts/core/xingai/eex/machine/machine';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  UnitView,
  type UnitPosition,
} from '../../../assets/scripts/core/xingai/state/records/unit';
import {
  openBattleReplayPackage,
  type BattleTapeCommand,
} from './support/battle-tape';

type Cell = readonly [number, number];
type NativeCommand =
  | { kind: 'select' | 'target'; slot: number }
  | { kind: 'move'; cell: Cell }
  | { kind: 'strategy' | 'item' | 'skill'; id: number; cell: Cell }
  | { kind: 'attack' | 'wait' | 'end-phase' };
type NativeStep = { round: number; command: NativeCommand };
type Destination = { file: string; index: number };
type Unit = BattleBoardSnapshot['units'][number];
type StrategyPreview = Pick<BattleStrategies, 'hitRate' | 'targetsFor'>;

interface Predecessor {
  destination: Destination;
  destinationState: { party: number[]; gold: number; scenarioIndex: number };
}
interface RecordedBattle {
  entry: Destination;
  options: { seed: number; choiceRows: Record<string, number> };
  commands: NativeStep[];
}
interface Plan {
  seed?: number;
  fastYield?: boolean;
  choiceRows?: Record<string, number>;
  holdUntil?: number;
  heroUntil?: number;
  caution?: number;
  healItems?: Record<number, number>;
  healPriority?: number[];
  skipHeal?: Record<number, number[]>;
  healReserve?: Record<number, number>;
  healStrategies?: Record<number, number>;
  restoreMp?: { allies: number[]; minimumMissing: number };
  throwItems?: Record<number, number>;
  throwFocus?: { slots: number[]; fromRound?: number; maxPerSlot?: number };
  useStrategies?: boolean;
  control?: { slots: number[]; fromRound?: number; minimumHit?: number };
  strategyHitWeight?: number;
  strategyAreaWeight?: number;
  useSkills?: boolean;
  buffItem?: { id: number; allies: number[]; rounds: number };
  roundLimit?: number;
  follow?: number;
  preferTarget?: number;
  targetFrom?: number;
  duelRoute?: readonly [person: number, target: number];
  duelTargets?: { person: number; target: number; afterFlag?: number }[];
  firstSlot?: Record<number, number>;
  recruit?: {
    actor: number;
    fromRound: number;
    targets: { slot: number; flag: number }[];
  };
  openingOrder?: Record<number, number[]>;
  openingMoves?: Record<number, Record<number, Cell>>;
  actionMoves?: Record<number, Record<number, Cell>>;
  supportOrders?: {
    round: number;
    caster: number;
    target: number;
    id: number;
  }[];
  attackSpells?: {
    round: number;
    caster: number;
    target: number;
    ids: number[];
  }[];
  navigate?: boolean;
  groups?: {
    allies: number[];
    enemies: number[];
    via?: Cell[];
    startRound?: number;
    position?: { cell: Cell; untilFlag?: number; untilRound?: number };
  }[];
  avoidWhile?: {
    bounds: [number, number, number, number];
    enemies: number[];
    limit: number;
  }[];
  avoidAllyCrossings?: boolean;
  watchOccupancy?: number[];
  watchFlags?: number[];
  watchSections?: string[];
  inspectSelections?: { slots: number[]; throughRound: number };
  protect?: {
    slot: number;
    fromRound: number;
    throughRound: number;
    bounds?: [left: number, top: number, right: number, bottom: number];
  };
  stopOnDisplaced?: number[];
  preserveEnemies?: {
    slots: number[];
    minimum: number;
    untilCleared: number[];
  };
  focus?: { slots: number[]; allies: number[]; throughRound?: number };
  lateFocus?: { slots: number[]; allies: number[]; fromRound: number };
  exit?: {
    slot: number;
    fromRound?: number;
    cells: Cell[];
    via?: Cell[];
    corridor?: [number, number, number, number];
    crossAllies?: boolean;
    fight?: boolean;
  };
}

const entry = process.env.XINGAI_AUTOPILOT_ENTRY;
const predecessor = process.env.XINGAI_AUTOPILOT_PREDECESSOR;
const output = process.env.XINGAI_AUTOPILOT_OUTPUT;
const options = process.env.XINGAI_AUTOPILOT_OPTIONS;
const followTape = process.env.XINGAI_AUTOPILOT_FOLLOW;
const search = process.env.XINGAI_AUTOPILOT_SEARCH;
const pilotTimeout = 360_000;
const plans = search
  ? (JSON.parse(search) as { name: string; plan: Plan }[])
  : [{ name: 'entry', plan: options ? (JSON.parse(options) as Plan) : {} }];
if (
  search &&
  (plans.length < 1 ||
    plans.length > 8 ||
    new Set(plans.map(({ name }) => name)).size !== plans.length ||
    plans.some(({ name }) => !/^[a-z0-9-]+$/.test(name)))
) {
  throw new Error('Use up to eight uniquely named search plans');
}

let replayInputs: ReturnType<typeof loadReplayInputs> | undefined;
function loadReplayInputs() {
  return Promise.all([
    readFile(entry!, 'utf8'),
    readFile(predecessor!, 'utf8'),
    followTape ? readFile(followTape, 'utf8') : undefined,
    openBattleReplayPackage(),
  ]);
}

const distance = (a: UnitPosition, b: UnitPosition) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const toCell = ({ x, y }: UnitPosition): Cell => [x, y];

function best<T>(values: readonly T[], score: (value: T) => number) {
  let selected: T | undefined;
  let highScore = -Infinity;
  for (const value of values) {
    const result = score(value);
    if (result > highScore) {
      selected = value;
      highScore = result;
    }
  }
  return selected;
}

const cardinals = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

function attackLanes(
  board: BattleBoardSnapshot,
  movement: BattleMovement,
  unit: ReturnType<CampaignState['unit']>,
  targets: readonly Unit[],
  foes: readonly Unit[],
  reach: number,
  waypoint?: UnitPosition,
  exit?: readonly UnitPosition[],
): {
  distance: (cell: UnitPosition) => number;
  terrain: (cell: UnitPosition) => number;
} {
  const { width, height } = board.map;
  const index = ({ x, y }: UnitPosition) => y * width + x;
  const profiles = new Map<
    number,
    ReturnType<BattleMovement['terrainProfile']>
  >();
  const terrain = board.terrain.map((terrain) => {
    if (!profiles.get(terrain)) {
      profiles.set(terrain, movement.terrainProfile(unit, terrain));
    }
    return profiles.get(terrain)!;
  });
  const blocked = new Set(foes.map(({ cell }) => index(cell)));
  const occupied = new Set(
    board.units
      .filter(
        ({ friendly, hp, slot }) => friendly && hp > 0 && slot !== unit.slot,
      )
      .map(({ cell }) => index(cell)),
  );
  const costs = terrain.map(({ cost }, cell) =>
    cost === 255 || blocked.has(cell)
      ? Infinity
      : Math.max(1, Math.min(cost, 8)) + (occupied.has(cell) ? 1 : 0),
  );
  const remaining = new Float64Array(width * height).fill(Infinity);
  const queue: number[][] = [];
  function visit(cell: number, score: number) {
    if (score >= remaining[cell] || !Number.isFinite(costs[cell])) return;
    remaining[cell] = score;
    (queue[score] ??= []).push(cell);
  }
  if (waypoint) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const cell = { x: waypoint.x + dx, y: waypoint.y + dy };
        const offset = Math.abs(dx) + Math.abs(dy);
        if (offset <= 2 && movement.map.inBounds(cell))
          visit(index(cell), offset);
      }
    }
  }
  for (const cell of exit ?? []) {
    if (movement.map.inBounds(cell)) visit(index(cell), 0);
  }
  for (const target of waypoint || exit ? [] : targets) {
    const origins = movement.attackRange(unit, target.cell);
    if (origins.some((cell) => Number.isFinite(costs[index(cell)]))) {
      for (const cell of origins)
        visit(index(cell), occupied.has(index(cell)) ? 3 : 0);
      continue;
    }
    const { x, y } = target.cell;
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dy = -reach; dy <= reach; dy++) {
        const cell = { x: x + dx, y: y + dy };
        if (
          Math.abs(dx) + Math.abs(dy) === reach &&
          movement.map.inBounds(cell)
        )
          visit(index(cell), occupied.has(index(cell)) ? 3 : 0);
      }
    }
  }
  for (let score = 0; score < queue.length; score++) {
    for (const current of queue[score] ?? []) {
      if (remaining[current] !== score) continue;
      const x = current % width;
      const y = Math.floor(current / width);
      for (const [dx, dy] of cardinals) {
        const neighbour = { x: x + dx, y: y + dy };
        if (movement.map.inBounds(neighbour))
          visit(index(neighbour), score + costs[current]);
      }
    }
  }
  return {
    distance: (cell) => remaining[index(cell)],
    terrain: (cell) => terrain[index(cell)].effect,
  };
}

function choose(
  board: BattleBoardSnapshot,
  turn: BattleTurnOptions,
  state: CampaignState,
  actions: BattleActions | undefined,
  strategies: StrategyPreview | undefined,
  movement: BattleMovement | undefined,
  map: BattleMap,
  range: BattleMoveRange | undefined,
  plan: Plan,
  moved: boolean,
  routes: Map<number, number>,
  throwCounts: ReadonlyMap<number, number>,
  lastBuffRound: ReadonlyMap<number, number>,
): BattleTurnCommand {
  const { selection, selectable } = turn;
  const exitPlan =
    plan.exit && board.round >= (plan.exit.fromRound ?? 1)
      ? plan.exit
      : undefined;
  const { units, round } = board;
  const active = units.filter(({ hp }) => hp > 0);
  const friends = active.filter(({ friendly }) => friendly);
  const foes = active.filter(
    ({ overviewVisible, slot }) =>
      overviewVisible && state.unit(slot).side === 0,
  );
  const focusPlan =
    plan.lateFocus && round >= plan.lateFocus.fromRound
      ? plan.lateFocus
      : plan.focus && round <= (plan.focus.throughRound ?? Infinity)
        ? plan.focus
        : undefined;
  const focusTargets = (focusPlan?.slots ?? []).flatMap((slot) => {
    const candidate = foes.find((foe) => foe.slot === slot && foe.occupiesCell);
    return candidate ? [candidate] : [];
  });
  const wantsFocus = (slot: number) =>
    focusPlan?.allies.includes(slot) ?? false;
  const allyAt = (cell: UnitPosition) =>
    friends.find((ally) => distance(ally.cell, cell) === 0);
  if (!selection) {
    const order = plan.openingOrder?.[round] ?? [];
    const actor = best(
      friends.filter(
        ({ slot, cell }) =>
          selectable.includes(slot) && map.slotAt(cell) === slot,
      ),
      (unit) =>
        (unit.slot === plan.firstSlot?.[round] ? 100 : 0) +
        (order.includes(unit.slot)
          ? (order.length - order.indexOf(unit.slot)) * 100
          : 0) +
        (exitPlan ? (unit.slot === exitPlan.slot ? -40 : unit.cell.x) : 0) +
        (wantsFocus(unit.slot) && focusTargets.length
          ? 20 -
            Math.min(
              20,
              ...focusTargets.map(({ cell }) => distance(cell, unit.cell) * 3),
            )
          : 0) +
        (unit.slot === 0 ? -6 : 0) +
        (unit.hp / unit.maxHp < 0.55 ? -4 : 0) -
        Math.min(8, ...foes.map((foe) => distance(unit.cell, foe.cell))),
    );
    return actor ? { kind: 'select', slot: actor.slot } : { kind: 'end-phase' };
  }

  const unit = friends.find(({ slot }) => slot === selection.slot);
  if (!unit)
    throw new Error(`Selected slot ${selection.slot} absent from board`);
  const exit = exitPlan?.slot === unit.slot ? exitPlan : undefined;
  const focus = wantsFocus(unit.slot) ? focusTargets : [];
  const corridor = exitPlan?.corridor;
  const restrictedAreas =
    plan.avoidWhile?.filter(
      ({ enemies, limit }) =>
        foes.filter(({ slot }) => enemies.includes(slot)).length >= limit,
    ) ?? [];
  const moveCells = selection.moveCells.filter(
    ({ legal, cell }) =>
      legal &&
      (exit ||
        !corridor ||
        distance(unit.cell, cell) === 0 ||
        cell.x < corridor[0] ||
        cell.y < corridor[1] ||
        cell.x > corridor[2] ||
        cell.y > corridor[3]) &&
      (distance(unit.cell, cell) === 0 ||
        !restrictedAreas.some(
          ({ bounds: [left, top, right, bottom] }) =>
            cell.x >= left &&
            cell.x <= right &&
            cell.y >= top &&
            cell.y <= bottom,
        )) &&
      (!plan.avoidAllyCrossings ||
        exit?.crossAllies ||
        !range?.pathTo(cell, false).some(({ cell }) => allyAt(cell))) &&
      !active.some(
        (other) => other.slot !== unit.slot && distance(other.cell, cell) === 0,
      ),
  );
  if (moveCells.length && !moved) {
    const recruitment = plan.recruit;
    if (unit.slot === recruitment?.actor && round >= recruitment.fromRound) {
      const targets = recruitment.targets.flatMap(({ slot, flag }) => {
        const ally = friends.find((candidate) => candidate.slot === slot);
        return ally && !state.variables.flag(flag) ? [ally] : [];
      });
      if (targets.length) {
        const recruit = best(moveCells, ({ cell, cost }) => {
          const adjacent = targets.filter(
            (ally) => distance(cell, ally.cell) === 1,
          ).length;
          const approach = Math.min(
            ...targets.map((ally) => distance(cell, ally.cell)),
          );
          const threatened = foes.filter(
            (foe) => distance(foe.cell, cell) <= 2,
          );
          return (
            adjacent * 50 - approach * 5 - threatened.length * 3 - cost / 5
          );
        });
        if (recruit) return { kind: 'move', cell: recruit.cell };
      }
    }
    const opening =
      (selection.mode === 'action'
        ? plan.actionMoves?.[round]?.[unit.slot]
        : undefined) ?? plan.openingMoves?.[round]?.[unit.slot];
    const planned =
      opening &&
      moveCells.find(
        ({ cell }) => cell.x === opening[0] && cell.y === opening[1],
      );
    if (planned) return { kind: 'move', cell: planned.cell };
    const protection = plan.protect;
    if (
      movement &&
      protection?.slot === unit.slot &&
      round >= protection.fromRound &&
      round <= protection.throughRound
    ) {
      const threats = foes
        .filter(({ occupiesCell }) => occupiesCell)
        .map((foe) => {
          const enemy = state.unit(foe.slot);
          const attackRadius = Math.max(
            1,
            ...movement
              .attackRange(enemy)
              .map((cell) => distance(cell, foe.cell)),
          );
          return {
            cell: foe.cell,
            reach: movement.movePoints(enemy) + attackRadius,
          };
        });
      const safe = best(moveCells, ({ cell, cost }) => {
        const [left, top, right, bottom] = protection.bounds ?? [
          0,
          0,
          board.map.width - 1,
          board.map.height - 1,
        ];
        const outside = Math.max(
          left - cell.x,
          cell.x - right,
          top - cell.y,
          cell.y - bottom,
          0,
        );
        const margins = threats.map(
          (enemy) => distance(cell, enemy.cell) - enemy.reach,
        );
        return (
          -outside * 18 +
          Math.min(12, ...margins) * 4 +
          margins.reduce(
            (score, margin) => score + Math.min(0, margin - 2),
            0,
          ) -
          cost / 10
        );
      });
      if (safe) return { kind: 'move', cell: safe.cell };
    }
    const group = plan.groups?.find(({ allies }) => allies.includes(unit.slot));
    const hold =
      round <= (plan.holdUntil ?? 0) ||
      round < (group?.startRound ?? 1) ||
      (unit.slot === 0 && round <= (plan.heroUntil ?? 0));
    if (hold && moveCells.some(({ cell }) => distance(cell, unit.cell) === 0))
      return { kind: 'move', cell: unit.cell };
    const caution =
      (plan.caution ?? 1) *
      (unit.slot === 0 ? 1.4 : 1) *
      (unit.hp / unit.maxHp < 0.55 ? 2 : 1);
    const priority =
      round >= (plan.targetFrom ?? 1) ? plan.preferTarget : undefined;
    const duelTarget = plan.duelTargets?.find(
      ({ person, afterFlag }) =>
        person === unit.person &&
        (afterFlag === undefined || state.variables.flag(afterFlag)),
    )?.target;
    const duel = foes.find(
      ({ person }) =>
        person ===
        (duelTarget ??
          (plan.duelRoute?.[0] === unit.person
            ? plan.duelRoute[1]
            : undefined)),
    );
    const target =
      duel ??
      best(
        foes,
        (foe) =>
          (foe.slot === priority ? 20 : 0) -
          distance(unit.cell, foe.cell) -
          foe.hp / foe.maxHp,
      );
    const ranged = [6, 7, 8, 12, 13, 14, 42, 43, 44, 45, 46, 47].includes(
      state.person(unit.person).classId,
    );
    const attackDistance = ranged && !duel ? 2 : 1;
    const unitView = state.unit(unit.slot);
    const via = exit?.via ?? group?.via;
    let waypointIndex = routes.get(unit.slot) ?? 0;
    while (via?.[waypointIndex]) {
      const [x, y] = via[waypointIndex];
      if (distance(unit.cell, { x, y }) > 2) break;
      routes.set(unit.slot, ++waypointIndex);
    }
    const waypoint = via?.[waypointIndex];
    const exitCells = waypoint ? undefined : exit?.cells;
    const anchor = group?.position;
    const staging =
      anchor &&
      (anchor.untilFlag === undefined ||
        !state.variables.flag(anchor.untilFlag)) &&
      round <= (anchor.untilRound ?? Infinity)
        ? [anchor.cell]
        : undefined;
    const targetable = plan.navigate
      ? foes.filter(({ occupiesCell }) => occupiesCell)
      : foes;
    const assigned = group
      ? targetable.filter(({ slot }) => group.enemies.includes(slot))
      : [];
    const engagement = focus.length ? focus.slice(0, 3) : assigned;
    const lanes =
      (plan.navigate || exit) && movement
        ? attackLanes(
            board,
            movement,
            unitView,
            duel ? [duel] : engagement.length ? engagement : targetable,
            targetable,
            attackDistance,
            !staging && waypoint && !focus.length
              ? { x: waypoint[0], y: waypoint[1] }
              : undefined,
            (exitCells ?? staging)?.map(([x, y]) => ({ x, y })),
          )
        : undefined;
    const canAttack = (cell: UnitPosition) => {
      const reach = movement?.attackRange(unitView, cell);
      return targetable.filter((foe) =>
        reach
          ? reach.some((point) => distance(foe.cell, point) === 0)
          : distance(foe.cell, cell) === attackDistance,
      );
    };
    const move = best(moveCells, ({ cell, cost }) => {
      const adjacent = foes.filter(
        (foe) => distance(foe.cell, cell) <= 2,
      ).length;
      const near = foes.filter((foe) => distance(foe.cell, cell) <= 5).length;
      const support = friends.filter(
        (friend) =>
          friend.slot !== unit.slot && distance(friend.cell, cell) <= 3,
      ).length;
      const terrain = board.terrain[cell.x + cell.y * board.map.width];
      const shelter = [18, 19, 20, 21, 22].includes(terrain) ? 3 : 0;
      const pursuit = target
        ? Math.abs(distance(cell, target.cell) - attackDistance)
        : 0;
      const attackable = canAttack(cell);
      const reachableAttack = attackable.length > 0;
      const duelTrigger = duel && distance(cell, duel.cell) === 1 ? 30 : 0;
      const crossingCost = (range?.pathTo(cell, false) ?? []).reduce(
        (cost, step) => {
          const ally = allyAt(step.cell);
          return !ally ? cost : cost + (state.unit(ally.slot).acted ? 4 : 15);
        },
        0,
      );
      if (lanes) {
        const routeDistance = lanes.distance(cell);
        const aimedAttack = attackable.some(
          (foe) => assigned.length === 0 || assigned.includes(foe),
        );
        const focusBonus = focus.reduce((bonus, foe, index) => {
          if (!attackable.includes(foe)) return bonus;
          return Math.max(
            bonus,
            Math.max(9, 48 - index * 7) + (foe.hp < foe.maxHp ? 12 : 0),
          );
        }, 0);
        const threat = adjacent * 2.5 + near * 0.45;
        if (exit) {
          const estimate = Math.min(
            ...(waypoint ? [waypoint] : exit.cells).map(([x, y]) =>
              distance(cell, { x, y }),
            ),
          );
          return (
            -(Number.isFinite(routeDistance) ? routeDistance : 150 + estimate) *
              5 -
            caution * threat +
            Math.min(4, support) * 0.5 -
            cost * 0.02 -
            (exit.crossAllies ? 0 : crossingCost)
          );
        }
        if (staging && Number.isFinite(routeDistance)) {
          return -routeDistance * 5 - caution * threat - crossingCost;
        }
        return (
          duelTrigger -
          (Number.isFinite(routeDistance) ? routeDistance : 150 + pursuit) *
            2.4 +
          (aimedAttack ? 13 : reachableAttack ? 5 : 0) +
          focusBonus +
          Math.min(4, support) * 0.85 +
          (lanes.terrain(cell) - 100) * 0.07 -
          caution * threat -
          cost * 0.02 -
          crossingCost
        );
      }
      return (
        duelTrigger -
        pursuit * 2 +
        Number(reachableAttack) * 5 +
        Math.min(4, support) * 0.8 +
        shelter -
        caution * (adjacent * 2.1 + near * 0.6) -
        cost * 0.02 -
        crossingCost
      );
    });
    if (move) return { kind: 'move', cell: move.cell };
  }

  for (const order of plan.supportOrders ?? []) {
    if (order.round !== round || order.caster !== unit.slot) continue;
    const target = friends.find(({ slot }) => slot === order.target);
    const cells = selection.strategies?.find(
      ({ strategy, pick }) => strategy.id === order.id && pick === 'ally',
    )?.cells;
    const cell =
      target && cells?.find((cell) => distance(target.cell, cell) === 0);
    if (cell) return { kind: 'strategy', id: order.id, cell };
  }

  for (const order of plan.attackSpells ?? []) {
    if (order.round !== round || order.caster !== unit.slot) continue;
    const target = foes.find(
      ({ slot, occupiesCell }) => slot === order.target && occupiesCell,
    );
    if (!target) continue;
    for (const id of order.ids) {
      const cells = selection.strategies?.find(
        ({ strategy, pick }) => strategy.id === id && pick === 'enemy',
      )?.cells;
      const cell = cells?.find((cell) => distance(target.cell, cell) === 0);
      if (cell) return { kind: 'strategy', id, cell };
    }
  }

  if (plan.control && round >= (plan.control.fromRound ?? 1)) {
    const { slots, minimumHit = 0 } = plan.control;
    const cells = selection.strategies?.find(
      ({ strategy }) => strategy.id === 53,
    )?.cells;
    for (const slot of slots) {
      const foe = foes.find(
        (enemy) => enemy.slot === slot && enemy.occupiesCell,
      );
      const cell = foe && cells?.find((cell) => distance(foe.cell, cell) === 0);
      if (
        foe &&
        cell &&
        (minimumHit === 0 ||
          (strategies?.hitRate(
            state.unit(unit.slot),
            state.unit(foe.slot),
            53,
          ) ?? 0) >= minimumHit)
      )
        return { kind: 'strategy', id: 53, cell };
    }
  }

  const heals = (selection.items ?? []).flatMap(({ id, cells }) =>
    plan.healItems?.[id] === undefined
      ? []
      : cells.flatMap((cell) => {
          const ally = allyAt(cell);
          if (!ally) return [];
          if (ally.hp / ally.maxHp > (plan.healReserve?.[id] ?? 1)) return [];
          const missing = ally.maxHp - ally.hp;
          const value = Math.min(missing, plan.healItems![id]);
          return value < 35 ? [] : [{ id, cell, value, ally }];
        }),
  );
  const remedies = (selection.strategies ?? []).flatMap(
    ({ strategy: { id }, pick, cells }) => {
      const power = plan.healStrategies?.[id];
      if (pick !== 'ally' || !power) return [];
      return cells.flatMap((cell) => {
        const ally = allyAt(cell);
        if (!ally || ally.hp / ally.maxHp > 0.65) return [];
        const value = Math.min(ally.maxHp - ally.hp, power);
        const targets = plan.strategyAreaWeight
          ? (strategies?.targetsFor(state.unit(unit.slot), id, cell) ?? [])
          : [];
        const areaHealing = targets.reduce((sum, target) => {
          const nearby = friends.find(({ slot }) => slot === target.slot);
          return nearby && nearby.slot !== ally.slot
            ? sum + Math.min(nearby.maxHp - nearby.hp, power)
            : sum;
        }, 0);
        return [
          {
            id,
            cell,
            value: value + areaHealing * 0.6,
            ally,
            strategy: true as const,
          },
        ];
      });
    },
  );
  const heal = best(
    [...heals, ...remedies],
    ({ value, ally }) =>
      value *
      (plan.healPriority?.includes(ally.slot) ? 3 : ally.slot === 0 ? 1.4 : 1) *
      (1 - ally.hp / ally.maxHp),
  );
  if (
    heal &&
    !plan.skipHeal?.[round]?.includes(unit.slot) &&
    heal.ally.hp / heal.ally.maxHp <
      (plan.healPriority?.includes(heal.ally.slot)
        ? 0.86
        : heal.ally.slot === 0
          ? 0.72
          : 0.52)
  )
    return {
      kind: 'strategy' in heal ? 'strategy' : 'item',
      id: heal.id,
      cell: heal.cell,
    };

  if (plan.restoreMp) {
    const { allies, minimumMissing } = plan.restoreMp;
    const recovery = (selection.strategies ?? []).flatMap(
      ({ strategy: { id }, pick, cells }) =>
        pick === 'ally' && (id === 60 || id === 61)
          ? cells.flatMap((cell) => {
              const ally = allyAt(cell);
              return ally &&
                ally.slot !== unit.slot &&
                allies.includes(ally.slot) &&
                ally.maxMp - ally.mp >= minimumMissing
                ? [{ id, cell, ally }]
                : [];
            })
          : [],
    );
    const restore = best(recovery, ({ ally }) => ally.maxMp - ally.mp);
    if (restore)
      return { kind: 'strategy', id: restore.id, cell: restore.cell };
  }

  const targetScore = (foe: Unit) => {
    const source = state.unit(unit.slot);
    const target = state.unit(foe.slot);
    const damage = actions?.previewPhysical(source, target).damage ?? 35;
    const hit = actions?.physicalHitRate(source, target) ?? 80;
    const rank = focus.indexOf(foe);
    return (
      (rank >= 0
        ? Math.max(10, 42 - rank * 6) + (foe.hp < foe.maxHp ? 16 : 0)
        : 0) +
      (foe.slot === plan.preferTarget && round >= (plan.targetFrom ?? 1)
        ? 35
        : 0) +
      (damage >= foe.hp ? 95 : 0) +
      (Math.min(foe.hp, damage) * hit) / 100 -
      foe.hp * 0.25
    );
  };
  const targets = (selection.attackOccupants ?? []).flatMap(
    ({ slot, cell }) => {
      const foe = foes.find((enemy) => enemy.slot === slot);
      return foe ? [{ foe, cell }] : [];
    },
  );
  const preserve = plan.preserveEnemies;
  const living = (slot: number) => state.unit(slot).active;
  const preserveActive =
    preserve &&
    preserve.untilCleared.some(living) &&
    preserve.slots.filter(living).length <= preserve.minimum;
  const attackableTargets = preserveActive
    ? targets.filter(({ foe }) => !preserve.slots.includes(foe.slot))
    : targets;
  const hit = best(attackableTargets, ({ foe }) => targetScore(foe));
  const throwFocus = plan.throwFocus;
  if (
    plan.throwItems &&
    focus.length &&
    round >= (throwFocus?.fromRound ?? 1)
  ) {
    const throws = (selection.items ?? []).flatMap(({ id, cells }) => {
      const power = plan.throwItems?.[id];
      return power
        ? cells.flatMap((cell) => {
            const foe = focus.find((enemy) => distance(enemy.cell, cell) === 0);
            return foe &&
              foe.hp >= 35 &&
              (!throwFocus || throwFocus.slots.includes(foe.slot)) &&
              (throwCounts.get(foe.slot) ?? 0) <
                (throwFocus?.maxPerSlot ?? Infinity)
              ? [{ id, cell, foe, power }]
              : [];
          })
        : [];
    });
    const thrown = best(
      throws,
      ({ foe, power }) =>
        (foe.hp <= power ? 90 : 0) + power - focus.indexOf(foe) * 12,
    );
    if (
      thrown &&
      (!hit ||
        !actions ||
        actions.previewPhysical(state.unit(unit.slot), state.unit(hit.foe.slot))
          .damage < hit.foe.hp)
    ) {
      return { kind: 'item', id: thrown.id, cell: thrown.cell };
    }
  }
  const source = state.unit(unit.slot);
  const defender = hit && state.unit(hit.foe.slot);
  const effectiveHit =
    defender && actions
      ? (actions.previewPhysical(source, defender).damage *
          actions.physicalHitRate(source, defender)) /
        100
      : 0;
  if (plan.useSkills && selection.skills && !selection.skills.sealed) {
    const strikes = selection.skills.choices.flatMap(
      ({ id, affordable, cells }) =>
        affordable
          ? cells.flatMap((cell) => {
              const foe = focus.find(
                (candidate) => distance(cell, candidate.cell) === 0,
              );
              return foe ? [{ id, cell, foe }] : [];
            })
          : [],
    );
    const strike = best(strikes, ({ foe }) => targetScore(foe));
    if (
      strike &&
      (!defender ||
        !actions ||
        actions.previewPhysical(source, defender).damage < defender.hp)
    ) {
      return { kind: 'skill', id: strike.id, cell: strike.cell };
    }
  }
  if (plan.useStrategies && (effectiveHit < 35 || plan.strategyAreaWeight)) {
    const casts = (selection.strategies ?? []).flatMap(
      ({ strategy, pick, cells }) => {
        if (
          pick !== 'enemy' ||
          !strategy.damage_coef ||
          (plan.control && strategy.id === 53)
        )
          return [];
        return cells.flatMap((cell) => {
          const foe = foes.find((enemy) => distance(enemy.cell, cell) === 0);
          const extraTargets = plan.strategyAreaWeight
            ? Math.max(
                0,
                (strategies?.targetsFor(source, strategy.id, cell).length ??
                  1) - 1,
              )
            : 0;
          return foe &&
            (effectiveHit < 35 || extraTargets > 0) &&
            (!preserveActive || !preserve.slots.includes(foe.slot))
            ? [
                {
                  id: strategy.id,
                  cell,
                  foe,
                  coefficient: strategy.damage_coef,
                  extraTargets,
                },
              ]
            : [];
        });
      },
    );
    const cast = best(casts, ({ id, foe, coefficient, extraTargets }) => {
      const priority = focus.indexOf(foe);
      const hitRate = plan.strategyHitWeight
        ? (strategies?.hitRate(source, state.unit(foe.slot), id) ?? 0)
        : 0;
      return (
        coefficient -
        foe.hp / 3 +
        extraTargets * (plan.strategyAreaWeight ?? 0) +
        hitRate * (plan.strategyHitWeight ?? 0) +
        (priority < 0 ? 0 : Math.max(10, 50 - 6 * priority))
      );
    });
    if (cast) return { kind: 'strategy', id: cast.id, cell: cast.cell };
  }
  if (!hit && plan.buffItem) {
    const { id, allies, rounds } = plan.buffItem;
    const cells = selection.items?.find((item) => item.id === id)?.cells ?? [];
    for (const cell of cells) {
      const target = allyAt(cell);
      if (
        target &&
        allies.includes(target.slot) &&
        round - (lastBuffRound.get(target.slot) ?? -Infinity) >= rounds
      ) {
        return { kind: 'item', id, cell };
      }
    }
  }
  if (exit) {
    if (exit.fight && hit) return { kind: 'attack', cell: hit.cell };
    if (hit && defender && actions) {
      if (
        actions.previewPhysical(source, defender).damage >= defender.hp &&
        actions.physicalHitRate(source, defender) >= 75
      ) {
        return { kind: 'attack', cell: hit.cell };
      }
    }
    return { kind: 'wait' };
  }
  if (hit) return { kind: 'attack', cell: hit.cell };
  return { kind: 'wait' };
}

it.skipIf(!entry || !predecessor || !output).each(plans)(
  search
    ? 'plays the $name checkpoint plan using only campaign inputs'
    : 'plays an entry checkpoint using only campaign inputs',
  async ({ name, plan }) => {
    const [body, nativeJson, formerJson, pack] = await (replayInputs ??=
      loadReplayInputs());
    const native: Predecessor = JSON.parse(nativeJson);
    const former: RecordedBattle | undefined =
      formerJson && JSON.parse(formerJson);
    const seed = plan.seed ?? former?.options.seed ?? 2;
    const choiceRows = plan.choiceRows ?? former?.options.choiceRows ?? {};
    const commands: BattleTapeCommand[] = [];
    const nativeCommands: NativeStep[] = [];
    let nativeCompatible = true;
    const crossings: object[] = [];
    const decisions: { site: string; row: number }[] = [];
    const rounds: object[] = [];
    const exitMoves: object[] = [];
    const inspectedSelections: object[] = [];
    let exitTerrain: { width: number; costs: number[] } | undefined;
    const yields: object[] = [];
    let budgetYields = 0;
    const ai = new PhysicalBattleAi();
    let actions: BattleActions | undefined;
    let strategies: StrategyPreview | undefined;
    let movement: BattleMovement | undefined;
    let map: BattleMap | undefined;
    const occupationWrites: object[] = [];
    const watchedCells = new Map<number, UnitPosition>();
    const setPosition = Object.getOwnPropertyDescriptor(
      UnitView.prototype,
      'position',
    )!.set!;
    const observePosition = plan.watchOccupancy?.length
      ? vi
          .spyOn(UnitView.prototype, 'position', 'set')
          .mockImplementation(function (this: UnitView, next) {
            const before = this.position;
            const field = map;
            const watched = field
              ? [...watchedCells]
                  .filter(
                    ([, cell]) =>
                      distance(cell, before) === 0 ||
                      distance(cell, next) === 0,
                  )
                  .map(([slot, cell]) => ({
                    slot,
                    cell,
                    owner: field.slotAt(cell),
                  }))
              : [];
            setPosition.call(this, next);
            for (const { slot, cell, owner } of watched) {
              const after = field!.slotAt(cell);
              if (owner !== after && occupationWrites.length < 24)
                occupationWrites.push({
                  round: lastRound,
                  slot,
                  cell,
                  owner,
                  after,
                  mover: this.slot,
                  before,
                  next,
                  source: new Error().stack
                    ?.split('\n')
                    .slice(1, 10)
                    .map((line) => line.trim()),
                });
            }
          })
      : undefined;
    const ranges = new Map<number, BattleMoveRange>();
    const routes = new Map<number, number>();
    const throwCounts = new Map<number, number>();
    const lastBuffRound = new Map<number, number>();
    const setup = vi.spyOn(CampaignState.prototype, 'newGame');
    const strategySelection = BattleStrategies.prototype.selection;
    const strategyObserver =
      plan.strategyHitWeight ||
      plan.strategyAreaWeight ||
      plan.control?.minimumHit
        ? vi
            .spyOn(BattleStrategies.prototype, 'selection')
            .mockImplementation(function (this: BattleStrategies, unit, mode) {
              if (mode !== 'ai')
                strategies ??= {
                  hitRate: this.hitRate.bind(this),
                  targetsFor: this.targetsFor.bind(this),
                };
              return strategySelection.call(this, unit, mode);
            })
        : undefined;
    const observedSections: Record<string, number[]> = {};
    let activeState: CampaignState | undefined;
    let error: string | undefined;
    let successor: Destination | undefined;
    let loopOutcome: { result: number; round: number } | undefined;
    let pruned:
      { round: number; slot: number; cell: Cell; owner: number } | undefined;
    let lastRound = 0;
    let visited = 0;
    let stopped = false;
    let restoreClock: (() => void) | undefined;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    function stop(cause?: unknown) {
      if (stopped) return;
      stopped = true;
      if (cause !== undefined)
        error = cause instanceof Error ? cause.message : String(cause);
      finish();
    }
    function accept(accepted: boolean, label: string) {
      if (!accepted) throw new Error(`Rejected ${label} in round ${lastRound}`);
    }
    const advance = EexMachine.prototype.advance;
    const nextBattlePhase = BattleTurnPhases.prototype.next;
    const battleOutcomeObserver = vi
      .spyOn(BattleTurnPhases.prototype, 'next')
      .mockImplementation(function (this: BattleTurnPhases) {
        const phase = nextBattlePhase.call(this);
        const memory = activeState?.memory;
        if (phase === 'aftermath' && memory && !stopped)
          loopOutcome ??= {
            result: memory.r8(BATTLE_STATE + 1),
            round: memory.r8(BATTLE_STATE + 2) + 1,
          };
        return phase;
      });
    const moveRange = BattleMovement.prototype.moveRange;
    const rangeObserver = vi
      .spyOn(BattleMovement.prototype, 'moveRange')
      .mockImplementation(function (this: BattleMovement, unit, options) {
        const range = moveRange.call(this, unit, options);
        if (options === undefined && unit.ai === 7 && unit.side === 1)
          ranges.set(unit.slot, range);
        return range;
      });
    const observer = vi
      .spyOn(EexMachine.prototype, 'advance')
      .mockImplementation(function (this: EexMachine<unknown>, ...args) {
        const step = advance.apply(this, args);
        budgetYields =
          step.kind === 'yield' && step.reason === 'budget'
            ? budgetYields + 1
            : 0;
        if (budgetYields > 5) {
          const cursor = step.cursor;
          const phase = cursor.phase;
          if (phase.kind === 'body') {
            const variables = activeState?.variables;
            if (yields.length >= 8) yields.shift();
            yields.push({
              scene: cursor.scene,
              section: phase.section,
              instruction: phase.pc,
              mode: variables?.ev(4076),
              variables: [0, 1, 2, 3, 4].map((index) => variables?.ev(index)),
            });
          }
        }
        return step;
      });
    const session = createCampaignSession(
      pack,
      (update) => {
        if (update.entered) {
          const { file, index } = update.entered;
          if (activeState) {
            successor = { file: file.replace(/\.eex$/, ''), index };
            stop(
              loopOutcome ? undefined : new Error('Battle loop did not finish'),
            );
            return;
          }
          try {
            if (
              file !== `${native.destination.file}.eex` ||
              index !== native.destination.index
            )
              throw new Error(`Unexpected entry ${file} at index ${index}`);
            activeState = setup.mock.contexts.at(-1) as
              CampaignState | undefined;
            if (
              !activeState ||
              activeState.gold !== native.destinationState.gold ||
              JSON.stringify(activeState.party) !==
                JSON.stringify(native.destinationState.party)
            )
              throw new Error(
                `Restored party or gold differs from native entry: ${JSON.stringify({ party: activeState?.party, gold: activeState?.gold })}`,
              );
            const clock = vi.spyOn(performance, 'now').mockReturnValue(seed);
            restoreClock = () => clock.mockRestore();
          } catch (cause) {
            stop(cause);
          }
        }
        queueMicrotask(() => {
          if (stopped) return;
          try {
            handle(update);
          } catch (cause) {
            stop(cause);
          }
        });
      },
      {
        decide(turn, context) {
          movement ??= new BattleMovement(context.state, context.rules);
          actions ??= new BattleActions(context.state, context.rules, movement);
          return ai.decide(turn, context);
        },
      },
      () => Promise.resolve(),
      undefined,
      true,
    );
    const scheduler = plan.fastYield
      ? vi
          .spyOn(
            Reflect.get(session, 'ports') as { yieldControl(): Promise<void> },
            'yieldControl',
          )
          .mockImplementation(
            () => new Promise<void>((resolve) => setImmediate(resolve)),
          )
      : undefined;
    function handle({
      phase,
      board,
      generation,
    }: SessionUpdate<CommonEexProtocol>) {
      if (budgetYields > 256)
        throw new Error(
          'EEX did not finish after 256 consecutive budget yields',
        );
      if (++visited > 15_000)
        throw new Error(
          `Update limit between player inputs at ${phase.kind} ${JSON.stringify('location' in phase ? phase.location : undefined)}`,
        );
      if (phase.kind === 'fault') throw new Error(phase.message);
      if (activeState && (phase.kind === 'title' || phase.kind === 'ended')) {
        stop();
        return;
      }
      if (phase.kind === 'idle') {
        const sortie = session.openSortie(generation);
        if (sortie)
          accept(
            session.submitSortie(sortie, {
              kind: 'confirm',
              people: sortie.locked,
            }),
            'sortie',
          );
        return;
      }
      if (phase.kind === 'waiting') {
        const { scene, section, instruction } = phase.location;
        const scriptSection = `${scene}.${section}`;
        if (
          instruction !== undefined &&
          plan.watchSections?.includes(scriptSection)
        ) {
          const instructions = (observedSections[scriptSection] ??= []);
          if (!instructions.includes(instruction))
            instructions.push(instruction);
        }
        const { token, request } = phase.pending;
        if (request.kind === 'effect') {
          accept(
            session.reply({
              ...token,
              kind: 'effect',
              payload: { kind: 'done' },
            }),
            'effect',
          );
          return;
        }
        if (
          request.payload.kind === 'yes-no' &&
          activeState?.memory.r8(BATTLE_STATE + 1) === 3
        ) {
          stop();
          return;
        }
        if (request.payload.kind === 'yes-no')
          throw new Error('Unexpected yes/no prompt');
        if (request.payload.kind === 'choice') {
          const site = `${scene}.${section}.${instruction}`;
          const row = choiceRows[site] ?? 0;
          decisions.push({ site, row });
          process.stderr.write(`Pilot chose ${row} at ${site}\n`);
          accept(
            session.reply({
              ...token,
              kind: 'input',
              payload: { kind: 'choice', selected: [row] },
            }),
            site,
          );
          return;
        }
        accept(
          session.reply({ ...token, kind: 'input', payload: { kind: 'ack' } }),
          'ack',
        );
        return;
      }
      if (phase.kind !== 'battle-turn') return;
      visited = 0;
      if (!board || !activeState) throw new Error('Missing tactical board');
      map ??= new BattleMap(activeState.memory);
      restoreClock?.();
      restoreClock = undefined;
      const { round } = board;
      if (round !== lastRound) {
        lastRound = round;
        if (!watchedCells.size) {
          for (const unit of board.units)
            if (plan.watchOccupancy?.includes(unit.slot))
              watchedCells.set(unit.slot, unit.cell);
        }
        process.stderr.write(
          `Pilot reached round ${round} after ${commands.length} commands` +
            (plan.exit
              ? `; runner at ${JSON.stringify(board.units.find(({ slot }) => slot === plan.exit!.slot)?.cell)}`
              : '') +
            '\n',
        );
        rounds.push({
          round,
          ...((plan.watchFlags || plan.watchOccupancy) && {
            flags: (plan.watchFlags ?? [2, 3, 4, 6, 7]).filter((id) =>
              activeState!.variables.flag(id),
            ),
          }),
          selectable: phase.turn.selectable,
          friends: board.units
            .filter(({ friendly, hp }) => friendly && hp > 0)
            .map(({ slot, hp, cell }) => [slot, hp, ...toCell(cell)]),
          foes: board.units
            .filter(
              ({ hp, slot }) => hp > 0 && activeState!.unit(slot).side === 0,
            )
            .map(({ slot, hp, cell }) => [slot, hp, ...toCell(cell)]),
          displaced: board.units
            .filter(({ hp, occupiesCell }) => hp > 0 && !occupiesCell)
            .map(({ slot, cell }) => [
              slot,
              ...toCell(cell),
              map!.slotAt(cell),
            ]),
        });
        if (plan.stopOnDisplaced) {
          const commander = board.units.find(
            ({ hp, occupiesCell, slot }) =>
              hp > 0 &&
              !occupiesCell &&
              plan.stopOnDisplaced!.includes(slot) &&
              activeState!.unit(slot).side === 0 &&
              activeState!.unit(slot).ai === 2,
          );
          if (commander) {
            pruned = {
              round,
              slot: commander.slot,
              cell: toCell(commander.cell),
              owner: map.slotAt(commander.cell),
            };
            stop();
            return;
          }
        }
      }
      if (round > (plan.roundLimit ?? 30)) {
        stop();
        return;
      }

      const recorded =
        former &&
        nativeCommands.length < (plan.follow ?? former.commands.length)
          ? former.commands[nativeCommands.length]
          : undefined;
      const occupants = phase.turn.selection?.attackOccupants ?? [];
      const inspection = plan.inspectSelections;
      const selection = phase.turn.selection;
      if (
        inspection &&
        selection &&
        round <= inspection.throughRound &&
        inspection.slots.includes(selection.slot)
      ) {
        inspectedSelections.push({
          round,
          slot: selection.slot,
          mode: selection.mode,
          moves: selection.moveCells
            .filter(({ legal }) => legal)
            .map(({ cell }) => toCell(cell)),
          targets: occupants.map(({ slot }) => slot),
          items: selection.items?.map(({ id }) => id),
          strategies: selection.strategies?.map(({ strategy, cells }) => [
            strategy.id,
            cells.length,
          ]),
        });
      }
      let command: BattleTurnCommand;
      if (recorded) {
        const action = recorded.command;
        if (recorded.round !== round)
          throw new Error(
            `Recorded command ${nativeCommands.length} expected round ${recorded.round}, at ${round}`,
          );
        switch (action.kind) {
          case 'move':
            command = {
              kind: 'move',
              cell: { x: action.cell[0], y: action.cell[1] },
            };
            break;
          case 'strategy':
          case 'skill':
          case 'item':
            command = {
              kind: action.kind,
              id: action.id,
              cell: { x: action.cell[0], y: action.cell[1] },
            };
            break;
          case 'attack': {
            const next = former!.commands[nativeCommands.length + 1]?.command;
            if (next?.kind !== 'target')
              throw new Error('Recorded attack has no target');
            const target = occupants.find(({ slot }) => slot === next.slot);
            if (!target)
              throw new Error(
                `Attack target ${next.slot} unavailable at native command ${nativeCommands.length}`,
              );
            command = { kind: 'attack', cell: target.cell };
            break;
          }
          case 'target':
            throw new Error('Recorded target has no attack command');
          case 'select':
            command = { kind: 'select', slot: action.slot };
            break;
          default:
            command = { kind: action.kind };
        }
      } else {
        command = choose(
          board,
          phase.turn,
          activeState,
          actions,
          strategies,
          movement,
          map,
          phase.turn.selection
            ? ranges.get(phase.turn.selection.slot)
            : undefined,
          plan,
          commands.at(-1)?.command.kind === 'move',
          routes,
          throwCounts,
          lastBuffRound,
        );
      }
      if (commands.length >= 1_200)
        throw new Error('Battle command limit reached');
      if (command.kind === 'select') {
        const unit = board.units.find(({ slot }) => slot === command.slot);
        if (!unit || map.slotAt(unit.cell) !== unit.slot)
          throw new Error(
            `Slot ${command.slot} does not own its current cell in round ${round}`,
          );
      }
      if (command.kind === 'move' && phase.turn.selection) {
        const { slot } = phase.turn.selection;
        if (plan.exit?.slot === slot) {
          if (!exitTerrain && movement) {
            const runner = activeState.unit(slot);
            const rules = movement;
            exitTerrain = {
              width: board.map.width,
              costs: board.terrain.map(
                (terrain) => rules.terrainProfile(runner, terrain).cost,
              ),
            };
          }
          const { cell } = board.units.find((unit) => unit.slot === slot)!;
          exitMoves.push({
            round,
            from: toCell(cell),
            to: toCell(command.cell),
            legal: phase.turn.selection.moveCells
              .filter(({ legal }) => legal)
              .map(({ cell, cost }) => [...toCell(cell), cost]),
          });
        }
        const path = ranges.get(slot)?.pathTo(command.cell, false) ?? [];
        const crossed = path.flatMap(({ cell }) =>
          board.units
            .filter(
              (unit) =>
                unit.friendly &&
                unit.hp > 0 &&
                unit.slot !== slot &&
                distance(unit.cell, cell) === 0,
            )
            .map((unit) => ({
              slot: unit.slot,
              cell: toCell(cell),
              acted: activeState!.unit(unit.slot).acted,
            })),
        );
        if (crossed.length)
          crossings.push({
            round,
            command: nativeCommands.length,
            slot,
            crossed,
          });
      }
      const thrownAt =
        command.kind === 'item' && command.cell && plan.throwItems?.[command.id]
          ? map.slotAt(command.cell)
          : undefined;
      const buffed =
        command.kind === 'item' &&
        command.cell &&
        command.id === plan.buffItem?.id
          ? map.slotAt(command.cell)
          : undefined;
      accept(
        session.submitBattleTurn(phase.turn, command),
        JSON.stringify(command),
      );
      if (thrownAt !== undefined)
        throwCounts.set(thrownAt, (throwCounts.get(thrownAt) ?? 0) + 1);
      if (buffed !== undefined) lastBuffRound.set(buffed, round);
      commands.push({ round, command });
      const record = (command: NativeCommand) =>
        nativeCommands.push({ round, command });
      switch (command.kind) {
        case 'select':
          record(command);
          break;
        case 'wait':
        case 'end-phase':
          record({ kind: command.kind });
          break;
        case 'move':
          record({ kind: 'move', cell: toCell(command.cell) });
          break;
        case 'strategy':
        case 'skill':
        case 'item':
          if (command.cell && command.id !== undefined) {
            record({
              kind: command.kind,
              id: command.id,
              cell: toCell(command.cell),
            });
          } else {
            nativeCompatible = false;
          }
          break;
        case 'attack': {
          const target = occupants.find(
            ({ cell }) => distance(cell, command.cell) === 0,
          );
          if (!target) throw new Error('Attack target is absent');
          record({ kind: 'attack' });
          record({ kind: 'target', slot: target.slot });
          break;
        }
        default:
          nativeCompatible = false;
      }
    }
    const timer = setTimeout(
      () => stop(new Error('Pilot timed out')),
      pilotTimeout - 10_000,
    );
    try {
      if ((await session.restoreCheckpoint(body)) === undefined)
        throw new Error('Battle entry save could not be restored');
      await done;
    } catch (cause) {
      stop(cause);
    } finally {
      clearTimeout(timer);
      restoreClock?.();
      session.returnToTitle();
      scheduler?.mockRestore();
      rangeObserver.mockRestore();
      battleOutcomeObserver.mockRestore();
      observePosition?.mockRestore();
      observer.mockRestore();
      strategyObserver?.mockRestore();
      setup.mockRestore();
    }
    const memory = activeState?.memory;
    await writeFile(
      search ? `${output}/${name}.json` : output!,
      JSON.stringify({
        entry: native.destination,
        seed,
        choiceRows,
        decisions,
        plan,
        result: loopOutcome?.result ?? memory?.r8(BATTLE_STATE + 1),
        round:
          loopOutcome?.round ?? (memory && memory.r8(BATTLE_STATE + 2) + 1),
        successor,
        pruned,
        ...(plan.watchFlags && {
          finalFlags: plan.watchFlags.filter((id) =>
            activeState?.variables.flag(id),
          ),
        }),
        ...(plan.watchSections && { observedSections }),
        ...(plan.inspectSelections && { inspectedSelections }),
        rounds,
        ...(plan.exit && { exitMoves, exitTerrain }),
        crossings,
        occupationWrites,
        yields,
        commands,
        nativeCommands: nativeCompatible ? nativeCommands : undefined,
        error,
      }) + '\n',
      { flag: 'wx' },
    );
    if (error) throw new Error(error);
  },
  pilotTimeout,
);
