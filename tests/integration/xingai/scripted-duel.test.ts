import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createBattleHost } from '../../../assets/scripts/core/xingai/battle/host';
import {
  decodeEex,
  type EexDocument,
  type EexInstruction,
} from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { EEX_OPCODES } from '../../../assets/scripts/core/xingai/eex/decode/opcodes';
import { createCommonEexHost } from '../../../assets/scripts/core/xingai/eex/handlers/common';
import type { CommonEexProtocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import type { EexReply } from '../../../assets/scripts/core/xingai/eex/machine/host';
import {
  EexMachine,
  type EexStep,
} from '../../../assets/scripts/core/xingai/eex/machine/machine';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  GS,
  S_SPRITES,
} from '../../../assets/scripts/core/xingai/state/records/layout';
import {
  DuelPlayback,
  type DuelFrame,
} from '../../../assets/scripts/presentation/xingai/battle/duel-playback';

const source = process.env.XINGAI_GODOT_PROJECT;
const generation = 4;
const instruction = (
  op: number,
  ...args: EexInstruction['args']
): EexInstruction => ({ op, args, name: EEX_OPCODES[op].name, off: 0 });
const end = instruction(0);
type Step = EexStep<CommonEexProtocol>;
const cues = (step: Step) =>
  step.effects.filter((effect) => effect.kind === 'scripted-duel');

function fixture(gbk: Uint8Array = new Uint8Array(GBK_TABLE_SIZE)) {
  const game = new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk,
    people: [],
    shops: [],
  });
  const host = createBattleHost(createCommonEexHost({ items: [] }), undefined, {
    classes: new Map(),
    items: new Map(),
    families: new Map(),
  });
  for (const [slot, id, kind, level] of [
    [0, 3, 0, 10],
    [60, 134, 2, 13],
    [61, 119, 2, 13],
  ]) {
    const unit = game.unit(slot);
    unit.personId = id;
    unit.kind = kind;
    unit.state = 1;
    game.person(id).army = slot === 0 ? 0 : 0xff;
    game.person(id).level = level;
  }
  game.unit(1).personId = 134;
  game.memory.w16(S_SPRITES + 3 * 2, 33);
  game.memory.w8(GS + 4, 7);
  game.memory.w16(0x496c96, 134);
  return {
    game,
    host,
    run(body: readonly EexInstruction[]) {
      const document: EexDocument = {
        id: 'S_001',
        file: 'S_001.eex',
        scenario_index: 1,
        kind: 'battle',
        tlv: [],
        version: [1, 2],
        scenes: [
          {
            index: 0,
            offset: 0,
            sections: [
              {
                index: 0,
                offset: 0,
                title: null,
                body_off: 0,
                body_end: 0,
                conditions: [end],
                body: [...body, end],
              },
            ],
          },
        ],
      };
      const machine = new EexMachine(document, host);
      let cursor = machine.start(generation);
      return (reply?: EexReply<CommonEexProtocol>) => {
        const step = machine.advance(game, cursor, { generation, reply });
        cursor = step.cursor;
        return step;
      };
    },
  };
}

function token(step: Step) {
  if (step.kind !== 'wait')
    throw new Error(`Expected a wait, received ${step.kind}`);
  return step.pending.token;
}

