import { learnStrategy } from '../../../assets/scripts/core/xingai/eex/handlers/extensions';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PackageContent } from '../../../assets/scripts/adapters/xingai/content/package-content';
import { createCampaignSession } from '../../../assets/scripts/application/xingai/session/campaign';
import { battleBoardSnapshot } from '../../../assets/scripts/application/xingai/session/battle-board';
import { PhysicalBattleAi } from '../../../assets/scripts/core/xingai/battle/ai/physical';
import type {
  BattleTurnCommand,
  SessionUpdate,
} from '../../../assets/scripts/application/xingai/session/session';
import { CampaignSaveController } from '../../../assets/scripts/application/xingai/storage/campaign-save-controller';
import { AUTOSAVE_SLOT } from '../../../assets/scripts/application/xingai/storage/campaign-slots';
import {
  BattleMap,
  decodeBattleMap,
  EMPTY_MAP_CELL,
} from '../../../assets/scripts/core/xingai/battle/map/map';
import {
  FORCED_MOVE,
  type BattleFamily,
} from '../../../assets/scripts/core/xingai/battle/map/terrain';
import {
  BATTLE_STATE,
  maximumResource,
} from '../../../assets/scripts/core/xingai/battle/map/deployment';
import { BattleMovement } from '../../../assets/scripts/core/xingai/battle/map/movement';
import type {
  BattleResultEvent,
  ObserveBattleResult,
} from '../../../assets/scripts/core/xingai/battle/results';
import { BattleActions } from '../../../assets/scripts/core/xingai/battle/rules/actions';
import {
  ATTACK_MODE,
  type BattleSkill,
} from '../../../assets/scripts/core/xingai/battle/rules/skills';
import { BattleStrategies } from '../../../assets/scripts/core/xingai/battle/rules/strategies';
import type { BattleMotion } from '../../../assets/scripts/core/xingai/battle/turns/motion';
import {
  BattleTurnPhases,
  type BattleAiTurn,
} from '../../../assets/scripts/core/xingai/battle/turns/phases';
import { BattlePlayerTurn } from '../../../assets/scripts/core/xingai/battle/turns/player';
import type {
  EexClass,
  EexItem,
} from '../../../assets/scripts/core/xingai/eex/handlers/party';
import type {
  CommonEexProtocol,
  CommonInputReply,
} from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import type { EexReply } from '../../../assets/scripts/core/xingai/eex/machine/host';
import { checksum } from '../../../assets/scripts/core/xingai/save/bytes';
import {
  CampaignSave,
  type EncodedCampaignSave,
} from '../../../assets/scripts/core/xingai/save/campaign-slot';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import {
  IMAGE_SIZE,
  MAP_BUFFER,
  PAGE_SIZE,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { XingaiMemory } from '../../../assets/scripts/core/xingai/state/memory/memory';
import {
  GS,
  MAP_OCCUPANCY_OFFSET,
  NO_PERSON,
  SORTIE_FORCED,
  SORTIE_LIST,
  SORTIE_PENDING,
  SORTIE_RING,
  UNIT_COUNT,
} from '../../../assets/scripts/core/xingai/state/records/layout';
import { observeCampaignBattle } from './support/battle-observer';

const resources = process.env.XINGAI_PACKAGE_RESOURCES ?? 'assets/resources';
const installed = existsSync(join(resources, 'xingai/boot.json'));
const browserSave = process.env.XINGAI_S000_BROWSER_SAVE;

it.skipIf(!installed || !browserSave)(
  'cold-restores the round 3 S_000 save from the Chrome main route',
  async () => {
    const { body, summary } = JSON.parse(await readFile(browserSave!, 'utf8'));
    const saved = JSON.parse(JSON.parse(body).payload);
    expect(saved.summary).toEqual(JSON.parse(summary));
    const pack = await PackageContent.open({
      async loadJson(path) {
        return JSON.parse(
          await readFile(join(resources, path + '.json'), 'utf8'),
        );
      },
      async loadBuffer(path) {
        return {
          bytes: Uint8Array.from(
            await readFile(join(resources, path + '.bin')),
          ),
          release() {},
        };
      },
    });
    let current: SessionUpdate<CommonEexProtocol> | undefined;
    const session = createCampaignSession(pack, (update) => {
      current = update;
    });
    try {
      expect(await session.restoreCheckpoint(body)).toBe(saved.playTime);
      expect(current?.phase).toMatchObject({
        kind: 'battle-turn',
        location: { file: 'S_000.eex', scene: 1 },
        turn: { selectable: [0] },
      });
      expect(current?.board).toMatchObject({
        map: { id: 0 },
        round: 3,
        phase: 'player',
        units: expect.arrayContaining([
          expect.objectContaining({ slot: 0, cell: { x: 9, y: 1 } }),
          expect.objectContaining({ slot: 60, cell: { x: 9, y: 11 } }),
          expect.objectContaining({ slot: 61, cell: { x: 10, y: 11 } }),
        ]),
      });
      const recaptured = session.captureCheckpoint({
        savedAt: saved.summary.savedAt,
        playTime: saved.playTime,
      });
      expect(recaptured).toBeDefined();
      const restored = JSON.parse(JSON.parse(recaptured!.body).payload);
      expect(restored.memory).toEqual(saved.memory);
      expect(restored.random).toEqual(saved.random);
    } finally {
      session.returnToTitle();
    }
  },
);

function physicalHookFixture(
  observeResult?: ObserveBattleResult,
  observeMotion?: (motion: BattleMotion) => void,
) {
  const state = new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [],
    shops: [],
  });
  const rules = {
    classes: new Map(),
    items: new Map(),
    skills: [] as BattleSkill[],
    texts: [] as (string | null)[],
    families: new Map([
      [0, { id: 0, terrain_effect: [100, 150], move_cost: [1, 1] }],
    ]),
  };
  const movement = new BattleMovement(state, rules);
  movement.map.load({
    id: 0,
    width: 3,
    height: 1,
    imageKey: '',
    terrain: new Uint8Array(3),
  });
  const a = state.unit(0);
  const d = state.unit(60);
  for (const [x, unit] of [a, d].entries()) {
    unit.personId = x;
    unit.state = 2;
    unit.kind = x * 2;
    unit.position = { x, y: 0 };
    unit.hp = 60;
    unit.mp = 10;
    state.person(x).setStat(3, 10);
    state.person(x).setStat(4, 10);
  }
  movement.map.rebuildOccupancy();
  state.memory.w8(0x4cb6bf, 1);
  state.variables.setEv(4077, 2);
  const skills = new Map<number, number>([[0x16, 5]]);
  vi.spyOn(movement.effects, 'query').mockImplementation((unit, skill) => {
    if (skill === 0x5d && unit.slot !== a.slot) return 0;
    if ((skill === 0x5e || skill === 0x5f) && unit.slot !== d.slot) return 0;
    return skills.get(skill) ?? 0;
  });
  const physicalRange = vi
    .spyOn(movement, 'attackRange')
    .mockImplementation((unit) => [
      unit.slot === a.slot ? d.position : a.position,
    ]);
  const draw = vi
    .spyOn(state.random, 'draw')
    .mockImplementation((bound) => bound - 1);
  const observed: [number, number, number, number][] = [];
  const strategies = {
    canCast: vi.fn((unit: typeof a) => !unit.statusTurns(1) && unit.mp >= 3),
    rangeCode: vi.fn(() => 10),
    castAt: vi.fn((caster: typeof a, target: typeof a, spell: number) => {
      observed.push([caster.slot, target.slot, spell, target.hp]);
      draw(100, 'test-strategy-cast');
      caster.mp -= 3;
      return { performed: true, mpCost: 3, targets: [] };
    }),
  };
  const actions = new BattleActions(
    state,
    rules,
    movement,
    {},
    strategies,
    observeMotion,
    observeResult,
  );
  return {
    state,
    rules,
    movement,
    a,
    d,
    skills,
    actions,
    draw,
    observed,
    strategies,
    physicalRange,
  };
}

it('keeps overlapping sprites but resolves a board click by grid occupancy', () => {
  const { state, a, d, rules } = physicalHookFixture();
  a.position = d.position;
  const board = battleBoardSnapshot(
    state,
    { id: 0, imageKey: '', width: 3, height: 1 },
    rules,
  );
  expect(
    board.units.map(({ slot, occupiesCell }) => [slot, occupiesCell]),
  ).toEqual([
    [a.slot, true],
    [d.slot, false],
  ]);
});

it('only selects a unit while its cell points to that slot', () => {
  const { state, a, d, movement, rules, actions } = physicalHookFixture();
  const turn = new BattlePlayerTurn(state, rules, movement, actions);
  a.ai = 7;
  const select = { kind: 'select', slot: a.slot } as const;
  expect(turn.options().selectable).toContain(a.slot);
  for (const position of [a.position, d.position]) {
    d.position = position;
    expect(turn.options().selectable).not.toContain(a.slot);
    expect(turn.execute(select)).toBe(false);
  }
  movement.map.rebuildOccupancy();
  expect(turn.options().selectable).toContain(a.slot);
  expect(turn.execute(select)).toBe(true);
  expect(turn.options().selection?.destinationChosen).toBeUndefined();
  expect(turn.execute({ kind: 'move', cell: a.position })).toBe(true);
  expect(turn.options().selection?.destinationChosen).toBe(true);
  expect(a.moved).toBe(false);
});

it.each([
  [6, 0, 1, false, '末將有辱使命。', true],
  [48, 0, 1, false, '撤！', true],
  [49, 0, 1, false, 'outside table', false],
  [6, 0, 0, false, 'disabled', false],
  [6, 1, 1, false, 'ally', false],
  [6, 0, 1, true, 'silent', false],
  [6, 0, 1, false, '', false],
] as const)(
  'presents the native retreat line before removal for person %i, kind %i, flag %i, silent %s',
  (person, kind, flag, silent, text, speaks) => {
    const motions: BattleMotion[] = [];
    const { a, actions, rules, draw } = physicalHookFixture(
      undefined,
      (motion) => motions.push(motion),
    );
    a.personId = person;
    a.kind = kind;
    a.setByte(0x1f, flag);
    a.hp = 0;
    rules.texts[0x99a + person] = text;
    actions.retreat(a, silent);
    actions.retreat(a, silent);
    expect(motions.map((m) => m.kind)).toEqual(
      speaks ? ['retreat-dialogue', 'retreat'] : ['retreat'],
    );
    if (speaks)
      expect(motions[0]).toMatchObject({
        speaker: person,
        cell: { x: 0, y: 0 },
        text,
        slot: a.slot,
      });
    expect(draw).not.toHaveBeenCalled();
  },
);

it.each([
  { person: 32, index: 720, skip: false, disabled: false, variant: false },
  { person: 4, index: 729, skip: false, disabled: false, variant: true },
  { person: 4, index: 729, skip: true, disabled: false, variant: true },
  { person: 4, index: 729, skip: false, disabled: true, variant: false },
])(
  'emits physical critical dialogue for person $person with skip animation $skip and dialogue disabled $disabled',
  ({ person, index, skip, disabled, variant }) => {
    const motions: BattleMotion[] = [];
    const { state, a, d, rules, movement, actions, draw } = physicalHookFixture(
      undefined,
      (motion) => motions.push(motion),
    );
    a.personId = person;
    a.ai = 7;
    state.memory.w8(state.person(person).address + 0x26, 2);
    state.memory.w8(0x501a75, Number(skip));
    state.memory.w8(0x501a76, Number(disabled));
    rules.texts[index] = 'Critical line';
    draw.mockImplementation((bound, purpose) => {
      if (
        purpose === 'physical-critical' ||
        purpose === 'physical-critical-line'
      )
        return 0;
      return bound - 1;
    });
    d.hp = 1;

    const turn = new BattlePlayerTurn(state, rules, movement, actions);
    expect(turn.execute({ kind: 'select', slot: a.slot })).toBe(true);
    expect(turn.execute({ kind: 'attack', cell: d.position })).toBe(true);
    expect(draw.mock.calls).toContainEqual([100, 'physical-critical']);
    expect(
      draw.mock.calls.filter(([, purpose]) =>
        purpose?.startsWith('physical-critical-line'),
      ),
    ).toEqual(
      disabled
        ? []
        : [
            [100, 'physical-critical-line'],
            ...(variant ? [[3, 'physical-critical-line-variant']] : []),
          ],
    );
    expect(motions.map(({ kind }) => kind)).toEqual([
      'camera',
      ...(disabled ? [] : ['critical-dialogue']),
      ...(skip ? [] : ['strike']),
    ]);
    expect(motions[0]).toEqual({
      kind: 'camera',
      cell: a.position,
      mode: 'ensure-visible',
    });
    if (!disabled)
      expect(motions[1]).toEqual({
        kind: 'critical-dialogue',
        slot: a.slot,
        speaker: person,
        cell: a.position,
        text: 'Critical line',
        focus: true,
      });
  },
);

function strategyDamageFixture(observeMotion?: (motion: BattleMotion) => void) {
  const { state, rules, movement, a, d, skills, draw } = physicalHookFixture();
  const { memory } = state;
  state.person(a.personId).level = 5;
  state.person(a.personId).setStat(2, 80);
  state.person(d.personId).setStat(2, 20);
  memory.w8(0x43c126, 10);
  memory.w8(0x4d20c0 + 6 * 40, 100);
  memory.w8(0x4d14e0 + 4 * 144, 100);
  memory.w8(0x4d14e0 + 6 * 144, 100);
  const scriptedMove = vi.fn();
  const strategies = new BattleStrategies(
    state,
    rules,
    [
      {
        id: 0,
        name: 'Damage',
        effect: 4,
        effect_name: '',
        target: 0,
        range: 0,
        area: 0,
        mp: 0,
        anim: 0,
        learn_level_by_class: {},
        description: '',
        mimic_pierce: 0,
        effect_index: 0,
        ai_use_battle: 0,
        ai_use_training: 0,
        hit_cap: 100,
        learn_group: 0,
        damage_coef: 100,
        damage_kind: 0,
        meff: 0,
        mcall: 0,
      },
    ],
    movement,
    { scriptedMove },
    observeMotion,
  );
  return {
    state,
    rules,
    movement,
    strategies,
    a,
    d,
    skills,
    draw,
    scriptedMove,
  };
}

