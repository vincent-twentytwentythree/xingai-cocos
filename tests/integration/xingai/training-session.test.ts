import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createCampaignSession } from '../../../assets/scripts/application/xingai/session/campaign';
import type { SessionUpdate } from '../../../assets/scripts/application/xingai/session/session';
import { createBattleHost } from '../../../assets/scripts/core/xingai/battle/host';
import type { DeploymentRules } from '../../../assets/scripts/core/xingai/battle/map/deployment';
import {
  DUEL_INITIALIZED,
  SCREEN_MODE,
} from '../../../assets/scripts/core/xingai/duel/training';
import {
  decodeEex,
  type EexInstruction,
} from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { EEX_OPCODES } from '../../../assets/scripts/core/xingai/eex/decode/opcodes';
import { createCommonEexHost } from '../../../assets/scripts/core/xingai/eex/handlers/common';
import type {
  CommonEexProtocol,
  CommonInputReply,
} from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import {
  EexMachine,
  type EexStep,
} from '../../../assets/scripts/core/xingai/eex/machine/machine';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import {
  IMAGE_SIZE,
  PERSON_COUNT,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  GS,
  UNIT_SIZE,
} from '../../../assets/scripts/core/xingai/state/records/layout';
import { createStoryHost } from '../../../assets/scripts/core/xingai/story/host';
import { StoryStage } from '../../../assets/scripts/core/xingai/story/stage';

const project = process.env.XINGAI_GODOT_PROJECT;
const emptyRules = {
  classes: new Map(),
  families: new Map(),
  items: new Map(),
};
const instruction = (op: number, ...args: EexInstruction['args']) => ({
  op,
  name: EEX_OPCODES[op].name,
  args,
});
const end = instruction(0);
const story = {
  file: 'R_000.eex',
  kind: 'story',
  scenario_index: 0,
  version: [1, 2],
  tlv: [],
  scenes: [
    {
      index: 0,
      offset: 14,
      sections: [
        {
          index: 0,
          offset: 16,
          title: null,
          body_off: 28,
          body_end: 30,
          conditions: [instruction(0x2d, 0), end],
          body: [end],
        },
      ],
    },
  ],
};

type Update = SessionUpdate<CommonEexProtocol>;

async function menuFixture(gold: number) {
  let state: CampaignState | undefined;
  const updates: Update[] = [];
  const boot = CampaignState.prototype.newGame;
  const reset = vi
    .spyOn(CampaignState.prototype, 'newGame')
    .mockImplementation(function (this: CampaignState) {
      boot.call(this);
      for (let id = 0; id < PERSON_COUNT; ++id) this.person(id).army = 0xff;
      for (const [id, level] of [
        [0, 10],
        [3, 20],
        [127, 8],
      ]) {
        this.person(id).army = 0;
        this.person(id).level = level;
      }
      this.gold = gold;
      this.memory.w8(SCREEN_MODE, 2);
    });
  const session = createCampaignSession(
    {
      async read(key) {
        if (key === 'data/exe_image.bin') return new Uint8Array(IMAGE_SIZE);
        if (key === 'data/gbk.bin') return new Uint8Array(GBK_TABLE_SIZE);
        const data =
          key === 'scripts/R_000.json'
            ? story
            : key === 'data/skills.json'
              ? { bisha: { skills: [] } }
              : key === 'gfx/backgrounds/index.json'
                ? { images: [], buha: { masks: [] } }
                : [];
        return new TextEncoder().encode(JSON.stringify(data));
      },
    },
    (update) => updates.push(update),
  );
  try {
    await session.newGame();
    state = reset.mock.contexts[0] as CampaignState | undefined;
  } finally {
    reset.mockRestore();
  }
  if (!state) throw new Error('Expected a campaign state');
  const current = () => updates.at(-1)!.phase;
  const pending = () => {
    const phase = current();
    if (phase.kind !== 'waiting')
      throw new Error(`Expected a wait, got ${phase.kind}`);
    return phase.pending;
  };
  const choose = (index: number) =>
    reply({ kind: 'choice', selected: [index] });
  const reply = (payload: CommonInputReply) =>
    session.reply({ ...pending().token, kind: 'input', payload });
  const open = () => {
    expect(current().kind).toBe('idle');
    expect(session.openTraining(updates.at(-1)!.generation)).toBe(true);
  };
  return { state, session, updates, current, pending, choose, reply, open };
}

