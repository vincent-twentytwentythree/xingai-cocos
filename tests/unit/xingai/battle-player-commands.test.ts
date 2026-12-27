import { describe, expect, it, vi } from 'vitest';
import { AiStrategyScorer } from '../../../assets/scripts/core/xingai/battle/ai/strategy';
import type { DeploymentRules } from '../../../assets/scripts/core/xingai/battle/map/deployment';
import { EMPTY_MAP_CELL } from '../../../assets/scripts/core/xingai/battle/map/map';
import { BattleMovement } from '../../../assets/scripts/core/xingai/battle/map/movement';
import { BattleActions } from '../../../assets/scripts/core/xingai/battle/rules/actions';
import type { BattleSkill } from '../../../assets/scripts/core/xingai/battle/rules/skills';
import { BattleStats } from '../../../assets/scripts/core/xingai/battle/rules/stats';
import {
  BattleStrategies,
  STRATEGY_COUNT,
  type StrategyRecord,
} from '../../../assets/scripts/core/xingai/battle/rules/strategies';
import { BattleMotionLog } from '../../../assets/scripts/core/xingai/battle/turns/motion';
import { BattlePlayerTurn } from '../../../assets/scripts/core/xingai/battle/turns/player';
import { BattlePhaseUpkeep } from '../../../assets/scripts/core/xingai/battle/turns/upkeep';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import {
  IMAGE_SIZE,
  MAP_BUFFER,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import type { UnitPosition } from '../../../assets/scripts/core/xingai/state/records/unit';

const LAST_ACTION = 0x501bf9;
const ATTACK_MODE = 0x500e9a;
const WALKED = 0x500c48;
const EXCHANGE_LOCK = 0x501a84;
const STRATEGY_ITEM = 0x500ad7;
const origin = { x: 2, y: 2 };
const step = { x: 2, y: 1 };

function fixture(records: readonly StrategyRecord[] = []) {
  const game = new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [],
    shops: [],
  });
  const skills: BattleSkill[] = [];
  function skill(
    id: number,
    name: string,
    range_code: number,
    sp_cost: number,
  ) {
    skills[id] = { name, range_code, sp_cost, pierce_shape: 0, value: 7 };
  }
  skill(0, '重擊', 1, 100);
  skill(1, '猛者', 2, 80);
  skill(81, '歷精圖治', 0, 120);
  const rules: DeploymentRules = {
    classes: new Map(
      [0, 3, 6].map((id, family) => [
        id,
        { id, family, move: 4, attack_range: 0, equip_raw: [1, 0, 1] },
      ]),
    ),
    items: new Map(
      [
        { id: 0, category_code: 0, type: 0 },
        { id: 1, category_code: 0, type: 0 },
        { id: 2, category_code: 0, type: 1 },
        { id: 3, category_code: 1, type: 2 },
        { id: 4, category_code: 2, growth: 0xff },
        { id: 5, category_code: 2, growth: 0xff },
        { id: 208, category_code: 3, type: 0x40, unk_13: 0, value: 40 },
        { id: 203, category_code: 3, type: 0x41, unk_13: 1, growth: 1 },
      ].map((item) => [
        item.id,
        { ...item, name: String(item.id), treasure: false, unk_18: 0 },
      ]),
    ),
    families: new Map(
      [0, 1, 2].map((id) => [
        id,
        { id, terrain_effect: [100, 150], move_cost: [1, 1] },
      ]),
    ),
    skills,
  };
  const movement = new BattleMovement(game, rules);
  movement.map.load({
    id: 0,
    width: 6,
    height: 6,
    imageKey: '',
    terrain: new Uint8Array(36),
  });
  const { memory, variables } = game;
  memory.w32(0x4d1400, 0x4d8000);
  memory.write(0x4d8000, Uint8Array.of(1, 0, 0xff, 0xff));
  memory.w32(0x4d1404, 0x4d8010);
  memory.write(0x4d8010, Uint8Array.of(1, 0, 1, 1, 0xff, 0xff));
  memory.w32(0x4d1408, 0x4d8020);
  memory.write(0x4d8020, Uint8Array.of(2, 0, 0xff, 0xff));
  memory.w32(0x4d1400 + 4 * (12 - 2), 0x4d8010);
  memory.fill(0x4d20c0 + 7 * 40, 40, 1);
  memory.fill(0x4d20c0 + 8 * 40, 40, 0);
  memory.w32(0x500c37, 0x4d9000);
  memory.fill(0x4d9000, 16 * 80, 0xff);
  memory.w16(0x4d9000 + 16, 0);
  memory.w8(0x4d9000 + 18, 1);
  variables.setEv(4030, 100);
  variables.setEv(4077, 2);
  memory.w8(0x4cb6bf, 1);
  memory.w8(0x43bd48, 1);
  memory.w8(0x43bd5c, 1);

  function deploy(slot: number, cls: number, position: UnitPosition) {
    const unit = game.unit(slot);
    unit.personId = slot;
    unit.kind = slot < 60 ? 0 : 2;
    unit.ai = slot < 60 ? 7 : 0;
    unit.position = position;
    unit.hp = 200;
    unit.state = 2;
    const person = game.person(slot);
    person.classId = cls;
    person.level = 5;
    person.setStat(3, 10);
    person.setStat(4, 10);
    for (const entry of [0, 1, 2]) person.setEquipment(entry, null);
    return unit;
  }

  const actor = deploy(0, 0, origin);
  actor.facing = 1;
  const ally = deploy(1, 3, { x: 3, y: 1 });
  const foe = deploy(60, 6, { x: 3, y: 2 });
  const distant = deploy(61, 6, { x: 2, y: 4 });
  const person = game.person(actor.personId);
  const partner = game.person(ally.personId);
  person.sp = 160;
  movement.map.rebuildOccupancy();
  const motions = new BattleMotionLog();
  const strategies = new BattleStrategies(
    game,
    rules,
    records,
    movement,
    {},
    motions.record,
  );
  const actions = new BattleActions(
    game,
    rules,
    movement,
    {},
    strategies,
    motions.record,
  );
  const turn = new BattlePlayerTurn(game, rules, movement, actions, strategies);
  expect(turn.execute({ kind: 'select', slot: 0 })).toBe(true);
  const options = () => turn.options().selection!;
  return {
    game,
    rules,
    movement,
    memory,
    variables,
    actor,
    ally,
    foe,
    distant,
    person,
    partner,
    turn,
    options,
    motions,
    actions,
    strategies,
    map: movement.map,
  };
}