it('records a player strategy with its caster facing the selected cell', () => {
  const { state, rules, movement, strategies, a, d } = strategyDamageFixture();
  state.memory.w32(0x4d1400, 0x4d8000);
  state.memory.write(0x4d8000, Uint8Array.of(1, 0, 0xff, 0xff));
  a.ai = 7;
  a.facing = 3;
  state.memory.w16(0x507800, 0xffff);
  learnStrategy(state.memory, 0, a.personId, 1);
  const turn = new BattlePlayerTurn(
    state,
    rules,
    movement,
    undefined,
    strategies,
  );
  expect(turn.execute({ kind: 'select', slot: a.slot })).toBe(true);
  expect(turn.execute({ kind: 'move', cell: a.position })).toBe(true);
  const facingAtCapture: number[] = [];
  const { checkpoints } = observeCampaignBattle(() => {
    facingAtCapture.push(a.facing);
    return state;
  });
  const casts = () => checkpoints.filter(({ kind }) => kind === 'cast');

  try {
    expect(turn.execute({ kind: 'strategy', id: 0, cell: d.position })).toBe(
      true,
    );
    expect(facingAtCapture[0]).toBe(1);
    expect(casts()).toMatchObject([
      { data: { slot: a.slot, strategy: 0, cell: [1, 0], presetTarget: 255 } },
    ]);
    expect(turn.options().selection).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
  }
});

it.each([
  {
    training: false,
    noIntro: false,
    skipAnimation: false,
    expected: ['strategy-popup', 'strategy'],
  },
  {
    training: true,
    noIntro: false,
    skipAnimation: false,
    expected: ['strategy-intro', 'strategy'],
  },
  {
    training: false,
    noIntro: true,
    skipAnimation: false,
    expected: ['strategy'],
  },
  { training: false, noIntro: false, skipAnimation: true, expected: [] },
])(
  'publishes the authored strategy intro before the hit (training $training, no intro $noIntro, skip animation $skipAnimation)',
  ({ training, noIntro, skipAnimation, expected }) => {
    const motions: BattleMotion[] = [];
    const { state, strategies, a, d } = strategyDamageFixture((motion) =>
      motions.push(motion),
    );
    state.variables.setEv(4087, Number(training));
    state.memory.w8(0x500e9b, Number(noIntro));
    state.memory.w8(0x501a75, Number(skipAnimation));
    expect(strategies.castAt(a, d, 0).performed).toBe(true);
    expect(motions.map(({ kind }) => kind)).toEqual(expected);
    if (motions[0]?.kind === 'strategy-popup')
      expect(motions[0]).toMatchObject({
        text: 'Damage',
        intro: { focus: d.position },
      });
  },
);

it('scores strategy damage with unscaled spirit on a terrain bonus tile', () => {
  const { movement, strategies, a, d } = strategyDamageFixture();
  movement.map.setTerrain(d.position, 1);
  expect(movement.terrainProfile(d, 1).effect).toBe(150);
  expect(
    strategies.scoreDamage(a, d, 0, 100, {
      base: new Map(),
      criticalRate: new Map(),
      spiritDifference: new Map(),
    }),
  ).toBe(40);
});

it('clears the preset byte after a strategy checks a chosen target', () => {
  const { state, strategies, a, d } = strategyDamageFixture();
  state.memory.w32(0x4d1400, 0x4d8000);
  state.memory.write(0x4d8000, Uint8Array.of(1, 0, 0xff, 0xff));

  expect(strategies.castAt(a, d, 0).performed).toBe(true);
  expect(state.memory.r8(0x497afa)).toBe(d.slot);
  expect(strategies.cast(a, 0, d.position).performed).toBe(true);
  expect(state.memory.r8(0x497afa)).toBe(0);
});

it('prioritizes a paralyzed enemy for physical attacks', () => {
  const { state, rules, movement, a, d } = physicalHookFixture();
  const other = state.unit(61);
  a.ai = 2;
  a.position = { x: 1, y: 0 };
  d.position = { x: 0, y: 0 };
  other.position = { x: 2, y: 0 };
  other.personId = 2;
  other.kind = d.kind;
  other.state = d.state;
  other.hp = d.hp;
  movement.map.rebuildOccupancy();
  state.memory.w32(0x4d1400, 0x4d8000);
  state.memory.write(0x4d8000, Uint8Array.of(1, 0, 0xff, 0xff));
  const preview = vi
    .spyOn(BattleActions.prototype, 'previewPhysical')
    .mockReturnValue({ damage: 30, rawDamage: 30, hit: true });
  const ai = new PhysicalBattleAi();
  const decide = () =>
    ai.decide(
      {
        phase: 'ally',
        round: 1,
        pass: 0,
        slot: a.slot,
        position: a.position,
        moveCells: [],
        attackCells: [],
      },
      { state, rules, strategies: [] },
    );

  try {
    expect(decide()).toMatchObject({ kind: 'attack', cell: d.position });
    d.setStatusTurns(1, 1);
    other.setStatusTurns(0, 1);
    expect(decide()).toMatchObject({ kind: 'attack', cell: other.position });
  } finally {
    preview.mockRestore();
  }
});

it('records when active AI finds a target within its movement range', () => {
  const { state, rules, a, d } = physicalHookFixture();
  d.position = { x: 2, y: 0 };
  a.ai = 1;
  a.point2 = { x: 0xff, y: 0xff };
  state.memory.w32(0x4d1400, 0x4d8000);
  state.memory.write(0x4d8000, Uint8Array.of(1, 0, 0xff, 0xff));
  const ai = new PhysicalBattleAi();

  ai.decide(
    {
      phase: 'ally',
      round: 1,
      pass: 0,
      slot: a.slot,
      position: a.position,
      moveCells: [],
      attackCells: [],
    },
    { state, rules, strategies: [] },
  );

  expect(state.memory.r32(0x4b2c1c)).toBe(1);
});

it.each([
  { kind: 1, blocked: true, expected: { kind: 'move', cell: { x: 3, y: 0 } } },
  { kind: 0, blocked: true, expected: { kind: 'pass' } },
  { kind: 5, blocked: true, expected: { kind: 'pass' } },
  { kind: 1, blocked: false, expected: { kind: 'move', cell: { x: 7, y: 0 } } },
])(
  'chooses an approach for kind $kind with enemy origin blocked=$blocked',
  ({ kind, blocked, expected }) => {
    const { state, rules, movement, a, d } = physicalHookFixture();
    const terrain = new Uint8Array(13);
    terrain[12] = Number(blocked);
    rules.families.set(0, {
      id: 0,
      terrain_effect: [100, 100],
      move_cost: [1, 255],
    });
    movement.map.load({ id: 0, width: 13, height: 1, imageKey: '', terrain });
    const ally = state.unit(29);
    ally.personId = 2;
    ally.kind = kind;
    ally.ai = 1;
    ally.state = a.state;
    ally.hp = 100;
    ally.position = { x: 5, y: 0 };
    ally.point2 = { x: 0xff, y: 0xff };
    d.position = { x: 12, y: 0 };
    movement.map.rebuildOccupancy();
    state.memory.w32(0x4d1400, 0x4d8000);
    state.memory.write(0x4d8000, Uint8Array.of(1, 0, 0xff, 0xff));
    const seed = state.random.seed;

    expect(
      new PhysicalBattleAi().decide(
        {
          phase: 'ally',
          round: 9,
          pass: 0,
          slot: ally.slot,
          position: ally.position,
          moveCells: [],
          attackCells: [],
        },
        { state, rules, strategies: [] },
      ),
    ).toEqual(expected);
    expect(state.random.seed).toBe(seed);
  },
);

it.each(['aiSpecialAttack', 'playerSpecialAttack'] as const)(
  'announces the skill before the first strike in %s',
  (method) => {
    const motions: BattleMotion[] = [];
    const { state, rules, movement, a, d, actions } = physicalHookFixture(
      undefined,
      (motion) => motions.push(motion),
    );
    rules.skills.push({
      name: '重击',
      range_code: 0,
      pierce_shape: 0,
      sp_cost: 8,
      value: 0,
    });
    state.person(a.personId).sp = 20;
    state.memory.w16(ATTACK_MODE, 2);
    actions[method](a, d, new BattleStrategies(state, rules, [], movement));
    expect(motions[0]).toEqual({
      kind: 'skill-message',
      slot: a.slot,
      message: { text: '重击', style: 2 },
    });
    expect(motions.filter(({ kind }) => kind === 'skill-message')).toHaveLength(
      1,
    );
    expect(motions).toContainEqual(
      expect.objectContaining({ kind: 'strike', critical: true }),
    );
    expect(state.person(a.personId).sp).toBe(12);
  },
);

it.each([false, true])(
  'walks the planned AI path with rapid move %s',
  (rapid) => {
    const { state, rules, a, d } = physicalHookFixture();
    const destination = { x: 1, y: 0 };
    d.position = { x: 2, y: 0 };
    a.ai = 1;
    state.memory.w8(BATTLE_STATE + 3, 2);
    state.memory.w8(0x501a79, Number(rapid));
    const phases = new BattleTurnPhases(state, rules, {
      decide: () => ({ kind: 'move', cell: destination }),
    });
    try {
      expect(phases.next()).toBe('checkpoint');
      for (let index = 0; index < 3; index++) {
        expect(phases.needsCheckpoint).toBe(true);
        phases.finishCheckpoint();
      }
      expect(phases.current).toBe('ai-actor');
      phases.next();
      expect(a.position).toEqual(destination);
      expect(state.memory.r8(MAP_BUFFER + 0x1900)).toBe(rapid ? 1 : 0xff);
      expect(phases.takeMotions()).not.toContainEqual({
        kind: 'camera',
        mode: 'ensure-visible',
        cell: destination,
      });
      phases.finishCheckpoint();
      expect(phases.current).toBe('checkpoint');
      expect(phases.takeMotions()).toContainEqual({
        kind: 'camera',
        mode: 'ensure-visible',
        cell: destination,
      });
    } finally {
      phases.close();
    }
  },
);

it.each([false, true])(
  'resolves AI attacks against post-walk occupancy with a fallback target: %s',
  (fallback) => {
    const { state, rules, movement, a, d } = physicalHookFixture();
    movement.map.load({
      id: 0,
      width: 5,
      height: 1,
      imageKey: '',
      terrain: new Uint8Array(5),
    });
    if (fallback) {
      for (const [slot, x] of [
        [61, 3],
        [62, 4],
      ]) {
        const enemy = state.unit(slot);
        enemy.personId = slot;
        enemy.kind = d.kind;
        enemy.state = 2;
        enemy.position = { x, y: 0 };
        enemy.hp = 60;
      }
    }
    movement.map.rebuildOccupancy();
    state.memory.w8(FORCED_MOVE, 1);
    state.memory.w8(BATTLE_STATE + 3, 2);
    state.memory.w32(0x4d1400, 0x4d8000);
    state.memory.write(0x4d8000, Uint8Array.of(1, 0, 2, 0, 0xff, 0xff));
    a.ai = 1;
    const destination = { x: 2, y: 0 };
    const phases = new BattleTurnPhases(state, rules, {
      decide: () => ({ kind: 'attack', cell: d.position, move: destination }),
    });
    const attack = vi
      .spyOn(BattleActions.prototype, 'aiSpecialAttack')
      .mockReturnValue([]);
    try {
      expect(phases.next()).toBe('checkpoint');
      for (let index = 0; index < 3; index++) phases.finishCheckpoint();
      expect(phases.current).toBe('ai-actor');
      phases.next();
      expect(a.position).toEqual(destination);
      expect(d.active).toBe(true);
      expect(movement.map.slotAt(d.position)).toBe(EMPTY_MAP_CELL);
      expect(attack.mock.calls.map(([, target]) => target.slot)).toEqual(
        fallback ? [62] : [],
      );
    } finally {
      attack.mockRestore();
      phases.close();
    }
  },
);

it.each([
  { code: 3, scripted: false, arrives: false, clears: true },
  { code: 4, scripted: false, arrives: true, clears: true },
  { code: 4, scripted: false, arrives: false, clears: false },
  { code: 3, scripted: true, arrives: false, clears: false },
])(
  'handles the cost grid after AI $code passes with scripted=$scripted and arrives=$arrives',
  ({ code, scripted, arrives, clears }) => {
    const { state, rules, a } = physicalHookFixture();
    const costGrid = MAP_BUFFER + 0x12c0;
    const path = MAP_BUFFER + 0x1900;
    a.ai = code;
    a.target = 0xff;
    a.point = arrives ? a.position : { x: 1, y: 0 };
    if (scripted) a.flags |= 0x80;
    state.memory.w8(BATTLE_STATE + 3, 2);
    const phases = new BattleTurnPhases(state, rules, {
      decide: () => ({ kind: 'pass' }),
    });
    try {
      expect(phases.next()).toBe('checkpoint');
      for (let index = 0; index < 3; index++) {
        expect(phases.needsCheckpoint).toBe(true);
        phases.finishCheckpoint();
      }
      expect(phases.current).toBe('ai-actor');
      phases.next();
      const costs = state.memory.slice(costGrid, path - costGrid);
      expect(costs.every((cost) => cost === 0xff)).toBe(clears);
      expect(a.acted).toBe(false);
    } finally {
      phases.close();
    }
  },
);

