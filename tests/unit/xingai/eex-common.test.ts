import { describe, expect, it } from 'vitest';
import { createBattleHost } from '../../../assets/scripts/core/xingai/battle/host';
import {
  BATTLE_STATE,
  deploymentEntry,
} from '../../../assets/scripts/core/xingai/battle/map/deployment';
import {
  BattleMap,
  EMPTY_MAP_CELL,
} from '../../../assets/scripts/core/xingai/battle/map/map';
import { BattleTurnPhases } from '../../../assets/scripts/core/xingai/battle/turns/phases';
import type { EexArgument } from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { parseExtension } from '../../../assets/scripts/core/xingai/eex/decode/extension';
import { EEX_OPCODES } from '../../../assets/scripts/core/xingai/eex/decode/opcodes';
import { createCommonEexHost } from '../../../assets/scripts/core/xingai/eex/handlers/common';
import {
  appendEexHistory,
  eexSpeaker,
  expandEexText,
} from '../../../assets/scripts/core/xingai/eex/handlers/text';
import type { EexInvocation } from '../../../assets/scripts/core/xingai/eex/machine/host';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import {
  IMAGE_BASE,
  IMAGE_SIZE,
  MAP_BUFFER,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { createStoryHost } from '../../../assets/scripts/core/xingai/story/host';
import { StoryStage } from '../../../assets/scripts/core/xingai/story/stage';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  CURRENT_PERSON,
  FACE_TABLE,
  GS,
  MAP_OCCUPANCY_OFFSET,
  NO_PERSON,
  PARTY_HISTORY,
  R_SPRITES,
  SORTIE_RING,
  S_SPRITES,
} from '../../../assets/scripts/core/xingai/state/records/layout';

const hero = {
  id: 32,
  name: 'Hero1',
  face: 2,
  army: 0xff,
  hp: 20,
  mp: 2,
  level: 1,
  exp: 0,
  class: 0,
  attack: 5,
  defense: 6,
  spirit: 7,
  agility: 8,
  morale: 9,
  weapon: null,
  armor: null,
  accessory: null,
};

function game(
  otherPeople: ConstructorParameters<typeof CampaignState>[0]['people'] = [],
) {
  const image = new Uint8Array(IMAGE_SIZE);
  new DataView(image.buffer).setUint16(
    PARTY_HISTORY + 1 - IMAGE_BASE,
    0xffff,
    true,
  );
  return new CampaignState({
    image,
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [hero, ...otherPeople],
    shops: [],
  });
}

const items = [
  { id: 12, name: 'Sword', category_code: 0, treasure: true, unk_18: 1 },
  { id: 171, name: 'Tonic', category_code: 3, treasure: false, unk_18: 0 },
];
const host = createCommonEexHost({ items });
const frame = (op: number, ...args: EexArgument[]): EexInvocation => {
  const name = EEX_OPCODES[op].name;
  return {
    instruction: { op, name, args, off: 22 },
    site: {
      file: 'R_001.eex',
      scenarioIndex: 2,
      scenarioKind: 'story',
      activeScene: 0,
      scene: 0,
      section: 0,
      pc: 0,
      block: 'body',
      depth: 0,
      offset: 22,
      opcode: op,
      operation: name,
    },
  };
};

function execute(state: CampaignState, op: number, ...args: EexArgument[]) {
  const invocation = frame(op, ...args);
  return host.handler(invocation.instruction)!.execute(state, invocation);
}

