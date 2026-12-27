import { extensionNumbers } from '../eex/handlers/extensions';
import { createScriptedBattleDuel } from '../duel/scripted';
import { createTrainingEex } from '../duel/training-eex';
import { readEexInteger } from '../eex/handlers/operands';
import {
  commitItemGrant,
  compareAttribute,
  getItemHandler,
  recordItem,
  testPersonAttribute,
  writePersonAttribute,
} from '../eex/handlers/party';
import {
  effectWait,
  inputWait,
  type BattleRewardItem,
  type CommonContinuation,
  type CommonEffect,
  type CommonEexProtocol,
  type CommonInputReply,
  type CommonResult,
} from '../eex/handlers/protocol';
import { expandEexText, writeEexText } from '../eex/handlers/text';
import { transfer, type TransferRules } from '../eex/handlers/transfer';
import type { EexHandler, EexHost, EexInvocation } from '../eex/machine/host';
import type { CampaignState } from '../state/records/campaign';
import {
  CURRENT_PERSON,
  EV,
  GS,
  NO_ITEM,
  NO_PERSON,
  SORTIE_EXCLUDED,
  SORTIE_FORCED,
  SORTIE_LIST,
  SORTIE_RING,
  SP,
  UNITS,
  UNIT_COUNT,
  UNIT_SIZE,
} from '../state/records/layout';
import { levelUpPerson, personGrowthSum } from '../state/records/growth';
import type { UnitPosition, UnitView } from '../state/records/unit';
import {
  BATTLE_STATE,
  autoLevel,
  battleSpeakerUnit,
  DEPLOYMENT_COUNT,
  deployBattlefield,
  directionBits,
  setDeploymentPosition,
  deploymentEntry as entry,
  equipCode,
  initializeUnit,
  maximumResource,
  placeDeploymentUnit,
  resetBattleUnit,
  selectUnit,
  setUnitAi,
  deploymentBaseLevel,
  resetBattlefield,
  type DeploymentRules,
} from './map/deployment';
import {
  BattleMap,
  battleMapId,
  decodeBattleMap,
  obstaclePatch,
  type BattleMapDefinition,
} from './map/map';
import { BattleMovement, battleHomeSide, facingToward } from './map/movement';
import { BattleActions } from './rules/actions';
import { BattleProgression } from './rules/progression';
import { BattleTurnMovement, sameCell } from './turns/movement';
import type {
  BattleLevelUp,
  BattleMotion,
  ObserveBattleMotion,
} from './turns/motion';
import type { BattleResultPanel, ObserveBattleResult } from './results';

import {
  BattleStrategies,
  type StrategyController,
  type StrategyRecord,
} from './rules/strategies';

type BattleField = Pick<
  BattleMapDefinition,
  'id' | 'imageKey' | 'width' | 'height'
>;

interface BattleFieldCheckpoint {
  readonly map: number;
  readonly victory: string;
  readonly goal: string;
  readonly triggers: readonly number[];
}

export interface BattleHost extends EexHost<CampaignState, CommonEexProtocol> {
  cancelDuel(game: CampaignState): void;
  isFieldReady(game: CampaignState): boolean;
  field(game: CampaignState): BattleField | undefined;
  objectiveText(game: CampaignState): string;
  captureField(game: CampaignState): BattleFieldCheckpoint | undefined;
  restoreField(game: CampaignState, value: unknown): void;
  strategyRules(
    game: CampaignState,
    controller?: StrategyController,
    observeMotion?: ObserveBattleMotion,
    observeResult?: ObserveBattleResult,
  ): BattleStrategies;
}

const SORTIE_LIMIT = 20;
const MAP_ID = 0x510cfe;
const DEPLOYMENT_PAGE = 0x500ad4;
const CLIMATE = 0x496e21;
const WEATHER_LEVEL = 0x496e22;
const SETTINGS = 0x496c94;
const LAST_ACTION = 0x501bf9;
const MINE_EFFECT = 0x3a;
const COMBAT = 0x4927f0;
const STRATEGY_CONTEXT = 0x497af8;
const ADJACENT_CELLS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
] as const;

export function battleReplayTransition(reply: CommonInputReply) {
  return reply.kind === 'yes-no'
    ? ({ kind: reply.yes ? 'title' : 'exit' } as const)
    : undefined;
}

export const battleReplayPrompt = {
  kind: 'yes-no',
  text: '再玩一次吗？',
} as const;

function countsAs(unit: UnitView, code: number): boolean {
  if (!unit.onMap) return false;
  let kind = unit.kind > 6 ? 0 : unit.kind;
  if (kind === 2 && unit.slot < 60) kind = Number(unit.slot >= 20);
  if (code < 4) return kind === code;
  if (code === 4) return kind < 2;
  if (code === 5) return kind === 2 || kind === 3;
  return code === 6;
}

function matchesCellUnit(
  game: CampaignState,
  unit: UnitView,
  selector: number,
): boolean {
  if (!unit.active) return false;
  if (selector === 0x400) return true;
  const homeSide = battleHomeSide(game, unit);
  if (selector === 0x401) return homeSide === 1;
  if (selector === 0x402) return homeSide !== 1;
  if (selector < 0x404) return unit.personId === selector;
  return unit.slot === ((selector - 4) & 0xff);
}

function firstDeployedUnit(game: CampaignState, person: number, live = false) {
  for (let slot = 0; slot < UNIT_COUNT; ++slot) {
    const unit = game.unit(slot);
    if (unit.onMap && unit.personId === person && (!live || unit.hp !== 0))
      return unit;
  }
}

function actingPersonUnit(game: CampaignState) {
  const person = game.memory.r16(CURRENT_PERSON);
  if (person === NO_PERSON) return;
  for (let slot = 0; slot < UNIT_COUNT; ++slot) {
    const unit = game.unit(slot);
    if (unit.state !== 0 && unit.personId === person) return unit;
  }
}

function adjacent(deployment: DeploymentRules): BattleHandler {
  return {
    execute(game, invocation) {
      const a = operand(game, invocation, 0);
      const b = operand(game, invocation, 1);
      const loose = operand(game, invocation, 2) !== 0;
      const slot = (a - 0x404) & 0xff;
      const first =
        a < 0x404
          ? firstDeployedUnit(
              game,
              a < 0x400 ? a : game.memory.r16(CURRENT_PERSON),
            )
          : slot < UNIT_COUNT
            ? game.unit(slot)
            : undefined;
      const second = b < 0x400 ? firstDeployedUnit(game, b) : undefined;
      if (!first || (b < 0x400 && !second))
        return { kind: 'complete', test: false };
      const movement = new BattleMovement(game, deployment);
      const origin = first.position;
      for (const [dx, dy] of ADJACENT_CELLS) {
        const cell = { x: origin.x + dx, y: origin.y + dy };
        const slot = movement.map.slotAt(cell);
        if (slot >= UNIT_COUNT) continue;
        const unit = game.unit(slot);
        if (second ? slot !== second.slot : !matchesCellUnit(game, unit, b))
          continue;
        return {
          kind: 'complete',
          test:
            loose ||
            (movement
              .attackRange(first)
              .some((target) => sameCell(target, cell)) &&
              movement
                .attackRange(unit)
                .some((target) => sameCell(target, origin))),
        };
      }
      return { kind: 'complete', test: false };
    },
  };
}

const stageCondition: BattleHandler = {
  execute(game, invocation) {
    const a = (index: number) => operand(game, invocation, index) & 0xffff;
    let test: boolean;
    switch (invocation.instruction.op) {
      case 0x25: {
        const map = new BattleMap(game.memory);
        const slot = map.slotAt({ x: a(1), y: a(2) });
        test =
          slot < UNIT_COUNT && matchesCellUnit(game, game.unit(slot), a(0));
        break;
      }
      case 0x26: {
        const selector = a(0);
        const [x1, y1, x2, y2] = [1, 2, 3, 4].map((index) => a(index) & 0xff);
        const map = new BattleMap(game.memory);
        test = false;
        if (selector === 0xffff) break;
        for (let slot = 0; slot < UNIT_COUNT; ++slot) {
          const unit = game.unit(slot);
          const cell = unit.position;
          if (
            cell.x >= x1 &&
            cell.y >= y1 &&
            cell.x <= x2 &&
            cell.y <= y2 &&
            matchesCellUnit(game, unit, selector) &&
            map.slotAt(cell) === slot
          ) {
            test = true;
            break;
          }
        }
        break;
      }
      case 0x3c: {
        const selector = a(0);
        const first = a(1) & 0xff;
        const code =
          ((first === 0xff ? 2 : first) * 2 + (a(2) & 0xff) + 1) & 0xff;
        const actor = game.memory.r16(CURRENT_PERSON);
        test =
          game.memory.r8(LAST_ACTION) === code &&
          (selector === 0x400 ||
            actor ===
              (selector > 0x400
                ? selectUnit(game, selector)?.personId
                : selector));
        break;
      }
      case 0x3f:
        test = compareAttribute(
          game.memory.r8(BATTLE_STATE + 2) + 1,
          a(0),
          a(1),
        );
        break;
      case 0x40:
        test = game.memory.r8(BATTLE_STATE + 0x10) === (a(0) & 0xff);
        break;
      default: {
        const code = orDefault(a(0), 6);
        const rectangle = a(3) === 1;
        const map = new BattleMap(game.memory);
        const [x1, y1, x2, y2] = [4, 5, 6, 7].map((index) => a(index) & 0xff);
        let count = 0;
        for (let slot = 0; slot < UNIT_COUNT; ++slot) {
          const unit = game.unit(slot);
          if (!countsAs(unit, code)) continue;
          if (rectangle) {
            const cell = unit.position;
            if (
              cell.x < x1 ||
              cell.y < y1 ||
              cell.x > x2 ||
              cell.y > y2 ||
              map.slotAt(cell) !== slot
            )
              continue;
          }
          ++count;
        }
        test = compareAttribute(count & 0xff, a(1), a(2));
      }
    }
    return { kind: 'complete', test };
  },
};