it('faces the AI target and emits the AI attacker’s critical line', () => {
  const { state, rules, a, d, draw } = physicalHookFixture();
  state.memory.w8(BATTLE_STATE + 3, 2);
  state.variables.setEv(4087, 1);
  state.memory.w8(0x43bd48, 1);
  state.memory.w8(0x43bd5c, 1);
  state.memory.w32(0x4d1400, 0x4d8000);
  state.memory.write(0x4d8000, Uint8Array.of(1, 0, 0xff, 0xff));
  a.ai = 1;
  a.facing = 0;
  d.hp = 1;
  rules.texts[700] = 'AI critical line';
  draw.mockImplementation((bound, purpose) => {
    if (purpose === 'physical-critical' || purpose === 'physical-critical-line')
      return 0;
    return bound - 1;
  });
  const phases = new BattleTurnPhases(state, rules, {
    decide: () => ({ kind: 'attack', cell: d.position }),
  });
  const originalAttack = BattleActions.prototype.attack;
  const attack = vi
    .spyOn(BattleActions.prototype, 'attack')
    .mockImplementation(function (
      this: BattleActions,
      attacker,
      target,
      preempt,
    ) {
      expect(attacker.slot).toBe(a.slot);
      expect(target.slot).toBe(d.slot);
      expect(attacker.facing).toBe(1);
      return originalAttack.call(this, attacker, target, preempt);
    });
  try {
    expect(phases.next()).toBe('checkpoint');
    for (let index = 0; index < 3; index++) {
      expect(phases.needsCheckpoint).toBe(true);
      phases.finishCheckpoint();
    }
    expect(phases.current).toBe('ai-actor');
    phases.next();
    expect(attack).toHaveBeenCalledOnce();
    const motions = phases.takeMotions();
    expect(motions.some(({ kind }) => kind === 'camera')).toBe(false);
    expect(motions).toContainEqual({
      kind: 'critical-dialogue',
      slot: a.slot,
      speaker: a.personId,
      cell: a.position,
      text: 'AI critical line',
      focus: false,
    });
  } finally {
    attack.mockRestore();
    phases.close();
  }
});

it.each([false, true])(
  'applies counterspell animation state according to the skip option %s',
  (skipAnimation) => {
    const { state, strategies, a, d } = strategyDamageFixture();
    const { memory } = state;
    memory.w8(0x501a75, Number(skipAnimation));
    memory.w16(0x497ff5, 0xffff);
    memory.w8(0x43c139, 10);
    d.facing = 2;
    expect(strategies.castAt(d, a, 0).performed).toBe(true);
    expect(d.facing).toBe(skipAnimation ? 2 : 3);
    expect([...memory.slice(0x497ff5, 2)]).toEqual(
      skipAnimation ? [0xff, 0xff] : [a.position.x, a.position.y],
    );
  },
);

it.each([
  { mp: 5, sealed: false, reacts: false },
  { mp: 6, sealed: true, reacts: false },
  { mp: 6, sealed: false, reacts: true },
])(
  'only dispatches strategy preemption with enough MP and no seal ($mp MP, sealed $sealed)',
  ({ mp, sealed, reacts }) => {
    const { strategies, a, d, skills } = strategyDamageFixture();
    skills.set(0x5e, 1);
    d.mp = mp;
    d.setStatusTurns(1, Number(sealed));
    vi.spyOn(strategies, 'rangeCode').mockReturnValue(10);
    vi.spyOn(strategies, 'mpCost').mockImplementation((unit) =>
      unit.slot === d.slot ? 6 : 0,
    );
    const castAt = vi.spyOn(strategies, 'castAt');

    expect(strategies.cast(a, 0, d.position).performed).toBe(true);
    expect(castAt.mock.calls).toEqual(reacts ? [[d, a, 0]] : []);
    expect(d.mp).toBe(reacts ? 0 : mp);
  },
);

it.each([
  { animation: true, rolls: 1 },
  { animation: false, rolls: 0 },
])(
  'rolls critical narration for a repeated cast with animation $animation',
  ({ animation, rolls }) => {
    const { state, strategies, a, d, skills, draw } = strategyDamageFixture();
    state.memory.w8(0x501a75, Number(!animation));
    state.person(d.personId).hpBase = 140;
    d.hp = 140;
    skills.set(0x3a, 1);
    vi.spyOn(strategies, 'rollHit').mockReturnValue(true);
    const criticalRate = vi
      .spyOn(BattleActions.prototype, 'strategyCriticalRate')
      .mockReturnValueOnce(104)
      .mockReturnValue(0);

    const cast = strategies.castAt(a, d, 0);
    criticalRate.mockRestore();

    expect(cast.targets).toHaveLength(2);
    expect(
      draw.mock.calls.filter(
        ([, purpose]) => purpose === 'strategy-critical-line',
      ),
    ).toHaveLength(rolls);
  },
);

it.each([
  { name: 'debuff', handler: 6, code: 0x44, startingHp: 60, hp: 48, buff: 0 },
  {
    name: 'debuff below the stored damage',
    handler: 6,
    code: 0x44,
    startingHp: 5,
    hp: 60,
    buff: 0,
  },
  { name: 'lure', handler: 32, code: 0x43, startingHp: 60, hp: 60, buff: 3 },
])(
  'preserves the existing strategy result value for a preset $name',
  ({ handler, code, startingHp, hp, buff }) => {
    const { state, strategies, a, d, scriptedMove } = strategyDamageFixture();
    // A preset target is resolved even before the occupancy map is refreshed.
    a.position = { x: 2, y: 0 };
    state.person(a.personId).hpBase = 60;
    a.hp = startingHp;
    a.setBuff(0, 3);
    state.memory.w32(0x497af8 + 0x108, 12);
    vi.spyOn(strategies, 'extension').mockImplementation((_id, field) =>
      field === 'effect_index' ? handler : 0,
    );
    vi.spyOn(strategies, 'rollHit').mockReturnValue(true);

    const cast = strategies.castAt(d, a, 0);

    expect(cast.targets).toEqual([{ slot: a.slot, code, value: 12 }]);
    expect(a.buff(0)).toBe(buff);
    expect(a.hp).toBe(hp);
    expect(d.acted).toBe(false);
    expect(scriptedMove.mock.calls).toEqual(
      handler === 32 ? [[a, d.position, 4]] : [],
    );
  },
);

it.each(['KO', 'confusion'] as const)(
  'interrupts a physical opening when spell preemption causes %s',
  (outcome) => {
    const { a, d, skills, actions, strategies, draw } = physicalHookFixture();
    skills.set(0x5e, 1);
    strategies.castAt.mockImplementationOnce((caster, target) => {
      draw(100, 'test-strategy-cast');
      caster.mp -= 3;
      if (outcome === 'KO') target.hp = 0;
      else target.setStatusTurns(2, 1);
      return { performed: true, mpCost: 3, targets: [] };
    });
    expect(actions.attack(a, d)).toEqual([]);
    expect(strategies.castAt).toHaveBeenCalledExactlyOnceWith(d, a, 0);
    expect(draw.mock.calls.map(([, purpose]) => purpose)).toEqual([
      'test-strategy-cast',
    ]);
    expect(d.hp).toBe(60);
  },
);

it('casts preemption, pursuit, and counter once at their respective exchange steps', () => {
  const { state, a, d, skills, actions, observed, draw } =
    physicalHookFixture();
  skills.set(0x5e, 1).set(0x5d, 2).set(0x5f, 3);
  expect(
    actions.attack(a, d).map(({ attacker, mode }) => [attacker, mode]),
  ).toEqual([[0, 0]]);
  expect(observed).toEqual([
    [60, 0, 0, 60],
    [0, 60, 1, 55],
    [60, 0, 2, 60],
  ]);
  expect(
    draw.mock.calls.filter(([, purpose]) => purpose === 'test-strategy-cast'),
  ).toHaveLength(3);
  expect(state.memory.r32(0x492e04)).toBe(0);
  expect(state.memory.r8(0x501bfa)).toBe(1);
});

it('falls back to physical pursuit and counter when the hooks cannot cast', () => {
  const { a, d, skills, actions, strategies } = physicalHookFixture();
  a.mp = 0;
  d.mp = 0;
  skills.set(0x5e, 1).set(0x5d, 2).set(0x5f, 3);
  expect(
    actions.attack(a, d).map(({ attacker, mode }) => [attacker, mode]),
  ).toEqual([
    [0, 0],
    [0, 0],
    [60, 1],
  ]);
  expect(strategies.castAt).toHaveBeenCalledTimes(0);
});

it('falls back to physical pursuit and counter when cast dispatch declines', () => {
  const { a, d, skills, actions, strategies } = physicalHookFixture();
  skills.set(0x5d, 2).set(0x5f, 3);
  strategies.castAt.mockReturnValue({
    performed: false,
    mpCost: 0,
    targets: [],
  });
  expect(
    actions.attack(a, d).map(({ attacker, mode }) => [attacker, mode]),
  ).toEqual([
    [0, 0],
    [0, 0],
    [60, 1],
  ]);
  expect(strategies.castAt.mock.calls).toEqual([
    [a, d, 1],
    [d, a, 2],
  ]);
});

it('uses strategy range for spell counters and honors the explicit preemption bypass', () => {
  const { a, d, skills, actions, observed, strategies, physicalRange } =
    physicalHookFixture();
  physicalRange.mockImplementation((unit) =>
    unit.slot === a.slot ? [d.position] : [],
  );
  skills.set(0x5e, 1).set(0x5f, 3);
  expect(actions.attack(a, d, false)).toHaveLength(1);
  expect(observed).toEqual([[60, 0, 2, 60]]);
  expect(strategies.rangeCode).toHaveBeenCalledExactlyOnceWith(d, 2);
});

it('attempts spell pursuit after a physical KO without a counter', () => {
  const { a, d, skills, actions, strategies } = physicalHookFixture();
  d.hp = 1;
  skills.set(0x5d, 2).set(0x5f, 3);
  expect(actions.attack(a, d)).toHaveLength(1);
  expect(d.hp).toBe(0);
  expect(strategies.castAt).toHaveBeenCalledExactlyOnceWith(a, d, 1);
});

it('runs the physical pursuit strike after a KO when MP is insufficient', () => {
  const { a, d, skills, actions, strategies } = physicalHookFixture();
  a.mp = 0;
  d.hp = 1;
  skills.set(0x5d, 2).set(0x5f, 3);
  expect(
    actions
      .attack(a, d)
      .map(({ attacker, damage, mode }) => [attacker, damage, mode]),
  ).toEqual([
    [0, 1, 0],
    [0, 0, 0],
  ]);
  expect(strategies.castAt).not.toHaveBeenCalled();
});

it.each([false, true])(
  'focuses the defender before the result panel with strike animation skipped %s',
  (skipAnimation) => {
    const motions: BattleMotion[] = [];
    const { state, a, d, skills, actions } = physicalHookFixture(
      (event) => {
        if (event.kind === 'result-panel' && event.panel)
          motions.push(event.panel);
      },
      (motion) => motions.push(motion),
    );
    state.memory.w8(0x501a75, Number(skipAnimation));
    skills.set(6, 1);
    d.setBuff(0, 0);
    d.hp = 1;

    actions.attack(a, d);

    expect(motions.slice(0, skipAnimation ? 3 : 4)).toMatchObject([
      { kind: 'camera', mode: 'ensure-visible', cell: a.position },
      ...(skipAnimation ? [] : [{ kind: 'strike', defeated: true }]),
      { kind: 'camera', mode: 'attribute', cell: d.position },
      { kind: 'result-panel', slot: d.slot },
    ]);
  },
);

it('emits immutable strike rewards, attacker rewards, and retreat in order', () => {
  const events: BattleResultEvent[] = [];
  const { state, a, d, rules, actions } = physicalHookFixture((event) =>
    events.push(event),
  );
  state.variables.setEv(4030, d.personId);
  d.kind = 0;
  d.hp = 1;
  rules.items.set(1, { id: 1, type: 0, special: 0x18 });
  state.person(a.personId).setEquipment(0, { id: 1, level: 0, exp: 0 });
  state.person(d.personId).setEquipment(1, { id: 1, level: 0, exp: 0 });

  actions.attack(a, d, false);
  actions.postAction();

  expect(events).toMatchObject([
    {
      kind: 'result-panel',
      slot: d.slot,
      effectKind: 1,
      hpLoss: 1,
      mpLoss: 0,
      expGain: 0,
      weaponExp: 0,
      armourExp: 4,
      longWait: true,
      panel: {
        before: { hp: 1, sp: 0, armourExp: 0 },
        after: { hp: 0, sp: 1, armourExp: 4 },
      },
    },
    {
      kind: 'result-panel',
      slot: a.slot,
      effectKind: 0x100,
      hpLoss: 0,
      mpLoss: 0,
      expGain: 38,
      weaponExp: 3,
      armourExp: 0,
      longWait: true,
      panel: {
        before: { exp: 0, weaponExp: 0 },
        after: { exp: 38, weaponExp: 3 },
      },
    },
    { kind: 'remove-unit', slot: d.slot, silent: false },
  ]);
  expect(events.every(Object.isFrozen)).toBe(true);
  for (const event of events) {
    if (event.kind !== 'result-panel' || !event.panel) continue;
    const { panel } = event;
    expect(
      [panel, panel.cell, panel.before, panel.after].every(Object.isFrozen),
    ).toBe(true);
  }
  expect(state.person(d.personId).sp).toBe(1);
  expect(state.person(a.personId).exp).toBe(38);
});