describe('scripted battle turns and item lifts', () => {
  const battle = createBattleHost(
    host,
    {},
    {
      items: new Map(items.map((item) => [item.id, item])),
      classes: new Map(),
      families: new Map(),
    },
  );
  const token = { generation: 1, waitId: 1 };
  const done = { ...token, kind: 'effect', payload: { kind: 'done' } } as const;
  const ack = { ...token, kind: 'input', payload: { kind: 'ack' } } as const;

  it.each([0, 1, 0xffff])(
    'waits for reinforcement appearance in mode %i before the next line',
    (mode) => {
      const state = game();
      const unit = state.unit(7);
      unit.personId = 32;
      unit.state = 1;
      const address = deploymentEntry(7);
      state.memory.w16(address, 32);
      state.memory.w8(address + 4, 5);
      state.memory.w8(address + 5, 9);
      const invocation = frame(0x4c, mode, 32, 7);
      const handler = battle.handler(invocation.instruction)!;
      const result = handler.execute(state, invocation);
      expect(unit.onMap).toBe(true);
      expect(result).toMatchObject({
        effects: [{ kind: 'battle-refresh' }],
        request: {
          kind: 'effect',
          payload: {
            kind: 'battle-unit-appear',
            slot: 7,
            cell: { x: 5, y: 9 },
          },
        },
      });
      if (result.kind !== 'wait') throw new Error('Missing appearance');
      expect(
        handler.resume!(state, invocation, { ...result, token }, done)?.kind,
      ).toBe('complete');
      expect(handler.execute(state, invocation)).toEqual({ kind: 'complete' });
    },
  );

  it.each([0, 1])('cues and centers a revived unit in mode %i', (mode) => {
    const state = game();
    const unit = state.unit(7);
    unit.personId = 32;
    unit.state = 3;
    const address = deploymentEntry(7);
    state.memory.w16(address, 32);
    state.memory.w8(address + 4, 5);
    state.memory.w8(address + 5, 9);
    const invocation = frame(0x55, mode, 32, 7, 0xff, 0xff, 1);
    const handler = battle.handler(invocation.instruction)!;
    const result = handler.execute(state, invocation);

    expect(unit.onMap).toBe(true);
    expect(unit.position).toEqual({ x: 5, y: 9 });
    expect(result).toMatchObject({
      effects: [{ kind: 'audio', channel: 'se', id: 0xf }],
      request: {
        kind: 'effect',
        payload: { kind: 'battle-camera', cell: { x: 5, y: 9 } },
      },
    });
    if (result.kind !== 'wait') throw new Error('Missing revival camera wait');
    expect(
      handler.resume!(state, invocation, { ...result, token }, done),
    ).toEqual({
      kind: 'complete',
      changed: true,
      effects: [{ kind: 'battle-refresh' }],
    });
    expect(handler.execute(state, invocation)).toEqual({ kind: 'complete' });
  });

  it('focuses each authored speaker cell before presenting a battle dialogue page', () => {
    const state = game();
    const first = state.unit(7);
    first.personId = 32;
    first.state = 2;
    first.position = { x: 6, y: 16 };
    const next = state.unit(8);
    next.personId = 33;
    next.state = 2;
    next.position = { x: 7, y: 16 };
    const original = frame(0x14, '&7\nFirst\n&8\nNext');
    const invocation = {
      ...original,
      site: { ...original.site, scenarioKind: 'battle' as const },
    };
    const handler = battle.handler(invocation.instruction)!;
    const result = handler.execute(state, invocation);
    expect(result).toMatchObject({
      request: {
        kind: 'input',
        payload: { battleAnchor: { person: 32, cell: first.position } },
      },
      effects: [
        { kind: 'battle-camera', cell: first.position, dialogueFocus: true },
      ],
    });
    if (result.kind !== 'wait') throw new Error('Expected dialogue wait');
    expect(
      handler.resume!(state, invocation, { ...result, token }, ack),
    ).toMatchObject({
      request: {
        kind: 'input',
        payload: { battleAnchor: { person: 33, cell: next.position } },
      },
      effects: [
        { kind: 'battle-camera', cell: next.position, dialogueFocus: true },
      ],
    });
  });

  it('uses the display speaker independently of the camera selector in unit dialogue', () => {
    const state = game();
    const focus = state.unit(7);
    focus.personId = 32;
    focus.state = 2;
    focus.position = { x: 4, y: 5 };
    const speaker = state.unit(8);
    speaker.personId = 33;
    speaker.state = 2;
    speaker.position = { x: 7, y: 16 };
    const invocation = frame(0x15, 0x40b, 33, 'Line');
    const handler = battle.handler(invocation.instruction)!;
    expect(handler.execute(state, invocation)).toMatchObject({
      effects: [
        { kind: 'battle-camera', cell: focus.position, dialogueFocus: true },
      ],
      request: {
        kind: 'input',
        payload: {
          speaker: 33,
          battleAnchor: { person: 33, cell: speaker.position },
        },
      },
    });
    speaker.state = 1;
    state.variables.setEv(4087, 1);
    const wait = handler.execute(state, invocation);
    expect(wait).toMatchObject({
      request: { payload: { battleAnchor: { person: 33 } } },
      effects: undefined,
    });
    if (wait.kind !== 'wait' || wait.request.kind !== 'input')
      throw new Error('Expected dialogue wait');
    expect(wait.request.payload).toHaveProperty('battleAnchor', { person: 33 });
  });

  it('scrolls before turning and waits after the SE, with a no-op for an unchanged direct facing', () => {
    const state = game();
    const unit = state.unit(0);
    unit.personId = 0;
    unit.state = 2;
    unit.position = { x: 5, y: 4 };
    unit.facing = 0;
    const invocation = frame(0x4f, 0x404, 0xffff, 2, 0xffff, 1, 1);
    const handler = battle.handler(invocation.instruction)!;
    const before = handler.execute(state, invocation);
    expect(before).toMatchObject({
      kind: 'wait',
      request: {
        kind: 'effect',
        payload: { kind: 'battle-turn-wait', focus: { x: 5, y: 4 } },
      },
    });
    if (before.kind !== 'wait') throw new Error('Missing scroll wait');
    expect(unit.facing).toBe(0);
    expect(
      handler.resume!(state, invocation, { ...before, token }, ack)?.kind,
    ).toBe('reject');
    expect(unit.facing).toBe(0);
    const after = handler.resume!(
      state,
      invocation,
      { ...before, token },
      done,
    );
    expect(after).toMatchObject({
      kind: 'wait',
      effects: [
        { kind: 'audio', channel: 'se', id: 6 },
        { kind: 'battle-refresh' },
      ],
      request: { kind: 'effect', payload: { kind: 'battle-turn-wait' } },
    });
    if (after.kind !== 'wait') throw new Error('Missing post-turn wait');
    expect(unit.facing).toBe(2);
    expect(
      handler.resume!(state, invocation, { ...after, token }, done),
    ).toEqual({ kind: 'complete' });
    expect(handler.execute(state, invocation)).toEqual({ kind: 'complete' });
  });

  it('keeps target turns audible when turning away and suppresses the direct SE in item mode 2', () => {
    const state = game();
    const unit = state.unit(0);
    const target = state.unit(1);
    for (const [slot, actor] of [unit, target].entries()) {
      actor.personId = slot;
      actor.state = 2;
      actor.position = { x: slot, y: 0 };
    }
    unit.facing = 3;
    state.memory.w8(0x500ad7, 2);
    const away = frame(0x4f, 0x404, 0x405, 0, 1, 0, 0);
    const direct = frame(0x4f, 0x404, 0xffff, 2, 0, 0, 0);
    const handler = battle.handler(away.instruction)!;
    expect(handler.execute(state, away)).toMatchObject({
      effects: [
        { kind: 'audio', channel: 'se', id: 6 },
        { kind: 'battle-refresh' },
      ],
    });
    expect(unit.facing).toBe(3);
    expect(handler.execute(state, direct)).toMatchObject({
      effects: [{ kind: 'battle-refresh' }],
    });
    expect(unit.facing).toBe(2);
  });

  it('uses the acting slot for a lift and grants consumables only when the message opens', () => {
    const state = game();
    const actor = state.unit(7);
    actor.personId = 0;
    actor.state = 2;
    actor.hp = 10;
    actor.position = { x: 4, y: 5 };
    actor.facing = 1;
    state.memory.w16(CURRENT_PERSON, 0);
    state.memory.w8(0x500ac0, 7);
    // S_000 uses flag 1 and selector 0x401 to lift a consumable.
    const invocation = frame(0x3d, 171, 2, 1, 0x401);
    const handler = battle.handler(invocation.instruction)!;
    const lift = handler.execute(state, invocation);
    expect(lift).toMatchObject({
      kind: 'wait',
      request: {
        kind: 'effect',
        payload: {
          kind: 'battle-item-lift',
          slot: 7,
          facing: 1,
          icon: 171,
          cell: actor.position,
          focus: actor.position,
        },
      },
    });
    if (lift.kind !== 'wait') throw new Error('Missing lift wait');
    expect(state.inventory.consumables(171)).toBe(0);
    const message = handler.resume!(
      state,
      invocation,
      { ...lift, token },
      done,
    );
    expect(message).toMatchObject({
      kind: 'wait',
      request: {
        kind: 'input',
        payload: { kind: 'grant', item: 171, count: 3 },
      },
    });
    if (message.kind !== 'wait') throw new Error('Missing item message');
    expect(state.inventory.consumables(171)).toBe(3);
    expect(
      handler.resume!(state, invocation, { ...message, token }, ack),
    ).toMatchObject({
      effects: [{ kind: 'battle-item-lift-end' }, { kind: 'battle-refresh' }],
    });
    expect(state.inventory.consumables(171)).toBe(3);
  });

  it('shows the battle message for an unlifted item and stores new equipment with zero EXP', () => {
    const state = game();
    const invocation = frame(0x3d, 12, 3, 0xffff, 0x403);
    const handler = battle.handler(invocation.instruction)!;
    const message = handler.execute(state, invocation);
    expect(message).toMatchObject({
      kind: 'wait',
      request: {
        kind: 'input',
        payload: { kind: 'grant', item: 12, level: 3 },
      },
    });
    if (message.kind !== 'wait') throw new Error('Missing item message');
    expect(state.inventory.at(0)).toBeNull();
    expect(state.permanent.read(12 + 0x10)).toBe(0);
    expect(
      handler.resume!(state, invocation, { ...message, token }, ack)?.kind,
    ).toBe('complete');
    expect(state.inventory.at(0)).toEqual({
      slot: 0,
      id: 12,
      level: 3,
      exp: 0,
    });
    expect(state.permanent.read(12 + 0x10)).toBe(1);
  });

  it('defers equipment, consumables and gold until the reward acknowledgement', () => {
    const state = game();
    state.gold = 100;
    // 0xffff equipment levels use the party average only when the items enter the bag.
    const invocation = frame(
      0x59,
      1200,
      12,
      0xffff,
      171,
      0x102,
      0xffff,
      0,
      0xffff,
    );
    const handler = battle.handler(invocation.instruction)!;
    const reward = handler.execute(state, invocation);
    expect(reward).toMatchObject({
      kind: 'wait',
      effects: [{ kind: 'audio', channel: 'bgm', id: 11 }],
      request: {
        kind: 'effect',
        payload: {
          kind: 'battle-reward',
          gold: 2000,
          mode: 0,
          items: [
            { id: 12, level: 0, consumable: false },
            { id: 171, level: 2, consumable: true },
          ],
        },
      },
    });
    if (reward.kind !== 'wait') throw new Error('Missing reward screen');
    expect(
      handler.resume!(state, invocation, { ...reward, token }, ack)?.kind,
    ).toBe('reject');
    expect(state.gold).toBe(100);
    expect(state.inventory.at(0)).toBeNull();
    expect(state.inventory.consumables(171)).toBe(0);
    expect(state.permanent.read(12 + 0x10)).toBe(0);
    expect(
      handler.resume!(state, invocation, { ...reward, token }, done)?.kind,
    ).toBe('complete');
    expect(state.gold).toBe(2100);
    expect(state.inventory.at(0)).toEqual({
      slot: 0,
      id: 12,
      level: 1,
      exp: 0,
    });
    expect(state.inventory.consumables(171)).toBe(3);
    expect(state.permanent.read(12 + 0x10)).toBe(1);
  });
});

