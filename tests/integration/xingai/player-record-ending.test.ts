import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { WebPlayerRecord } from '../../../assets/scripts/adapters/xingai/storage/player-record';
import {
  XingaiSession,
  type SessionPhase,
} from '../../../assets/scripts/application/xingai/session/session';
import { createBattleHost } from '../../../assets/scripts/core/xingai/battle/host';
import {
  decodeEex,
  type EexDocument,
} from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { createCommonEexHost } from '../../../assets/scripts/core/xingai/eex/handlers/common';
import type { CommonEexProtocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import type {
  EexHost,
  EexReply,
} from '../../../assets/scripts/core/xingai/eex/machine/host';
import { EexMachine } from '../../../assets/scripts/core/xingai/eex/machine/machine';
import {
  CampaignState,
  type CampaignData,
} from '../../../assets/scripts/core/xingai/state/records/campaign';
import { GS } from '../../../assets/scripts/core/xingai/state/records/layout';
import { createStoryHost } from '../../../assets/scripts/core/xingai/story/host';
import { StoryStage } from '../../../assets/scripts/core/xingai/story/stage';

const source = process.env.XINGAI_GODOT_PROJECT;
type Phase = SessionPhase<CommonEexProtocol>;
function fixture() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const reopen = () => new WebPlayerRecord(() => storage);
  const { record } = reopen();
  const bytes = (file: string) => readFileSync(join(source!, 'assets', file));
  const json = <T>(file: string) =>
    JSON.parse(bytes(file).toString('utf8')) as T;
  const create = () =>
    new CampaignState({
      image: bytes('data/exe_image.bin'),
      gbk: bytes('data/gbk.bin'),
      people: json<CampaignData['people']>('data/persons.json'),
      shops: [],
      permanent: record,
    });
  const game = create();
  const common = createCommonEexHost({ items: [] });
  const story = createStoryHost(common, new StoryStage(), () => undefined);
  const battle = createBattleHost(common, undefined, {
    classes: new Map(),
    items: new Map(),
    families: new Map(),
  });
  const script = (id: string) =>
    decodeEex(id, json(`scripts/${id}.json`), game.codec);
  return { game, reopen, create, story, battle, script };
}

function endingScene(document: EexDocument): EexDocument {
  return {
    ...document,
    scenes: document.scenes.map((scene) =>
      scene.index === 2 ? scene : { ...scene, sections: [] },
    ),
  };
}

function singleOperation(document: EexDocument, opcode: number): EexDocument {
  const instructions = document.scenes.flatMap((scene) =>
    scene.sections.flatMap((section) => section.body),
  );
  const operation = instructions.find(({ op }) => op === opcode);
  const end = instructions.find(({ op }) => op === 0);
  if (!operation || !end)
    throw new Error(`Opcode ${opcode} missing from ${document.file}`);
  return {
    ...document,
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
            body: [operation, end],
          },
        ],
      },
    ],
  };
}

function run(
  document: EexDocument,
  host: EexHost<CampaignState, CommonEexProtocol>,
  game: CampaignState,
) {
  let phase: Phase = { kind: 'title' };
  const release = vi.fn();
  const session = new XingaiSession<CampaignState, CommonEexProtocol>({
    async newCampaign() {
      return { state: game, firstScenario: document.scenario_index };
    },
    async openScenario() {
      return {
        machine: new EexMachine(document, host),
        release,
        finishOnIdle: true,
      };
    },
    nextScenario() {
      throw new Error('Expected a terminal transition');
    },
    async yieldControl() {},
    publish(update) {
      phase = update.phase;
    },
  });
  const current = (): Phase => phase;
  return { session, current, release };
}

function acknowledge(
  phase: Extract<Phase, { kind: 'waiting' }>,
): EexReply<CommonEexProtocol> {
  const { token, request } = phase.pending;
  if (request.kind === 'effect')
    return { ...token, kind: 'effect', payload: { kind: 'done' } };
  return { ...token, kind: 'input', payload: { kind: 'ack' } };
}