it('preserves requested kinds when panels are empty, disabled, or forced to display EXP', () => {
  const events: BattleResultEvent[] = [];
  const { state, a, actions } = physicalHookFixture((event) =>
    events.push(event),
  );
  const person = state.person(a.personId);
  person.exp = 98;
  person.sp = 40;
  actions.reportResult(a.slot, 0x100, 0);
  state.variables.setEv(4087, 0x101);
  actions.reportResult(a.slot, 0, 3);
  state.variables.setEv(4087, 0x100);
  state.variables.setEv(4059, 0x101);
  actions.reportResult(a.slot, 2, 3, 0, 10);
  expect(events).toMatchObject([
    { effectKind: 0x100, hpLoss: 0 },
    { effectKind: 0, hpLoss: 3 },
    {
      effectKind: 2,
      panel: {
        displayMode: 'exp',
        before: { hp: 60, exp: 98, sp: 40 },
        after: { hp: 57, exp: 100, sp: 40 },
      },
    },
  ]);
  expect(events.slice(0, 2).every((event) => !('panel' in event))).toBe(true);
  expect(a.hp).toBe(60);
  expect(person.exp).toBe(98);
});

it('skips an out-of-range preemption and uses the castable spell range for counters', () => {
  const { a, d, skills, actions, strategies } = physicalHookFixture();
  skills.set(0x5e, 1).set(0x5f, 3);
  strategies.rangeCode.mockReturnValue(0xff);
  expect(actions.attack(a, d)).toHaveLength(1);
  expect(strategies.castAt).toHaveBeenCalledTimes(0);
});

const battleSetup = [
  { row: 6, option: '其他', modal: true },
  { row: 6, option: '凌霄、月霄、春霄', modal: true },
  { row: 1, option: '月霄先攻', modal: false },
  { row: 1, option: '城內', modal: false },
  { row: 1, option: '110級', modal: false },
  { row: 0, option: '開啟集氣模式', modal: false },
] as const;

const entryFlags = [
  20, 248, 507, 1709, 1710, 1749, 1751, 1752, 1753, 1754, 1755, 1756, 1757,
  1758, 1762, 1763, 1900, 1901,
] as const;

function battleState(state: CampaignState) {
  const { memory, variables, inventory } = state;
  const person = state.person(memory.r16(SORTIE_LIST));
  return {
    scenario: state.scenario,
    team: [memory.r16(SORTIE_LIST), memory.r16(SORTIE_LIST + 2)],
    party: state.partyIds(),
    deployed: {
      classId: person.classId,
      level: person.level,
      exp: person.exp,
      equipment: [0, 1, 2].map((slot) => person.equipment(slot)),
    },
    gold: state.gold,
    inventory: inventory.entries(),
    consumables: Object.fromEntries(
      Array.from({ length: 0xff - 0xa0 }, (_, index) => 0xa0 + index)
        .map((id) => [id, inventory.consumables(id)] as const)
        .filter(([, count]) => count > 0),
    ),
    flags: entryFlags.filter((flag) => variables.flag(flag)),
    events: [4017, 4018, 4027, 4051, 4076, 4081].map((id) => variables.ev(id)),
    menu: memory.r8(GS + 0x10),
    sortiePending: memory.r32(SORTIE_PENDING),
  };
}

interface Route {
  readonly name: string;
  readonly choices: readonly number[];
  readonly records: readonly string[];
  readonly destination: string;
  readonly idleScene: number;
  readonly optionalSortie?: boolean;
  readonly defaultAi?: 'reduced' | 'full' | 'cancel';
  readonly outcome?: 'win-three' | 'win-two' | 'wrong-bet' | 'draw' | 'defeat';
}

const accept: Route = {
  name: 'accept',
  choices: [0],
  records: ['grant:171', 'choice:0'],
  destination: 'R_107.eex',
  idleScene: 3,
};

const routes: readonly Route[] = [
  accept,
  { ...accept, name: 'optional sortie roster', optionalSortie: true },
  { ...accept, name: 'default battle AI', defaultAi: 'reduced' },
  { ...accept, name: 'full-strength default battle AI', defaultAi: 'full' },
  { ...accept, name: 'cancel between battle AI actors', defaultAi: 'cancel' },
  {
    name: 'decline',
    choices: [1, 0, 0],
    records: ['grant:171', 'choice:1', 'choice:0', 'grant:178', 'choice:0'],
    destination: 'R_110.eex',
    idleScene: 4,
  },
  { ...accept, name: 'three-team victory', outcome: 'win-three' },
  { ...accept, name: 'two-team victory', outcome: 'win-two' },
  { ...accept, name: 'wrong bet', outcome: 'wrong-bet' },
  { ...accept, name: 'scripted draw', outcome: 'draw' },
  { ...accept, name: 'turn-limit defeat and replay', outcome: 'defeat' },
];