describe('scripted retreat lines', () => {
  it.each([
    { op: 0x53, animated: 1, person: 32, focus: true },
    { op: 0x53, animated: 0xffff, person: 32, focus: false },
    { op: 0x53, animated: 0, person: 0, focus: true },
    { op: 0x31, animated: 1, person: 0, focus: false },
  ])(
    'presents the retreat for opcode $op, animation $animated and person $person',
    ({ op, animated, person, focus }) => {
      const state = game([{ ...hero, id: 0 }]);
      const unit = state.unit(20);
      unit.personId = person;
      unit.state = 2;
      unit.position = { x: 25, y: 8 };
      const battle = createBattleHost(
        host,
        {},
        { items: new Map(), classes: new Map(), families: new Map() },
      );
      const invocation = frame(op, 0, person, 0, 0, 0, 0, 0xffff, animated);
      const result = battle
        .handler(invocation.instruction)!
        .execute(state, invocation);
      expect(unit.state).toBe(3);
      expect(result).toMatchObject({
        kind: 'wait',
        request: { kind: 'effect', payload: { kind: 'battle-refresh' } },
        effects: [
          {
            kind: 'battle-motion',
            authoredCamera: true,
            motions: [
              {
                kind: 'retreat',
                unit: { slot: 20, cell: { x: 25, y: 8 } },
                silent: op === 0x31,
                ...(focus ? { focus: true } : {}),
              },
            ],
          },
        ],
      });
    },
  );

  it.each([
    [0x4d, [0, 33, 0, 0, 0, 0, 0, 0, 0xffff, 0xffff, 0xffff, 0, 0], 1, true],
    [0x4d, [0, 33, 0, 0, 0, 0, 0, 0, 0xffff, 0xffff, 0xffff, 0, 0], 0, false],
    [0x54, [], 1, true],
    [0x53, [0, 32, 0, 0, 0, 0, 0, 0], 1, true],
    [0x31, [0, 32, 0, 0, 0, 0, 0], 1, false],
    [0x54, [], 0, false],
  ] as const)('handles a retreat from opcode %i', (op, args, flag, speaks) => {
    const state = game([{ ...hero, id: 33 }]);
    const unit = state.unit(3);
    unit.personId = 32;
    unit.state = 2;
    unit.position = { x: 5, y: 7 };
    unit.setByte(0x1f, flag);
    unit.hp = 0;
    const other = state.unit(4);
    other.personId = 33;
    other.state = 2;
    other.hp = 10;
    const texts: string[] = [];
    texts[0x99a + 32] = 'I must retreat.';
    const battle = createBattleHost(
      host,
      {},
      {
        items: new Map(),
        classes: new Map(),
        families: new Map(),
        texts,
      },
    );
    const invocation = frame(op, ...args);
    const handler = battle.handler(invocation.instruction)!;
    const result = handler.execute(state, invocation);
    expect(unit.state).toBe(3);
    expect(other.state).toBe(2);
    if (op === 0x31) {
      expect(result).toMatchObject({
        kind: 'wait',
        effects: [
          {
            kind: 'battle-motion',
            authoredCamera: true,
            motions: [{ kind: 'retreat', silent: true, unit: { slot: 3 } }],
          },
        ],
      });
      return;
    }
    if (!speaks) {
      expect(result).toMatchObject({
        kind: 'wait',
        request: { kind: 'effect', payload: { kind: 'battle-refresh' } },
        effects: [
          {
            kind: 'battle-motion',
            authoredCamera: true,
            motions: [{ kind: 'retreat', silent: false, unit: { slot: 3 } }],
          },
        ],
      });
      return;
    }
    expect(result).toMatchObject({
      kind: 'wait',
      request: { kind: 'effect', payload: { kind: 'battle-refresh' } },
      effects: [
        {
          kind: 'battle-motion',
          motions: [
            {
              kind: 'retreat-dialogue',
              speaker: 32,
              slot: 3,
              cell: { x: 5, y: 7 },
              text: 'I must retreat.',
            },
            { kind: 'retreat', unit: { slot: 3 } },
          ],
        },
      ],
    });
    if (result.kind !== 'wait') throw new Error('Expected a retreat wait');
    const token = { generation: 1, waitId: 1 };
    expect(
      handler.resume!(
        state,
        invocation,
        { ...result, token },
        {
          ...token,
          kind: 'effect',
          payload: { kind: 'done' },
        },
      ),
    ).toEqual({ kind: 'complete' });
  });
});