const healing: StrategyRecord = {
  id: 0,
  name: 'Heal',
  effect: 19,
  effect_name: '',
  target: 1,
  range: 10,
  area: 0,
  mp: 0,
  anim: 0,
  learn_level_by_class: { 0: 1 },
  description: '',
  mimic_pierce: 0,
  effect_index: 13,
  ai_use_battle: 0,
  ai_use_training: 0,
  hit_cap: 100,
  learn_group: 0,
  damage_coef: 0,
  damage_kind: 0,
  meff: 0,
  mcall: 0,
};

it('lists the caster once and first when targeting allies across the map', () => {
  const { actor, ally, distant, map, memory, options } = fixture([healing]);
  memory.w8(0x4d14e0 + STRATEGY_COUNT, healing.effect_index);
  distant.kind = ally.kind;
  map.rebuildOccupancy();

  expect(options().strategies?.[0]).toMatchObject({
    pick: 'ally',
    cells: [actor.position, ally.position, distant.position],
  });
});

it('allows an AI heal on the ally occupying the caster’s cell', () => {
  const { game, actor, ally, map, person, strategies } = fixture([healing]);
  actor.ai = 1;
  person.hpBase = actor.hp;
  game.person(ally.personId).hpBase = ally.hp;
  ally.hp = 1;

  expect(strategies.aiCastLegal(actor, healing.id, origin)).toBe(false);
  ally.position = origin;
  expect(map.slotAt(origin)).toBe(ally.slot);
  expect(strategies.aiCastLegal(actor, healing.id, origin)).toBe(true);

  expect(strategies.aiCastLegal(actor, healing.id, step, step)).toBe(false);
  --actor.hp;
  expect(strategies.aiCastLegal(actor, healing.id, step, step)).toBe(true);
});

it('limits a thrown item to actual targets when its strategy has no empty-cell targets', () => {
  const { actor, foe, memory, strategies } = fixture();
  memory.w8(0x493a50 + 203, 1);
  memory.w8(0x44f366 + 0x41, 10);
  expect(strategies.items.commandTargets(actor, 203)).toEqual([foe.position]);
});