type BattleHandler = EexHandler<CampaignState, CommonEexProtocol>;
const complete = { kind: 'complete', changed: true } as const;

const refreshed = {
  ...complete,
  effects: [{ kind: 'battle-refresh' }],
} as const;

function scriptedRemovalResult(
  motions: readonly BattleMotion[],
  effects: readonly CommonEffect[] = [],
): CommonResult {
  if (motions.length === 0)
    return { ...refreshed, effects: [...effects, ...refreshed.effects] };
  // Keep the script at the removing instruction until the retreat finishes.
  return {
    ...effectWait({ kind: 'battle-refresh' }),
    effects: [
      ...effects,
      { kind: 'battle-motion', motions, authoredCamera: true },
    ],
  };
}

function scriptedStatusAnimation(status: number): number | undefined {
  if (status & 0x80) return 0x2c;
  if (status & 0x10) return 0x31;
  if (status & 8) return 0x30;
  if (status & 4) return 0x33;
  if (status & 2) return 0x32;
}

function selectedOrFirst(
  game: CampaignState,
  person: number,
): UnitView | undefined {
  const selected = selectUnit(game, person);
  if (selected || person >= 0x400) return selected;
  const slot = game.unitSlotOfPerson(person);
  return slot < 0 ? undefined : game.unit(slot);
}

function homeCode(game: CampaignState, unit: UnitView): number {
  if (unit.slot < 20) return 0;
  if (unit.slot < 60) return 1;
  const kind = unit.kind;
  const swapped = game.memory.r8(0x501ad8 + unit.slot) === 0;
  if (kind === 5 && swapped) return 2;
  if (kind === 6 && swapped) return 3;
  if (kind === 3) return 3;
  return kind > 3 ? kind - 1 : kind;
}

function homeMatches(home: number, side: number): boolean {
  return (
    (side < 4 && home === side) ||
    (side === 4 && home < 2) ||
    (side === 5 && (home === 2 || home === 3)) ||
    side === 6
  );
}

function operand(
  game: CampaignState,
  { instruction }: EexInvocation,
  index: number,
) {
  return readEexInteger(game.variables, instruction.args[index]);
}

function orDefault(value: number, fallback = 0): number {
  return value === 0xffff ? fallback : value;
}

const testAttributes: BattleHandler = {
  execute(game, invocation) {
    const selector = operand(game, invocation, 0) & 0xffff;
    const attribute = operand(game, invocation, 1) & 0xff;
    const target = operand(game, invocation, 2) >>> 0;
    const mode = operand(game, invocation, 3) & 0xff;
    const matches = (person: number, unit?: UnitView) =>
      testPersonAttribute(game, person, attribute, target, mode, unit);
    let test = false;
    if (selector < 0x400) {
      const slot = game.unitSlotOfPerson(selector);
      test = matches(selector, slot >= 0 ? game.unit(slot) : undefined);
    } else if (selector !== 0xffff) {
      const current = game.memory.r16(CURRENT_PERSON);
      let currentSlot = -1;
      for (let slot = 0; slot < UNIT_COUNT; ++slot) {
        const unit = game.unit(slot);
        if (currentSlot < 0 && unit.personId === current && unit.state !== 0)
          currentSlot = slot;
      }
      for (let slot = 0; slot < UNIT_COUNT; ++slot) {
        const unit = game.unit(slot);
        if (!unit.onMap || !matches(unit.personId, unit)) continue;
        if (
          selector === 0x400 ||
          (selector === 0x401 && unit.side === 1) ||
          (selector === 0x402 && unit.side !== 1) ||
          (selector > 0x402 &&
            unit.side === 1 &&
            unit.kind === 0 &&
            unit.slot === currentSlot)
        ) {
          test = true;
          break;
        }
      }
    }
    return { kind: 'complete', test };
  },
};

const battleInit: BattleHandler = {
  execute(game) {
    const { memory, variables } = game;
    memory.w16(DEPLOYMENT_PAGE, 0);
    memory.w8(game.person(0x3ff).address + 0x19, 0);
    memory.fill(0x508a00, 0x200, 0);
    for (let flag = 0; flag < 256; ++flag) variables.setFlag(flag, false);

    let ended = false;
    for (let slot = 0; slot < DEPLOYMENT_COUNT; ++slot) {
      const person: number =
        slot < SORTIE_LIMIT && !ended
          ? memory.r16(SORTIE_LIST + slot * 2)
          : NO_PERSON;
      ended = person === NO_PERSON;
      const address = entry(slot);
      memory.w32(address, person);
      memory.w32(address + 8, 0);
    }

    memory.fill(0x4930c8, 1000, variables.ev(4017));
    memory.fill(0x4934b0, 0x640, 0);
    game.resetSortie();
    return complete;
  },
};

const battleSettings: BattleHandler = {
  execute(game, invocation) {
    const { memory, variables } = game;
    const a = (index: number) => operand(game, invocation, index);
    const adjustment = orDefault(a(3));
    variables.setEv(4057, 0xffff);
    memory.w8(0x501bf4, adjustment > 100 ? 100 - adjustment : adjustment);
    memory.w8(CLIMATE, orDefault(a(8)));
    memory.w8(WEATHER_LEVEL, orDefault(a(9)));
    memory.w8(SETTINGS + 0xb, a(1));
    memory.w8(SETTINGS + 0xa, a(2));
    memory.w16(SETTINGS + 6, a(7));
    memory.w16(SETTINGS + 4, Number(a(7) !== NO_PERSON));
    memory.w16(SETTINGS + 2, a(5));
    memory.w16(SETTINGS, Number(a(5) !== NO_PERSON));
    memory.w16(0x494fd0, Number(a(0) !== 0));
    return complete;
  },
};

const deploy: BattleHandler = {
  execute(game, { instruction }) {
    const { memory, variables } = game;
    const enemy = instruction.op === 0x47;
    const pageAddress = DEPLOYMENT_PAGE + Number(enemy);
    const page = memory.r8(pageAddress);
    const firstSlot = enemy ? 60 + 80 * page : 20 + 20 * page;
    const baseLevel = deploymentBaseLevel(game) & 0xff;
    for (const [index, row] of instruction.args.entries()) {
      if (firstSlot + index >= DEPLOYMENT_COUNT) break;
      if (!Array.isArray(row)) throw new TypeError('Expected deployment row');
      const value = (i: number) => readEexInteger(variables, row[i], 'u16');
      const person = value(0);
      if (person === NO_PERSON) continue;
      const a = (i: number) => value(i + Number(enemy));
      const address = entry(firstSlot + index);
      const level = orDefault(a(5));
      const aim = orDefault(a(7), 1);
      const flags =
        (a(1) !== 0 && a(1) !== 0xffff ? 4 : 0) |
        (enemy ? 1 | (orDefault(value(1)) !== 0 ? 2 : 0) : 2) |
        directionBits(a(4));
      const equipment = game.initialPersonEquipment(person);
      memory.w32(address, person);
      memory.w8(address + 2, orDefault(a(6), 2));
      memory.w8(
        address + 3,
        level <= 100
          ? Math.min(baseLevel + level, 110)
          : Math.max(baseLevel - ((level - 100) & 0xff), 1),
      );
      memory.w8(address + 4, a(2));
      memory.w8(address + 5, a(3));
      memory.w16(address + 6, 0xfefe);
      memory.w8(address + 8, flags);
      memory.w8(address + 9, equipment?.weapon ?? 0);
      memory.w8(address + 10, equipment?.armor ?? 0);
      memory.w8(address + 11, equipment?.accessory ?? 0xff);
      memory.w8(address + 12, aim);
      if (aim === 4 || aim === 6) {
        memory.w8(address + 14, a(9));
        memory.w8(address + 15, a(10));
      } else if (aim === 3 || aim === 5) {
        memory.w16(address + 14, a(8));
      }
    }
    memory.w8(pageAddress, page + 1);
    return complete;
  },
};

const deployPosition: BattleHandler = {
  execute(game, invocation) {
    const a = (i: number) => operand(game, invocation, i);
    setDeploymentPosition(game, a(0), a(1), a(2), a(3), a(4), false);
    return complete;
  },
};

const deployEquipment: BattleHandler = {
  execute(game, invocation) {
    const person = operand(game, invocation, 0);
    for (let slot = 20; slot < DEPLOYMENT_COUNT; ++slot) {
      const address = entry(slot);
      if (game.memory.r16(address) !== person) continue;
      for (const [i, offset] of [9, 6, 10, 7, 11].entries())
        game.memory.w8(
          address + offset,
          orDefault(operand(game, invocation, i + 1)),
        );
      return { ...complete, test: true };
    }
    return { kind: 'complete', test: false };
  },
};

const selectMapBank: BattleHandler = {
  execute(game, invocation) {
    game.variables.setEv(
      4051,
      extensionNumbers(game, invocation.instruction)[0] ?? 0,
    );
    writeEexText(game, 0x4b0758, 22, invocation.instruction.ext?.text ?? '');
    return complete;
  },
};

const unitDisplay: BattleHandler = {
  execute(game, invocation) {
    const unit = selectUnit(game, operand(game, invocation, 0));
    if (!unit) return { kind: 'complete' };
    const value = Number(operand(game, invocation, 1) !== 0);
    const changed = unit.byte(0x1f) !== value;
    unit.setByte(0x1f, value);
    return { kind: 'complete', changed };
  },
};

const camera: BattleHandler = {
  execute(game, invocation) {
    if ((game.variables.ev(4087) & 0xff) !== 0) return { kind: 'complete' };
    return effectWait({
      kind: 'battle-camera',
      cell: {
        x: operand(game, invocation, 0),
        y: operand(game, invocation, 1),
      },
    });
  },
  resume(_game, _invocation, _pending, reply) {
    return reply.kind === 'effect'
      ? { kind: 'complete' }
      : { kind: 'reject', reason: 'Expected battle effect acknowledgement' };
  },
};