describe('story EEX progression and ending commands', () => {
  const storyHost = createStoryHost(host, new StoryStage(), () => undefined, {
    items: new Map(),
    families: new Map(),
    classes: new Map([
      [0, { id: 0, family: 0, equip_raw: [], growth: { hp: 3 } }],
    ]),
  });

  function run(state: CampaignState, op: number, ...args: EexArgument[]) {
    const invocation = frame(op, ...args);
    return storyHost
      .handler(invocation.instruction)!
      .execute(state, invocation);
  }

  it('resets shop greetings when creating the story toolbar without buttons', () => {
    const state = game();
    state.memory.fill(0x496f4c, 12, 0);
    state.memory.w8(0x501fff, 1);
    run(state, 0x28, 0);
    expect(state.memory.r32(0x496f4c)).toBe(0);
    expect(run(state, 0x28, 1)).toMatchObject({
      effects: [{ kind: 'menu', buttons: false, visible: false }],
    });
    expect(state.memory.r8(0x501fff)).toBe(0);
    expect(
      [0x496f4c, 0x496f50, 0x496f54].map((word) => state.memory.r32(word)),
    ).toEqual([1, 1, 1]);
  });

  it('tests records and equipment with story selectors and operand widths', () => {
    const state = game();
    const person = state.person(32);
    state.variables.setEv(100, 7);
    expect(run(state, 0x36, 32, 0x102, { var: 100 }, 0x102)).toMatchObject({
      test: true,
    });
    expect(run(state, 0x36, 32, 2, -1, 0)).toMatchObject({ test: false });
    expect(run(state, 0x36, 32, 7, 0, 0)).toMatchObject({ test: false });
    expect(run(state, 0x36, 0x401, 2, 0, 0)).toMatchObject({ test: false });
    state.memory.w8(person.address + 0x31, 12);
    expect(run(state, 0x36, 32, 15, 12, 1)).toMatchObject({ test: true });
    expect(state.variables.ev(4068)).toBe(32);
    const unit = state.unit(12);
    unit.personId = 32;
    unit.hp = 13;
    expect(run(state, 0x36, 32, 7, 14, 1)).toMatchObject({ test: true });
  });

  it('runs R_001 base HP addition and preserves the distinct set and add caps', () => {
    const state = game();
    const person = state.person(12);
    person.army = 0;
    person.hpBase = 520;
    const merit = 0x508400 + 14 * 12 + 10;
    state.memory.w16(merit, -5);
    expect(run(state, 0x38, 12, 5, 1, 100)).toMatchObject({ changed: true });
    expect(person.hpBase).toBe(620);
    expect(state.memory.r16s(merit)).toBe(95);
    state.variables.setEv(30, 0x1ffff);
    run(state, 0x38, 12, 0x105, 0x100, { var: 30 });
    expect(person.hpBase).toBe(0xffff);
    expect(state.memory.r16s(merit)).toBe(-526);
    run(state, 0x38, 12, 5, 1, 1);
    expect(person.hpBase).toBe(9999);
    expect(state.memory.r16s(merit)).toBe(-525);
    run(state, 0x38, 12, 5, 2, { var: 30 });
    expect(person.hpBase).toBe(0);
    expect(state.memory.r16s(merit)).toBe(-10524);
  });

  it('handles story attribute modes, byte widths, face mirrors and ignored selectors', () => {
    const state = game();
    const person = state.person(32);
    const unit = state.unit(4);
    unit.personId = 32;
    unit.hp = 10;
    unit.mp = 10;
    state.memory.w16(person.address + 6, 0xabcd);
    state.variables.setEv(30, 0x10008);
    run(state, 0x38, 32, 0, 0, { var: 30 });
    run(state, 0x38, 32, 6, 0, { var: 30 });
    expect(person.stat(0)).toBe(8);
    expect(person.mpBase).toBe(8);
    run(state, 0x38, 32, 0, 1, 10000);
    run(state, 0x38, 32, 6, 2, 9);
    expect(person.stat(0)).toBe(9999);
    expect(person.mpBase).toBe(0);
    run(state, 0x38, 32, 7, 1, 5);
    run(state, 0x38, 32, 8, 2, 4);
    expect([unit.hp, unit.mp]).toEqual([10, 10]);
    run(state, 0x38, 32, 9, 0, 90);
    expect(person.level).toBe(1);
    run(state, 0x38, 32, 10, 0, 99);
    run(state, 0x38, 32, 10, 1, 4);
    run(state, 0x38, 32, 10, 2, 3);
    expect(person.ability(0)).toBe(97);
    run(state, 0x38, 32, 15, 0, { var: 30 });
    expect(person.face).toBe(8);
    expect(state.memory.r16(FACE_TABLE + 2 * 32)).toBe(8);
    expect(state.memory.r16(person.address + 6)).toBe(0xabcd);
    run(state, 0x38, 32, 15, 1, { var: 30 });
    expect(state.memory.r8(0x501a84 + 4)).toBe(8);
    expect(person.face).toBe(8);
    run(state, 0x38, 32, 15, 2, 1);
    expect(person.face).toBe(0);
    expect(state.memory.r16(FACE_TABLE + 2 * 32)).toBe(0);
    expect(run(state, 0x38, 32, 16, 0, 1)).toEqual({ kind: 'complete' });
    expect(run(state, 0x38, 32, 15, 3, 1)).toEqual({ kind: 'complete' });
    expect(run(state, 0x38, 0x401, 15, 0, 1)).toEqual({ kind: 'complete' });
    expect(run(state, 0x38, 0xffff, 15, 0, 1)).toEqual({ kind: 'complete' });
    run(state, 0x38, 0x400, 15, 0, 1);
    expect(state.memory.r16(FACE_TABLE + 2 * 0x400)).toBe(1);
  });

  it('levels a story person by the low byte and applies class growth', () => {
    const state = game();
    const person = state.person(32);
    expect(run(state, 0x39, 32, 0x102)).toEqual({
      kind: 'complete',
      changed: true,
    });
    expect([person.level, person.hpBase]).toEqual([3, 26]);
    expect(run(state, 0x39, 0x400, 5)).toEqual({ kind: 'complete' });
  });

  it('writes packed preview bytes and respects the deployment entry flags', () => {
    const state = game();
    run(state, 0x4b, 2, 0x11d, -2, 3, 0xffff);
    expect([...state.memory.slice(0x507680 + 6, 4)]).toEqual([29, 254, 0, 255]);
    state.variables.setEv(4057, 0x10000 | 0xffff);
    const address = deploymentEntry(2);
    state.memory.w32(address, 32);
    run(state, 0x4b, 2, 4, 9, 3, 1);
    expect(state.memory.r16(address + 4)).toBe(0x0904);
    expect(state.memory.r32(address + 8)).toBe(0x14);
    state.memory.w8(address + 8, 1);
    run(state, 0x4b, 2, 6, 7, 2, 0);
    expect(state.memory.r16(address + 4)).toBe(0x0904);
    expect(state.memory.r32(address + 8)).toBe(1);
  });

  it('repeats average-level growth and excludes nonmembers and IDs above 126', () => {
    const template = {
      name: 'Member',
      face: 2,
      army: 0,
      hp: 20,
      mp: 2,
      exp: 0,
      class: 0,
      attack: 5,
      defense: 6,
      spirit: 7,
      agility: 8,
      morale: 9,
      weapon: null,
      armor: null,
      accessory: null,
    };
    const state = game([
      { ...template, id: 1, level: 1 },
      { ...template, id: 126, level: 10 },
      { ...template, id: 127, level: 2 },
    ]);
    const invocation = frame(0x72, 18, '');
    const instruction = {
      ...invocation.instruction,
      ext: { sub: 18, fn: 'party_to_average_level', nums: [], text: '' },
    };
    const handler = storyHost.handler(instruction)!;
    const input = { ...invocation, instruction };
    expect(handler.execute(state, input)).toMatchObject({ changed: true });
    expect([1, 32, 126, 127].map((id) => state.person(id).level)).toEqual([
      9, 1, 10, 2,
    ]);
    expect(handler.execute(state, input)).toMatchObject({ changed: false });
  });

  it('waits for the end movie and credits before returning to the title', () => {
    const state = game();
    const invocation = frame(0x0f, 0x101);
    const handler = storyHost.handler(invocation.instruction)!;
    const movie = handler.execute(state, invocation);
    expect(state.permanent.read(1)).toBe(0);
    expect(movie).toMatchObject({
      kind: 'wait',
      request: { kind: 'effect', payload: { kind: 'movie', id: 2 } },
    });
    if (movie.kind !== 'wait') throw new Error('Expected an ending movie');
    const token = { generation: 1, waitId: 1 };
    const reply = {
      ...token,
      kind: 'effect',
      payload: { kind: 'done' },
    } as const;
    const credits = handler.resume!(
      state,
      invocation,
      { ...movie, token },
      reply,
    );
    expect(credits).toMatchObject({
      kind: 'wait',
      request: {
        kind: 'effect',
        payload: { kind: 'ending-credits', ending: 0x101 },
      },
    });
    expect(state.permanent.read(1)).toBe(0);
    if (credits.kind !== 'wait') throw new Error('Expected ending credits');
    expect(
      handler.resume!(state, invocation, { ...credits, token }, reply),
    ).toEqual({
      kind: 'transition',
      transition: { kind: 'title', endingEmblem: 1 },
    });
    expect(state.permanent.read(1)).toBe(1);
  });
});