it('uses terrain to decide whether a missed spell gets an AI scoring retry', () => {
  const { game, rules, movement, memory, map, actor, foe } = fixture();
  const spell: StrategyRecord = {
    id: 0,
    name: 'Spell',
    effect: 4,
    effect_name: '',
    target: 0,
    range: 0,
    area: 0,
    mp: 0,
    anim: 0,
    learn_level_by_class: { 0: 1 },
    description: '',
    mimic_pierce: 0,
    effect_index: 0,
    ai_use_battle: 0,
    ai_use_training: 0,
    hit_cap: 90,
    learn_group: 0,
    damage_coef: 100,
    damage_kind: 0,
    meff: 0,
    mcall: 0,
  };
  actor.ai = 1;
  for (const unit of [actor, foe]) game.person(unit.personId).setStat(2, 10);
  memory.w8(0x4d14e0 + 4 * STRATEGY_COUNT, spell.hit_cap);
  memory.w8(0x4d14e0 + 6 * STRATEGY_COUNT, spell.damage_coef);
  memory.fill(0x4d20c0 + 6 * 40, 40, 100);
  memory.w8(0x43c126, 1);
  memory.w8(0x497af8 + 0xd, EMPTY_MAP_CELL);

  function scoreOnTerrain(terrain: number) {
    map.setTerrain(actor.position, terrain);
    game.random.seed = 13;
    game.random.startRecording();
    const scorer = new AiStrategyScorer(
      { state: game, rules, strategies: [spell] },
      movement,
      actor,
    );
    scorer.best(actor.position, () => ({ value: 0 }));
    return game.random.stopRecording().map(({ purpose }) => purpose);
  }

  expect(scoreOnTerrain(0)).toEqual(['strategy-hit']);
  expect(scoreOnTerrain(1)).toEqual([
    'strategy-hit',
    'strategy-hit-retry',
    'strategy-spread',
  ]);
});

it('uses a refused cast’s picked target for subsequent AI hit scoring', () => {
  const drain: StrategyRecord = {
    id: 0,
    name: 'Drain HP',
    effect: 5,
    effect_name: '',
    target: 0,
    range: 1,
    area: 0,
    mp: 5,
    anim: 0,
    learn_level_by_class: {},
    description: '',
    mimic_pierce: 0,
    effect_index: 0,
    ai_use_battle: 0,
    ai_use_training: 0,
    hit_cap: 90,
    learn_group: 0,
    damage_coef: 100,
    damage_kind: 0,
    meff: 0,
    mcall: 0,
  };
  const { game, memory, variables, actor, foe, distant, strategies } = fixture([
    drain,
  ]);
  const context = 0x497af8;
  const hitAccumulator = (slot: number) => 0x4930c8 + 4 * slot + 3;
  game.person(foe.personId).hpBase = foe.hp;
  foe.mp = 20;
  variables.setEv(4018, 1);
  memory.w8(context + 0xc, distant.slot);
  memory.w8(context + 0xd, distant.slot);
  memory.w8(hitAccumulator(actor.slot), 77);
  memory.w8(hitAccumulator(distant.slot), 77);

  expect(strategies.cast(foe, drain.id, actor.position)).toMatchObject({
    performed: false,
    block: 'wasted',
    mpCost: 0,
  });
  expect([...memory.slice(context, 2)]).toEqual([drain.id, foe.slot]);
  expect([...memory.slice(context + 0xc, 2)]).toEqual([
    actor.slot,
    EMPTY_MAP_CELL,
  ]);
  expect(foe.mp).toBe(20);

  expect(
    strategies.scoreDamage(foe, distant, drain.id, 70, {
      base: new Map(),
      criticalRate: new Map(),
      spiritDifference: new Map(),
    }),
  ).toBe(0);
  expect(memory.r8(hitAccumulator(actor.slot))).toBe(7);
  expect(memory.r8(hitAccumulator(distant.slot))).toBe(77);
});

it('marks a preempted caster done before finishing the reaction again', () => {
  const spell: StrategyRecord = {
    ...healing,
    name: 'Spell',
    effect: 4,
    effect_index: 0,
    target: 0,
    range: 0,
    mp: 10,
  };
  const { actor, foe, game, memory, strategies } = fixture([spell]);
  for (const unit of [actor, foe]) {
    unit.mp = 30;
    game.person(unit.personId).hpBase = unit.hp;
  }
  memory.w8(0x4d14e0 + 4 * STRATEGY_COUNT, 100);
  memory.w8(0x4d14e0 + 6 * STRATEGY_COUNT, 255);
  const effects = 0x4da000;
  const preemption = effects + 16 * 0x5e;
  memory.w32(0x500c3b, effects);
  memory.fill(preemption, 16, 0xff);
  memory.w16(preemption, actor.personId);
  memory.w8(preemption + 2, spell.id + 1);

  const casterFlags: number[] = [];
  const result = vi
    .spyOn(strategies['actions'], 'reportResult')
    .mockImplementation((slot, kind) => {
      if (slot === actor.slot && kind === 0x100) casterFlags.push(foe.flags);
    });
  try {
    expect(strategies.cast(foe, spell.id, actor.position)).toMatchObject({
      performed: true,
      block: 'preempted',
    });
    expect(casterFlags).toEqual([0, 6]);
  } finally {
    result.mockRestore();
  }
});

