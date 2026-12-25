import { describe, expect, it } from 'vitest';
import { createBattleHost } from '../../../assets/scripts/core/xingai/battle/host';
import { BATTLE_STATE } from '../../../assets/scripts/core/xingai/battle/map/deployment';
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
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  FACE_TABLE,
  GS,
  NO_PERSON,
  PARTY_HISTORY,
  SORTIE_RING,
} from '../../../assets/scripts/core/xingai/state/records/layout';

function game() {
  const image = new Uint8Array(IMAGE_SIZE);
  new DataView(image.buffer).setUint16(
    PARTY_HISTORY + 1 - IMAGE_BASE,
    0xffff,
    true,
  );
  return new CampaignState({
    image,
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [
      {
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
      },
    ],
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
    run(0x5b, 1, 2, 3, 4, 0);
    expect(memory.r32(BATTLE_STATE + 0xc)).toBe(0x04030201);
    expect(memory.r8(BATTLE_STATE + 8)).toBe(1);
    run(0x19, 'Victory objective');
    expect(memory.r8(BATTLE_STATE + 8)).toBe(0);
    run(0x5d, 1, 4);
    expect(run(0x1a, 'Fallback')).toMatchObject({
      kind: 'wait',
      request: { payload: { text: 'Victory objective\n回合限制：12回合' } },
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