describe('battle EEX outcomes', () => {
  const rules = { classes: new Map(), items: new Map(), families: new Map() };
  const maps = {
    maps: [
      { id: 0, width: 2, height: 1, image: 'test.png', terrain: [[0, 0]] },
    ],
  };

  function battle(state: CampaignState, prepare = true) {
    const battleHost = createBattleHost(host, maps, rules);
    function run(op: number, ...args: EexArgument[]) {
      const invocation = frame(op, ...args);
      const site = { ...invocation.site, scenarioKind: 'battle' as const };
      const instruction =
        op === 0x72
          ? {
              ...invocation.instruction,
              ext: parseExtension(
                op,
                Number(args[0]),
                String(args[1]),
                state.codec,
                (reason) => {
                  throw new Error(reason);
                },
              ),
            }
          : invocation.instruction;
      return battleHost
        .handler(instruction)!
        .execute(state, { instruction, site });
    }
    if (prepare) {
      run(0x44);
      run(0x45, 0, 0, 8, 0, 0, 33, 0, 32, 0, 0);
      run(0x27, 3, 0, 0, 0, 0);
    }
    return run;
  }

  it('focuses an empty first cast point when the extension requests a camera pan', () => {
    const state = game();
    const run = battle(state);
    state.memory.fill(MAP_BUFFER + MAP_OCCUPANCY_OFFSET, 2, EMPTY_MAP_CELL);
    const cast = (camera: number) =>
      run(0x72, 2, `-2000\n58\n${camera}\n6\n1,0|0,0|`);

    // Native script_anim uses the list of cells even with no occupants.
    const animation = {
      kind: 'battle-group-effect',
      cells: [
        { x: 1, y: 0 },
        { x: 0, y: 0 },
      ],
      id: 58,
      impacts: [],
    };
    expect(cast(1)).toMatchObject({
      kind: 'complete',
      effects: [{ kind: 'battle-camera', cell: { x: 1, y: 0 } }, animation],
    });
    const stationary = {
      kind: 'complete',
      changed: true,
      effects: [animation],
    };
    expect(cast(0)).toEqual(stationary);
    state.variables.setEv(4087, 1);
    expect(cast(1)).toEqual(stationary);
  });

  it.each([
    [0x35, R_SPRITES],
    [0x75, S_SPRITES],
  ])('refreshes battle occupancy on sprite opcode %i', (op, sprites) => {
    const state = game();
    const run = battle(state);
    const map = new BattleMap(state.memory);
    const unit = state.unit(7);
    unit.personId = hero.id;
    unit.position = { x: 1, y: 0 };
    unit.state = 2;
    const occupancy = MAP_BUFFER + MAP_OCCUPANCY_OFFSET + 1;
    state.memory.w8(occupancy, EMPTY_MAP_CELL);

    expect(run(op, hero.id, 92)).toMatchObject({
      kind: 'complete',
      effects: [{ kind: 'battle-refresh' }],
    });
    expect(state.memory.r16(sprites + 2 * hero.id)).toBe(92);
    expect(map.slotAt(unit.position)).toBe(unit.slot);

    state.memory.w8(occupancy, EMPTY_MAP_CELL);
    run(op, hero.id, 92);
    expect(map.slotAt(unit.position)).toBe(unit.slot);
  });

  it('replaces the strategy context with the targets of rectangular buff and status operations', () => {
    const state = game([{ ...hero, id: 33 }]);
    const run = battle(state);
    const map = new BattleMap(state.memory);
    map.load({
      id: 0,
      width: 2,
      height: 1,
      imageKey: 'test.png',
      terrain: Uint8Array.of(0, 0),
    });
    const context = 0x497af8;
    const right = state.unit(2);
    const left = state.unit(4);
    right.personId = 32;
    left.personId = 33;
    for (const unit of [right, left]) {
      unit.state = 2;
      unit.hp = 10;
    }
    right.position = { x: 1, y: 0 };
    left.position = { x: 0, y: 0 };
    expect([map.slotAt(left.position), map.slotAt(right.position)]).toEqual([
      4, 2,
    ]);
    state.memory.w8(context + 0xd, 88);
    state.memory.w8(0x43e777, 0x22);

    const buff = run(0x4d, 2, 0, 0, 0, 0, 1, 0, 4, 0, 2, 0xffff, 0, 0);
    expect('effects' in buff && buff.effects?.[0]).toEqual({
      kind: 'battle-group-effect',
      cells: [left.position, right.position],
      id: 0x22,
    });
    expect([left.buff(0), right.buff(0)]).toEqual([6, 6]);
    expect(state.memory.r8(context + 1)).toBe(60);
    expect(state.memory.r8(context + 0xc)).toBe(0xff);
    expect(
      [0xd, 0xe, 0xf].map((offset) => state.memory.r8(context + offset)),
    ).toEqual([4, 2, 255]);

    run(0x4d, 2, 0, 0, 0, 0, 1, 0, 5, 0xffff, 0xffff, 0, 0, 0);
    expect(state.memory.r8(context + 0xd)).toBe(0xff);

    state.memory.w8(context + 0xd, 88);
    run(0x4d, 2, 0, 0, 0, 0, 1, 0, 4, 0xffff, 0xffff, 0xffff, 1, 0);
    expect(state.memory.r8(context + 0xd)).toBe(88);
  });

  it('presents a single-unit status effect before the scripted action refresh', () => {
    const state = game();
    const run = battle(state, false);
    const unit = state.unit(7);
    unit.personId = hero.id;
    unit.position = { x: 1, y: 0 };
    unit.state = 2;
    unit.hp = 10;
    const poison = () =>
      run(0x4d, 0, hero.id, 0, 0, 0, 0, 0, 6, 0xffff, 0xffff, 16, 0, 0);
    const animation = {
      kind: 'battle-cell-effect',
      animation: 'meff',
      cell: unit.position,
      id: 0x31,
      authoredCamera: true,
    };
    expect(poison()).toMatchObject({
      kind: 'complete',
      effects: [
        { kind: 'battle-camera', cell: unit.position },
        animation,
        { kind: 'battle-refresh' },
      ],
    });
    state.variables.setEv(4087, 1);
    expect(poison()).toMatchObject({
      kind: 'complete',
      effects: [animation, { kind: 'battle-refresh' }],
    });
  });

  it('focuses the recipient and animates a scripted single-unit debuff', () => {
    const state = game();
    const run = battle(state, false);
    const unit = state.unit(7);
    unit.personId = hero.id;
    unit.position = { x: 9, y: 17 };
    unit.state = 2;
    unit.hp = 10;
    unit.setBuff(0, 3);
    state.memory.w8(0x43e776, 0x12);
    const apply = () =>
      run(0x4d, 0, hero.id, 0, 8, 3, 9, 4, 4, 0, 0, 0xffff, 0, 0);
    const camera = { kind: 'battle-camera', cell: unit.position };
    const refresh = { kind: 'battle-refresh' };

    expect(apply()).toMatchObject({
      kind: 'complete',
      effects: [
        camera,
        {
          kind: 'battle-cell-effect',
          animation: 'meff',
          cell: unit.position,
          id: 0x12,
          authoredCamera: true,
        },
        refresh,
      ],
    });
    expect(unit.buff(0)).toBe(0);
    expect(apply()).toMatchObject({ effects: [camera, refresh] });
  });

  it('resolves the acting person and separates first-person resources from EV-selected unit writes', () => {
    const state = game();
    const run = battle(state);
    const person = state.person(32);
    person.hpBase = 40;
    person.mpBase = 15;
    const first = state.unit(1);
    first.personId = 32;
    first.state = 2;
    first.hp = 35;
    first.mp = 0x10007;
    const selected = state.unit(32);
    selected.personId = 32;
    selected.state = 2;
    selected.hp = 5;
    selected.mp = 5;
    state.memory.w16(CURRENT_PERSON, 32);
    state.variables.setEv(4031, 1);
    expect(run(0x38, 0x402, 7, 2, 20)).toMatchObject({
      effects: [{ kind: 'battle-refresh' }],
    });
    expect([first.hp, selected.hp]).toEqual([35, 15]);
    run(0x38, 0x400, 7, 1, 99);
    expect(selected.hp).toBe(40);
    run(0x38, 0x401, 8, 2, 3);
    expect(selected.mp).toBe(4);
    run(0x38, 0x400, 8, 0, 99);
    expect(selected.mp).toBe(15);
    expect(state.variables.ev(4044)).toBe(0);
    selected.state = 1;
    run(0x38, 32, 7, 0, 1);
    expect(selected.hp).toBe(40);
    expect(run(0x38, 0x404, 7, 0, 1)).toEqual({ kind: 'complete' });
    run(0x38, 0x400, 15, 0, 9);
    expect(person.face).toBe(9);
  });

  it('moves a battle unit through the ally, player and enemy slot ranges', () => {
    const state = game();
    const run = battle(state);
    const player = state.unit(0);
    player.state = 0;
    player.personId = -1;
    const original = state.unit(60);
    original.personId = 107;
    original.kind = 2;
    original.position = { x: 1, y: 0 };
    original.state = 2;
    original.hp = 23;
    original.mp = 6;
    original.point = { x: 4, y: 5 };
    const person = state.person(107);
    person.army = 0xff;

    // S_018, scene 1, section 45, body PC 25.
    expect(run(0x3b, 107, 1, 0)).toMatchObject({
      effects: [{ kind: 'battle-refresh' }],
    });
    const ally = state.unit(20);
    expect([original.personId, original.state]).toEqual([-1, 0]);
    expect([ally.personId, ally.kind, ally.ai, ally.hp, ally.mp]).toEqual([
      107, 1, 1, 23, 6,
    ]);
    expect([ally.target, ally.point, ally.order]).toEqual([
      255,
      { x: 0, y: 0 },
      0,
    ]);
    expect(state.memory.r32(deploymentEntry(20))).toBe(107);
    expect(new BattleMap(state.memory).slotAt({ x: 1, y: 0 })).toBe(20);

    run(0x3b, 107, 0, 0);
    expect([player.personId, player.kind, player.ai, person.army]).toEqual([
      107, 0, 7, 0,
    ]);
    expect(state.party).toEqual([]);
    execute(state, 0x3b, 107, 1, 101);
    run(0x3b, 107, 0xffff, 0);
    expect([
      original.personId,
      original.kind,
      original.ai,
      person.army,
    ]).toEqual([107, 2, 1, 255]);
    expect(state.party).toEqual([107]);
    original.state = 3;
    run(0x3b, 107, 0, 0);
    expect([
      original.state,
      original.kind,
      person.army,
      player.personId,
    ]).toEqual([3, 2, 0, -1]);
    expect(run(0x3b, 0xffff, 0, 0)).toEqual({ kind: 'complete' });
  });

  it('retreats a unit if the destination side has no free slot', () => {
    const state = game();
    const run = battle(state);
    for (let slot = 20; slot < 60; slot++) state.unit(slot).state = 1;
    const unit = state.unit(0);
    unit.personId = 32;
    unit.kind = 0;
    unit.state = 2;
    unit.status = 5;
    state.person(32).army = 0;
    const pursuer = state.unit(60);
    pursuer.target = 0;
    pursuer.ai = 4;
    run(0x3b, 32, 1, 0);
    expect([unit.state, unit.status, state.person(32).army]).toEqual([
      3, 0, 0xff,
    ]);
    expect([pursuer.target, pursuer.ai]).toEqual([0xff, 1]);
  });

  it('latches victory and defeat independently, and clears them for a new battle', () => {
    const state = game();
    const run = battle(state);
    const player = state.unit(0);
    player.personId = 32;
    player.state = 2;
    const boss = state.unit(60);
    boss.personId = 33;
    boss.state = 2;
    boss.kind = 2;
    const reserve = state.unit(61);
    reserve.personId = 34;
    reserve.state = 2;
    reserve.kind = 2;
    expect(run(0x42)).toMatchObject({ test: false });
    expect(run(0x43)).toMatchObject({ test: false });
    boss.state = 3;
    expect(run(0x42)).toMatchObject({ test: true });
    boss.state = 2;
    player.state = 4;
    expect(run(0x43)).toMatchObject({ test: true });
    player.state = 2;
    run(0x49);
    expect(run(0x42)).toMatchObject({ test: true });
    expect(run(0x43)).toMatchObject({ test: true });
    const next = battle(state, false);
    expect(next(0x42)).toMatchObject({ test: false });
    expect(next(0x43)).toMatchObject({ test: false });
    next(0x44);
    next(0x45, 0, 0, 8, 0, 0, NO_PERSON, 0, NO_PERSON, 0, 0);
    next(0x27, 3, 0, 0, 0, 0);
    expect(next(0x42)).toMatchObject({ test: true });
    for (let slot = 0; slot <= 20; ++slot) state.unit(slot).state = 0;
    player.personId = 0;
    player.state = 3;
    state.unit(20).state = 1;
    expect(next(0x43)).toMatchObject({ test: false });
    state.unit(20).state = 3;
    expect(next(0x43)).toMatchObject({ test: true });
  });

  it('clears a stored objective area, displays the current limit and awards a regular victory', () => {
    const state = game();
    const run = battle(state);
    const { memory } = state;
    const stored = run(0x5b, 1, 2, 3, 4, 0);
    expect(stored).toMatchObject({
      request: {
        payload: {
          kind: 'battle-goal-area',
          from: { x: 1, y: 0 },
          to: { x: 1, y: 0 },
          focus: { x: 1, y: 0 },
        },
      },
    });
    expect(run(0x5b, 0, 0, 1, 0, 1)).toMatchObject({
      request: { payload: { from: { x: 0, y: 0 } } },
    });
    expect(run(0x5b, 255, 255, 255, 255, 0)).toEqual(stored);
    expect(memory.r32(BATTLE_STATE + 0xc)).toBe(0x04030201);
    expect(memory.r8(BATTLE_STATE + 8)).toBe(1);
    run(0x19, 'Victory objective');
    expect(memory.r8(BATTLE_STATE + 8)).toBe(0);
    run(0x5d, 1, 4);
    expect(run(0x1a, 'Fallback')).toMatchObject({
      kind: 'wait',
      request: {
        payload: {
          kind: 'dialogue',
          speaker: null,
          layout: 'battle-goal',
          text: 'Victory objective\n回合限制：12回合',
        },
      },
    });
    state.setMembership(32, 0);
    const unit = state.unit(0);
    unit.personId = 32;
    unit.state = 2;
    unit.ai = 7;
    unit.hp = 20;
    const controller = new BattleTurnPhases(state, rules);
    expect(controller.next()).toBe('checkpoint');
    controller.finishCheckpoint();
    expect(controller.current).toBe('checkpoint');
    run(0x49);
    controller.finishCheckpoint();
    expect(controller.current).toBe('aftermath');
    expect(memory.r8(state.person(32).address + 0x28)).toBe(1);
    expect(memory.r16(0x508000 + 10 * 32)).toBe(44);
  });

  it('applies scripted casts and reads or writes acted flags', () => {
    const state = game();
    const run = battle(state);
    const unit = state.unit(0);
    unit.personId = 32;
    unit.state = 2;
    unit.kind = 0;
    unit.position = { x: 0, y: 0 };
    unit.hp = 20;
    run(0x54);

    run(0x72, 1, '-8,10,0,32');
    expect(unit.hp).toBe(12);
    expect(state.memory.r32(0x497af8 + 0x108)).toBe(8);
    run(0x72, 2, '2,10,0,0,0,0');
    expect(unit.hp).toBe(14);
    run(0x72, 3, '-20,10,0,6,0,0,1,0');
    expect(unit.hp).toBe(1);

    run(0x72, 21, '1,0,1');
    expect(unit.flags & 6).toBe(6);
    run(0x72, 21, '0,0,200');
    expect(state.variables.ev(200)).toBe(1);
    run(0x72, 21, '1,0,0');
    expect(unit.flags & 6).toBe(0);
  });
});