it('finishes the reaction strategy after its caster defeats an enemy using combo', () => {
  const combo: StrategyRecord = {
    ...healing,
    name: 'Combo',
    effect: 33,
    effect_index: 34,
  };
  const counter: StrategyRecord = {
    ...healing,
    id: 1,
    name: 'Counter',
    effect: 4,
    effect_index: 0,
    target: 0,
    range: 0,
    mp: 10,
  };
  const {
    actor,
    foe,
    game,
    memory,
    movement,
    options,
    person,
    strategies,
    turn,
  } = fixture([combo, counter]);
  memory.w8(0x4d14e0 + STRATEGY_COUNT, combo.effect_index);
  memory.w8(0x4d14e0 + 4 * STRATEGY_COUNT + counter.id, 100);
  memory.w8(0x4d14e0 + 6 * STRATEGY_COUNT + counter.id, 255);
  memory.w8(0x4d20c0 + 40 * 8, 2);
  person.hpBase = actor.hp;
  person.sp = 110;
  actor.mp = 30;
  foe.hp = 1;
  game.person(foe.personId).hpBase = 200;
  const preemption = vi
    .spyOn(movement.effects, 'query')
    .mockImplementation((unit, skill, effect) =>
      unit.slot === actor.slot && skill === 0x5e && effect === 0x78
        ? counter.id + 1
        : 0,
    );
  try {
    expect(turn.execute({ kind: 'move', cell: origin })).toBe(true);
    expect(options().skills).toBeUndefined();

    expect(strategies.cast(foe, combo.id, actor.position).performed).toBe(true);

    expect(foe.onMap).toBe(false);
    expect(actor.mp).toBe(10);
    expect(person.sp).toBe(120);
    expect(options().skills).toMatchObject({ family: true });
  } finally {
    preemption.mockRestore();
  }
});