it('holds dialogue and choices, branches through EEX, and commits boss EXP once on close', () => {
  const { game, run } = fixture();
  game.unit(0).state = 2;
  game.person(3).exp = 30;
  game.variables.setEv(0, 3);
  game.variables.setEv(4087, 0x100);
  const step = run([
    instruction(0x68, { var: 0 }, 134, 24),
    instruction(0x60, 1, 'A\nB\nC\nD\n&ignored', 2),
    instruction(0x12, 'Continue\nYield', 3),
    { ...instruction(1), cond: instruction(0x13, 1), end: 9, end_off: 0 },
    instruction(0x61),
    instruction(0x65, 1, 2, 0),
    instruction(0x63, 0, 'No hold', 0),
    instruction(0x62, 1),
    end,
    instruction(0x5f),
  ]);
  const first = step();
  const [setup, appear, walk, speech] = cues(first);
  expect([setup.cue, appear.cue, walk.cue, speech.cue]).toEqual([
    'setup',
    'appear',
    'action',
    'speech',
  ]);
  expect(
    setup.fighters.map(({ person, slot, shown }) => [person, slot, shown]),
  ).toEqual([
    [134, 60, false],
    [3, 0, false],
  ]);
  expect(walk.fighters[1]).toMatchObject({ variant: 33, x: 264, shown: true });
  expect(speech.fighters[1].bubble).toEqual(['A', 'B', 'C']);
  expect(Object.isFrozen(speech.fighters[1].bubble)).toBe(true);
  expect(Object.isFrozen(speech.fighters[1])).toBe(true);
  expect(game.memory.r8(GS + 4)).toBe(10);
  expect(step().kind).toBe('wait');
  expect(
    step({
      ...token(first),
      kind: 'input',
      payload: { kind: 'choice', selected: [0] },
    }),
  ).toMatchObject({
    kind: 'fault',
    fault: { recoverable: true },
  });

  const next = step({
    ...token(first),
    kind: 'input',
    payload: { kind: 'ack' },
  });
  expect(cues(next)[0].fighters[1].bubble).toEqual(['D']);
  expect(speech.fighters[1].bubble).toEqual(['A', 'B', 'C']);
  const choice = step({
    ...token(next),
    kind: 'input',
    payload: { kind: 'ack' },
  });
  expect(choice).toMatchObject({
    kind: 'wait',
    pending: { request: { payload: { kind: 'choice' } } },
  });
  const close = step({
    ...token(choice),
    kind: 'input',
    payload: { kind: 'choice', selected: [0] },
  });
  expect(cues(close).map(({ cue }) => cue)).toEqual([
    'open',
    'exchange',
    'speech',
    'result',
  ]);
  expect(cues(close)[1].fighters[0].x).toBe(72);
  expect(cues(close)[3].fighters[0].grey).toBe(true);
  expect(close).toMatchObject({
    kind: 'wait',
    pending: { request: { payload: { cue: 'close' } } },
  });
  expect(game.person(3).exp).toBe(30);
  const after = step({
    ...token(close),
    kind: 'effect',
    payload: { kind: 'done' },
  });
  expect(after.effects.map(({ kind }) => kind)).toEqual([
    'scripted-duel',
    'audio',
    'scripted-duel',
    'battle-unit-pose',
    'audio',
  ]);
  expect(after).toMatchObject({
    kind: 'wait',
    pending: {
      request: {
        payload: {
          kind: 'message',
          style: 2,
          text: expect.stringMatching(/升为11级$/),
        },
      },
    },
  });
  expect(cues(after)[1]).toMatchObject({
    cue: 'experience',
    amount: 112,
    previousLevel: 10,
    level: 11,
  });
  expect(game.person(3).exp).toBe(42);
  expect(game.memory.r8(GS + 4)).toBe(7);
  expect(step().kind).toBe('wait');
  expect(
    step({ ...token(after), kind: 'input', payload: { kind: 'ack' } }).effects,
  ).toMatchObject([
    { kind: 'battle-unit-pose', action: 0 },
    { kind: 'battle-refresh' },
  ]);
  expect(game.person(3).exp).toBe(42);
});

it('cancels a closing duel without awarding EXP and skips a duel without active fighters', () => {
  const { game, host, run } = fixture();
  game.person(3).exp = 30;
  const step = run([
    instruction(0x68, 3, 134, 24),
    instruction(0x62, 1),
    instruction(0x5f),
  ]);
  const close = step();
  host.cancelDuel(game);
  expect(game.person(3).exp).toBe(30);
  expect(game.memory.r8(GS + 4)).toBe(7);
  expect(
    step({ ...token(close), kind: 'effect', payload: { kind: 'done' } }),
  ).toMatchObject({
    kind: 'fault',
    fault: { recoverable: true },
  });

  game.unit(60).state = 0;
  const missing = run([
    instruction(0x68, 3, 134, 24),
    instruction(0x62, 1),
    instruction(0x5f),
  ]);
  expect(missing().effects).toEqual([]);
  expect(game.person(3).exp).toBe(30);
});