describe('common EEX host', () => {
  it('changes the story speaker on silent segments and waits only on actual pages', () => {
    const state = game();
    const invocation = frame(
      0x14,
      '&*.849\n\n&*.32\nHello.\n&*.849\n\n&*.161\nGoodbye.\n&*.849\n',
    );
    const handler = host.handler(invocation.instruction)!;
    const token = { generation: 1, waitId: 1 };
    const ack = { ...token, kind: 'input', payload: { kind: 'ack' } } as const;
    const first = handler.execute(state, invocation);
    if (first.kind !== 'wait') throw new Error('Expected first dialogue');
    expect(first).toMatchObject({
      request: { payload: { speaker: 32, text: 'Hello.' } },
      effects: [{ kind: 'dialogue-speaker', speaker: 849 }],
    });
    const second = handler.resume!(state, invocation, { ...first, token }, ack);
    if (second.kind !== 'wait') throw new Error('Expected second dialogue');
    expect(second).toMatchObject({
      request: { payload: { speaker: 161, text: 'Goodbye.' } },
      effects: [{ kind: 'dialogue-speaker', speaker: 849 }],
    });
    expect(
      handler.resume!(state, invocation, { ...second, token }, ack),
    ).toEqual({
      kind: 'complete',
      effects: [{ kind: 'dialogue-speaker', speaker: 849 }],
    });
  });

  it('finishes empty talk windows and still waits on an authored blank line', () => {
    const state = game();
    const speaker = { kind: 'dialogue-speaker', speaker: 849 };
    expect(execute(state, 0x14, '&*.849\n')).toEqual({
      kind: 'complete',
      effects: [speaker],
    });
    expect(execute(state, 0x15, 849, 0xffff, '')).toEqual({
      kind: 'complete',
      effects: [speaker],
    });
    expect(execute(state, 0x16, '\r')).toEqual({
      kind: 'complete',
      effects: [{ kind: 'dialogue-speaker', speaker: null }],
    });
    expect(execute(state, 0x14, '&*.849\n\n')).toMatchObject({
      kind: 'wait',
      request: { payload: { speaker: 849, text: '\n' } },
    });
  });

  it('resets shop greetings whenever a visible story toolbar is restored', () => {
    const state = game();
    const greetings = () =>
      [0x496f4c, 0x496f50, 0x496f54].map((word) => state.memory.r32(word));
    state.memory.fill(0x496f4c, 12, 0);
    execute(state, 0x08, 0);
    expect(greetings()).toEqual([0, 0, 0]);
    execute(state, 0x08, 1);
    expect(greetings()).toEqual([1, 1, 1]);

    // Closing a dialogue restores the same toolbar and rearms its greetings.
    state.memory.fill(0x496f4c, 12, 0);
    const invocation = frame(0x14, 'Hello.');
    const handler = host.handler(invocation.instruction)!;
    const pending = handler.execute(state, invocation);
    if (pending.kind !== 'wait') throw new Error('Expected a dialogue wait');
    const token = { generation: 1, waitId: 1 };
    handler.resume!(
      state,
      invocation,
      { ...pending, token },
      {
        ...token,
        kind: 'input',
        payload: { kind: 'ack' },
      },
    );
    expect(greetings()).toEqual([1, 1, 1]);
  });

  it('cycles the forced and excluded sortie rings and consumes only a confirmed sortie', () => {
    const state = game();
    for (let page = 0; page < 4; ++page) {
      const first = page * 5;
      const result = execute(
        state,
        0x06,
        1,
        2,
        first,
        1,
        2,
        3,
        4,
        first + 100,
        6,
        7,
        8,
        9,
      );
      expect(result).toMatchObject({
        effects: [{ kind: 'menu', visible: true, buttons: true }],
      });
      expect(state.sortiePerson('forced', first)).toBe(first);
      expect(state.sortiePerson('excluded', first)).toBe(first + 100);
    }
    expect(state.memory.r32(SORTIE_RING)).toBe(0);
    expect(state.memory.r32(SORTIE_RING + 4)).toBe(0);
    expect(state.sortieMax).toBe(2);
    expect(execute(state, 0x07)).toMatchObject({ test: false });
    state.memory.w32(0x4ae4c0, 1);
    expect(execute(state, 0x07)).toMatchObject({ test: true });
    expect(execute(state, 0x07)).toMatchObject({ test: false });
    expect(execute(state, 0x06, 0, 0)).toMatchObject({
      effects: [{ kind: 'menu', visible: false }],
    });
    expect(state.sortieMax).toBe(1);
    expect(state.sortiePerson('forced', 0)).toBe(0xffff);
    expect(state.sortiePerson('excluded', 0)).toBe(0xffff);
  });

  it('applies scenario counter side effects immediately and emits the actor clear', () => {
    const state = game();
    state.variables.setEv(4051, 2);
    expect(execute(state, 0x11, 7)).toMatchObject({
      changed: true,
      effects: [{ kind: 'actors-clear' }],
    });
    expect(state.scenario).toBe(407);
    expect(state.variables.ev(4051)).toBe(0);
    state.memory.w8(GS + 0x10, 8);
    execute(state, 0x0d);
    expect(state.memory.r8(GS + 0x10)).toBe(0);
    expect(host.handler(frame(0x30).instruction)).toBeUndefined();
  });

  it('writes full typed-array entries when appending timed-grant keys', () => {
    const state = game();
    const base = 0x512dc0;
    state.memory.w16(base, 0xffff);
    for (const [key, person] of [
      [7, 0x124],
      [8, 0x236],
    ]) {
      const invocation = frame(0x72, 35, '');
      const instruction = {
        ...invocation.instruction,
        ext: {
          sub: 35,
          fn: 'grant_skill_timed',
          nums: [key, 4, 8, person],
          text: '',
        },
      };
      expect(
        host
          .handler(instruction)!
          .execute(state, { ...invocation, instruction }),
      ).toMatchObject({ kind: 'complete', changed: true });
    }
    expect(state.memory.slice(base, 14)).toEqual(
      Uint8Array.of(0xff, 7, 4, 8, 0x24, 1, 0xff, 8, 4, 8, 0x36, 2, 0xff, 0xff),
    );
  });

  it('advances three-portrait segments and restores the source unit selector', () => {
    const state = game();
    state.variables.setEv(4031, 0x1234);
    state.variables.setEv(12, 837);
    const invocation = frame(
      0x7a,
      '&6,3,Hero1,-1,*12\nfirst\n&2,9,-1,837,-1\nsecond',
    );
    const handler = host.handler(invocation.instruction)!;
    const first = handler.execute(state, invocation);
    if (first.kind !== 'wait') throw new Error('Expected first dialogue');
    expect(first.request).toEqual({
      kind: 'input',
      payload: {
        kind: 'dialogue-three',
        persons: [32, -1, 837],
        text: 'first',
        mask: 6,
      },
    });
    expect(state.variables.ev(4031)).toBe(3);
    const token = { generation: 1, waitId: 1 };
    expect(
      handler.resume!(
        state,
        invocation,
        { token, request: first.request, continuation: first.continuation },
        { ...token, kind: 'input', payload: { kind: 'choice', selected: [] } },
      ),
    ).toMatchObject({ kind: 'reject' });
    expect(state.variables.ev(4031)).toBe(3);
    const reply = {
      ...token,
      kind: 'input',
      payload: { kind: 'ack' },
    } as const;
    const second = handler.resume!(
      state,
      invocation,
      { token, request: first.request, continuation: first.continuation },
      reply,
    );
    if (second.kind !== 'wait') throw new Error('Expected second dialogue');
    expect(second.request).toEqual({
      kind: 'input',
      payload: {
        kind: 'dialogue-three',
        persons: [-1, 837, -1],
        text: 'second',
        mask: 2,
      },
    });
    expect(state.variables.ev(4031)).toBe(9);
    expect(
      handler.resume!(
        state,
        invocation,
        { token, request: second.request, continuation: second.continuation },
        reply,
      ),
    ).toMatchObject({ kind: 'complete' });
    expect(state.variables.ev(4031)).toBe(0x1234);
  });

  it('focuses the first deployed portrait in battle three-portrait dialogue', () => {
    const state = game();
    for (const [slot, person, position] of [
      [20, 32, { x: 8, y: 10 }],
      [21, 837, { x: 14, y: 11 }],
    ] as const) {
      const unit = state.unit(slot);
      unit.personId = person;
      unit.state = 2;
      unit.position = position;
    }
    const script = frame(0x7a, '&2,1,20,21,-1\nfirst');
    const invocation: EexInvocation = {
      ...script,
      site: { ...script.site, scenarioKind: 'battle' },
    };
    const handler = host.handler(invocation.instruction)!;
    expect(handler.execute(state, invocation)).toMatchObject({
      kind: 'wait',
      request: {
        kind: 'input',
        payload: { kind: 'dialogue-three', mask: 2, persons: [32, 837, -1] },
      },
      effects: [
        { kind: 'battle-camera', cell: { x: 8, y: 10 }, dialogueFocus: true },
      ],
    });

    state.unit(20).state = 3;
    expect(handler.execute(state, invocation)).toMatchObject({
      effects: [
        { kind: 'battle-camera', cell: { x: 14, y: 11 }, dialogueFocus: true },
      ],
    });

    state.variables.setEv(4087, 1);
    expect(handler.execute(state, invocation)).toMatchObject({
      kind: 'wait',
      effects: [],
    });
  });

  it('stores the mapped BGM track, handles stop, and leaves out-of-range tracks unchanged', () => {
    const state = game();
    expect(execute(state, 0x24, 20)).toMatchObject({
      effects: [{ channel: 'bgm', id: 22 }],
    });
    expect(state.memory.r8(GS + 4)).toBe(22);
    expect(execute(state, 0x24, 253)).toEqual({ kind: 'complete' });
    expect(state.memory.r8(GS + 4)).toBe(22);
    execute(state, 0x24, 255);
    expect(state.memory.r8(GS + 4)).toBe(255);
  });

  it('uses the EEX choice register and consumes a matching branch exactly once', () => {
    const invocation = frame(0x12, 'First\nSecond', 0xffff);
    const handler = host.handler(invocation.instruction)!;
    const state = game();
    const result = handler.execute(state, invocation);
    if (result.kind !== 'wait') throw new Error('Expected a choice wait');
    expect(result.request).toMatchObject({
      kind: 'input',
      payload: { options: ['First', 'Second'], portrait: 0 },
    });
    const token = { generation: 8, waitId: 1 };
    const pending = { token, request: result.request };
    expect(
      handler.resume!(state, invocation, pending, {
        ...token,
        kind: 'input',
        payload: { kind: 'choice', selected: [2] },
      }),
    ).toMatchObject({ kind: 'reject' });
    expect(state.memory.r32s(0x494fc8)).toBe(0);
    handler.resume!(state, invocation, pending, {
      ...token,
      kind: 'input',
      payload: { kind: 'choice', selected: [1] },
    });
    expect(state.memory.r32s(0x494fc8)).toBe(2);
    expect(execute(state, 0x13, 1)).toMatchObject({ test: false });
    expect(execute(state, 0x13, 2)).toMatchObject({ test: true });
    expect(execute(state, 0x13, 2)).toMatchObject({ test: false });
  });

  it('expands signed EV values and display/custom names and edits history by leading number', () => {
    const state = game();
    state.variables.setEv(10, 0xffffffff);
    state.memory.w16(0x512500, 32);
    state.memory.write(0x512502, state.codec.encode('Nick'));
    expect(expandEexText(state, '*/10\n*.32\n*+32\n&unused')).toBe(
      '-1\nHero\nNick',
    );
    expect(eexSpeaker(state, 'Hero1')).toBe(32);
    expect(eexSpeaker(state, '*.32')).toBe(32);
    state.variables.setEv(4071, 1);
    expect(expandEexText(state, '*/10')).toBe('*/10');
    expect(appendEexHistory(state, 1, '1 first')).toBe(true);
    expect(appendEexHistory(state, 2, '2 second')).toBe(true);
    expect(appendEexHistory(state, 255, '1 replacement')).toBe(true);
    expect(appendEexHistory(state, 255, '2')).toBe(true);
    expect(state.codec.decode(state.memory.slice(0x509000, 32))).toBe(
      '&\u00011 replacement',
    );
  });

  it('zero-extends data transfers, follows EV-indirect person IDs and updates the mirrored face', () => {
    const state = game();
    state.variables.setEv(2, 32);
    state.variables.setEv(7, 0x1234abcd);
    execute(state, 0x78, 7, 1, { var: 2 }, 1);
    expect(state.person(32).face).toBe(0xabcd);
    expect(state.memory.r16(FACE_TABLE + 64)).toBe(0xabcd);
    execute(state, 0x78, 8, 0, 32, 1);
    expect(state.variables.ev(8)).toBe(0xabcd);
    state.unit(11).personId = 32;
    state.unit(12).personId = 32;
    state.variables.setEv(7, 0x40000003);
    execute(state, 0x78, 7, 1, 32, 33);
    expect(state.unit(11).hp).toBe(0x40000003);
    expect(state.unit(12).hp).toBe(0);
    execute(state, 0x78, 7, 0, 123, 33);
    expect(state.variables.ev(7)).toBe(0x40000003);
  });

  it('uses the growth hooks for merit and level transfers before writing shared memory', () => {
    const state = game();
    state.setMembership(32, 0);
    const transfer = createCommonEexHost({
      items,
      growthSum: () => 5,
      levelUp: (g, person, levels) => {
        g.person(person).level += levels;
      },
    });
    const attack = frame(0x78, 7, 1, 32, 2);
    state.variables.setEv(7, 30);
    expect(execute(state, 0x78, 7, 1, 32, 2)).toMatchObject({ kind: 'fault' });
    expect(state.person(32).stat(0)).toBe(5);
    transfer.handler(attack.instruction)!.execute(state, attack);
    expect(state.person(32).stat(0)).toBe(30);
    expect(state.memory.r16s(0x508400 + 14 * 32)).toBe(20);
    const level = frame(0x78, 7, 1, 32, 18);
    transfer.handler(level.instruction)!.execute(state, level);
    expect(state.person(32).level).toBe(30);
  });

  it('removes a party member with returned equipment and preserves holder registers on a test-only search', () => {
    const state = game();
    execute(state, 0x3b, 32, 1, 101);
    expect(state.isMember(32)).toBe(true);
    state.person(32).setEquipment(0, { id: 12, level: 3, exp: 14 });
    execute(state, 0x3b, 32, 0xff, 0);
    expect(state.isMember(32)).toBe(false);
    expect(state.person(32).equipment(0)).toBeNull();
    expect(state.inventory.at(0)).toEqual({
      slot: 0,
      id: 12,
      level: 3,
      exp: 14,
    });
    state.variables.setEv(4067, 1);
    execute(state, 0x6f, 12);
    expect(state.inventory.at(0)?.id).toBe(12);
    expect([4068, 4069, 4070].map((i) => state.variables.ev(i))).toEqual([
      0x400, 3, 14,
    ]);
    state.variables.setEv(4067, 0);
    execute(state, 0x6f, 12);
    expect(state.inventory.at(0)).toBeNull();
  });

  it('tracks story joins, duplicates, departures and rejoins separately from the roster', () => {
    const state = game([
      { ...hero, id: 7 },
      { ...hero, id: 15, army: 0 },
    ]);
    expect(state.party).toEqual([]);
    expect(state.partyIds()).toEqual([15]);
    execute(state, 0x3b, 32, 1, 101);
    execute(state, 0x3b, 7, 1, 101);
    execute(state, 0x3b, 32, 0, 0);
    execute(state, 0x3b, 32, 1, 101);
    expect(state.party).toEqual([32, 7]);
    expect(state.partyIds()).toEqual([7, 15, 32]);
    execute(state, 0x3b, 32, 0xff, 0);
    execute(state, 0x3b, 32, 0xff, 0);
    expect(state.party).toEqual([7]);
    execute(state, 0x3b, 32, 1, 101);
    expect(state.party).toEqual([7, 32]);
    expect(state.partyIds()).toEqual([7, 15, 32]);
    state.newGame();
    expect(state.party).toEqual([]);
    expect(state.partyIds()).toEqual([15]);
  });

  it('joins with the requested level, class tier and default equipment when growth rules are available', () => {
    const state = game();
    state.memory.w8(0x482427, 12);
    const joinHost = createCommonEexHost({
      items,
      classes: [
        { id: 0, family: 0, equip_raw: [1] },
        { id: 1, family: 0, equip_raw: [1] },
      ],
      levelUp: (g, person, levels) => {
        g.person(person).level += levels;
      },
    });
    const invocation = frame(0x3b, 32, 0, 14);
    joinHost.handler(invocation.instruction)!.execute(state, invocation);
    expect(state.isMember(32)).toBe(true);
    expect(state.party).toEqual([32]);
    expect(state.person(32).level).toBe(15);
    expect(state.person(32).classId).toBe(1);
    expect(state.person(32).equipment(0)).toEqual({ id: 12, level: 3, exp: 0 });
  });

  it('grants consumables before acknowledgement and equipment and collection records after acknowledgement', () => {
    const state = game();
    const token = { generation: 8, waitId: 1 };
    for (const [id, level] of [
      [171, 1],
      [12, 3],
    ]) {
      const invocation = frame(0x3d, id, level, 0, 0xffff);
      const handler = host.handler(invocation.instruction)!;
      const result = handler.execute(state, invocation);
      if (result.kind !== 'wait')
        throw new Error('Expected a grant acknowledgement');
      if (id === 171) expect(state.inventory.consumables(id)).toBe(2);
      if (id === 12) expect(state.inventory.at(0)).toBeNull();
      handler.resume!(
        state,
        invocation,
        { token, request: result.request, continuation: result.continuation },
        {
          ...token,
          kind: 'input',
          payload: { kind: 'ack' },
        },
      );
    }
    expect(state.inventory.at(0)?.id).toBe(12);
    expect(state.permanent.read(12 + 0x10)).toBe(1);
  });
});