describe('movement occupancy', () => {
  it('stores the movement costs and walk directions in the map buffer', () => {
    const { actor, memory, movement, map } = fixture();
    const costGrid = MAP_BUFFER + 0x12c0;
    const path = MAP_BUFFER + 0x1900;
    const range = movement.moveRange(actor);
    const index = ({ x, y }: UnitPosition) => x + y * map.width;

    expect(memory.r8(costGrid + index(origin))).toBe(0);
    expect(memory.r8(costGrid + index(step))).toBe(1);
    expect(memory.r8(path)).toBe(0xff);
    expect(range.pathTo(step)).toEqual([{ cell: step, facing: 0 }]);
    expect(memory.r8(path)).toBe(0);

    movement.clearCostGrid();
    expect(memory.slice(costGrid, path - costGrid)).toEqual(
      new Uint8Array(path - costGrid).fill(0xff),
    );
    expect(memory.r8(path)).toBe(0);
  });

  it('allows the selected unit to stay on its tile without spending movement', () => {
    const { actor, options, turn, map } = fixture();

    expect(options().moveCells).toContainEqual({
      cell: origin,
      cost: 0,
      legal: true,
    });
    expect(turn.execute({ kind: 'move', cell: origin })).toBe(true);
    expect(actor.position).toEqual(origin);
    expect(map.slotAt(origin)).toBe(actor.slot);
    expect(actor.moved).toBe(false);
    expect(turn.execute({ kind: 'move', cell: step })).toBe(true);
  });

  it.each(['cancel', 'wait'] as const)(
    'retains the movement grid for player %s without walking',
    (kind) => {
      const { memory, options, turn } = fixture();
      const costGrid = MAP_BUFFER + 0x12c0;
      const length = 0x640;
      options();
      const before = memory.slice(costGrid, length);
      expect(before.includes(0)).toBe(true);
      if (kind === 'wait')
        expect(turn.execute({ kind: 'move', cell: origin })).toBe(true);
      expect(turn.execute({ kind })).toBe(true);
      turn.finishCheckpoint();
      expect(memory.slice(costGrid, length)).toEqual(before);
    },
  );

  it('retains movement and action flags cleared by an action checkpoint script', () => {
    const { actor, turn } = fixture();

    expect(turn.execute({ kind: 'move', cell: origin })).toBe(true);
    expect(turn.execute({ kind: 'wait' })).toBe(true);
    expect(actor.flags & 6).toBe(6);

    // A battle event can reset the acting unit before action cleanup.
    actor.flags &= ~6;
    turn.finishCheckpoint();
    expect(actor.flags & 6).toBe(0);

    turn.finishCheckpoint();
    expect(turn.options().selectable).toContain(actor.slot);
  });

  it('accepts a checkpoint after a walker vacates an occupied grid cell', () => {
    const { actor, ally, turn, actions, map } = fixture();
    const destination = { x: 2, y: 0 };
    const dimensions = { width: map.width, height: map.height };
    map.resetObstacles();
    ally.position = step;

    expect(turn.execute({ kind: 'move', cell: destination })).toBe(true);
    actions.postAction();

    expect(ally.position).toEqual(step);
    expect(map.matchesCheckpoint(dimensions)).toBe(true);
    expect(map.slotAt(step)).toBe(EMPTY_MAP_CELL);
    expect(map.slotAt(destination)).toBe(actor.slot);

    map.rebuildOccupancy();

    expect(map.slotAt(step)).toBe(ally.slot);
  });

  it('centers the camera on a mine after the tactical walk reaches it', () => {
    const { actor, map, memory, motions, turn } = fixture();
    memory.w16(map.mineAddress(step), 208 | (2 << 8));

    expect(turn.execute({ kind: 'move', cell: step })).toBe(true);
    expect(actor.position).toEqual(step);
    expect(actor.hp).toBe(160);
    expect(motions.take()).toEqual([
      expect.objectContaining({ kind: 'walk', slot: actor.slot }),
      { kind: 'camera', cell: step, mode: 'center' },
    ]);
  });

  it('applies morale from an adjacent unit whose occupancy entry was cleared', () => {
    const { game, rules, movement, actor, ally, foe, distant, map } = fixture();
    ally.position = step;
    distant.position = step;
    distant.position = { x: 4, y: 4 };
    expect(map.slotAt(step)).toBe(EMPTY_MAP_CELL);

    const stat = 3;
    game.person(actor.personId).setStat(stat, 100);
    game.person(foe.personId).setStat(stat, 100);
    vi.spyOn(movement.effects, 'query').mockImplementation(
      (unit, skill, effect) =>
        unit.slot === ally.slot && skill === 0x3c && effect === 0x1c ? 4 : 0,
    );
    const stats = new BattleStats(game, rules, movement);
    expect([stats.unitStat(actor, stat), stats.unitStat(foe, stat)]).toEqual([
      104, 96,
    ]);
  });

  it('uses occupancy bytes to allow a cell still held by an ally record', () => {
    const { actor, ally, map, options, turn } = fixture();
    ally.position = step;
    expect(options().moveCells).toContainEqual({
      cell: step,
      cost: 1,
      legal: false,
    });

    turn.execute({ kind: 'move', cell: { x: 2, y: 0 } });
    expect(ally.position).toEqual(step);
    expect(map.slotAt(step)).toBe(EMPTY_MAP_CELL);
    expect(turn.execute({ kind: 'cancel' })).toBe(true);
    turn.finishCheckpoint();
    expect(turn.execute({ kind: 'select', slot: actor.slot })).toBe(true);
    expect(options().moveCells).toContainEqual({
      cell: step,
      cost: 1,
      legal: true,
    });
    expect(turn.execute({ kind: 'move', cell: step })).toBe(true);
    expect(map.slotAt(step)).toBe(actor.slot);
  });
});

it('opens Attack only for a direct foe and targets the grid occupant of an overlapping cell', () => {
  const { actor, ally, foe, distant, memory, map, options, turn, actions } =
    fixture();
  const splash = { x: 3, y: 2 };
  memory.w8(0x407881, 4);
  memory.w8(0x406235 + 4, 0x61);
  foe.position = { x: 4, y: 2 };
  map.rebuildOccupancy();

  expect(options().attackCells).toEqual([]);
  expect(turn.execute({ kind: 'attack', cell: splash })).toBe(false);

  distant.position = step;
  ally.position = step;
  map.rebuildOccupancy();
  expect(options().attackCells).toContainEqual(splash);
  expect(options().attackOccupants).toEqual([
    { cell: step, slot: distant.slot },
  ]);
  const attack = vi
    .spyOn(actions, 'attackCommand')
    .mockImplementation(() => {});
  expect(turn.execute({ kind: 'attack', cell: splash })).toBe(true);
  expect(attack).toHaveBeenCalledWith(actor, foe, false);
});