it.skipIf(!installed).each(routes)(
  'runs the $name opening route from the Creator package',
  async ({
    choices,
    records,
    destination,
    idleScene,
    outcome,
    defaultAi,
    optionalSortie,
  }) => {
    const pack = await PackageContent.open({
      async loadJson(path) {
        return JSON.parse(
          await readFile(join(resources, `${path}.json`), 'utf8'),
        );
      },
      async loadBuffer(path) {
        return {
          bytes: Uint8Array.from(
            await readFile(join(resources, `${path}.bin`)),
          ),
          release() {},
        };
      },
    });
    const entries: string[] = [];
    const handled: string[] = [];
    const staleReplies: boolean[] = [];
    let lastReply: EexReply<CommonEexProtocol> | undefined;
    let choice = 0;
    let actorAppeared = false;
    let movementWait = false;
    let previewPortrait = false;
    let sortieToolbar = false;
    let sortieConfirmed = false;
    let goalSeen = false;
    const authoredEffects: string[] = [];
    let battleRefreshes = 0;
    const battleMotions: BattleMotion[] = [];
    const setupChoices: { row: number; option: string; modal: boolean }[] = [];
    let entryState: ReturnType<typeof battleState> | undefined;
    const newGame = vi.spyOn(CampaignState.prototype, 'newGame');
    const physicalAi =
      defaultAi === 'reduced' || defaultAi === 'cancel'
        ? vi.spyOn(PhysicalBattleAi.prototype, 'decide')
        : undefined;
    let cancelDecisions: number | undefined;
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    let releaseBattleView: (() => void) | undefined;
    let roundTwo: number | undefined;
    const fullAiPhases = new Set<number>();
    let generation = 0;
    type Phase = SessionUpdate<CommonEexProtocol>['phase'];
    let firstBoard: SessionUpdate<CommonEexProtocol>['board'];
    let latestBoard: SessionUpdate<CommonEexProtocol>['board'];
    let latestPhase: Phase = { kind: 'title' };
    let holdBattleDialogue = false;
    let heldReply: EexReply<CommonEexProtocol> | undefined;
    let battleDialogues = 0;
    const aiTurns: BattleAiTurn[] = [];
    const allyChoices =
      outcome === 'win-two'
        ? [1, 0, 1, 0]
        : [1, 1, outcome === 'wrong-bet' ? 1 : 0];
    let seedEnding: (() => void) | undefined;
    let retry = false;
    let nextFile: string | undefined;
    const outcomeDialogue: string[] = [];
    const rewardScreens: { gold: number; items: number[] }[] = [];
    let beforeReward: { gold: number; consumables: number } | undefined;
    let passingSlot: number | undefined;
    let playerPhase: Extract<Phase, { kind: 'battle-turn' }> | undefined;
    let saves: CampaignSaveController | undefined;
    let autosave: EncodedCampaignSave | undefined;
    const saveError = vi.fn();
    let finish: (phase: Phase) => void;
    let fail: (reason: unknown) => void;
    const done = new Promise<Phase>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });

    const session = createCampaignSession(
      pack,
      (update) => {
        saves?.observe(update);
        firstBoard ??= update.board;
        latestBoard = update.board;
        if (update.entered) {
          entries.push(update.entered.file);
          if (update.entered.file === 'S_107.eex') {
            const state = newGame.mock.contexts[0] as CampaignState;
            entryState = battleState(state);
          }
          if (
            update.entered.file === 'S_107.eex' &&
            !update.restored &&
            defaultAi !== 'full' &&
            defaultAi !== 'cancel'
          ) {
            const state = newGame.mock.contexts[0] as CampaignState;
            // Seed the same reset regions as the isolated Godot reference.
            const { memory, variables } = state;
            for (const flag of [20, 248]) variables.setFlag(flag, true);
            memory.w16(0x500ad4, 0xffff);
            memory.w8(state.person(0x3ff).address + 0x19, 0xaa);
            memory.fill(0x508a00, 0x200, 0xaa);
            memory.fill(0x494fd4, 250 * 16, 0xaa);
            memory.fill(0x4934b0, 0x640, 0xaa);
            memory.fill(SORTIE_FORCED, 0x58, 0xaa);
            memory.fill(MAP_BUFFER + 0x640, 0xc80, 0xaa);
          }
          if (lastReply) staleReplies.push(session.reply(lastReply));
        }
        const accepted = update.accepted;
        if (
          accepted?.location.file === 'S_107.eex' &&
          accepted.location.scene === 0 &&
          accepted.request.kind === 'effect' &&
          ['battle-unit-pose', 'battle-start'].includes(
            accepted.request.payload.kind,
          )
        ) {
          authoredEffects.push(`ack:${accepted.location.instruction}`);
        }
        if (
          accepted?.location.file === 'S_107.eex' &&
          accepted.location.scene === 1 &&
          accepted.location.section === 1 &&
          accepted.request.kind === 'input' &&
          accepted.request.payload.kind === 'dialogue'
        )
          ++battleDialogues;
        if (
          accepted?.location.file === 'R_150.eex' &&
          accepted.request.kind === 'input' &&
          accepted.reply.kind === 'input'
        ) {
          const input = accepted.request.payload;
          const reply = accepted.reply.payload;
          if (input.kind === 'grant') handled.push(`grant:${input.item}`);
          if (input.kind === 'choice' && reply.kind === 'choice')
            handled.push(`choice:${reply.selected[0]}`);
        }
        if (update.effects.some((effect) => effect.kind === 'story-actor'))
          actorAppeared = true;
        for (const effect of update.effects) {
          if (effect.kind === 'battle-refresh') ++battleRefreshes;
          if (effect.kind === 'battle-motion')
            battleMotions.push(...effect.motions);
        }
        if (
          sortieConfirmed &&
          accepted?.location.file === destination &&
          accepted.request.kind === 'input' &&
          accepted.request.payload.kind === 'choice' &&
          accepted.reply.kind === 'input' &&
          accepted.reply.payload.kind === 'choice'
        ) {
          const [row] = accepted.reply.payload.selected;
          setupChoices.push({
            row,
            option: accepted.request.payload.options[row],
            modal: accepted.request.payload.modal,
          });
        }
        const { phase } = update;
        latestPhase = phase;
        if (
          defaultAi === 'cancel' &&
          phase.kind === 'running' &&
          cancelTimer === undefined &&
          physicalAi?.mock.calls.length &&
          update.effects.some((effect) => effect.kind === 'battle-motion')
        ) {
          cancelTimer = setTimeout(() => {
            cancelDecisions = physicalAi.mock.calls.length;
            session.returnToTitle();
            releaseBattleView?.();
          }, 25);
        }
        if (defaultAi === 'full' && playerPhase) {
          const state = newGame.mock.contexts[0] as CampaignState;
          fullAiPhases.add(state.memory.r8(BATTLE_STATE + 0x10));
          if (roundTwo === undefined && state.memory.r8(BATTLE_STATE + 2) === 1)
            roundTwo = performance.now();
        }
        if (
          outcome &&
          update.entered &&
          ((retry && update.entered.file === 'R_000.eex') ||
            (playerPhase && update.entered.file !== 'S_107.eex'))
        ) {
          nextFile = update.entered.file;
          session.returnToTitle();
          return;
        }
        if (
          seedEnding &&
          phase.kind === 'running' &&
          phase.location.scene === 1
        ) {
          const state = newGame.mock.contexts[0] as CampaignState;
          if (state.variables.flag(21)) {
            seedEnding();
            seedEnding = undefined;
          }
        }
        if (phase.kind === 'battle-turn') playerPhase = phase;
        if (
          update.effects.some(
            (effect) =>
              effect.kind === 'menu' && effect.visible && effect.buttons,
          )
        )
          sortieToolbar = true;
        generation = update.generation;
        if (
          phase.kind === 'fault' ||
          phase.kind === 'idle' ||
          phase.kind === 'battle-turn' ||
          phase.kind === 'ended'
        ) {
          finish(phase);
          return;
        }
        if (phase.kind === 'transition') {
          if (outcome === 'defeat') return;
          fail(
            new Error(
              `Unexpected ${phase.kind} after entering ${entries.join(', ')}`,
            ),
          );
          return;
        }
        if (phase.kind !== 'waiting') return;
        queueMicrotask(() => {
          try {
            const { token, request } = phase.pending;
            if (request.kind === 'effect') {
              if (request.payload.kind === 'battle-reward') {
                const reward = request.payload;
                const state = newGame.mock.contexts[0] as CampaignState;
                expect(phase.location.file).toBe('S_107.eex');
                expect(reward.mode).toBe(0);
                expect(reward.items).toHaveLength(3);
                expect(reward.items).toEqual(
                  Array(3).fill(
                    expect.objectContaining({
                      id: 190,
                      level: 0,
                      consumable: true,
                      icon: expect.any(Number),
                    }),
                  ),
                );
                expect(state.gold).toBe(beforeReward?.gold);
                expect(state.inventory.consumables(190)).toBe(
                  beforeReward?.consumables,
                );
                expect(state.memory.r8(GS + 4)).toBe(11);
                expect(update.effects).toContainEqual({
                  kind: 'audio',
                  channel: 'bgm',
                  id: 11,
                });
                rewardScreens.push({
                  gold: reward.gold,
                  items: reward.items.map(({ id }) => id),
                });
              }
              if (
                phase.location.file === 'S_107.eex' &&
                phase.location.scene === 0
              ) {
                if (request.payload.kind === 'battle-unit-pose') {
                  const pose = request.payload;
                  const unit = update.board?.units.find(
                    ({ slot }) => slot === pose.slot,
                  );
                  expect(unit).toBeDefined();
                  expect(pose.facing).toBe(unit?.facing);
                  if (phase.location.instruction === 279)
                    expect(pose).toMatchObject({
                      slot: 0,
                      action: 1,
                      focus: unit?.cell,
                      preTicks: 8,
                      postTicks: 0,
                    });
                  authoredEffects.push(`pose:${phase.location.instruction}`);
                } else if (request.payload.kind === 'battle-start') {
                  expect(update.board?.map.id).toBe(108);
                  authoredEffects.push(`start:${phase.location.instruction}`);
                }
              }
              if (request.payload.kind === 'story-movement')
                movementWait = true;
              lastReply = {
                ...token,
                kind: 'effect',
                payload: { kind: 'done' },
              };
            } else {
              const input = request.payload;
              if (
                phase.location.file === 'S_107.eex' &&
                phase.location.scene === 0 &&
                phase.location.instruction === 328
              ) {
                expect(input).toMatchObject({
                  kind: 'dialogue',
                  speaker: null,
                  layout: 'battle-goal',
                  text: expect.stringContaining(
                    '胜利条件\n戰鬥分出勝負。\n\n失败条件\n無。',
                  ),
                });
                goalSeen = true;
              }
              if (
                outcome &&
                phase.location.file === 'S_107.eex' &&
                phase.location.scene === 1 &&
                input.kind === 'dialogue'
              )
                outcomeDialogue.push(input.text);
              if (
                outcome === 'defeat' &&
                (input.kind === 'yes-no' ||
                  (input.kind === 'message' && input.text.includes('撤退')))
              )
                return;
              if (
                phase.location.file === 'R_110.eex' &&
                phase.location.scene === 1 &&
                phase.location.instruction === 532
              ) {
                expect(input).toMatchObject({
                  kind: 'dialogue-three',
                  persons: [-1, 837, -1],
                  mask: 2,
                });
                previewPortrait = true;
              }
              let payload: CommonInputReply = { kind: 'ack' };
              if (input.kind === 'choice') {
                const row =
                  phase.location.file === 'S_107.eex' &&
                  phase.location.scene === 1
                    ? allyChoices.shift()
                    : sortieConfirmed
                      ? battleSetup[setupChoices.length]?.row
                      : (choices[choice++] ?? 0);
                expect(row).toBeDefined();
                payload = { kind: 'choice', selected: [row!] };
              }
              if (input.kind === 'yes-no')
                throw new Error(
                  'Unexpected yes/no prompt on the recorded route',
                );
              lastReply = { ...token, kind: 'input', payload };
            }
            if (
              holdBattleDialogue &&
              phase.location.file === 'S_107.eex' &&
              phase.location.scene === 1 &&
              phase.location.section === 1
            ) {
              holdBattleDialogue = false;
              heldReply = lastReply;
              return;
            }
            expect(session.reply(lastReply)).toBe(true);
          } catch (error) {
            fail(error);
          }
        });
      },
      defaultAi
        ? undefined
        : {
            decide(turn) {
              if (outcome) return { kind: 'pass' };
              aiTurns.push(turn);
              if (turn.slot === passingSlot) return { kind: 'pass' };
              const move = turn.moveCells.find(
                ({ cell, legal }) =>
                  legal &&
                  (cell.x !== turn.position.x || cell.y !== turn.position.y),
              );
              if (turn.phase === 'ally' && move)
                return { kind: 'move', cell: move.cell };
              return { kind: 'wait' };
            },
          },
      defaultAi === 'cancel'
        ? () =>
            new Promise<void>((resolve) => {
              releaseBattleView = resolve;
            })
        : undefined,
      undefined,
      defaultAi === 'full' || defaultAi === 'reduced',
    );
    if (outcome === 'defeat')
      saves = new CampaignSaveController(
        session,
        {
          async read(slot) {
            return slot === AUTOSAVE_SLOT ? autosave : undefined;
          },
          async replace(slot, save) {
            expect(slot).toBe(AUTOSAVE_SLOT);
            autosave = save;
          },
          async list() {
            return [];
          },
          async clearAutosave() {
            autosave = undefined;
          },
        },
        {
          clock: { now: () => 0, every: () => () => {} },
          onError: saveError,
        },
      );

    try {
      await session.newGame();
      const terminal = await done;
      expect(entries).toEqual([
        'R_000.eex',
        'R_001.eex',
        'R_150.eex',
        destination,
      ]);
      expect(handled).toEqual(records);
      if (destination === 'R_110.eex') {
        expect(actorAppeared).toBe(true);
        expect(movementWait).toBe(true);
        expect(previewPortrait).toBe(true);
      }
      expect(staleReplies).toEqual([false]);
      expect(terminal).toMatchObject({
        kind: 'idle',
        location: { file: destination, scene: idleScene },
      });
      if (destination === 'R_107.eex') expect(sortieToolbar).toBe(true);
      const polled = new Promise<Phase>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      expect(session.poll(generation)).toBe(true);
      expect(await polled).toMatchObject({
        kind: 'idle',
        location: { file: destination, scene: idleScene },
      });
      expect(session.openSortie(generation - 1)).toBeUndefined();
      if (destination === 'R_107.eex') {
        expect(session.openTrade(generation - 1, 'buy')).toBeUndefined();
        const shop = session.openTrade(generation, 'buy')!;
        expect(shop).toMatchObject({ generation, mode: 'buy' });
        expect(session.poll(generation)).toBe(false);
        expect(session.openSortie(generation)).toBeUndefined();
        expect(session.openParty(generation)).toBeUndefined();
        expect(
          session.submitTrade(shop, {
            kind: 'buy-items',
            item: 255,
            count: 1,
          }),
        ).toBeUndefined();
        expect(session.openTrade(generation, 'sell')).toBeUndefined();
        session.submitTrade(shop, { kind: 'cancel' });
        expect(session.submitTrade(shop, { kind: 'cancel' })).toBeUndefined();
        const warehouse = session.openTrade(generation, 'sell')!;
        expect(warehouse).toMatchObject({
          generation,
          mode: 'sell',
          gold: shop.gold,
        });
        expect(session.openSortie(generation)).toBeUndefined();
        session.submitTrade(warehouse, { kind: 'cancel' });
        expect(session.openParty(generation - 1)).toBeUndefined();
        const party = session.openParty(generation)!;
        expect(party).toMatchObject({
          gold: shop.gold,
          equipmentEnabled: true,
        });
        expect(party.people.some(({ id }) => id === 157)).toBe(true);
        expect(party.consumables).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: 171, count: 2 }),
          ]),
        );
        expect(session.openTrade(generation, 'sell')).toBeUndefined();
        expect(session.openSortie(generation)).toBeUndefined();
        expect(session.poll(generation)).toBe(false);
        const ordered = session.submitParty(party, {
          kind: 'sort',
          column: 'level',
        })!;
        expect(ordered.people.map(({ level }) => level)).toEqual(
          ordered.people.map(({ level }) => level).sort((a, b) => a - b),
        );
        expect(session.submitParty(party, { kind: 'cancel' })).toBeUndefined();
        expect(session.openTrade(generation, 'sell')).toBeUndefined();
        session.submitParty(ordered, { kind: 'cancel' });
        const write = vi.spyOn(XingaiMemory.prototype, 'w16');
        try {
          const state = newGame.mock.contexts[0] as CampaignState;
          if (optionalSortie) {
            state.sortieMax = 2;
            state.setMembership(119, 0);
            write.mockClear();
            const cancelled = session.openSortie(generation)!;
            expect(cancelled).toMatchObject({
              candidates: expect.arrayContaining([157, 119]),
              locked: [157],
              minimum: 1,
              maximum: 2,
            });
            expect(session.poll(generation)).toBe(false);
            expect(session.openParty(generation)).toBeUndefined();
            expect(
              session.submitSortie(cancelled, {
                kind: 'confirm',
                people: [119],
              }),
            ).toBe(false);
            expect(session.submitSortie(cancelled, { kind: 'cancel' })).toBe(
              true,
            );
            expect(write).not.toHaveBeenCalled();
            const opened = session.openSortie(generation)!;
            const selection = session.sortSortie(opened, 'right')!;
            expect(selection.sort).toEqual({ current: 2, left: 0, right: 2 });
            expect(session.submitSortie(opened, { kind: 'cancel' })).toBe(
              false,
            );
            expect(
              session.submitSortie(cancelled, {
                kind: 'confirm',
                people: [157],
              }),
            ).toBe(false);
            expect(
              session.submitSortie(selection, { kind: 'confirm', people: [] }),
            ).toBe(false);
            expect(
              session.submitSortie(selection, {
                kind: 'confirm',
                people: [157, 157],
              }),
            ).toBe(false);
            expect(write).not.toHaveBeenCalled();
            sortieConfirmed = true;
            expect(
              session.submitSortie(selection, {
                kind: 'confirm',
                people: [119, 157],
              }),
            ).toBe(true);
            expect(
              session.submitSortie(selection, {
                kind: 'confirm',
                people: [157],
              }),
            ).toBe(false);
            expect(write.mock.calls.slice(0, 3)).toEqual([
              [SORTIE_LIST, 157],
              [SORTIE_LIST + 2, 119],
              [SORTIE_LIST + 4, NO_PERSON],
            ]);
            return;
          }
          const continued = new Promise<Phase>((resolve, reject) => {
            finish = resolve;
            fail = reject;
          });
          expect(state.sortieMax).toBe(1);
          sortieConfirmed = true;
          expect(session.openSortie(generation)).toBeUndefined();
          expect(session.poll(generation)).toBe(false);
          expect(write.mock.calls.slice(0, 2)).toEqual([
            [SORTIE_LIST, 157],
            [SORTIE_LIST + 2, NO_PERSON],
          ]);
          const battle = await continued;
          expect(battle.kind, JSON.stringify(battle)).toBe('battle-turn');
          expect(battle).toMatchObject({
            kind: 'battle-turn',
            location: { index: 215, file: 'S_107.eex', scene: 1 },
          });
          expect(session.poll(generation)).toBe(false);
          expect(setupChoices).toEqual(battleSetup);
          expect(goalSeen).toBe(true);
          expect(authoredEffects).toEqual([
            ...[279, 281, 283, 309, 312].flatMap((pc) => [
              `pose:${pc}`,
              `ack:${pc}`,
            ]),
            'start:373',
            'ack:373',
          ]);
          expect(firstBoard?.map).toBe(latestBoard?.map);
          expect(latestBoard?.map).toEqual({
            id: 108,
            width: 22,
            height: 22,
            imageKey: 'gfx/maps/m108.jpg',
          });
          expect(latestBoard).toMatchObject({ round: 1, phase: 'player' });
          expect(latestBoard?.objective).toContain('戰鬥分出勝負');
          expect(latestBoard?.terrain).toHaveLength(22 * 22);
          expect(latestBoard?.units[0].status).toHaveLength(4);
          if (defaultAi === 'cancel') {
            if (battle.kind !== 'battle-turn')
              throw new Error('Player phase missing');
            write.mockRestore();
            expect(
              session.submitBattleTurn(battle.turn, { kind: 'end-phase' }),
            ).toBe(true);
            await vi.waitFor(() => expect(latestPhase.kind).toBe('title'), {
              timeout: 10_000,
            });
            expect(cancelDecisions).toBe(1);
            expect(physicalAi).toHaveBeenCalledTimes(1);
            return;
          }
          if (defaultAi === 'full') {
            if (battle.kind !== 'battle-turn')
              throw new Error('Player phase missing');
            const count = Array.from({ length: UNIT_COUNT }, (_, slot) =>
              state.unit(slot),
            ).filter((unit) => unit.onMap).length;
            expect(count).toBe(61);
            write.mockRestore();
            let decisionError: unknown;
            fail = (error) => {
              decisionError = error;
            };
            const started = performance.now();
            expect(
              session.submitBattleTurn(battle.turn, { kind: 'end-phase' }),
            ).toBe(true);
            await vi.waitFor(
              () => {
                if (decisionError) throw decisionError;
                if (latestPhase.kind === 'fault')
                  throw new Error(latestPhase.message);
                expect(roundTwo, JSON.stringify(latestPhase)).toBeDefined();
              },
              { interval: 5, timeout: 45_000 },
            );
            expect(fullAiPhases.has(1)).toBe(true);
            expect(fullAiPhases.has(2)).toBe(true);
            console.info(
              `S_107 round 2 reached in ${Math.round(roundTwo! - started)} ms (${count} starting units)`,
            );
            return;
          }
          // Observed at file load in the isolated Godot player run.
          expect(entryState).toEqual({
            scenario: 215,
            team: [157, NO_PERSON],
            party: [157],
            deployed: {
              classId: 29,
              level: 110,
              exp: 0,
              equipment: [null, null, null],
            },
            gold: 0,
            inventory: [],
            consumables: { 171: 2 },
            flags: [1749, 1752, 1753, 1762, 1900, 1901],
            events: [50, 1, 0, 0, 0, 0],
            menu: 0,
            sortiePending: 0,
          });
          const { memory, variables } = state;
          expect(battleRefreshes).toBeGreaterThan(1);
          expect([state.person(119).classId, state.person(119).mpBase]).toEqual(
            [41, 1],
          );
          expect(state.person(119).ability(0)).toBe(98);
          expect(variables.ev(4053)).toBe(1);
          expect(battleState(state)).toEqual({
            ...entryState,
            menu: 1,
            flags: [
              20,
              507,
              ...entryState!.flags.filter(
                (flag) => flag !== 1900 && flag !== 1901,
              ),
            ],
          });
          expect(
            [20, 248, 1900, 1901].map((flag) => variables.flag(flag)),
          ).toEqual([true, false, false, false]);
          expect(memory.r16(0x500ad4)).toBe(0x0101);
          expect(memory.r8(state.person(0x3ff).address + 0x19)).toBe(0);
          expect(memory.slice(0x508a00, 0x200)).toEqual(new Uint8Array(0x200));
          expect(memory.slice(0x4934b0, 0x640)).toEqual(new Uint8Array(0x640));
          expect(memory.slice(0x4930c8, 1000)).toEqual(
            new Uint8Array(1000).fill(50),
          );
          expect(memory.slice(SORTIE_FORCED, 0x50)).toEqual(
            new Uint8Array(0x50).fill(0xff),
          );
          expect([
            memory.r32(SORTIE_RING),
            memory.r32(SORTIE_RING + 4),
          ]).toEqual([0, 0]);
          expect(memory.r32(0x494fd4)).toBe(157);
          expect([...memory.slice(0x494fd4 + 4, 6)]).toEqual([
            11, 0, 0xaa, 0xaa, 0x44, 0,
          ]);
          expect(memory.r32(0x494fd4 + 249 * 16)).toBe(NO_PERSON);
          expect(variables.ev(4057)).toBe(NO_PERSON);
          expect(state.codec.decode(memory.slice(0x4b0758, 22))).toBe(
            '兵種大對決',
          );
          expect(memory.r8(0x501bf4)).toBe(10);
          expect(memory.r8(0x4b3d0b)).toBe(50);
          expect(memory.r16(0x510cfe)).toBe(108);
          const map = new BattleMap(memory);
          expect([map.width, map.height, map.weather]).toEqual([22, 22, 0]);
          const definition = decodeBattleMap(
            JSON.parse(
              new TextDecoder().decode(await pack.read('gfx/maps/index.json')),
            ),
            108,
          );
          expect(memory.slice(MAP_BUFFER + 0x640, 22 * 22)).toEqual(
            definition.terrain,
          );
          const lead = state.unit(0);
          expect(lead).toMatchObject({
            personId: 157,
            kind: 0,
            state: 2,
            ai: 7,
          });
          const units = Array.from({ length: UNIT_COUNT }, (_, slot) =>
            state.unit(slot),
          );
          const onMap = units.filter((unit) => unit.onMap);
          expect(onMap).toHaveLength(61);
          expect(
            latestBoard?.units.map(({ slot, cell }) => ({ slot, cell })),
          ).toEqual(onMap.map(({ slot, position: cell }) => ({ slot, cell })));
          expect(firstBoard?.units).not.toBe(latestBoard?.units);
          expect(Object.isFrozen(latestBoard?.units[0].cell)).toBe(true);
          if (!outcome) {
            const keys = new Set(
              latestBoard?.units.map((unit) => unit.resource),
            );
            await Promise.all([...keys].map((key) => pack.resolve(key)));
          }
          expect(onMap.filter((unit) => unit.kind === 1)).toHaveLength(20);
          expect(onMap.filter((unit) => unit.kind === 2)).toHaveLength(20);
          expect(onMap.filter((unit) => unit.kind === 3)).toHaveLength(20);
          expect(
            memory
              .slice(MAP_BUFFER + 0xc80, 0x640)
              .filter((slot) => slot !== EMPTY_MAP_CELL),
          ).toHaveLength(onMap.length);
          for (const unit of onMap)
            expect(map.slotAt(unit.position)).toBe(unit.slot);
          async function battleRows<T extends { id: number }>(file: string) {
            const rows = JSON.parse(
              new TextDecoder().decode(await pack.read(`data/${file}.json`)),
            ) as T[];
            return new Map(rows.map((row) => [row.id, row]));
          }
          const [classes, items, families] = await Promise.all([
            battleRows<EexClass>('classes'),
            battleRows<EexItem>('items'),
            battleRows<BattleFamily>('class_families'),
          ]);
          const movement = new BattleMovement(state, {
            classes,
            items,
            families,
          });
          const range = movement.moveRange(lead);
          expect(movement.movePoints(lead)).toBe(6);
          expect(range.cells).toEqual([
            { cell: { x: 11, y: 0 }, cost: 0, legal: false },
          ]);
          expect(movement.attackRange(lead)).toEqual([
            { x: 12, y: 0 },
            { x: 10, y: 0 },
            { x: 11, y: 1 },
          ]);
          expect(entries.at(-1)).toBe('S_107.eex');
          expect(
            write.mock.calls.filter(
              ([address]) =>
                address === SORTIE_LIST || address === SORTIE_LIST + 2,
            ),
          ).toEqual([
            [SORTIE_LIST, 157],
            [SORTIE_LIST + 2, NO_PERSON],
          ]);

          if (battle.kind !== 'battle-turn')
            throw new Error('Player phase missing');
          expect(battle.turn.selectable).toEqual([0]);
          if (physicalAi) {
            const sides = new Set<number>();
            for (const unit of onMap) {
              if (unit.kind === 0) continue;
              if (sides.has(unit.kind)) unit.state = 1;
              else {
                sides.add(unit.kind);
                unit.ai = 2;
                unit.status = 0;
              }
            }
            const healer = onMap.find((unit) => unit.onMap && unit.kind === 1)!;
            healer.position = { x: 3, y: 3 };
            healer.mp = 120;
            healer.target = 1;
            const reserve = state.unit(1);
            reserve.personId = 119;
            reserve.kind = 0;
            reserve.ai = 7;
            reserve.position = { x: 3, y: 4 };
            reserve.hp = 10;
            reserve.state = 2;
            map.rebuildOccupancy();
            expect(
              session.submitBattleTurn(battle.turn, { kind: 'end-phase' }),
            ).toBe(true);
            await vi.waitFor(
              () => {
                if (latestPhase.kind === 'fault')
                  throw new Error(latestPhase.message);
                expect(latestPhase.kind).toBe('battle-turn');
                expect(memory.r8(BATTLE_STATE + 2)).toBe(1);
              },
              { interval: 5, timeout: 5_000 },
            );
            expect(
              new Set(physicalAi.mock.calls.map(([turn]) => turn.phase)),
            ).toEqual(new Set(['ally', 'enemy']));
            expect(
              physicalAi.mock.results.map(({ value }) => value),
            ).toContainEqual(
              expect.objectContaining({
                kind: 'strategy',
                id: 59,
                cell: reserve.position,
              }),
            );
            expect(reserve.hp).toBeGreaterThan(10);
            const heal = battleMotions.findIndex(
              (motion) =>
                motion.kind === 'strategy' &&
                motion.targets.some(({ slot }) => slot === reserve.slot),
            );
            expect(heal).toBeGreaterThanOrEqual(0);
            expect(battleMotions.slice(heal + 1)).toContainEqual(
              expect.objectContaining({
                kind: 'result-panel',
                slot: reserve.slot,
                before: expect.objectContaining({ hp: 10 }),
                after: expect.objectContaining({ hp: expect.any(Number) }),
              }),
            );
            return;
          }
          if (outcome) {
            const ally = onMap.find((unit) => unit.kind === 2)!;
            const gold = state.gold;
            const consumables = state.inventory.consumables(190);
            beforeReward = { gold, consumables };
            const winCount = memory.r8(
              state.person(lead.personId).address + 0x28,
            );
            const idleBoard = latestBoard;
            let idleAutosave: EncodedCampaignSave | undefined;
            if (saves) {
              expect(await saves.flush()).toEqual({ kind: 'saved' });
              idleAutosave = autosave;
              expect(idleAutosave).toBeDefined();
              expect(
                CampaignSave.decode(idleAutosave!.body).summary.scenario,
              ).toBe(state.scenario);
              memory.w8(BATTLE_STATE + 3, 1);
            } else
              seedEnding = () => {
                for (const unit of onMap) {
                  if (
                    outcome !== 'draw' &&
                    (unit.kind === 1 || unit.kind === 3)
                  )
                    unit.state = 3;
                }
                map.rebuildOccupancy();
                if (outcome === 'draw') memory.w8(BATTLE_STATE + 2, 49);
                ally.flags |= 6;
                ally.status = 0x55;
                ally.hp = 1;
                ally.mp = 0;
              };
            expect(
              session.submitBattleTurn(battle.turn, { kind: 'end-phase' }),
            ).toBe(true);
            async function awaitOutcome(assertion: () => void) {
              await vi.waitFor(
                () => {
                  if (latestPhase.kind === 'fault')
                    throw new Error(latestPhase.message);
                  assertion();
                },
                { interval: 5, timeout: 5_000 },
              );
            }
            function defeatPrompt() {
              expect(latestPhase.kind).toBe('waiting');
              if (latestPhase.kind !== 'waiting')
                throw new Error('Expected a defeat prompt');
              return latestPhase.pending;
            }
            if (outcome === 'defeat') {
              await awaitOutcome(() =>
                expect(defeatPrompt().request).toMatchObject({
                  kind: 'input',
                  payload: {
                    kind: 'message',
                    text: '因为战斗时间过长，撤退。',
                  },
                }),
              );
              expect(memory.r8(BATTLE_STATE + 1)).toBe(0);
              const warning = defeatPrompt().token;
              expect(
                session.reply({
                  ...warning,
                  kind: 'input',
                  payload: { kind: 'ack' },
                }),
              ).toBe(true);
              expect(defeatPrompt().request).toMatchObject({
                kind: 'input',
                payload: { kind: 'yes-no', text: '再玩一次吗？' },
              });
              expect(memory.r8(BATTLE_STATE + 1)).toBe(3);
              expect(memory.r8(GS + 5)).toBe(0);
              expect(lead.state).toBe(3);
              expect(state.gold).toBe(gold);
              expect(entries.at(-1)).toBe('S_107.eex');
              expect(
                session.reply({
                  ...warning,
                  kind: 'input',
                  payload: { kind: 'ack' },
                }),
              ).toBe(false);
              const answer = {
                ...defeatPrompt().token,
                kind: 'input',
                payload: { kind: 'yes-no', yes: true },
              } as const;
              expect(session.reply(answer)).toBe(true);
              expect(latestPhase).toMatchObject({
                kind: 'transition',
                transition: { kind: 'title' },
              });
              session.returnToTitle();
              expect(latestPhase).toEqual({ kind: 'title' });
              expect(await saves!.flush()).toEqual({ kind: 'clean' });
              expect(autosave).toEqual(idleAutosave);

              expect(await saves!.load(AUTOSAVE_SLOT)).toEqual({
                kind: 'loaded',
                playTime: 0,
              });
              expect(latestPhase).toMatchObject({
                kind: 'battle-turn',
                location: { file: 'S_107.eex' },
                turn: { selectable: battle.turn.selectable },
              });
              expect(latestBoard).toMatchObject({
                phase: 'player',
                round: idleBoard!.round,
                roundLimit: idleBoard!.roundLimit,
                units: idleBoard!.units,
              });
              expect(session.reply(answer)).toBe(false);
              expect(saveError).not.toHaveBeenCalled();

              session.returnToTitle();
              retry = true;
              await session.newGame();
              expect(nextFile).toBe('R_000.eex');
              expect(session.reply(answer)).toBe(false);
              return;
            }
            await awaitOutcome(() => expect(nextFile).toBe('R_107.eex'));
            expect(entries.slice(-2)).toEqual(['S_107.eex', 'R_107.eex']);
            expect(state.scenario).toBe(214);
            expect(memory.r8(BATTLE_STATE + 1)).toBe(2);
            expect(memory.r8(state.person(lead.personId).address + 0x28)).toBe(
              winCount,
            );
            expect(memory.r8(BATTLE_STATE + 2)).toBe(
              outcome === 'draw' ? 49 : 0,
            );
            expect(ally.status).toBe(0);
            expect(ally.flags & 6).toBe(0);
            expect(ally.hp).toBe(
              maximumResource(
                state,
                state.person(ally.personId),
                { classes, items, families },
                5,
              ),
            );
            expect(ally.mp).toBe(0);
            expect(lead).toMatchObject({
              state: 2,
              position: { x: 11, y: 0 },
              status: 0,
            });
            expect(map.slotAt(lead.position)).toBe(lead.slot);
            const prize =
              outcome === 'win-three'
                ? 5_000
                : outcome === 'win-two'
                  ? 3_000
                  : 1_000;
            expect(state.gold - gold).toBe(
              prize + (state.partyAverageLevel() + 7) * 100,
            );
            expect(rewardScreens).toEqual([
              { gold: state.gold - gold, items: [190, 190, 190] },
            ]);
            expect(state.inventory.consumables(190) - consumables).toBe(3);
            const lines = outcomeDialogue.join('\n');
            if (outcome === 'draw') {
              expect(lines).toContain('時間到！勝負未分。');
            } else {
              expect(lines).toContain('藍隊獲勝。');
              expect(lines).toContain(`${prize}元`);
            }
            expect(state.variables.flag(100)).toBe(false);
            expect(state.variables.ev(4051)).toBe(0);
            return;
          }
          async function submit(command: BattleTurnCommand) {
            const previous = playerPhase!;
            expect(session.submitBattleTurn(previous.turn, command)).toBe(true);
            await vi.waitFor(
              () => {
                if (latestPhase.kind === 'fault')
                  throw new Error(latestPhase.message);
                expect(
                  playerPhase?.turn,
                  `${command.kind}: ${latestPhase.kind}`,
                ).not.toBe(previous.turn);
              },
              {
                interval: 5,
                timeout: command.kind === 'end-phase' ? 10_000 : 1_000,
              },
            );
            expect(playerPhase?.location).toEqual(previous.location);
            return playerPhase!.turn;
          }
          const initial = battle.turn;
          const before = memory.snapshot();
          expect(session.openBattleParty({ ...initial })).toBeUndefined();
          const battleParty = session.openBattleParty(initial)!;
          expect(battleParty.equipmentEnabled).toBe(false);
          expect(battleParty.people.length).toBeGreaterThan(0);
          expect(session.openBattleParty(initial)).toBeUndefined();
          expect(
            session.submitBattleTurn(initial, { kind: 'select', slot: 0 }),
          ).toBe(false);
          expect(
            session.submitParty(battleParty, { kind: 'unequip-all' }),
          ).toBeUndefined();
          const ordered = session.submitParty(battleParty, {
            kind: 'sort',
            column: 'id',
          })!;
          expect(ordered.sort?.column).toBe('id');
          expect(
            session.submitParty(battleParty, { kind: 'cancel' }),
          ).toBeUndefined();
          expect(session.openBattleParty(initial)).toBeUndefined();
          session.submitParty(ordered, { kind: 'cancel' });
          expect(memory.snapshot()).toEqual(before);
          expect(
            session.submitBattleTurn(initial, { kind: 'select', slot: 60 }),
          ).toBe(false);
          expect(session.submitBattleTurn(initial, { kind: 'wait' })).toBe(
            false,
          );
          expect(memory.snapshot()).toEqual(before);
          const selected = await submit({ kind: 'select', slot: 0 });
          expect(session.openBattleParty(initial)).toBeUndefined();
          expect(session.openBattleParty(selected)).toBeUndefined();
          const selectedState = memory.snapshot();
          expect(session.submitBattleTurn(initial, { kind: 'wait' })).toBe(
            false,
          );
          expect(
            session.submitBattleTurn(selected, {
              kind: 'move',
              cell: { x: 99, y: 0 },
            }),
          ).toBe(false);
          expect(
            session.submitBattleTurn(selected, {
              kind: 'attack',
              cell: lead.position,
            }),
          ).toBe(false);
          expect(memory.snapshot()).toEqual(selectedState);
          await submit({ kind: 'undo' });
          expect(state.variables.flag(20)).toBe(true);
          expect(battleDialogues).toBe(2);

          const ally = onMap.find((unit) => unit.kind === 1)!;
          const allyAi = ally.ai;
          const allyFlags = ally.flags;
          ally.ai = 7;
          ally.flags &= ~0x86;
          state.variables.setFlag(20, false);
          const actor = await submit({ kind: 'select', slot: lead.slot });
          holdBattleDialogue = true;
          expect(session.submitBattleTurn(actor, { kind: 'wait' })).toBe(true);
          await vi.waitFor(() => expect(heldReply).toBeDefined(), {
            interval: 5,
          });
          expect(state.variables.flag(20)).toBe(false);
          expect(session.submitBattleTurn(actor, { kind: 'wait' })).toBe(false);
          expect(session.poll(actor.generation)).toBe(false);
          const reply = heldReply!;
          expect(
            session.reply({ ...reply, generation: reply.generation - 1 }),
          ).toBe(false);
          expect(session.reply(reply)).toBe(true);
          expect(session.reply(reply)).toBe(false);
          await vi.waitFor(
            () => expect(playerPhase?.turn.selectable).toEqual([ally.slot]),
            { interval: 5 },
          );
          expect(state.variables.flag(20)).toBe(true);
          expect(battleDialogues).toBe(4);
          await submit({ kind: 'select', slot: ally.slot });
          expect(await submit({ kind: 'wait' })).toMatchObject({
            selectable: [],
            confirmEndPhase: true,
          });
          expect(
            (await submit({ kind: 'cancel' })).confirmEndPhase,
          ).toBeUndefined();
          expect(battleDialogues).toBe(4);
          expect(ally.acted).toBe(true);
          ally.ai = allyAi;
          ally.flags = allyFlags;
          lead.flags &= ~6;

          // Keep the deployed combatants and clear a lane for the action lifecycle.
          const foe = state.unit(60);
          for (const unit of onMap)
            if (unit.slot !== lead.slot && unit.slot !== foe.slot)
              unit.state = 0;
          const origin = { x: 3, y: 3 };
          const destination = { x: 4, y: 3 };
          const enemyCell = { x: 5, y: 3 };
          lead.position = origin;
          lead.facing = 0;
          foe.position = enemyCell;
          foe.hp = 1;
          memory.w32(0x501bf0, 0);
          for (const cell of [origin, destination, enemyCell])
            map.setTerrain(cell, 0);
          function skill(id: number, enabled: boolean, person = lead.personId) {
            const row = memory.r32(0x500c3b) + 16 * id;
            memory.fill(row, 16, 0xff);
            if (enabled) {
              memory.w16(row, person);
              memory.w8(row + 2, 1);
            }
          }
          skill(0x38, true);
          skill(90, true);
          const selectedLead = await submit({ kind: 'select', slot: 0 });
          const originalMp = lead.mp;
          lead.mp = 100;
          lead.setStatusTurns(1, 0);
          learnStrategy(memory, 75, lead.personId, 1);
          const teleport = await submit({ kind: 'strategy', id: 75 });
          expect(teleport.selection?.mode).toBe('strategy-move');
          expect(session.submitBattleTurn(selectedLead, { kind: 'wait' })).toBe(
            false,
          );
          expect(
            session.submitBattleTurn(teleport, {
              kind: 'move',
              cell: enemyCell,
            }),
          ).toBe(false);
          expect((await submit({ kind: 'cancel' })).selection?.mode).toBe(
            'action',
          );
          expect(lead.mp).toBe(100);
          expect(memory.r8(0x500ad3)).toBe(0);
          lead.mp = originalMp;
          const beforeWalk = battleMotions.length;
          await submit({ kind: 'move', cell: destination });
          expect(battleMotions.slice(beforeWalk)).toEqual([
            {
              kind: 'walk',
              slot: lead.slot,
              from: origin,
              path: [{ cell: destination, facing: 1 }],
            },
          ]);
          expect(lead).toMatchObject({
            position: destination,
            facing: 1,
            moved: true,
            acted: false,
          });
          expect(map.slotAt(origin)).toBe(EMPTY_MAP_CELL);
          await submit({ kind: 'undo' });
          expect(lead).toMatchObject({
            position: origin,
            facing: 0,
            moved: false,
            acted: false,
          });
          expect(map.slotAt(destination)).toBe(EMPTY_MAP_CELL);

          await submit({ kind: 'select', slot: 0 });
          const extra = await submit({ kind: 'wait' });
          expect(extra.selection).toMatchObject({
            mode: 'extra-move',
            slot: 0,
          });
          expect(
            session.submitBattleTurn(extra, {
              kind: 'attack',
              cell: enemyCell,
            }),
          ).toBe(false);
          // S_107 refreshes the shared skill table during the first action poll.
          skill(0x38, true);
          memory.w8(0x508b00, 0);
          expect(
            (await submit({ kind: 'move', cell: destination })).selectable,
          ).toContain(0);
          expect(memory.r8(0x508b00)).toBe(0xff);
          expect(lead).toMatchObject({
            position: destination,
            acted: false,
            moved: false,
          });

          skill(90, false);
          skill(0x40, true);
          skill(0x1e, true);
          await submit({ kind: 'select', slot: 0 });
          const beforeStrike = battleMotions.length;
          const criticalDialogueSetting = memory.r8(0x501a76);
          memory.w8(0x501a76, 1);
          const afterStrike = await submit({ kind: 'attack', cell: enemyCell });
          memory.w8(0x501a76, criticalDialogueSetting);
          expect(afterStrike.selectable).toContain(0);
          expect(battleMotions.slice(beforeStrike)).toMatchObject([
            {
              kind: 'strategy-popup',
              text: '咒骂',
              caster: { slot: 60, cell: enemyCell },
              intro: { focus: destination },
            },
            {
              kind: 'strategy',
              caster: { slot: foe.slot, cell: enemyCell },
              targets: [{ slot: lead.slot, cell: destination }],
            },
            {
              kind: 'camera',
              cell: destination,
              mode: 'ensure-visible',
            },
            {
              kind: 'strike',
              attacker: { slot: lead.slot, cell: destination },
              target: { slot: foe.slot, cell: enemyCell },
              damage: 1,
              defeated: true,
            },
            { kind: 'retreat', unit: { slot: foe.slot, cell: enemyCell } },
          ]);
          expect(foe).toMatchObject({ hp: 0, state: 3 });
          expect(lead.byte(0x24)).toBe(1);
          expect(map.slotAt(enemyCell)).toBe(EMPTY_MAP_CELL);
          await submit({ kind: 'select', slot: 0 });
          expect((await submit({ kind: 'wait' })).selectable).toEqual([]);
          expect(lead).toMatchObject({ acted: true, moved: true });

          lead.position = origin;
          lead.flags &= ~6;
          const hp = lead.hp;
          memory.w16(map.mineAddress(destination), 208 | (2 << 8));
          await submit({ kind: 'select', slot: 0 });
          expect(
            (await submit({ kind: 'move', cell: destination })).selection,
          ).toBeUndefined();
          expect(lead.acted).toBe(true);
          expect(lead.hp).toBeLessThan(hp);
          expect(memory.r16(map.mineAddress(destination))).toBe(0);
          expect(
            session.submitBattleTurn(playerPhase!.turn, { kind: 'undo' }),
          ).toBe(false);

          lead.position = origin;
          lead.hp = hp;
          lead.state = 2;
          lead.flags &= ~6;
          lead.status = 0;
          foe.hp = 100;
          foe.state = 2;
          skill(0x52, true, foe.personId);
          await submit({ kind: 'select', slot: 0 });
          expect(
            (await submit({ kind: 'move', cell: destination })).selection,
          ).toBeUndefined();
          expect(foe.byte(0x22)).toBe(1);
          expect(lead.acted).toBe(true);
          expect(session.poll(generation)).toBe(false);

          ally.position = { x: 8, y: 8 };
          ally.state = 2;
          ally.flags = 0;
          ally.ai = 1;
          foe.flags = 0;
          foe.ai = 1;
          foe.setStatusTurns(0, 3);
          foe.setBuff(0, 6);
          const thirdSide = onMap.find((unit) => unit.kind === 3)!;
          thirdSide.state = 2;
          thirdSide.ai = 1;
          passingSlot = thirdSide.slot;

          // S_107 withdraws its lead during the first ally checkpoint.
          const reserve = state.unit(1);
          reserve.personId = 119;
          reserve.kind = 0;
          reserve.ai = 7;
          reserve.position = { x: 3, y: 4 };
          reserve.hp = 1;
          reserve.state = 2;
          reserve.setStatusTurns(3, 3);
          reserve.setBuff(0, 6);
          map.setTerrain(reserve.position, 18);
          memory.w8(0x501bd2, 2);
          const visibility =
            0x4934b0 + reserve.position.x + reserve.position.y * map.width;
          memory.w8(visibility, 8);
          expect(memory.r8(0x4b3d0a)).toBe(0);
          expect(memory.r8(0x4b4228)).toBe(1);
          const beforeAi = battleMotions.length;
          const nextPlayer = await submit({ kind: 'end-phase' });
          const aiMotions = battleMotions.slice(beforeAi);
          expect(aiMotions).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind: 'walk',
                slot: ally.slot,
                from: { x: 8, y: 8 },
                path: expect.arrayContaining([
                  expect.objectContaining({ cell: ally.position }),
                ]),
              }),
            ]),
          );
          const walk = aiMotions.findIndex(
            (motion) => motion.kind === 'walk' && motion.slot === ally.slot,
          );
          expect(walk).toBeGreaterThan(0);
          expect(aiMotions[walk - 1]).toMatchObject({
            kind: 'camera',
            cell: { x: 8, y: 8 },
            mode: 'ai-preview',
          });
          expect(
            aiTurns
              .filter(({ slot }) => slot !== passingSlot)
              .map(({ phase, slot, round, pass }) => [
                phase,
                slot,
                round,
                pass,
              ]),
          ).toEqual([
            ['ally', ally.slot, 1, 0],
            ['enemy', foe.slot, 1, 0],
          ]);
          expect(
            aiTurns
              .filter(({ slot }) => slot === passingSlot)
              .map(({ phase, pass }) => [phase, pass]),
          ).toEqual([
            ['enemy', 0],
            ['enemy', 1],
          ]);
          expect(ally.position).not.toEqual({ x: 8, y: 8 });
          expect(foe.statusTurns(0)).toBe(2);
          expect(foe.buff(0)).toBe(5);
          expect(allyChoices).toEqual([]);
          expect(variables.flag(21)).toBe(true);
          expect(lead.state).toBe(3);
          expect(reserve.statusTurns(3)).toBe(2);
          expect(reserve.buff(0)).toBe(5);
          expect(reserve.hp).toBeGreaterThan(1);
          expect(memory.r8(visibility) & 9).toBe(9);
          expect(memory.r8(0x4b3d0a)).toBe(1);
          expect(memory.r8(0x4b3d18)).toBe(0);
          expect(memory.r8(0x4b4228)).toBe(1);
          expect(memory.r8(0x500c47)).toBe(2);
          expect(nextPlayer.selectable).toEqual([reserve.slot]);

          // Replay the round-one dialogue to verify leaving during an EEX wait.
          memory.w8(0x4b3d0a, 0);
          reserve.state = 0;
          lead.state = 2;
          lead.flags &= ~6;
          lead.status = 0;
          state.variables.setFlag(20, false);
          heldReply = undefined;
          const terminalTurn = await submit({
            kind: 'select',
            slot: lead.slot,
          });
          holdBattleDialogue = true;
          expect(session.submitBattleTurn(terminalTurn, { kind: 'wait' })).toBe(
            true,
          );
          await vi.waitFor(() => expect(heldReply).toBeDefined(), {
            interval: 5,
          });
          session.returnToTitle();
          expect(session.reply(heldReply!)).toBe(false);
          expect(session.submitBattleTurn(terminalTurn, { kind: 'wait' })).toBe(
            false,
          );
          expect(latestPhase).toEqual({ kind: 'title' });
          expect(state.variables.flag(20)).toBe(false);
        } finally {
          write.mockRestore();
        }
      } else {
        expect(session.openSortie(generation)).toBeUndefined();
      }
      expect(pack.diagnostics()).toMatchObject({
        residentShards: 0,
        residentBytes: 0,
        inFlightShards: 0,
      });
    } finally {
      clearTimeout(cancelTimer);
      session.returnToTitle();
      await saves?.dispose();
      if (playerPhase)
        expect(
          session.submitBattleTurn(playerPhase.turn, {
            kind: 'select',
            slot: 0,
          }),
        ).toBe(false);
      newGame.mockRestore();
      physicalAi?.mockRestore();
    }
  },
  60_000,
);