it('uses real immutable menu waits and rejects stale replies without charging', async () => {
  const { state, session, updates, pending, choose, reply, open } =
    await menuFixture(8000);
  open();
  const menu = pending();
  expect(menu.request.payload).toMatchObject({
    kind: 'choice',
    layout: 'training-mode',
    options: ['普通模式', '单挑模式', '自动提升', '取消'],
  });
  expect(Object.isFrozen(menu.request.payload)).toBe(true);
  expect(
    menu.request.payload.kind === 'choice' &&
      Object.isFrozen(menu.request.payload.options),
  ).toBe(true);
  expect(session.openTraining(menu.token.generation)).toBe(false);
  expect(session.poll(menu.token.generation)).toBe(false);
  expect(reply({ kind: 'choice', selected: [] })).toBe(false);
  expect(choose(9)).toBe(false);
  expect(pending()).toBe(menu);
  expect(choose(0)).toBe(true);
  expect(pending().request.payload).toMatchObject({
    layout: 'training-person',
    options: ['0  Lv10', '127  Lv8'],
  });
  expect(
    session.reply({
      ...menu.token,
      kind: 'input',
      payload: { kind: 'choice', selected: [1] },
    }),
  ).toBe(false);
  expect(choose(1)).toBe(true);
  expect(pending().request.payload).toMatchObject({ text: '支付80金？' });
  expect(reply({ kind: 'yes-no', yes: false })).toBe(true);
  expect(state.gold).toBe(8000);
  expect(state.variables.ev(4087)).toBe(0);

  open();
  expect(choose(3)).toBe(true);
  expect(state.gold).toBe(8000);

  open();
  expect(choose(0)).toBe(true);
  expect(choose(0)).toBe(true);
  expect(reply({ kind: 'yes-no', yes: true })).toBe(true);
  expect(state.gold).toBe(7900);
  expect(updates.at(-1)?.effects.map(({ kind }) => kind)).toEqual([
    'audio',
    'training',
  ]);
  const first = pending();
  expect(first.request.payload).toMatchObject({
    kind: 'training-command',
    commands: ['start'],
    state: { entry: 'menu' },
  });
  expect(reply({ kind: 'training-command', command: 'flee' })).toBe(false);
  expect(reply({ kind: 'training-command', command: 'start' })).toBe(true);
  expect(reply({ kind: 'training-command', command: 'flee' })).toBe(true);
  expect(state.variables.ev(4084)).toBe(0);
  expect(pending().request.payload).toMatchObject({
    kind: 'choice',
    options: ['0  Lv10', '127  Lv8'],
  });
  expect(reply({ kind: 'choice', selected: [] })).toBe(true);
  expect(state.memory.r8(SCREEN_MODE)).toBe(2);
});