it.skipIf(!source)(
  'runs the three real R_058 endings and saves each emblem only after the movie and credits',
  async () => {
    const { game, reopen, story, script } = fixture();
    const document = endingScene(script('R_058'));
    for (const [index, flag, loyalty, previous] of [
      [0, true, 90, 0],
      [1, true, 80, 1],
      [2, false, 90, 3],
    ] as const) {
      game.newGame();
      game.variables.setFlag(645, flag);
      game.loyalty = loyalty;
      const { session, current, release } = run(document, story, game);
      await session.newGame();
      const ending = [];
      for (let step = 0; step < 2000; step++) {
        const phase = current();
        if (phase.kind !== 'waiting') break;
        const request = phase.pending.request;
        if (request.kind === 'effect') {
          if (request.payload.kind === 'movie' && request.payload.id === 2) {
            ending.push('movie');
            expect(reopen().record.endings).toBe(previous);
          }
          if (request.payload.kind === 'ending-credits') {
            expect(request.payload.ending).toBe(index);
            ending.push('credits');
            expect(reopen().record.endings).toBe(previous);
          }
        }
        expect(session.reply(acknowledge(phase))).toBe(true);
        await Promise.resolve();
      }
      expect(current()).toMatchObject({
        kind: 'transition',
        transition: { kind: 'title', endingEmblem: index },
      });
      expect(ending).toEqual(['movie', 'credits']);
      expect(release).toHaveBeenCalledOnce();
      expect(reopen().record.endings).toBe(previous | (1 << index));
    }
  },
);

it.skipIf(!source).each(['movie', 'ending-credits'])(
  'rejects a stale %s acknowledgement after returning to title',
  async (cancelAt) => {
    const { game, reopen, story, script } = fixture();
    const { session, current, release } = run(
      singleOperation(script('R_058'), 0x0f),
      story,
      game,
    );
    await session.newGame();
    let phase = current();
    if (phase.kind !== 'waiting') throw new Error('Expected movie');
    if (cancelAt === 'ending-credits') {
      session.reply(acknowledge(phase));
      phase = current();
      if (phase.kind !== 'waiting') throw new Error('Expected credits');
    }
    expect(phase.pending.request.payload.kind).toBe(cancelAt);
    const reply = acknowledge(phase);
    session.returnToTitle();
    expect(session.reply(reply)).toBe(false);
    expect(current()).toEqual({ kind: 'title' });
    expect(release).toHaveBeenCalledOnce();
    expect(reopen().record.endings).toBe(0);
  },
);

it.skipIf(!source).each(['R_108', 'R_116', 'R_117'])(
  'runs the scripted exit in %s without a replay prompt or emblem',
  async (id) => {
    const { game, reopen, story, script } = fixture();
    const { session, current } = run(
      singleOperation(script(id), 0x6a),
      story,
      game,
    );
    await session.newGame();
    expect(current()).toMatchObject({
      kind: 'transition',
      transition: { kind: 'title' },
    });
    expect(reopen().record.endings).toBe(0);
  },
);

it.skipIf(!source).each([true, false])(
  'runs S_002 defeat and accepts the replay decision %s',
  async (yes) => {
    const { game, create, reopen, battle, script } = fixture();
    game.permanent.write(0, 1);
    game.gold = 1024;
    game.memory.w8(GS + 5, 72);
    const { session, current, release } = run(
      singleOperation(script('S_002'), 0x0e),
      battle,
      game,
    );
    await session.newGame();
    const phase = current();
    if (phase.kind !== 'waiting') throw new Error('Expected replay prompt');
    expect(game.memory.r8(GS + 5)).toBe(0);
    expect(phase.pending.request).toMatchObject({
      kind: 'input',
      payload: { kind: 'yes-no' },
    });
    session.reply({
      ...phase.pending.token,
      kind: 'input',
      payload: { kind: 'yes-no', yes },
    });
    expect(current()).toMatchObject({
      kind: 'transition',
      transition: { kind: yes ? 'title' : 'exit' },
    });
    expect(release).toHaveBeenCalledOnce();
    expect(reopen().record.endings).toBe(1);
    expect(create().gold).toBe(0);
  },
);