it('applies turn-start buff auras to diagonal allies in the battle range', () => {
  const {
    game,
    rules,
    movement,
    actions,
    strategies,
    actor,
    ally,
    foe,
    distant,
  } = fixture();
  distant.kind = actor.kind;
  for (const unit of [actor, ally, foe, distant]) unit.setBuff(1, 3);
  vi.spyOn(movement.effects, 'query').mockImplementation((unit, skill) =>
    unit.slot === actor.slot && skill === 0x97 ? 1 << 1 : 0,
  );

  game.memory.w8(0x497af8 + 0xd, ally.slot);
  new BattlePhaseUpkeep(game, rules, movement, actions, strategies).side(0);

  expect([actor, ally, foe, distant].map((unit) => unit.buff(1))).toEqual([
    3, 6, 3, 3,
  ]);
  expect(game.memory.r8(0x497af8 + 0xd)).toBe(0xff);
});

it('cures ailments with a health aura from a diagonal ally', () => {
  const { game, rules, movement, actions, strategies, actor, ally, foe } =
    fixture();
  actor.setStatusTurns(1, 2);
  foe.setStatusTurns(1, 2);
  vi.spyOn(movement.effects, 'query').mockImplementation(
    (unit, skill, effect) =>
      Number(unit.slot === ally.slot && skill === 0x64 && effect === 0x7b),
  );
  const upkeep = new BattlePhaseUpkeep(
    game,
    rules,
    movement,
    actions,
    strategies,
  );

  upkeep.side(0);
  upkeep.side(1);

  expect(actor.status).toBe(0);
  expect(foe.statusTurns(1)).toBe(1);
});

it.each([1 << 1, 0x3f])(
  'focuses only individual automatic upkeep buffs for mask %i',
  (mask) => {
    const { game, rules, movement, actions, strategies, motions, foe } =
      fixture();
    game.variables.setEv(4087, 0);
    foe.setBuff(1, 3);
    vi.spyOn(movement.effects, 'query').mockImplementation((unit, skill) =>
      unit.slot === foe.slot && skill === 0x90 ? mask : 0,
    );

    new BattlePhaseUpkeep(game, rules, movement, actions, strategies).side(1);

    expect(foe.buff(1)).toBe(6);
    expect(motions.take().filter(({ kind }) => kind === 'camera')).toEqual(
      mask === 0x3f
        ? []
        : [{ kind: 'camera', mode: 'attribute', cell: foe.position }],
    );
  },
);