it('handles insufficient funds, duel limits, iterative promotion and active cancellation', async () => {
  const { state, session, current, pending, choose, reply, open } =
    await menuFixture(10);
  open();
  expect(choose(1)).toBe(true);
  expect(pending().request.payload).toMatchObject({ text: '资金不足' });
  expect(reply({ kind: 'ack' })).toBe(true);
  expect(state.gold).toBe(10);

  const record = state.person(1023).address;
  state.gold = 20_000;
  state.memory.w8(DUEL_INITIALIZED, 1);
  state.memory.w8(record + 0x19, 5);
  open();
  expect(choose(1)).toBe(true);
  expect(pending().request.payload).toMatchObject({ text: '目前无需练武了' });
  expect(reply({ kind: 'ack' })).toBe(true);

  open();
  expect(choose(2)).toBe(true);
  expect(pending().request.payload).toMatchObject({ text: '支付15000金？' });
  expect(reply({ kind: 'yes-no', yes: true })).toBe(true);
  expect(pending().request.payload).toMatchObject({ text: '全队等级提升' });
  expect([0, 3, 127].map((id) => state.person(id).level)).toEqual([19, 20, 8]);
  expect(state.gold).toBe(5000);
  expect(reply({ kind: 'ack' })).toBe(true);

  state.memory.w8(record + 0x19, 4);
  state.memory.w8(record + 0x17, 3);
  state.variables.setEv(4084, 7);
  state.variables.setEv(4087, 0x1200);
  const unit = state.unit(0);
  const before = state.memory.slice(unit.address, UNIT_SIZE);
  open();
  expect(choose(1)).toBe(true);
  expect(pending().request.payload).toMatchObject({ text: '支付60金？' });
  expect(reply({ kind: 'yes-no', yes: true })).toBe(true);
  expect(pending().request.payload).toMatchObject({
    state: { mode: 2, fighters: [{ person: 0 }, { person: 1022 }] },
  });
  const token = pending().token;
  session.returnToTitle();
  expect(current().kind).toBe('title');
  expect(
    session.reply({
      ...token,
      kind: 'input',
      payload: { kind: 'training-command', command: 'start' },
    }),
  ).toBe(false);
  expect(state.memory.slice(unit.address, UNIT_SIZE)).toEqual(before);
  expect(state.variables.ev(4084)).toBe(7);
  expect(state.variables.ev(4087)).toBe(0x1200);
  expect(state.memory.r8(SCREEN_MODE)).toBe(2);
  expect(state.gold).toBe(4940);
});