const blinkUnit: BattleHandler = {
  execute(game, invocation) {
    const person = operand(game, invocation, 0);
    const unit = person < 0x400 ? firstDeployedUnit(game, person) : undefined;
    if (!unit) return { kind: 'complete', test: false };
    return effectWait({ kind: 'battle-camera', cell: unit.position });
  },
  resume(game, invocation, pending, reply) {
    if (reply.kind !== 'effect')
      return { kind: 'reject', reason: 'Expected unit blink acknowledgement' };
    if (
      pending.request.kind === 'effect' &&
      pending.request.payload.kind === 'battle-camera'
    ) {
      const unit = firstDeployedUnit(game, operand(game, invocation, 0));
      if (unit)
        return effectWait({ kind: 'battle-unit-blink', slot: unit.slot });
    }
    return { kind: 'complete', test: true };
  },
};

const cellAnimation: BattleHandler = {
  execute(game, invocation) {
    const camera = orDefault(operand(game, invocation, 3));
    return camera
      ? effectWait({
          kind: 'battle-camera',
          cell: {
            x: operand(game, invocation, 0),
            y: operand(game, invocation, 1),
          },
        })
      : playCellAnimation(game, invocation);
  },
  resume(game, invocation, pending, reply) {
    if (reply.kind !== 'effect')
      return {
        kind: 'reject',
        reason: 'Expected cell animation acknowledgement',
      };
    return pending.request.kind === 'effect' &&
      pending.request.payload.kind === 'battle-camera'
      ? playCellAnimation(game, invocation)
      : { kind: 'complete' };
  },
};

function playCellAnimation(
  game: CampaignState,
  invocation: EexInvocation,
): CommonResult {
  const cell = {
    x: operand(game, invocation, 0),
    y: operand(game, invocation, 1),
  };
  const effect = operand(game, invocation, 2);
  return effectWait({
    kind: 'battle-cell-effect',
    cell,
    animation: effect < 100 ? 'meff' : 'mcall',
    id: effect % 100,
  });
}

const testActionPair: BattleHandler = {
  execute(game, invocation) {
    const { memory } = game;
    const a = operand(game, invocation, 0);
    const b = orDefault(operand(game, invocation, 1), 0x400);
    const actor = game.unitSlotOfPerson(
      a >= 0x400 ? memory.r16(CURRENT_PERSON) : a,
    );
    const action = memory.r8(LAST_ACTION);
    const physical = action === 1 || action === 5 || action === 6;
    const attacker = memory.r8(COMBAT);
    const defender = memory.r8(COMBAT + 1);
    const actorMatches = physical
      ? actor === attacker ||
        (memory.r8(LAST_ACTION + 1) === 1 && actor === defender)
      : action === 2 && actor === memory.r8(STRATEGY_CONTEXT + 1);
    if (actor < 0 || !actorMatches) return { kind: 'complete', test: false };
    if (b < 0x400) {
      const target = game.unitSlotOfPerson(b);
      let test = physical && (target === attacker || target === defender);
      if (target >= 0 && !test) {
        const list = physical ? COMBAT + 0x10 : STRATEGY_CONTEXT + 0xd;
        const limit = physical ? UNIT_COUNT : UNIT_COUNT - 1;
        for (let i = 0; i < limit; ++i) {
          const slot = memory.r8(list + i);
          if (slot === 0xff) break;
          if (slot !== target) continue;
          test = true;
          break;
        }
      }
      return { kind: 'complete', test };
    }
    const { side } = game.unit(actor);
    const test =
      b === 0x400 ||
      (b === 0x402
        ? side !== 0
        : side === 1 && (b === 0x401 || actor === memory.r8(0x500ac0)));
    return { kind: 'complete', test };
  },
};

function placeTerrain(
  map: BattleMap,
  cell: UnitPosition,
  terrain: number,
  type: number,
): CommonEffect {
  map.placeObstacle(cell, terrain, type);
  const patch = obstaclePatch(type);
  return patch !== undefined
    ? { kind: 'battle-map-mark', cell, marker: null, patch }
    : { kind: 'battle-map-mark', cell, marker: type };
}

function revertTerrain(
  map: BattleMap,
  cell: UnitPosition,
): CommonEffect | undefined {
  const type = map.revertObstacle(cell);
  if (type === undefined) return;
  return removedObstacle(cell, type);
}

function removedObstacle(cell: UnitPosition, type: number): CommonEffect {
  const removedPatch = obstaclePatch(type);
  return removedPatch === undefined
    ? { kind: 'battle-map-mark', cell, marker: null }
    : { kind: 'battle-map-mark', cell, marker: null, removedPatch };
}

const mapMark: BattleHandler = {
  execute(game, invocation) {
    const cell = {
      x: operand(game, invocation, 0),
      y: operand(game, invocation, 1),
    };
    const map = new BattleMap(game.memory);
    const effects: CommonEffect[] = [];
    const revert = operand(game, invocation, 2) === 1;
    if (revert) {
      const removal = revertTerrain(map, cell);
      if (removal)
        effects.push(removal, { kind: 'audio', channel: 'se', id: 0x12 });
    } else {
      effects.push(placeTerrain(map, cell, 0x1a, 0));
    }
    const changed = effects.length > 0;
    effects.push({ kind: 'battle-refresh' });
    return { kind: 'complete', changed, effects };
  },
};

const terrainChange: BattleHandler = {
  execute(game, invocation) {
    const { memory, variables } = game;
    const map = new BattleMap(memory);
    const argument = (index: number) => operand(game, invocation, index);
    const x = argument(3) & 0xff;
    const y = argument(4) & 0xff;
    const special = x >= 40;
    const endX = special ? x - 40 : x;
    const owner = orDefault(argument(5));
    const sound = orDefault(argument(6)) === 0;
    const type = special ? (owner === 1 ? 0xcd : 0xc9) : argument(0) & 0xff;
    let terrain = argument(2) & 0xff;
    if ((variables.ev(4036) & 0xff) === 0 && type <= 2)
      terrain = type === 0 ? 0x1a : 0x1b;
    const originAddress = EV + 4 * 4050;
    const origin = memory.r16(originAddress);
    memory.w16(originAddress, 0xffff);
    const ox = origin === 0xffff ? endX : origin >>> 8;
    const oy = origin === 0xffff ? y : origin & 0xff;
    const revert = orDefault(argument(1)) !== 0;
    const effects: CommonEffect[] = [];
    for (
      let row = Math.min(oy, y);
      row <= Math.max(oy, y) && row < map.height;
      ++row
    ) {
      for (
        let col = Math.min(ox, endX);
        col <= Math.max(ox, endX) && col < map.width;
        ++col
      ) {
        const cell = { x: col, y: row };
        if (revert) {
          const removal = revertTerrain(map, cell);
          if (removal) effects.push(removal);
          continue;
        }
        effects.push(placeTerrain(map, cell, terrain, type));
        if (special) {
          const address = map.mineAddress(cell);
          memory.w8(address, argument(0) + 0xd0);
          memory.w8(address + 1, owner === 0 ? 0 : owner + 1);
        }
      }
    }
    const changed = effects.length > 0 || origin !== 0xffff;
    if ((type === 0 || type === 2) && sound)
      effects.push({ kind: 'audio', channel: 'se', id: 0x13 });
    effects.push({ kind: 'battle-refresh' });
    return { kind: 'complete', changed, effects };
  },
};

const prepareBattle: BattleHandler = {
  execute(game, invocation) {
    const { memory } = game;
    [SORTIE_FORCED, SORTIE_EXCLUDED].forEach((base, ring) => {
      const cursor = SORTIE_RING + 4 * ring;
      const start = memory.r32(cursor);
      for (let i = 0; i < 5; ++i) {
        memory.w16(
          base + 2 * ((start + i) % SORTIE_LIMIT),
          operand(game, invocation, 1 + ring * 5 + i),
        );
      }
      const next = start + 5;
      memory.w32(cursor, next === SORTIE_LIMIT ? 0 : next);
    });
    const forced: number[] = [];
    let excludeProtagonist = false;
    for (let i = 0; i < SORTIE_LIMIT; ++i) {
      const person = game.sortiePerson('forced', i);
      if (person !== 0 && game.isMember(person)) forced.push(person);
      excludeProtagonist ||= game.sortiePerson('excluded', i) === 0;
    }
    if (!excludeProtagonist) forced.unshift(0);
    game.sortieMax = forced.length + 1;
    forced.push(NO_PERSON);
    forced.forEach((id, i) => memory.w16(SORTIE_LIST + 2 * i, id));
    if (memory.r32(SORTIE_RING + 4) === 0) game.resetSortie();
    return complete;
  },
};

const unitAi: BattleHandler = {
  execute(game, invocation) {
    const a = (i: number) => operand(game, invocation, i);
    const map = new BattleMap(game.memory);
    const mode = a(0) & 0xff;
    const point = { x: a(9) & 0xff, y: a(10) & 0xff };
    const apply = (unit: UnitView | undefined) =>
      setUnitAi(game, map, unit, a(7) & 0xff, a(8), point);
    let changed = false;
    if (mode === 0 || mode === 0xff) {
      changed = apply(selectUnit(game, a(1)));
    } else {
      const side = a(6) & 0xff;
      const right = Math.min(a(4) & 0xff, map.width - 1);
      const bottom = Math.min(a(5) & 0xff, map.height - 1);
      for (let y = a(3) & 0xff; y <= bottom; ++y) {
        for (let x = a(2) & 0xff; x <= right; ++x) {
          const slot = map.slotAt({ x, y });
          if (slot >= UNIT_COUNT) continue;
          const unit = game.unit(slot);
          if (countsAs(unit, side) && apply(unit)) changed = true;
        }
      }
    }
    return { kind: 'complete', changed };
  },
};