describe('player equipment exchange', () => {
  it('swaps the complete weapon records after moving and spends the acting unit only', () => {
    const { memory, actor, ally, person, partner, foe, turn, options } =
      fixture();
    const weapon = { id: 0, level: 4, exp: 91 };
    const other = { id: 1, level: 2, exp: 31 };
    person.setEquipment(0, weapon);
    partner.setEquipment(0, other);
    // The generic Godot cell_check rejects occupied cells. Exchange uses the
    // occupied same-side targets defined by cmd_exchange.
    expect(options().exchange?.[0].cells).toEqual([ally.position]);
    expect(turn.execute({ kind: 'move', cell: step })).toBe(true);
    expect(turn.execute({ kind: 'exchange', id: 0, cell: foe.position })).toBe(
      false,
    );
    expect(turn.execute({ kind: 'exchange', id: 0, cell: ally.position })).toBe(
      true,
    );
    expect(person.equipment(0)).toEqual(other);
    expect(partner.equipment(0)).toEqual(weapon);
    expect(actor.flags & 6).toBe(6);
    expect(ally.flags & 6).toBe(0);
    expect(turn.needsCheckpoint).toBe(true);
    expect([
      memory.r8(LAST_ACTION),
      memory.r8(WALKED),
      memory.r8(STRATEGY_ITEM),
    ]).toEqual([7, 0, 0]);
  });

  it('moves armour into an empty slot and clears the vacated raw level and EXP', () => {
    const { memory, ally, person, partner, turn } = fixture();
    const armour = { id: 3, level: 3, exp: 30 };
    person.setEquipment(1, armour);
    expect(turn.execute({ kind: 'exchange', id: 1, cell: ally.position })).toBe(
      true,
    );
    expect(partner.equipment(1)).toEqual(armour);
    expect(memory.slice(person.address + 0x31, 3)).toEqual(
      Uint8Array.of(255, 255, 255),
    );
  });

  it('changes accessory IDs while retaining adjacent raw record bytes', () => {
    const { memory, ally, person, partner, turn } = fixture();
    memory.write(person.address + 0x34, Uint8Array.of(4, 1, 2));
    memory.write(partner.address + 0x34, Uint8Array.of(5, 3, 4));
    expect(turn.execute({ kind: 'exchange', id: 2, cell: ally.position })).toBe(
      true,
    );
    expect(memory.slice(person.address + 0x34, 3)).toEqual(
      Uint8Array.of(5, 1, 2),
    );
    expect(memory.slice(partner.address + 0x34, 3)).toEqual(
      Uint8Array.of(4, 3, 4),
    );
  });

  it('checks locks, camp restrictions and compatibility and rolls back a cancelled move', () => {
    const { memory, variables, actor, ally, person, partner, turn, options } =
      fixture();
    const weapon = { id: 0, level: 4, exp: 91 };
    person.setEquipment(0, weapon);
    memory.w8(EXCHANGE_LOCK + actor.slot, 1);
    expect(options().exchange).toBeUndefined();
    memory.w8(EXCHANGE_LOCK + actor.slot, 0);
    memory.w8(EXCHANGE_LOCK + ally.slot, 1);
    expect(options().exchange?.[0].cells).toEqual([]);
    memory.w8(EXCHANGE_LOCK + ally.slot, 0);
    ally.kind = 1;
    expect(options().exchange).toBeUndefined();
    variables.setEv(4052, 4);
    expect(options().exchange?.[0].cells).toEqual([ally.position]);
    partner.setEquipment(0, { id: 2, level: 4, exp: 91 });
    expect(options().exchange?.[0].cells).toEqual([]);
    expect(turn.execute({ kind: 'move', cell: step })).toBe(true);
    expect(turn.execute({ kind: 'exchange', id: 0, cell: ally.position })).toBe(
      false,
    );
    expect(turn.execute({ kind: 'exchange', id: 3, cell: ally.position })).toBe(
      false,
    );
    expect([actor.position, actor.flags & 6, memory.r8(LAST_ACTION)]).toEqual([
      step,
      4,
      255,
    ]);
    expect(turn.execute({ kind: 'cancel' })).toBe(true);
    expect([
      actor.position,
      actor.facing,
      actor.flags & 6,
      memory.r8(WALKED),
    ]).toEqual([origin, 1, 0, 0]);
    expect(person.equipment(0)).toEqual(weapon);
    expect(partner.equipment(0)?.id).toBe(2);
  });
});

describe('player siege', () => {
  it('is disabled with the shipped family row and rejects a direct command', () => {
    const { actor, foe, turn, options, memory, motions } = fixture();
    expect(options().siegeCells).toEqual([]);
    expect(turn.execute({ kind: 'siege', cell: foe.position })).toBe(false);
    expect([
      actor.flags,
      memory.r8(LAST_ACTION),
      memory.r16(ATTACK_MODE),
    ]).toEqual([0, 255, 0]);
    expect(motions.take()).toEqual([]);
  });

  it('requires a live enemy and a helper whose actual range reaches it', () => {
    const { actor, ally, foe, distant, turn, options, memory, motions } =
      fixture();
    memory.w8(0x4d20c0 + 7 * 40 + 1, 0);
    ally.acted = true;
    expect(options().siegeCells).toEqual([]);
    ally.acted = false;
    ally.setStatusTurns(2, 1);
    expect(options().siegeCells).toEqual([]);
    ally.setStatusTurns(2, 0);
    ally.position = { x: 4, y: 1 };
    expect(options().siegeCells).toEqual([]);
    ally.position = { x: 3, y: 1 };
    expect(options().siegeCells).toEqual([foe.position]);
    expect(turn.execute({ kind: 'siege', cell: distant.position })).toBe(false);
    expect(turn.execute({ kind: 'siege', cell: foe.position })).toBe(true);
    expect([actor.flags & 6, ally.flags & 6]).toEqual([6, 6]);
    expect([
      memory.r8(LAST_ACTION),
      memory.r16(ATTACK_MODE),
      memory.r8(0x500e9c),
      memory.r8(0x500e9d),
    ]).toEqual([6, 0, 1, ally.slot]);
    expect(
      motions
        .take()
        .filter((motion) => motion.kind === 'strike')
        .map(({ attacker }) => attacker.slot),
    ).toEqual(expect.arrayContaining([actor.slot, ally.slot]));
  });
});