it.skipIf(!project).each([
  ['R_028', 3, 9, 23, [33, 3, 1]],
  ['S_014', 1, 14, 8, [0, 119, 1]],
] as const)(
  'runs the decoded %s training site through its real host',
  (id, scene, section, pc, operands) => {
    const assets = join(project!, 'assets');
    const json = <T>(path: string) =>
      JSON.parse(readFileSync(join(assets, path), 'utf8')) as T;
    const table = <T extends { id: number }>(path: string) =>
      new Map(json<T[]>(path).map((row) => [row.id, row]));
    const rules: DeploymentRules = {
      classes: table('data/classes.json'),
      families: table('data/class_families.json'),
      items: table('data/items.json'),
    };
    const game = new CampaignState({
      image: readFileSync(join(assets, 'data/exe_image.bin')),
      gbk: readFileSync(join(assets, 'data/gbk.bin')),
      people: json('data/persons.json'),
      shops: [],
    });
    const doc = decodeEex(id, json(`scripts/${id}.json`), game.codec);
    const decodedScene = doc.scenes[scene];
    const decodedSection = decodedScene.sections[section];
    const [mode, setup] = decodedSection.body.slice(pc - 1, pc + 1);
    expect(mode).toMatchObject({ op: 0x77, args: [2, 4087, 2, 0, 1] });
    expect(setup).toMatchObject({ op: 0x68, args: operands });
    const common = createCommonEexHost({ items: [] });
    const host =
      doc.kind === 'battle'
        ? createBattleHost(common, undefined, rules)
        : createStoryHost(common, new StoryStage(), () => undefined, rules);
    const machine = new EexMachine(
      {
        ...doc,
        scenes: [
          {
            ...decodedScene,
            index: 0,
            sections: [
              {
                ...decodedSection,
                index: 0,
                conditions: [{ ...end, off: 0 }],
                body: [
                  mode,
                  setup,
                  { ...instruction(0x69, 'Done'), off: 0 },
                  { ...end, off: 0 },
                ],
              },
            ],
          },
        ],
      },
      host,
    );
    game.random.seed = 123456;
    game.variables.setEv(4084, 7);
    const unit = game.unit(0);
    const before = game.memory.slice(unit.address, UNIT_SIZE);
    const generation = 8;
    let step = machine.advance(game, machine.start(generation), { generation });
    function send(from: EexStep<CommonEexProtocol>, payload: CommonInputReply) {
      if (from.kind !== 'wait')
        throw new Error(`Expected a wait, got ${from.kind}`);
      return machine.advance(game, from.cursor, {
        generation,
        reply: { ...from.pending.token, kind: 'input', payload },
      });
    }
    expect(step).toMatchObject({
      kind: 'wait',
      pending: {
        request: {
          payload: {
            kind: 'training-command',
            commands: ['start'],
            state: {
              entry: 'script',
              mode: 1,
              landscape: operands[2],
              fighters: [{ person: operands[0] }, { person: operands[1] }],
            },
          },
        },
      },
    });
    expect(game.variables.ev(4084)).toBe(7);
    host.cancelDuel(game);
    expect(game.variables.ev(4087)).toBe(1);
    expect(game.variables.ev(4084)).toBe(7);

    step = machine.advance(game, machine.start(generation), { generation });
    step = send(step, { kind: 'training-command', command: 'start' });
    for (let round = 0; round < 10; ++round) {
      step = send(step, { kind: 'training-command', command: 'attack' });
      if (game.variables.ev(4087) === 0) break;
    }
    expect(step).toMatchObject({
      kind: 'wait',
      pending: { request: { payload: { kind: 'message', text: 'Done' } } },
    });
    expect(
      step.effects.map((effect) => effect.kind === 'training' && effect.cue),
    ).toContain('closed');
    expect([0, 1, 2]).toContain(game.variables.ev(4084));
    expect([4085, 4086, 4087].map((id) => game.variables.ev(id))).toEqual([
      5, 0, 0,
    ]);
    expect(game.memory.slice(unit.address, UNIT_SIZE)).toEqual(before);
  },
);

it('opens the classic story duel without deployed units when the mode byte is zero', async () => {
  const { state } = await menuFixture(0);
  state.variables.setEv(4087, 0x100);
  state.memory.w8(GS + 4, 7);
  state.person(0).exp = 10;
  const common = createCommonEexHost({ items: [] });
  const host = createStoryHost(
    common,
    new StoryStage(),
    () => undefined,
    emptyRules,
  );
  const body = [
    instruction(0x68, 8, 0, 21),
    instruction(0x62, 1),
    instruction(0x5f),
    end,
  ].map((item) => ({ ...item, off: 0 }));
  const document = decodeEex('R_000', story, state.codec);
  const scene = document.scenes[0];
  const section = {
    ...scene.sections[0],
    conditions: [{ ...end, off: 0 }],
    body,
  };
  const machine = new EexMachine(
    { ...document, scenes: [{ ...scene, sections: [section] }] },
    host,
  );
  const generation = 1;
  const opened = machine.advance(state, machine.start(generation), {
    generation,
  });
  expect(opened.effects).toContainEqual(
    expect.objectContaining({
      kind: 'scripted-duel',
      cue: 'setup',
      backdrop: 21,
      fighters: [
        expect.objectContaining({ person: 8, slot: 60 }),
        expect.objectContaining({ person: 0, slot: 11 }),
      ],
    }),
  );
  if (opened.kind !== 'wait')
    throw new Error('Expected classic duel close wait');
  expect(state.person(0).exp).toBe(10);
  machine.advance(state, opened.cursor, {
    generation,
    reply: {
      ...opened.pending.token,
      kind: 'effect',
      payload: { kind: 'done' },
    },
  });
  expect(state.person(0).exp).toBe(20);
  expect(state.memory.r8(GS + 4)).toBe(7);
  expect(state.variables.ev(4087)).toBe(0x100);
});