it.skipIf(!installed)(
  'cold-restores the S_107 player phase and rejects invalid battle checkpoints',
  async () => {
    const pack = await PackageContent.open({
      async loadJson(path) {
        return JSON.parse(
          await readFile(join(resources, `${path}.json`), 'utf8'),
        );
      },
      async loadBuffer(path) {
        return {
          bytes: Uint8Array.from(
            await readFile(join(resources, `${path}.bin`)),
          ),
          release() {},
        };
      },
    });
    const metadata = {
      chapterTitle: 'S_107',
      savedAt: '2026-12-25T00:00:00.000Z',
      playTime: 85,
    };
    type Update = SessionUpdate<CommonEexProtocol>;
    type Turn = Extract<Update['phase'], { kind: 'battle-turn' }>;
    type Wait = Extract<Update['phase'], { kind: 'waiting' }>;
    function runtime() {
      let current: Update | undefined;
      let entry: Update | undefined;
      let entrySave: ReturnType<typeof session.captureCheckpoint>;
      let expectedTitle = '';
      let setup = 0;
      let party = 0;
      const waiting: Array<{
        location: Wait['location'];
        request: Wait['pending']['request'];
        token: Wait['pending']['token'];
      }> = [];
      let bgm: number | undefined;
      const session = createCampaignSession(
        pack,
        (update) => {
          current = update;
          const { phase } = update;
          const pendingRequest =
            phase.kind === 'waiting' && phase.pending.request;
          for (const effect of pendingRequest &&
          pendingRequest.kind === 'effect'
            ? [...update.effects, pendingRequest.payload]
            : update.effects) {
            if (effect.kind === 'audio' && effect.channel === 'bgm')
              bgm = effect.id;
            if (effect.kind === 'label' && effect.label !== 'place')
              expectedTitle = effect.text;
          }
          if (
            phase.kind === 'running' &&
            update.entered?.file === 'S_107.eex'
          ) {
            expect(entry).toBeUndefined();
            entry = update;
            entrySave = session.captureCheckpoint({
              savedAt: metadata.savedAt,
              playTime: metadata.playTime,
            });
            expect(entrySave).toBeDefined();
            expect(JSON.parse(entrySave!.summary).chapterTitle).toBe(
              update.restored?.chapterTitle ?? expectedTitle,
            );
          }
          if (phase.kind !== 'waiting') return;
          const { request, token } = phase.pending;
          if (
            phase.location.file === 'S_107.eex' &&
            phase.location.scene === 1
          ) {
            expect(session.captureCheckpoint(metadata)).toBeUndefined();
            waiting.push({ location: phase.location, request, token });
          }
          queueMicrotask(() => {
            let input: CommonInputReply = { kind: 'ack' };
            if (request.kind === 'input' && request.payload.kind === 'choice') {
              const row =
                phase.location.scene === 1 &&
                phase.location.file === 'S_107.eex'
                  ? [1, 1, 0][party++]
                  : phase.location.file === 'R_107.eex'
                    ? battleSetup[setup++].row
                    : 0;
              input = { kind: 'choice', selected: [row] };
            }
            session.reply(
              request.kind === 'input'
                ? { ...token, kind: 'input', payload: input }
                : { ...token, kind: 'effect', payload: { kind: 'done' } },
            );
          });
        },
        { decide: () => ({ kind: 'pass' }) },
      );
      function turn(): Turn {
        const phase = current?.phase;
        if (phase?.kind !== 'battle-turn')
          throw new Error(JSON.stringify(phase));
        return phase;
      }
      async function submit(command: BattleTurnCommand): Promise<Turn> {
        const previous = turn().turn;
        expect(session.submitBattleTurn(previous, command)).toBe(true);
        await vi.waitFor(() => expect(turn().turn).not.toBe(previous), {
          interval: 5,
          timeout: 10_000,
        });
        return turn();
      }
      return {
        session,
        latest: () => current!,
        turn,
        submit,
        waiting,
        bgm: () => bgm,
        entry: () => entry,
        entrySave: () => entrySave!,
      };
    }
    const newGame = vi.spyOn(CampaignState.prototype, 'newGame');
    const original = runtime();
    const restored = runtime();
    const entryRestored = runtime();
    const read = (body: string) => JSON.parse(JSON.parse(body).payload);
    try {
      await original.session.newGame();
      await vi.waitFor(() =>
        expect(original.latest().phase).toMatchObject({
          kind: 'idle',
          location: { file: 'R_107.eex' },
        }),
      );
      expect(
        original.session.openSortie(original.latest().generation),
      ).toBeUndefined();
      await vi.waitFor(
        () =>
          expect(original.turn().location).toMatchObject({
            file: 'S_107.eex',
            scene: 1,
          }),
        { timeout: 8_000 },
      );
      const entry = original.entrySave();
      const entrySummary = JSON.parse(entry.summary);
      expect(entrySummary.chapterTitle).toBeTruthy();
      expect(read(entry.body).checkpoint).toMatchObject({
        kind: 'battle',
        cursor: { scene: 0, nextWaitId: 1 },
        stage: { kind: 'entry' },
      });
      expect(await entryRestored.session.restoreCheckpoint(entry.body)).toBe(
        metadata.playTime,
      );
      expect(entryRestored.entry()).toMatchObject({
        entered: original.entry()?.entered,
        restored: {
          playTime: metadata.playTime,
          chapterTitle: entrySummary.chapterTitle,
        },
      });
      expect(entryRestored.entrySave().summary).toBe(entry.summary);
      await vi.waitFor(
        () =>
          expect(entryRestored.turn().location).toEqual(
            original.turn().location,
          ),
        { timeout: 8_000 },
      );
      expect(entryRestored.latest().board).toEqual(original.latest().board);
      expect(entryRestored.waiting.map(({ request }) => request)).toEqual(
        original.waiting.map(({ request }) => request),
      );
      expect(
        entryRestored.session.submitBattleTurn(original.turn().turn, {
          kind: 'end-phase',
        }),
      ).toBe(false);
      const live = entryRestored.latest();
      const badEntry = read(entry.body);
      badEntry.checkpoint.cursor.scene = 1;
      const envelope = JSON.parse(entry.body);
      envelope.payload = JSON.stringify(badEntry);
      envelope.checksum = checksum(envelope.payload);
      await expect(
        entryRestored.session.restoreCheckpoint(JSON.stringify(envelope)),
      ).rejects.toThrow('Invalid campaign entry checkpoint');
      expect(entryRestored.latest()).toBe(live);

      const state = newGame.mock.contexts[0] as CampaignState;
      const field = new BattleMap(state.memory);
      const patch = { x: 0, y: 0 };
      const mark = { x: 1, y: 0 };
      field.placeObstacle(patch, field.rawTerrainAt(patch), 4);
      field.placeObstacle(mark, field.rawTerrainAt(mark), 1);
      const slot = original.turn().turn.selectable[0];
      await original.submit({ kind: 'select', slot });
      await original.submit({ kind: 'cancel' });
      const board = original.latest().board;
      expect(board).toMatchObject({
        map: { id: 108 },
        phase: 'player',
        round: 1,
      });
      expect(board?.objective).toContain('戰鬥分出勝負');
      expect(board?.artwork.patches).toContainEqual({ cell: patch, patch: 0 });
      expect(board?.artwork.markers).toContainEqual({ cell: mark, marker: 1 });
      const save = original.session.captureCheckpoint(metadata)!;
      expect(save).toBeDefined();
      const oldTurn = original.turn().turn;
      const previousWaits = original.waiting.length;
      expect(await restored.session.restoreCheckpoint(save.body)).toBe(
        metadata.playTime,
      );
      const resumed = restored.latest();
      expect(resumed.entered).toEqual(original.turn().location);
      expect(resumed.board).toEqual(board);
      expect(resumed.board?.map).not.toBe(board?.map);
      expect(resumed.generation).toBeGreaterThan(oldTurn.generation);
      expect(restored.turn().turn).toEqual({
        ...oldTurn,
        generation: resumed.generation,
      });
      expect(
        restored.session.submitBattleTurn(oldTurn, { kind: 'end-phase' }),
      ).toBe(false);
      expect(original.bgm()).toEqual(expect.any(Number));
      expect(resumed.effects).toEqual([
        { kind: 'battle-refresh' },
        { kind: 'audio', channel: 'bgm', id: original.bgm() },
      ]);
      const serialized = read(save.body);
      const recaptured = read(
        restored.session.captureCheckpoint(metadata)!.body,
      );
      expect(recaptured.memory).toEqual(serialized.memory);
      expect(recaptured.random).toEqual(serialized.random);
      expect(recaptured.checkpoint.stage).toEqual(serialized.checkpoint.stage);

      const mutations: Array<[(bad: typeof serialized) => void, string]> = [
        [
          (bad) => {
            bad.checkpoint.stage.field.map = -1;
          },
          'Invalid battle field checkpoint',
        ],
        [
          (bad) => {
            bad.checkpoint.stage.field.triggers = [0x42, 0x42];
          },
          'Invalid battle field checkpoint',
        ],
        [
          (bad) => {
            bad.checkpoint.stage.phase = 'enemy';
          },
          'Invalid battle stage checkpoint',
        ],
        [
          (bad) => {
            bad.checkpoint.cursor.scene = 0;
          },
          'Invalid battle stage checkpoint',
        ],
        [
          (bad) => {
            const address = MAP_BUFFER + MAP_OCCUPANCY_OFFSET;
            const firstPage = Math.floor(address / PAGE_SIZE);
            bad.memory.pages = bad.memory.pages.filter(
              ([page]: [number]) => page !== firstPage,
            );
          },
          'Invalid battle map memory',
        ],
      ];
      for (const [mutate, message] of mutations) {
        const envelope = JSON.parse(save.body);
        const bad = read(save.body);
        mutate(bad);
        envelope.payload = JSON.stringify(bad);
        envelope.checksum = checksum(envelope.payload);
        await expect(
          restored.session.restoreCheckpoint(JSON.stringify(envelope)),
        ).rejects.toThrow(message);
        expect(restored.latest()).toBe(resumed);
      }

      const [next, loadedNext] = await Promise.all([
        original.submit({ kind: 'select', slot }),
        restored.submit({ kind: 'select', slot }),
      ]);
      expect(loadedNext.turn.selection).toEqual(next.turn.selection);
      expect(restored.session.captureCheckpoint(metadata)).toBeUndefined();
      await Promise.all([
        original.submit({ kind: 'cancel' }),
        restored.submit({ kind: 'cancel' }),
      ]);
      const [progress, loadedProgress] = await Promise.all([
        original.submit({ kind: 'end-phase' }),
        restored.submit({ kind: 'end-phase' }),
      ]);
      expect(restored.latest().board).toEqual(original.latest().board);
      expect(restored.latest().board?.round).toBeGreaterThan(board!.round);
      expect(loadedProgress.turn).toEqual({
        ...progress.turn,
        generation: resumed.generation,
      });
      const advanced = read(original.session.captureCheckpoint(metadata)!.body);
      const loadedAdvanced = read(
        restored.session.captureCheckpoint(metadata)!.body,
      );
      expect(loadedAdvanced.memory).toEqual(advanced.memory);
      expect(loadedAdvanced.random).toEqual(advanced.random);
      expect(loadedAdvanced.random.ordinal).toBeGreaterThan(
        serialized.random.ordinal,
      );
      expect(restored.waiting.length).toBeGreaterThan(0);
      expect(restored.waiting).toEqual(
        original.waiting.slice(previousWaits).map((wait) => ({
          ...wait,
          token: { ...wait.token, generation: resumed.generation },
        })),
      );
    } finally {
      original.session.returnToTitle();
      restored.session.returnToTitle();
      entryRestored.session.returnToTitle();
      newGame.mockRestore();
    }
  },
  25_000,
);