describe('player special attacks', () => {
  it('uses the learned skill range and cost, and records the attack motion', () => {
    const {
      actor,
      foe,
      distant,
      person,
      turn,
      options,
      memory,
      motions,
      actions,
    } = fixture();
    const attack = vi.spyOn(actions, 'attack');
    expect(
      options().skills?.choices.map(({ id, cells }) => [id, cells]),
    ).toEqual([
      [0, [foe.position]],
      [1, [distant.position]],
    ]);
    expect(memory.r16(ATTACK_MODE)).toBe(0);
    expect(turn.execute({ kind: 'skill', id: 1, cell: foe.position })).toBe(
      false,
    );
    expect(turn.execute({ kind: 'skill', id: 2, cell: distant.position })).toBe(
      false,
    );
    expect(person.sp).toBe(160);
    expect(turn.execute({ kind: 'skill', id: 1, cell: distant.position })).toBe(
      true,
    );
    expect(attack).toHaveBeenCalledWith(actor, distant, false);
    expect(person.sp).toBe(80);
    expect(actor.buff(0)).toBe(3);
    expect([
      actor.flags & 6,
      memory.r8(LAST_ACTION),
      memory.r16(ATTACK_MODE),
    ]).toEqual([6, 5, 0]);
    expect(motions.take()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'strike',
          attacker: expect.objectContaining({ slot: actor.slot }),
          target: expect.objectContaining({ slot: distant.slot }),
        }),
      ]),
    );
  });

  it('rejects insufficient SP, sealed and script-disabled commands with no state changes', () => {
    const { actor, variables, foe, turn, options, person, memory, motions } =
      fixture();
    person.sp = 79;
    expect(
      options().skills?.choices.every(({ affordable }) => !affordable),
    ).toBe(true);
    expect(turn.execute({ kind: 'skill', id: 0, cell: foe.position })).toBe(
      false,
    );
    person.sp = 160;
    actor.setStatusTurns(1, 1);
    expect(options().skills).toMatchObject({ sealed: true, choices: [] });
    expect(turn.execute({ kind: 'skill', id: 0, cell: foe.position })).toBe(
      false,
    );
    actor.setStatusTurns(1, 0);
    variables.setEv(4059, 1);
    expect(options().skills).toBeUndefined();
    expect(turn.execute({ kind: 'skill', id: 0, cell: foe.position })).toBe(
      false,
    );
    expect([
      actor.flags,
      person.sp,
      memory.r8(LAST_ACTION),
      memory.r16(ATTACK_MODE),
    ]).toEqual([0, 160, 255, 0]);
    expect(motions.take()).toEqual([]);
  });

  it('uses an immediate family skill in battle and only the family physical row in training', () => {
    const {
      memory,
      variables,
      actor,
      ally,
      foe,
      person,
      turn,
      options,
      motions,
    } = fixture();
    memory.w8(0x4d20c0 + 8 * 40, 2);
    variables.setEv(4087, 1);
    expect(options().skills).toMatchObject({
      family: false,
      choices: [{ id: 81, cost: 120, cells: [foe.position] }],
    });
    expect(turn.execute({ kind: 'skill' })).toBe(false);
    expect(turn.execute({ kind: 'skill', id: 0, cell: foe.position })).toBe(
      false,
    );
    variables.setEv(4087, 0);
    expect(options().skills).toMatchObject({ family: true, choices: [] });
    expect(turn.execute({ kind: 'skill', id: 81, cell: foe.position })).toBe(
      false,
    );
    expect(turn.execute({ kind: 'skill' })).toBe(true);
    expect([
      actor.flags & 6,
      ally.buff(0),
      person.sp,
      memory.r8(LAST_ACTION),
    ]).toEqual([6, 6, 40, 5]);
    expect(motions.take()).toEqual([
      expect.objectContaining({
        kind: 'strategy-popup',
        text: '歷精圖治',
        family: true,
      }),
      expect.objectContaining({
        kind: 'strategy',
        meff: 0x11,
        followupMeff: 0x26,
      }),
    ]);
  });

  it('executes the family skill as a physical attack in training', () => {
    const { memory, variables, actor, foe, person, turn, actions } = fixture();
    const attack = vi.spyOn(actions, 'attack');
    memory.w8(0x4d20c0 + 8 * 40, 2);
    variables.setEv(4087, 1);
    expect(turn.execute({ kind: 'skill', id: 81, cell: foe.position })).toBe(
      true,
    );
    expect(attack).toHaveBeenCalledWith(actor, foe, false);
    expect([
      person.sp,
      memory.r8(LAST_ACTION),
      memory.r16(ATTACK_MODE),
    ]).toEqual([40, 5, 0]);
  });
});