it('waits for a training command without opening a classic duel', () => {
  const { game, run } = fixture();
  game.variables.setEv(4087, 1);
  const step = run([instruction(0x68, 3, 134, 24)])();
  expect(step).toMatchObject({
    kind: 'wait',
    pending: {
      request: {
        kind: 'input',
        payload: { kind: 'training-command', commands: ['start'] },
      },
    },
    effects: [{ kind: 'training', cue: 'open' }],
  });
  expect(game.memory.r8(GS + 4)).toBe(7);
});

it.skipIf(!source).each([
  ['S_001', 12, 134, 'special'],
  ['S_002', 12, 119, 'exchange'],
] as const)(
  'runs the scripted duel instructions from %s in source order',
  async (id, section, enemy, combatCue) => {
    const gbk = readFileSync(join(source!, 'assets/data/gbk.bin'));
    const { game, run } = fixture(gbk);
    const json: unknown = JSON.parse(
      readFileSync(join(source!, `assets/scripts/${id}.json`), 'utf8'),
    );
    const decoded = decodeEex(id, json, game.codec);
    const body = decoded.scenes[1].sections[section].body;
    const start = body.findIndex(({ op }) => op === 0x68);
    const close = body.findIndex(
      ({ op }, index) => op === 0x5f && index > start,
    );
    expect(body[start].args.slice(0, 2)).toEqual([3, enemy]);
    expect(close).toBeGreaterThan(start);
    const duel = body
      .slice(start, close + 1)
      .filter(({ op }) => op === 0x68 || (op >= 0x5f && op <= 0x66));
    const step = run(duel);
    const stage = new AbortController();
    let painted: DuelFrame | undefined;
    let hasSpeech = false;
    let heldToClose = false;
    const sounds: number[] = [];
    const presentation = new DuelPlayback({
      draw(frame) {
        painted = frame;
        hasSpeech ||= frame.fighters.some(({ bubble }) => bubble.some(Boolean));
      },
      async wait(milliseconds) {
        heldToClose ||= milliseconds === 3000;
      },
      sound: (sound) => sounds.push(sound),
      skippable: (signal, render) => render(signal),
    });
    let result = step();
    const emitted = [...cues(result)];
    for (const effect of cues(result))
      await presentation.apply(effect, stage.signal);
    for (
      let count = 0;
      result.kind === 'wait' && count < duel.length;
      ++count
    ) {
      const { pending } = result;
      if (
        pending.request.kind === 'effect' &&
        pending.request.payload.kind === 'scripted-duel'
      )
        await presentation.apply(pending.request.payload, stage.signal);
      result = step(
        pending.request.kind === 'input'
          ? { ...pending.token, kind: 'input', payload: { kind: 'ack' } }
          : { ...pending.token, kind: 'effect', payload: { kind: 'done' } },
      );
      emitted.push(...cues(result));
      for (const effect of cues(result))
        await presentation.apply(effect, stage.signal);
    }
    expect(result.kind).toBe('finish');
    expect(emitted[0]).toMatchObject({
      cue: 'setup',
      fighters: [{ person: enemy }, { person: 3 }],
    });
    expect(emitted.filter(({ cue }) => cue === 'appear')).toHaveLength(2);
    expect(emitted.some(({ cue }) => cue === combatCue)).toBe(true);
    expect(emitted.some(({ cue }) => cue === 'open')).toBe(true);
    expect(emitted.some(({ cue }) => cue === 'closed')).toBe(true);
    expect(hasSpeech && heldToClose).toBe(true);
    expect(sounds.some((sound) => [7, 31, 36].includes(sound))).toBe(true);
    const resultCue = emitted.find(({ cue }) => cue === 'result');
    expect(painted?.fighters.map(({ data }) => data.grey)).toEqual(
      resultCue?.fighters.map(({ grey }) => grey) ?? [false, false],
    );
    expect(game.memory.r8(GS + 4)).toBe(7);
  },
);
