import { learnStrategy } from '../../../assets/scripts/core/xingai/eex/handlers/extensions';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PackageContent } from '../../../assets/scripts/adapters/xingai/content/package-content';
import { createCampaignSession } from '../../../assets/scripts/application/xingai/session/campaign';
import { PhysicalBattleAi } from '../../../assets/scripts/core/xingai/battle/ai/physical';
import type {
  BattleTurnCommand,
  SessionUpdate,
} from '../../../assets/scripts/application/xingai/session/session';
import {
  BattleMap,
  decodeBattleMap,
  EMPTY_MAP_CELL,
} from '../../../assets/scripts/core/xingai/battle/map/map';
import type { BattleFamily } from '../../../assets/scripts/core/xingai/battle/map/terrain';
import {
  BATTLE_STATE,
  maximumResource,
} from '../../../assets/scripts/core/xingai/battle/map/deployment';
import { BattleMovement } from '../../../assets/scripts/core/xingai/battle/map/movement';
import { BattleActions } from '../../../assets/scripts/core/xingai/battle/rules/actions';
import type { BattleAiTurn } from '../../../assets/scripts/core/xingai/battle/turns/phases';
import type {
  EexClass,
  EexItem,
} from '../../../assets/scripts/core/xingai/eex/handlers/party';
import type {
  CommonEexProtocol,
  CommonInputReply,
} from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import type { EexReply } from '../../../assets/scripts/core/xingai/eex/machine/host';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import {
  IMAGE_SIZE,
  MAP_BUFFER,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { XingaiMemory } from '../../../assets/scripts/core/xingai/state/memory/memory';
import {
  GS,
  NO_PERSON,
  SORTIE_FORCED,
  SORTIE_LIST,
  SORTIE_PENDING,
  SORTIE_RING,
  UNIT_COUNT,
} from '../../../assets/scripts/core/xingai/state/records/layout';

const resources = process.env.XINGAI_PACKAGE_RESOURCES ?? 'assets/resources';
const installed = existsSync(join(resources, 'xingai/boot.json'));

function physicalHookFixture() {
  const state = new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [],
    shops: [],
  });
  const rules = {
    classes: new Map(),
    items: new Map(),
    families: new Map([[0, { id: 0, terrain_effect: [100], move_cost: [1] }]]),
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
  const actions = new BattleActions(state, rules, movement, {}, strategies);
  return {
    state,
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

it('skips spell pursuit and counter after a physical KO', () => {
  const { a, d, skills, actions, strategies } = physicalHookFixture();
  d.hp = 1;
  skills.set(0x5d, 2).set(0x5f, 3);
  expect(actions.attack(a, d)).toHaveLength(1);
  expect(d.hp).toBe(0);
  expect(strategies.castAt).toHaveBeenCalledTimes(0);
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
  async ({ choices, records, destination, idleScene, outcome, defaultAi }) => {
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
    let battleRefreshes = 0;
    const setupChoices: { row: number; option: string; modal: boolean }[] = [];
    let entryState: ReturnType<typeof battleState> | undefined;
    const newGame = vi.spyOn(CampaignState.prototype, 'newGame');
    const physicalAi =
      defaultAi === 'reduced' || defaultAi === 'cancel'
        ? vi.spyOn(PhysicalBattleAi.prototype, 'decide')
        : undefined;
    let cancelDecisions: number | undefined;
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    let roundTwo: number | undefined;
    const fullAiPhases = new Set<number>();
    let generation = 0;
    type Phase = SessionUpdate<CommonEexProtocol>['phase'];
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
    let passingSlot: number | undefined;
    let playerPhase: Extract<Phase, { kind: 'battle-turn' }> | undefined;
    let finish: (phase: Phase) => void;
    let fail: (reason: unknown) => void;
    const done = new Promise<Phase>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });

    const session = createCampaignSession(
      pack,
      (update) => {
        if (update.entered) {
          entries.push(update.entered.file);
          if (update.entered.file === 'S_107.eex') {
            const state = newGame.mock.contexts[0] as CampaignState;
            entryState = battleState(state);
          }
          if (
            update.entered.file === 'S_107.eex' &&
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
        battleRefreshes += update.effects.filter(
          (effect) => effect.kind === 'battle-refresh',
        ).length;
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
          update.effects.some((effect) => effect.kind === 'battle-refresh')
        ) {
          cancelDecisions = physicalAi.mock.calls.length;
          cancelTimer = setTimeout(() => session.returnToTitle(), 0);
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
          const cancelled = session.openSortie(generation)!;
          expect(cancelled).toMatchObject({
            candidates: [157],
            locked: [157],
            minimum: 1,
            maximum: 1,
          });
          expect(session.poll(generation)).toBe(false);
          expect(session.openParty(generation)).toBeUndefined();
          expect(
            session.submitSortie(cancelled, { kind: 'confirm', people: [0] }),
          ).toBe(false);
          expect(session.submitSortie(cancelled, { kind: 'cancel' })).toBe(
            true,
          );
          expect(write).not.toHaveBeenCalled();
          const opened = session.openSortie(generation)!;
          const selection = session.sortSortie(opened, 'right')!;
          expect(selection.sort).toEqual({ current: 2, left: 0, right: 2 });
          expect(session.submitSortie(opened, { kind: 'cancel' })).toBe(false);
          expect(
            session.submitSortie(cancelled, { kind: 'confirm', people: [157] }),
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
          const continued = new Promise<Phase>((resolve, reject) => {
            finish = resolve;
            fail = reject;
          });
          sortieConfirmed = true;
          expect(
            session.submitSortie(selection, { kind: 'confirm', people: [157] }),
          ).toBe(true);
          expect(
            session.submitSortie(selection, { kind: 'confirm', people: [157] }),
          ).toBe(false);
          const battle = await continued;
          expect(battle.kind, JSON.stringify(battle)).toBe('battle-turn');
          expect(battle).toMatchObject({
            kind: 'battle-turn',
            location: { index: 215, file: 'S_107.eex', scene: 1 },
          });
          expect(session.poll(generation)).toBe(false);
          expect(setupChoices).toEqual(battleSetup);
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
            const state = newGame.mock.contexts[0] as CampaignState;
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
          const state = newGame.mock.contexts[0] as CampaignState;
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
            return;
          }
          if (outcome) {
            const ally = onMap.find((unit) => unit.kind === 2)!;
            const gold = state.gold;
            const consumables = state.inventory.consumables(190);
            const winCount = memory.r8(
              state.person(lead.personId).address + 0x28,
            );
            if (outcome === 'defeat') memory.w8(BATTLE_STATE + 3, 1);
            else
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
                expect(playerPhase?.turn).not.toBe(previous.turn);
              },
              { interval: 5 },
            );
            expect(playerPhase?.location).toEqual(previous.location);
            return playerPhase!.turn;
          }
          const initial = battle.turn;
          const before = memory.snapshot();
          expect(
            session.submitBattleTurn(initial, { kind: 'select', slot: 60 }),
          ).toBe(false);
          expect(session.submitBattleTurn(initial, { kind: 'wait' })).toBe(
            false,
          );
          expect(memory.snapshot()).toEqual(before);
          const selected = await submit({ kind: 'select', slot: 0 });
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
          expect((await submit({ kind: 'wait' })).selectable).toEqual([]);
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
          await submit({ kind: 'move', cell: destination });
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
          expect(
            (await submit({ kind: 'attack', cell: enemyCell })).selectable,
          ).toContain(0);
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
          const nextPlayer = await submit({ kind: 'end-phase' });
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