export function createBattleHost(
  common: EexHost<CampaignState, CommonEexProtocol>,
  mapIndex: unknown,
  deployment: DeploymentRules,
  strategies: readonly StrategyRecord[] = [],
  observeResult?: ObserveBattleResult,
  presentResults = false,
): BattleHost {
  const ready = new WeakMap<CampaignState, BattleField>();
  const objectives = new WeakMap<CampaignState, Set<number>>();
  const victoryText = new WeakMap<CampaignState, string>();
  const goalText = new WeakMap<CampaignState, string>();
  const testAdjacent = adjacent(deployment);
  const classGrowth = (id: number) => deployment.classes.get(id)?.growth;
  const transferRules: TransferRules = {
    levelUp: (game, person, levels) =>
      levelUpPerson(game, person, levels, classGrowth),
    growthSum: (game, person, stat) =>
      personGrowthSum(game, game.person(person), stat, classGrowth),
    onFieldWritten(game) {
      if (ready.has(game)) new BattleMap(game.memory).rebuildOccupancy();
    },
  };
  const actionsFor = (
    game: CampaignState,
    movement?: BattleMovement,
    resultObserver = observeResult,
    observeMotion?: ObserveBattleMotion,
  ) =>
    new BattleActions(
      game,
      deployment,
      movement,
      {},
      undefined,
      observeMotion,
      resultObserver,
    );
  function postScriptedAction(
    game: CampaignState,
    effects: readonly CommonEffect[] = [],
  ): CommonResult {
    const motions: BattleMotion[] = [];
    actionsFor(game, undefined, observeResult, (motion) =>
      motions.push(motion),
    ).postAction();
    return scriptedRemovalResult(motions, effects);
  }
  const duel = createScriptedBattleDuel((game, slot, amount) => {
    const levels: BattleLevelUp[] = [];
    new BattleProgression(
      game,
      deployment,
      new BattleMovement(game, deployment).effects,
      (motion) => {
        if (motion.kind === 'level-up') levels.push(motion);
      },
      strategies,
    ).gainExp(game.unit(slot), amount);
    return levels;
  });
  const training = createTrainingEex(deployment, duel.handler);
  type Walk = Extract<CommonContinuation, { kind: 'battle-scripted-walk' }>;
  type WalkResult = Extract<CommonResult, { kind: 'wait' | 'complete' }>;
  const walkingRules = (
    game: CampaignState,
    resultObserver = observeResult,
  ) => {
    const movement = new BattleMovement(game, deployment);
    const actions = actionsFor(game, movement, resultObserver);
    return {
      movement: new BattleTurnMovement(game, movement, actions),
      items: actions.items,
    };
  };
  const scrolls = (game: CampaignState) =>
    (game.variables.ev(4087) & 0xff) === 0;

  function showWalk(game: CampaignState, walk: Walk): CommonResult {
    const { items } = walkingRules(game);
    const unit = game.unit(walk.slot);
    const mineStep = walk.path.findIndex(({ cell }) =>
      items.mineTriggers(unit, cell, true),
    );
    const path = mineStep < 0 ? walk.path : walk.path.slice(0, mineStep + 1);
    return effectWait(
      { kind: 'battle-walk', slot: walk.slot, path },
      { ...walk, path: walk.path.slice(path.length) },
    );
  }

  function finishWalk(game: CampaignState, walk: Walk): WalkResult {
    walkingRules(game).movement.finishScriptedWalk(
      game.unit(walk.slot),
      walk.facing,
      walk.saved,
    );
    return refreshed;
  }

  function showMineBlast(
    game: CampaignState,
    walk: Walk,
    mine: NonNullable<Walk['mine']>,
  ): WalkResult {
    const { items } = walkingRules(game);
    const blast = items.openMineBlast(mine.cell);
    if (!blast) return nextMineBlast(game, walk, mine.queued);
    return {
      ...effectWait(
        {
          kind: 'battle-cell-effect',
          cell: mine.cell,
          animation: 'meff',
          id: MINE_EFFECT,
        },
        { ...walk, mine: { ...mine, itemId: blast.itemId } },
      ),
      effects: [
        ...(blast.removedType === undefined
          ? []
          : [removedObstacle(mine.cell, blast.removedType)]),
        { kind: 'audio', channel: 'se', id: MINE_EFFECT },
      ],
    };
  }

  function nextMineBlast(
    game: CampaignState,
    walk: Walk,
    queued: readonly UnitPosition[],
  ): WalkResult {
    const [cell, ...rest] = queued;
    if (!cell) {
      walkingRules(game).items.finishMineBlast();
      game.unit(walk.slot).flags |= 6;
      return finishWalk(game, walk);
    }
    const mine = { cell, queued: rest };
    return scrolls(game)
      ? effectWait({ kind: 'battle-camera', cell }, { ...walk, mine })
      : showMineBlast(game, walk, mine);
  }

  function startScriptedMove(
    game: CampaignState,
    unit: UnitView,
    goal: UnitPosition,
    facing: number,
  ): CommonResult {
    const { movement } = walkingRules(game);
    const plan = movement.planScriptedMove(unit, goal);
    if (!plan) return { kind: 'complete' };
    const walk: Walk = {
      kind: 'battle-scripted-walk',
      slot: unit.slot,
      facing,
      path: plan.path,
      saved: movement.beginScriptedWalk(
        unit,
        plan.destination,
        plan.path.length,
      ),
    };
    if (!walk.path.length) return finishWalk(game, walk);
    return scrolls(game)
      ? effectWait({ kind: 'battle-camera', cell: unit.position }, walk)
      : showWalk(game, walk);
  }

  const actorMove: BattleHandler = {
    execute(game, invocation) {
      const a = (i: number) => operand(game, invocation, i);
      const selector = a(1);
      const slot = a(2);
      const unit =
        a(0) === 1
          ? slot >= 0 && slot < SORTIE_LIMIT
            ? game.unit(slot)
            : undefined
          : (selectUnit(game, selector) ??
            (selector === 0x401 ? actingPersonUnit(game) : undefined));
      if (!unit) return { kind: 'complete' };
      return startScriptedMove(game, unit, { x: a(3), y: a(4) }, a(5));
    },
    resume(game, _invocation, pending, reply) {
      const walk = pending.continuation;
      if (
        reply.kind !== 'effect' ||
        pending.request.kind !== 'effect' ||
        walk?.kind !== 'battle-scripted-walk'
      )
        return {
          kind: 'reject',
          reason: 'Expected battle movement acknowledgement',
        };
      const payload = pending.request.payload;
      if (payload.kind === 'battle-camera')
        return walk.mine
          ? showMineBlast(game, walk, walk.mine)
          : showWalk(game, walk);
      const { movement } = walkingRules(game);
      if (payload.kind === 'battle-walk') {
        const mine = movement.advanceScriptedWalk(
          game.unit(walk.slot),
          payload.path,
          true,
        );
        if (!mine)
          return walk.path.length
            ? showWalk(game, walk)
            : finishWalk(game, walk);
        const blast = nextMineBlast(game, walk, [mine]);
        return {
          ...blast,
          effects: [{ kind: 'battle-refresh' }, ...(blast.effects ?? [])],
        };
      }
      const mine = walk.mine;
      if (payload.kind === 'battle-cell-effect' && mine?.itemId !== undefined) {
        const motions: BattleResultPanel[] = [];
        const { items } = walkingRules(
          game,
          presentResults
            ? (event) => {
                if (event.kind === 'result-panel' && event.panel)
                  motions.push(event.panel);
                observeResult?.(event);
              }
            : observeResult,
        );
        const queued = [...mine.queued];
        for (const cell of items.resolveMineBlast(mine.cell, mine.itemId)) {
          if (!queued.some((other) => sameCell(cell, other))) queued.push(cell);
        }
        const next = nextMineBlast(game, walk, queued);
        return motions.length
          ? {
              ...next,
              effects: [
                { kind: 'battle-motion', motions },
                ...(next.effects ?? []),
              ],
            }
          : next;
      }
      return { kind: 'reject', reason: 'Unexpected battle movement effect' };
    },
  };
  const levelUp: BattleHandler = {
    execute(game, invocation) {
      const selector = operand(game, invocation, 0) & 0xffff;
      const id =
        selector >= 0x400 && selector < 0x403
          ? game.memory.r16(CURRENT_PERSON)
          : selector;
      if (id >= 0x400) return { kind: 'complete' };
      const before = game.person(id).level;
      levelUpPerson(game, id, operand(game, invocation, 1) & 0xff, classGrowth);
      if (ready.has(game)) new BattleMap(game.memory).rebuildOccupancy();
      return { ...refreshed, changed: game.person(id).level !== before };
    },
  };
  const changeScene: BattleHandler = {
    execute(game, invocation) {
      if (operand(game, invocation, 0) !== 3)
        return (
          common.handler(invocation.instruction)?.execute(game, invocation) ?? {
            kind: 'fault',
            reason: 'Missing scene handler',
          }
        );
      const { memory, variables } = game;
      const id = battleMapId(operand(game, invocation, 4), variables.ev(4051));
      const definition = decodeBattleMap(mapIndex, id);
      variables.setEv(4051, 0);
      memory.w16(MAP_ID, id);
      resetBattlefield(game);
      memory.w8(BATTLE_STATE + 3, memory.r8(SETTINGS + 0xa));
      const map = new BattleMap(memory);
      map.initializeWeather(memory.r8(CLIMATE), memory.r8(WEATHER_LEVEL));
      memory.w8(0x501ae1, 0);
      memory.fill(0x501ae2, 0x1e, 0xff);
      map.load(definition);
      deployBattlefield(game, map, deployment);
      const { imageKey, width, height } = definition;
      ready.set(game, Object.freeze({ id, imageKey, width, height }));
      return complete;
    },
    resume(game, invocation, pending, reply) {
      return (
        common
          .handler(invocation.instruction)
          ?.resume?.(game, invocation, pending, reply) ?? {
          kind: 'reject',
          reason: 'Missing scene resume handler',
        }
      );
    },
  };
  const equipment: BattleHandler = {
    execute(game, invocation) {
      if (!ready.has(game)) return { kind: 'complete' };
      const id = operand(game, invocation, 0) & 0xffff;
      if (id >= 0x400) return { kind: 'complete' };
      for (let index = 0; index < UNIT_COUNT; ++index) {
        const unit = game.unit(index);
        if (unit.personId !== id || unit.state === 0) continue;
        const get = (offset: number) =>
          orDefault(operand(game, invocation, offset) & 0xffff);
        for (let slot = 0; slot < 3; ++slot) {
          const code = get(1 + 2 * slot);
          if (code === 0) continue;
          const level =
            code === 1 ? get(2) : slot === 2 ? 0xff : get(2 + 2 * slot);
          equipCode(
            game,
            game.person(id),
            slot,
            code & 0xff,
            level & 0xff,
            deployment,
          );
        }
        return refreshed;
      }
      return { kind: 'complete' };
    },
  };
  const attributes: BattleHandler = {
    execute(game, invocation) {
      const selector = operand(game, invocation, 0) & 0xffff;
      const id =
        selector >= 0x400 && selector <= 0x402
          ? game.memory.r16(CURRENT_PERSON)
          : selector;
      const changed = writePersonAttribute(
        game,
        id,
        operand(game, invocation, 1) & 0xff,
        operand(game, invocation, 2) & 0xff,
        operand(game, invocation, 3),
        transferRules.growthSum,
        (attribute, value, mode) => {
          const unit = selectedOrFirst(game, id);
          if (!unit?.onMap) return false;
          const before = attribute === 7 ? unit.hp : unit.mp;
          const modeAddress = game.variables.evAddress(4044);
          game.memory.w8(modeAddress, mode);
          setResource(game, unit, attribute, value, game.variables.ev(4044));
          game.memory.w8(modeAddress, 0);
          return before !== (attribute === 7 ? unit.hp : unit.mp);
        },
      );
      if (changed === undefined) return { kind: 'complete' };
      new BattleMap(game.memory).rebuildOccupancy();
      return refreshed;
    },
  };
  const changeSide: BattleHandler = {
    execute(game, invocation) {
      const person = operand(game, invocation, 0) & 0xffff;
      if (person === NO_PERSON) return { kind: 'complete' };
      let unit: UnitView | undefined;
      for (let slot = 0; slot < UNIT_COUNT; slot++) {
        const candidate = game.unit(slot);
        if (candidate.personId !== person || candidate.state === 0) continue;
        unit = candidate;
        break;
      }
      const side = operand(game, invocation, 1) & 0xff;
      const kind = Math.min(side, 2);
      if (!unit || unit.kind === kind) return { kind: 'complete' };

      const first = [0, 20, 60][kind];
      const end = [20, 60, UNIT_COUNT][kind];
      let destination: UnitView | undefined;
      if (unit.state !== 3) {
        for (let slot = first; slot < end; slot++) {
          const candidate = game.unit(slot);
          if (candidate.state !== 0) continue;
          destination = candidate;
          break;
        }
        if (!destination) actionsFor(game).retreat(unit, false);
      }

      if (side === 0) {
        game.setMembership(person, 0);
        for (let slot = 0; slot < 3; slot++) {
          const item = game.person(person).rawEquipment(slot);
          if (item) recordItem(game, deployment.items.get(item.id), item.id);
        }
      } else if (unit.kind === 0) {
        game.setMembership(person, 0xff);
      }
      if (destination && destination.slot !== unit.slot) {
        const { memory } = game;
        memory.copy(destination.address, unit.address, UNIT_SIZE);
        destination.kind = side === 0xff ? 2 : side;
        destination.ai = side === 0 ? 7 : 1;
        memory.w32(destination.address + 8, NO_ITEM);
        destination.setByte(4, destination.slot);
        memory.w32(entry(destination.slot), memory.r32(unit.address));
        resetBattleUnit(game, unit);
        new BattleMap(memory).rebuildOccupancy();
      }
      return refreshed;
    },
  };
  const appear: BattleHandler = {
    execute(game, invocation) {
      const a = (index: number) => operand(game, invocation, index) & 0xffff;
      const mode = orDefault(a(0));
      const map = new BattleMap(game.memory);
      const place = (unit: UnitView, address: number): CommonResult => {
        placeDeploymentUnit(game, map, unit, address, deployment);
        return {
          ...effectWait({
            kind: 'battle-unit-appear',
            slot: unit.slot,
            cell: unit.position,
          }),
          effects: refreshed.effects,
        };
      };
      if (mode === 1) {
        const slot = a(2) & 0xff;
        if (slot < UNIT_COUNT && game.unit(slot).state === 1)
          return place(game.unit(slot), entry(slot));
      } else if (mode === 0) {
        const unit = selectUnit(game, a(1));
        if (unit && !unit.onMap) {
          for (let index = 0; index < DEPLOYMENT_COUNT; ++index) {
            const address = entry(index);
            if (game.memory.r16(address) !== unit.personId) continue;
            return place(unit, address);
          }
        }
      }
      return { kind: 'complete' };
    },
    resume: camera.resume,
  };
  const unitAttributes: BattleHandler = {
    execute(game, invocation) {
      const a = (index: number) => operand(game, invocation, index) & 0xffff;
      const mode = a(0);
      let person = a(1);
      if (mode === 0 && person >= 0x400 && person <= 0x402)
        person = game.memory.r16(CURRENT_PERSON);
      if (mode === 1) {
        const slot = a(2) & 0xff;
        if (slot >= UNIT_COUNT || !game.unit(slot).onMap)
          return { kind: 'complete' };
        person = game.unit(slot).personId;
      }
      const units: UnitView[] = [];
      if (mode === 2) {
        const map = new BattleMap(game.memory);
        const side = orDefault(a(7), 6);
        for (
          let y = a(4) & 0xff;
          y <= Math.min(a(6) & 0xff, map.height - 1);
          ++y
        )
          for (
            let x = a(3) & 0xff;
            x <= Math.min(a(5) & 0xff, map.width - 1);
            ++x
          ) {
            const slot = map.slotAt({ x, y });
            if (slot >= UNIT_COUNT) continue;
            const unit = game.unit(slot);
            if (unit.onMap && homeMatches(homeCode(game, unit), side))
              units.push(unit);
          }
      } else {
        const unit = selectedOrFirst(game, person);
        if (unit?.onMap) units.push(unit);
      }
      const index = a(8) & 0xff;
      const buff = a(9);
      const status = a(10);
      const hp = operand(game, invocation, 11) >>> 0;
      const mp = a(12);
      const resourceMode = game.variables.ev(4044);
      const effects: CommonEffect[] = [];
      const animateTogether = mode === 2 && game.variables.ev(4043) === 0;
      const presentAttribute = (cell: UnitPosition, id?: number) => {
        if (scrolls(game)) effects.push({ kind: 'battle-camera', cell });
        if (id !== undefined && id !== 0xff)
          effects.push({
            kind: 'battle-cell-effect',
            animation: 'meff',
            cell,
            id,
            authoredCamera: true,
          });
      };
      const presentGroup = (id?: number) => {
        if (units.length && id !== undefined && id !== 0xff)
          effects.push({
            kind: 'battle-group-effect',
            cells: units.map((unit) => unit.position),
            id,
          });
      };
      // Rectangular buffs and status effects prepare the strategy target list used by later AI scoring.
      const group =
        mode === 2 && ((index < 7 && buff !== 0xffff) || status !== 0xffff)
          ? new BattleStrategies(game, deployment, strategies)
          : undefined;
      if (index < 7 && buff !== 0xffff) {
        group?.scriptedCast(0, 0, units);
        if (index < 6) {
          const value = buff === 2 ? 6 : buff === 1 ? 3 : buff & 0xff;
          const animation = 0x43e776 + 2 * index;
          if (animateTogether) {
            const id =
              value === 0 || value === 6
                ? game.memory.r8(animation + Number(value === 6))
                : 0x2c;
            presentGroup(id);
          }
          for (const unit of units) {
            if (!animateTogether) {
              const previous = unit.buff(index);
              const id =
                previous === value
                  ? undefined
                  : game.memory.r8(animation + Number(value > previous));
              presentAttribute(unit.position, id);
            }
            unit.setBuff(index, value);
          }
        }
      }
      if (status !== 0xffff) {
        group?.scriptedCast(0, 0, units);
        const id = scriptedStatusAnimation(status);
        if (animateTogether) presentGroup(id);
        for (const unit of units) {
          if (!animateTogether) presentAttribute(unit.position, id);
          for (let field = 0; field < 4; ++field)
            if ((status & (2 << field)) !== 0)
              unit.status =
                (status & 0x80) !== 0
                  ? unit.status & ~(3 << (field * 2))
                  : unit.status | game.memory.r8(0x4240ce + field);
        }
      }
      for (const unit of units) {
        if (hp !== 0) setResource(game, unit, 7, hp, resourceMode);
        if (mp !== 0) setResource(game, unit, 8, mp, resourceMode);
      }
      return postScriptedAction(game, effects);
    },
    resume: camera.resume,
  };
  const remove: BattleHandler = {
    execute(game, invocation) {
      const a = (index: number) => operand(game, invocation, index) & 0xffff;
      const motions: BattleMotion[] = [];
      const actions = actionsFor(game, undefined, observeResult, (motion) =>
        motions.push(motion),
      );
      const map = new BattleMap(game.memory);
      const silent = invocation.instruction.op === 0x31;
      const animated = !silent && orDefault(a(7)) !== 0;
      const retreat = (unit: UnitView) => {
        if (!silent) unit.flags |= 0x80;
        try {
          actions.retreat(unit, silent, animated);
        } finally {
          if (!silent) unit.flags &= ~0x80;
        }
      };
      if (a(0) === 0 || (!silent && a(0) === 0xffff)) {
        const selector = a(1);
        const slot = game.memory.r8(0x500ac0);
        const unit =
          selector >= 0x400 && selector <= 0x402
            ? slot < UNIT_COUNT &&
              game.memory.r16(CURRENT_PERSON) === game.unit(slot).personId
              ? game.unit(slot)
              : undefined
            : selectUnit(game, selector);
        if (unit) retreat(unit);
      } else {
        const [x1, y1, x2, y2] = [2, 3, 4, 5].map((index) => a(index) & 0xff);
        const kind = orDefault(a(6), 6);
        for (let y = y1; y <= Math.min(y2, map.height - 1); ++y) {
          for (let x = x1; x <= Math.min(x2, map.width - 1); ++x) {
            const slot = map.slotAt({ x, y });
            if (slot >= UNIT_COUNT) continue;
            const unit = game.unit(slot);
            if (!countsAs(unit, kind)) continue;
            retreat(unit);
          }
        }
      }
      return scriptedRemovalResult(motions);
    },
    resume: camera.resume,
  };
  function reviveUnit(
    game: CampaignState,
    unit: UnitView,
    cell: UnitPosition,
    facing: number,
  ): boolean {
    if (unit.onMap || unit.personId < 0) return false;
    const { memory, variables } = game;
    for (let index = 0; index < DEPLOYMENT_COUNT; ++index) {
      const address = entry(index);
      if (memory.r16(address) !== unit.personId) continue;
      if (!(variables.ev(4095) & 0xff)) memory.w8(SP + unit.personId, 0);
      if (!unit.hp)
        memory.fill(0x4930c8 + unit.slot * 4, 4, variables.ev(4017));
      if (unit.slot >= 60) memory.w8(0x501b14 + unit.slot - 60, 0);
      const flags = memory.r8(address + 8);
      const origin = (cell.x & 0xff) === 0xff ? undefined : cell;
      memory.w8(
        address + 8,
        origin ? (flags & 0x83) | directionBits(facing) : flags & 0x93,
      );
      const map = new BattleMap(memory);
      initializeUnit(game, map, deployment, unit, address, origin);
      return true;
    }
    return false;
  }

  const revive: BattleHandler = {
    execute(game, invocation) {
      const a = (index: number) => operand(game, invocation, index) & 0xffff;
      const slot = a(2) & 0xff;
      const unit =
        orDefault(a(0)) === 0
          ? selectUnit(game, a(1))
          : slot < UNIT_COUNT
            ? game.unit(slot)
            : undefined;
      if (!unit || !reviveUnit(game, unit, { x: a(3), y: a(4) }, a(5)))
        return { kind: 'complete' };
      return {
        ...effectWait({ kind: 'battle-camera', cell: unit.position }),
        effects: [{ kind: 'audio', channel: 'se', id: 0xf }],
      };
    },
    resume(_game, _invocation, _pending, reply) {
      return reply.kind === 'effect'
        ? refreshed
        : { kind: 'reject', reason: 'Expected revival camera acknowledgement' };
    },
  };

  const moveRelative: BattleHandler = {
    execute(game, invocation) {
      const a = (index: number) => operand(game, invocation, index);
      const reenter = a(7) === 1;
      const slot = a(2);
      const unit =
        a(0) !== 1
          ? selectUnit(game, a(1))
          : slot >= 0 && slot < SORTIE_LIMIT
            ? game.unit(slot)
            : undefined;
      const reference = selectUnit(game, a(3));
      if (
        !unit ||
        !reference ||
        (a(0) === 1 && unit.state !== (reenter ? 3 : 2))
      )
        return { kind: 'complete', test: false };
      const { x, y } = reference.position;
      const offset = (position: number, distance: number) =>
        distance <= 40
          ? position + distance
          : Math.max(0, position - (distance - 40));
      const goal = { x: offset(x, a(4)), y: offset(y, a(5)) };
      const facing = a(6);
      if (!reenter) {
        const result = startScriptedMove(game, unit, goal, facing);
        return result.kind === 'complete' ? { ...result, test: true } : result;
      }
      if (!reviveUnit(game, unit, goal, orDefault(facing, 2)))
        return { kind: 'complete', test: true };
      return {
        ...effectWait({ kind: 'battle-camera', cell: unit.position }),
        effects: [{ kind: 'audio', channel: 'se', id: 0xf }],
      };
    },
    resume(game, invocation, pending, reply) {
      if (reply.kind !== 'effect')
        return {
          kind: 'reject',
          reason: 'Expected relative movement acknowledgement',
        };
      const result = pending.continuation
        ? actorMove.resume!(game, invocation, pending, reply)
        : refreshed;
      return result.kind === 'complete' ? { ...result, test: true } : result;
    },
  };

  const restoreUnits: BattleHandler = {
    execute(game) {
      for (let slot = 0; slot < UNIT_COUNT; ++slot) {
        const unit = game.unit(slot);
        if (!unit.onMap) continue;
        unit.flags &= ~6;
        unit.status = 0;
        unit.hp = maximumResource(
          game,
          game.person(unit.personId),
          deployment,
          5,
        );
      }
      return refreshed;
    },
  };
  const itemGrant = getItemHandler(
    deployment.items,
    (game, invocation, item) => {
      const flag = operand(game, invocation, 2) & 0xffff;
      if (flag === 0 || flag === 0xffff) return;
      const person = operand(game, invocation, 3) & 0xffff;
      let recipient: UnitView | undefined;
      if (person < 0x400) {
        for (let slot = 0; slot < UNIT_COUNT; ++slot) {
          const unit = game.unit(slot);
          if (unit.personId === person && unit.active) {
            recipient = unit;
            break;
          }
        }
      } else if (person < 0x403) {
        const slot = game.memory.r8(0x500ac0);
        if (slot < UNIT_COUNT) {
          const unit = game.unit(slot);
          if (unit.onMap && game.memory.r16(CURRENT_PERSON) === unit.personId)
            recipient = unit;
        }
      }
      if (!recipient) return;
      const cell = recipient.position;
      return {
        kind: 'battle-item-lift',
        slot: recipient.slot,
        facing: recipient.facing,
        cell,
        focus: (game.variables.ev(4087) & 0xff) === 0 ? cell : undefined,
        icon: item.icon ?? item.id,
      };
    },
  );
  const reward: BattleHandler = {
    execute(game, invocation) {
      const average = game.partyAverageLevel();
      const gold = (operand(game, invocation, 0) >>> 0) + (average + 7) * 100;
      const items: BattleRewardItem[] = [];
      for (let index = 1; index <= 5; index += 2) {
        const id = operand(game, invocation, index) & 0xffff;
        if (id === 0xffff) continue;
        const item = deployment.items.get(id & 0xff);
        items.push({
          id,
          level:
            orDefault(operand(game, invocation, index + 1) & 0xffff) & 0xff,
          name: item?.name ?? '',
          icon: item && (item.icon ?? item.id),
          consumable: item?.category_code === 3,
        });
      }
      const mode = orDefault(operand(game, invocation, 7) & 0xffff);
      const track = 9 + 2;
      game.memory.w8(GS + 4, track);
      return {
        ...effectWait(
          { kind: 'battle-reward', gold, mode, items },
          { kind: 'battle-reward', gold, average, items },
        ),
        effects: [{ kind: 'audio', channel: 'bgm', id: track }],
      };
    },
    resume(game, _invocation, pending, reply) {
      if (reply.kind !== 'effect' || reply.payload.kind !== 'done')
        return {
          kind: 'reject',
          reason: 'Expected reward screen acknowledgement',
        };
      const reward = pending.continuation;
      if (reward?.kind !== 'battle-reward')
        return { kind: 'fault', reason: 'Missing battle reward continuation' };
      game.gold += reward.gold >>> 0;
      for (const { id, level: requestedLevel, consumable } of reward.items) {
        const item = deployment.items.get(id & 0xff);
        if (!item) continue;
        const level =
          item.category_code <= 1 && requestedLevel === 0
            ? autoLevel(reward.average, item.treasure)
            : requestedLevel;
        if (consumable) game.inventory.changeConsumables(item.id, level + 1);
        commitItemGrant(game, item, id, level);
      }
      return complete;
    },
  };
  type ScriptedTurn = Extract<CommonContinuation, { kind: 'battle-turn' }>;
  function finishTurn(game: CampaignState, turn: ScriptedTurn): CommonResult {
    game.unit(turn.slot).facing = turn.facing;
    const effects: CommonEffect[] = [];
    if (turn.sound) effects.push({ kind: 'audio', channel: 'se', id: 6 });
    effects.push({ kind: 'battle-refresh' });
    return turn.wait
      ? { ...effectWait({ kind: 'battle-turn-wait' }), effects }
      : { ...complete, effects };
  }

  const faceUnit: BattleHandler = {
    execute(game, invocation) {
      const a = (index: number) => operand(game, invocation, index);
      const unit = selectedOrFirst(game, a(0) & 0xffff);
      if (!unit?.onMap) return { kind: 'complete' };
      const selector = a(1) & 0xffff;
      let direction = a(2) & 0xff;
      if (selector === 0xffff) {
        if (direction === unit.facing) return { kind: 'complete' };
      } else {
        const target = selectedOrFirst(game, selector);
        if (!target?.onMap) return { kind: 'complete' };
        direction = facingToward(unit.position, target.position);
        if (direction === unit.facing) return { kind: 'complete' };
        const back = a(3) & 0xffff;
        if (back > 0 && back < 0x8000) direction = (direction + 2) & 3;
      }
      const turn: ScriptedTurn = {
        kind: 'battle-turn',
        slot: unit.slot,
        facing: direction,
        sound: selector !== 0xffff || game.memory.r8(0x500ad7) !== 2,
        wait: a(5) !== 0,
      };
      if (a(4) === 0) return finishTurn(game, turn);
      return effectWait(
        {
          kind: 'battle-turn-wait',
          focus:
            (game.variables.ev(4087) & 0xff) === 0 ? unit.position : undefined,
        },
        turn,
      );
    },
    resume(game, _invocation, pending, reply) {
      if (reply.kind !== 'effect' || reply.payload.kind !== 'done')
        return {
          kind: 'reject',
          reason: 'Expected scripted turn acknowledgement',
        };
      const turn = pending.continuation;
      return turn?.kind === 'battle-turn'
        ? finishTurn(game, turn)
        : { kind: 'complete' };
    },
  };
  const objectiveTest: BattleHandler = {
    execute(game, { instruction }) {
      const { memory } = game;
      const op = instruction.op;
      const latched = objectives.get(game);
      if (latched?.has(op)) return { kind: 'complete', test: true };
      if (!ready.has(game) || memory.r8(BATTLE_STATE + 1))
        return { kind: 'complete', test: false };

      const victory = op === 0x42;
      const settings = SETTINGS + (victory ? 0 : 4);
      const required =
        memory.r16(settings) & 1 ? memory.r16(settings + 2) : undefined;
      const start = victory ? 60 : 0;
      const end = victory ? UNIT_COUNT + 1 : 61;
      let reached = false;
      if (required !== undefined) {
        for (let slot = start; slot < end; ++slot) {
          const address = UNITS + slot * UNIT_SIZE;
          if (
            (memory.r8(address + 0xc) === 3 ||
              memory.r8(address + 0xc) === 4) &&
            memory.r16(address) === required
          ) {
            reached = true;
            break;
          }
        }
      }
      if (!reached) {
        const namedLead = !victory && memory.r32(game.unit(0).address) === 0;
        reached = true;
        for (let slot = 0; slot < (namedLead ? 21 : UNIT_COUNT); ++slot) {
          const unit = game.unit(slot);
          if (
            namedLead
              ? unit.state === 1 || unit.state === 2
              : countsAs(unit, victory ? 5 : 0)
          ) {
            reached = false;
            break;
          }
        }
      }
      if (reached) {
        if (latched) latched.add(op);
        else objectives.set(game, new Set([op]));
      }
      return { kind: 'complete', test: reached };
    },
  };
  const victory: BattleHandler = {
    execute(game, { instruction }) {
      victoryText.set(game, String(instruction.args[0] ?? ''));
      game.memory.w8(BATTLE_STATE + 8, 0);
      return complete;
    },
  };
  const goal: BattleHandler = {
    execute(game, { instruction }) {
      const message = String(instruction.args[0] ?? '');
      goalText.set(game, message);
      const text = victoryText.get(game) || message;
      const limit = game.memory.r8(BATTLE_STATE + 3);
      return inputWait({
        kind: 'dialogue',
        text: limit ? `${text}\n回合限制：${limit}回合` : text,
        speaker: null,
        style: 0,
        layout: 'battle-goal',
      });
    },
    resume(_game, _invocation, _pending, reply) {
      return reply.kind === 'input' && reply.payload.kind === 'ack'
        ? { kind: 'complete' }
        : { kind: 'reject', reason: 'Expected battle goal acknowledgement' };
    },
  };
  const goalArea: BattleHandler = {
    execute(game, invocation) {
      const { memory } = game;
      const rectangle = [0, 1, 2, 3].reduce(
        (packed, index) =>
          packed | ((operand(game, invocation, index) & 0xff) << (8 * index)),
        0,
      );
      const flag = orDefault(operand(game, invocation, 4) & 0xffff);
      const stored = memory.r8(BATTLE_STATE + 8) === 1;
      if (rectangle === -1 && !stored && !flag) return { kind: 'complete' };
      const area =
        rectangle === -1 ? memory.r32(BATTLE_STATE + 0xc) : rectangle;
      if (rectangle !== -1 && flag === 0) {
        memory.w32(BATTLE_STATE + 0xc, rectangle);
        memory.w8(BATTLE_STATE + 8, 1);
      } else if (rectangle !== -1 && !stored) {
        memory.w32(BATTLE_STATE + 0xc, 0);
      }
      const map = new BattleMap(memory);
      if (!map.width || !map.height) return complete;
      const corner = (value: number) => ({
        x: Math.min(value & 0xff, map.width - 1),
        y: Math.min((value >>> 8) & 0xff, map.height - 1),
      });
      const from = corner(area);
      const to = corner(area >>> 16);
      if (from.x > to.x || from.y > to.y) return complete;
      const mid = (a: number, b: number) =>
        b - a > 2 ? a + Math.ceil((b - a) / 2) : a;
      return effectWait({
        kind: 'battle-goal-area',
        from,
        to,
        focus:
          (game.variables.ev(4087) & 0xff) === 0
            ? { x: mid(from.x, to.x), y: mid(from.y, to.y) }
            : undefined,
      });
    },
    resume: camera.resume,
  };
  const adjustTurnLimit: BattleHandler = {
    execute(game, invocation) {
      const op = operand(game, invocation, 0) & 0xffff;
      if (op === 0xffff) return { kind: 'complete', test: true };
      const value = operand(game, invocation, 1);
      const { memory } = game;
      const turn = memory.r8(BATTLE_STATE + 2) + 1;
      const limit = memory.r8(BATTLE_STATE + 3);
      const next =
        op === 1
          ? Math.min(limit + value, 255)
          : Math.max(op === 0 ? value & 0xff : limit - value, turn);
      memory.w8(BATTLE_STATE + 3, next);
      return { kind: 'complete', test: true, changed: next !== limit };
    },
  };
  const unitActedFlag: BattleHandler = {
    execute(game, { instruction }) {
      const [mode = 0, slot = 0, value = 0] = extensionNumbers(
        game,
        instruction,
      );
      const { memory, variables } = game;
      const address = UNITS + UNIT_SIZE * (slot & 0xff) + 0xd;
      const flags = memory.r8(address);
      if (mode === 0) {
        if (value < 0 || value >= 4096) return { kind: 'complete' };
        variables.setEv(value, Number((flags & 2) !== 0));
        return complete;
      }
      memory.w8(address, value ? flags | 6 : flags & ~6);
      return refreshed;
    },
  };
  const limitAiArea: BattleHandler = {
    execute(game, { instruction }) {
      const [
        ax1 = 0,
        ay1 = 0,
        ax2 = 0,
        ay2 = 0,
        x1 = 0,
        y1 = 0,
        x2 = 0,
        y2 = 0,
      ] = extensionNumbers(game, instruction);
      let changed = false;
      for (let slot = 0; slot < UNIT_COUNT; ++slot) {
        const unit = game.unit(slot);
        if (!unit.onMap || unit.byte(0xe) === 7) continue;
        const { x, y } = unit.position;
        if (x < x1 || x > x2 || y < y1 || y > y2) continue;
        const points = [
          [9, ax1],
          [10, ay1],
          [0x20, ax2],
          [0x21, ay2],
        ];
        for (const [offset, value] of points) {
          if (unit.byte(offset) === (value & 0xff)) continue;
          unit.setByte(offset, value);
          changed = true;
        }
      }
      return { ...refreshed, changed };
    },
  };
  const scriptedCast: BattleHandler = {
    execute(game, { instruction }) {
      const [power = 0, id = 0, camera = 0, ...fields] = extensionNumbers(
        game,
        instruction,
      );
      if (id < 0 || id >= 100) return { kind: 'complete' };
      const map = new BattleMap(game.memory);
      const targets: UnitView[] = [];
      const sub = instruction.ext?.sub;
      const shown: UnitPosition[] = [];
      let focus: UnitPosition | undefined;
      if (sub === 1) {
        for (const person of fields) {
          if (person < 0 || person >= 0x400) continue;
          const unit = selectedOrFirst(game, person);
          if (unit?.onMap) targets.push(unit);
          if (targets.length === UNIT_COUNT) break;
        }
        focus = targets[0]?.position;
        shown.push(...targets.map((target) => target.position));
      } else {
        const [side = 0, ...coordinates] = fields;
        const cells: { x: number; y: number }[] = [];
        if (sub === 2) {
          for (
            let i = 0;
            i + 1 < coordinates.length && cells.length < 120;
            i += 2
          )
            cells.push({
              x: coordinates[i] & 0xff,
              y: coordinates[i + 1] & 0xff,
            });
        } else if (coordinates.length >= 4) {
          const [x1, y1, x2, y2] = coordinates.map((value) => value & 0xff);
          for (let y = y1; y <= y2 && cells.length < 120; ++y)
            for (let x = x1; x <= x2 && cells.length < 120; ++x)
              cells.push({ x, y });
        }
        const first = cells[0];
        if (first && first.x !== 0xff && first.y !== 0xff) {
          focus = first;
          for (const cell of cells) {
            if (cell.x === 0xff) break;
            shown.push(cell);
            const slot = map.slotAt(cell);
            if (slot >= UNIT_COUNT) continue;
            const unit = game.unit(slot);
            if (unit.onMap && homeMatches(homeCode(game, unit), side & 0xff))
              targets.push(unit);
          }
        }
      }
      const health = targets.map((target) => target.hp);
      new BattleStrategies(game, deployment, strategies).scriptedCast(
        id,
        power,
        targets,
      );
      if (!focus) return complete;
      const effects: CommonEffect[] = [];
      if (camera && (game.variables.ev(4087) & 0xff) === 0)
        effects.push({ kind: 'battle-camera', cell: focus });
      effects.push({
        kind: 'battle-group-effect',
        id,
        cells: shown,
        ...(power
          ? {
              impacts: targets.map((target, index) => ({
                slot: target.slot,
                recovery: power > 0,
                cell: target.position,
                change: target.hp - health[index],
              })),
            }
          : {}),
      });
      if (targets.length) effects.push(...refreshed.effects);
      return { ...complete, effects };
    },
  };
  const unitPose: BattleHandler = {
    execute(game, invocation) {
      const a = (index: number) => operand(game, invocation, index) & 0xffff;
      const action = a(1);
      if (action === 0xffff) return { kind: 'complete' };
      const unit = selectedOrFirst(game, a(0));
      if (!unit?.onMap) return { kind: 'complete' };
      const code = action & 0xff;
      const waits = code !== 0 && code !== 11;
      return effectWait({
        kind: 'battle-unit-pose',
        slot: unit.slot,
        facing: unit.facing,
        action: code,
        focus:
          (game.variables.ev(4087) & 0xff) === 0 ? unit.position : undefined,
        preTicks: waits && a(2) !== 0 ? 8 : 0,
        postTicks: waits && a(3) !== 0 ? 8 : 0,
      });
    },
    resume: camera.resume,
  };
  const startBanner: BattleHandler = {
    execute: () => effectWait({ kind: 'battle-start' }),
    resume: camera.resume,
  };

  function setResource(
    game: CampaignState,
    unit: UnitView,
    attribute: 7 | 8,
    value: number,
    mode: number,
  ): void {
    const max = maximumResource(
      game,
      game.person(unit.personId),
      deployment,
      attribute === 7 ? 5 : 6,
    );
    const current = attribute === 7 ? unit.hp : unit.mp;
    const amount = attribute === 7 ? value >>> 0 : value & 0xffff;
    const next = Math.min(
      max,
      mode === 0
        ? amount < current
          ? current - amount
          : 1
        : mode === 1
          ? current + amount
          : amount,
    );
    if (attribute === 7) unit.hp = next;
    else unit.mp = next;
  }

  const spriteChange: BattleHandler = {
    execute(game, invocation) {
      const result = common
        .handler(invocation.instruction)
        ?.execute(game, invocation) ?? {
        kind: 'fault',
        reason: 'Missing sprite change handler',
      };
      if (result.kind !== 'complete' || !ready.has(game)) return result;
      new BattleMap(game.memory).rebuildOccupancy();
      return refreshed;
    },
  };
  const classChange: BattleHandler = {
    execute(game, invocation) {
      const result = common
        .handler(invocation.instruction)
        ?.execute(game, invocation) ?? {
        kind: 'fault',
        reason: 'Missing class change handler',
      };
      if (
        ready.has(game) &&
        result.kind === 'complete' &&
        result.effects?.some((effect) => effect.kind === 'battle-refresh')
      )
        new BattleMap(game.memory).rebuildOccupancy();
      return result;
    },
  };
  return {
    isFieldReady: (game) => ready.has(game),
    endScenario: (game) => new BattleMap(game.memory).clearObstacleOrder(),
    field: (game) => ready.get(game),
    objectiveText: (game) =>
      expandEexText(game, victoryText.get(game) || goalText.get(game) || ''),
    captureField(game) {
      const field = ready.get(game);
      if (!field) return undefined;
      return {
        map: field.id,
        victory: victoryText.get(game) ?? '',
        goal: goalText.get(game) ?? '',
        triggers: Array.from(objectives.get(game) ?? []),
      };
    },
    restoreField(game, value) {
      const saved = value as Partial<BattleFieldCheckpoint> | null;
      if (
        !saved ||
        saved.map !== game.memory.r16(MAP_ID) ||
        typeof saved.victory !== 'string' ||
        typeof saved.goal !== 'string' ||
        !Array.isArray(saved.triggers) ||
        saved.triggers.length > 2 ||
        saved.triggers.some(
          (trigger) => trigger !== 0x42 && trigger !== 0x43,
        ) ||
        new Set(saved.triggers).size !== saved.triggers.length
      )
        throw new TypeError('Invalid battle field checkpoint');

      const { id, imageKey, width, height } = decodeBattleMap(
        mapIndex,
        saved.map,
      );
      const field = { id, imageKey, width, height };
      if (!new BattleMap(game.memory).matchesCheckpoint(field))
        throw new TypeError('Invalid battle map memory');

      ready.set(game, Object.freeze(field));
      victoryText.set(game, saved.victory);
      goalText.set(game, saved.goal);
      objectives.set(game, new Set(saved.triggers));
    },
    strategyRules(
      game,
      controller,
      observeMotion,
      resultObserver = observeResult,
    ) {
      const movement = new BattleMovement(game, deployment);
      const moves = new BattleTurnMovement(
        game,
        movement,
        new BattleActions(
          game,
          deployment,
          movement,
          {},
          undefined,
          observeMotion,
          resultObserver,
        ),
      );
      return new BattleStrategies(
        game,
        deployment,
        strategies,
        movement,
        {
          // Synchronous callers may supply their choices. Player casts yield them.
          moveSelect: () => false,
          scriptedMove: (unit, goal, facing) =>
            moves.scriptedMove(unit, goal, facing),
          ...controller,
        },
        observeMotion,
        resultObserver,
      );
    },
    cancelDuel(game) {
      training.cancel(game);
      duel.cancel(game);
    },
    handler(instruction) {
      switch (instruction.op) {
        case 0x0e:
          return {
            execute(game) {
              game.memory.w8(BATTLE_STATE + 1, 3);
              game.memory.w8(GS + 5, 0);
              return inputWait(battleReplayPrompt);
            },
            resume(_game, _invocation, _pending, reply) {
              const transition =
                reply.kind === 'input' && battleReplayTransition(reply.payload);
              return transition
                ? { kind: 'transition', transition }
                : { kind: 'reject', reason: 'Expected replay decision' };
            },
          };
        case 0x49:
          return {
            execute(game) {
              game.memory.w8(BATTLE_STATE + 1, 2);
              return complete;
            },
          };
        case 0x19:
          return victory;
        case 0x1a:
          return goal;
        case 0x1b:
          return unitDisplay;
        case 0x1f:
          return camera;
        case 0x21:
          return mapMark;
        case 0x2e:
          return testAdjacent;
        case 0x31:
        case 0x53:
          return remove;
        case 0x32:
          return actorMove;
        case 0x15:
          return {
            execute(game, invocation) {
              const speaker = operand(game, invocation, 1) & 0xffff;
              if (speaker === NO_PERSON) return complete;
              const focusSelector = operand(game, invocation, 0) & 0xffff;
              const selected = selectUnit(game, focusSelector);
              const focus = selected?.onMap
                ? selected
                : (firstDeployedUnit(game, focusSelector, true) ??
                  firstDeployedUnit(game, speaker, true));
              const unit = battleSpeakerUnit(game, speaker);
              return inputWait(
                {
                  kind: 'dialogue',
                  text: expandEexText(
                    game,
                    String(invocation.instruction.args[2] ?? ''),
                  ),
                  speaker,
                  style: 0,
                  ...(unit && {
                    battleAnchor: {
                      person: unit.personId,
                      ...(unit.onMap && { cell: unit.position }),
                    },
                  }),
                },
                undefined,
                focus && (game.variables.ev(4087) & 0xff) === 0
                  ? [
                      {
                        kind: 'battle-camera',
                        cell: focus.position,
                        dialogueFocus: true,
                      },
                    ]
                  : undefined,
              );
            },
            resume: goal.resume,
          };
        case 0x36:
          return testAttributes;
        case 0x35:
        case 0x75:
          return spriteChange;
        case 0x38:
          return attributes;
        case 0x39:
          return levelUp;
        case 0x3b:
          return changeSide;
        case 0x3d:
          return itemGrant;
        case 0x3e:
          return equipment;
        case 0x25:
        case 0x26:
        case 0x3c:
        case 0x3f:
        case 0x40:
        case 0x41:
          return stageCondition;
        case 0x27:
          return changeScene;
        case 0x42:
        case 0x43:
          return objectiveTest;
        case 0x44:
          return battleInit;
        case 0x45:
          return battleSettings;
        case 0x46:
        case 0x47:
          return deploy;
        case 0x48:
          return deployEquipment;
        case 0x4a:
          return prepareBattle;
        case 0x4b:
          return deployPosition;
        case 0x4c:
          return appear;
        case 0x4d:
          return unitAttributes;
        case 0x4e:
          return unitAi;
        case 0x4f:
          return faceUnit;
        case 0x50:
          return unitPose;
        case 0x5a:
          return startBanner;
        case 0x51:
          return restoreUnits;
        case 0x52:
          return classChange;
        case 0x54:
          return {
            execute: (game) => postScriptedAction(game),
            resume: camera.resume,
          };
        case 0x55:
          return revive;
        case 0x58:
          return terrainChange;
        case 0x59:
          return reward;
        case 0x5b:
          return goalArea;
        case 0x5c:
          return blinkUnit;
        case 0x5d:
          return adjustTurnLimit;
        case 0x5e:
          return testActionPair;
        case 0x5f:
        case 0x60:
        case 0x61:
        case 0x62:
        case 0x63:
        case 0x64:
        case 0x65:
        case 0x66:
          return duel.handler;
        case 0x68:
          return training.handler;
        case 0x6b:
          return cellAnimation;
        case 0x6d:
          return moveRelative;
        case 0x78:
          return {
            execute: (game, invocation) =>
              transfer(game, invocation, transferRules),
          };
        case 0x72:
          if (instruction.ext && [1, 2, 3].includes(instruction.ext.sub))
            return scriptedCast;
          if (instruction.ext?.sub === 8) return selectMapBank;
          if (instruction.ext?.sub === 17) return limitAiArea;
          if (instruction.ext?.sub === 21) return unitActedFlag;
      }
      return common.handler(instruction);
    },
  };
}
