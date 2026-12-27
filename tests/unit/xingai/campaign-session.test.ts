import { expect, it, vi } from 'vitest';
import { ContentError } from '../../../assets/scripts/application/xingai/content';
import { createCampaignSession } from '../../../assets/scripts/application/xingai/session/campaign';
import type { SessionUpdate } from '../../../assets/scripts/application/xingai/session/session';
import type { CommonEexProtocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout';

it('reports bad packaged scenario data and can start over after a package read fault', async () => {
  const updates: SessionUpdate<CommonEexProtocol>[] = [];
  let corrupt = true;
  const session = createCampaignSession(
    {
      async read(key) {
        if (key === 'data/exe_image.bin') return new Uint8Array(IMAGE_SIZE);
        if (key === 'data/gbk.bin') return new Uint8Array(GBK_TABLE_SIZE);
        if (key.startsWith('data/')) return Uint8Array.of(0x5b, 0x5d);
        if (corrupt) return Uint8Array.of(0xff);
        throw new ContentError('missing-key', key, 'test', 'key is absent');
      },
    },
    (update) => updates.push(update),
  );
  await session.newGame();
  const first = updates[updates.length - 1];
  expect(first.phase).toMatchObject({
    kind: 'fault',
    index: 0,
    message: expect.stringContaining('scripts/R_000.json'),
  });
  expect(first.phase).toMatchObject({
    message: expect.stringContaining('invalid UTF-8 JSON payload'),
  });
  session.returnToTitle();
  expect(updates[updates.length - 1].phase).toEqual({ kind: 'title' });
  corrupt = false;
  await session.newGame();
  const second = updates[updates.length - 1];
  expect(second.phase).toMatchObject({
    kind: 'fault',
    index: 0,
    message: 'scripts/R_000.json [test] key is absent',
  });
  expect(second.generation).toBeGreaterThan(first.generation);
});

it('groups linear actor moves and gates click sections through the active story generation', async () => {
  const end = { op: 0, name: 'end', args: [] };
  const appear = (person: number, x: number) => ({
    op: 0x30,
    name: 'actor_appear',
    args: [person, x, 50, 1, 0],
  });
  const move = (person: number, x: number, y: number, facing: number) => ({
    op: 0x32,
    name: 'actor_move',
    args: [0, person, 0, x, y, facing],
  });
  const script = {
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
            body_off: 34,
            body_end: 164,
            conditions: [{ op: 5, name: 'test_flags', args: [[], [99]] }, end],
            body: [
              appear(5, 50),
              appear(6, 65),
              move(5, 52, 51, 3),
              move(6, 65, 52, 2),
              { op: 0x0b, name: 'set_flag', args: [99, 1] },
              end,
            ],
          },
          {
            index: 1,
            offset: 164,
            title: null,
            body_off: 176,
            body_end: 192,
            conditions: [{ op: 0x2d, name: 'test_clicked', args: [5] }, end],
            body: [
              { op: 0x16, name: 'info', args: ['clicked'] },
              { op: 0x0d, name: 'next_scene', args: [] },
              end,
            ],
          },
        ],
      },
    ],
  };
  const encoder = new TextEncoder();
  const updates: SessionUpdate<CommonEexProtocol>[] = [];
  const session = createCampaignSession(
    {
      async read(key) {
        if (key === 'data/exe_image.bin') return new Uint8Array(IMAGE_SIZE);
        if (key === 'data/gbk.bin') return new Uint8Array(GBK_TABLE_SIZE);
        if (key === 'data/skills.json')
          return encoder.encode('{"bisha":{"skills":[]}}');
        if (key.startsWith('data/')) return encoder.encode('[]');
        if (key === 'gfx/backgrounds/index.json')
          return encoder.encode('{"images":[],"buha":{"masks":[]}}');
        if (key === 'scripts/R_000.json')
          return encoder.encode(JSON.stringify(script));
        throw new ContentError('missing-key', key, 'test', 'key is absent');
      },
    },
    (update) => updates.push(update),
  );
  const latest = () => updates[updates.length - 1];
  const phase = () => latest().phase;
  await session.newGame();
  const waiting = phase();
  expect(waiting).toMatchObject({
    kind: 'waiting',
    pending: {
      request: {
        kind: 'effect',
        payload: {
          kind: 'story-movement',
          durationMs: 165,
          walks: [
            {
              from: { person: 5, x: 50, y: 50 },
              to: { x: 52, y: 51, direction: 3 },
              durationMs: 165,
            },
            {
              from: { person: 6, x: 65, y: 50 },
              to: { x: 65, y: 52, direction: 2 },
              durationMs: 110,
            },
          ],
        },
      },
    },
  });
  if (waiting.kind !== 'waiting') throw new Error('Expected movement delay');
  const generation = latest().generation;
  expect(session.click(generation, 330, 250)).toBe(false);
  expect(latest().effects).toMatchObject([
    { kind: 'story-actor', actor: { x: 50, y: 50 } },
    { kind: 'story-actor', actor: { x: 65, y: 50 } },
  ]);
  expect(
    session.reply({
      ...waiting.pending.token,
      kind: 'effect',
      payload: { kind: 'done' },
    }),
  ).toBe(true);
  expect(latest().effects).toMatchObject([
    { kind: 'story-actor', actor: { x: 52, y: 51, direction: 3 } },
    { kind: 'story-actor', actor: { x: 65, y: 52, direction: 2 } },
  ]);
  await vi.waitFor(() => expect(phase().kind).toBe('idle'));
  expect(session.click(generation - 1, 330, 250)).toBe(false);
  expect(session.click(generation, 330, 39)).toBe(false);
  expect(session.click(generation, 430, 305)).toBe(true);
  expect(phase().kind).toBe('idle');
  expect(session.click(generation, 330, 250)).toBe(true);
  const dialogue = phase();
  expect(dialogue).toMatchObject({
    kind: 'waiting',
    location: { section: 1 },
    pending: {
      request: {
        kind: 'input',
        payload: { kind: 'dialogue', text: 'clicked' },
      },
    },
  });
  if (dialogue.kind !== 'waiting') throw new Error('Expected actor dialogue');
  expect(
    session.reply({
      ...dialogue.pending.token,
      kind: 'input',
      payload: { kind: 'ack' },
    }),
  ).toBe(true);
  await vi.waitFor(() =>
    expect(phase()).toMatchObject({
      kind: 'fault',
      index: 1,
      message: expect.stringContaining('scripts/S_000.json'),
    }),
  );
  expect(session.click(generation, 330, 250)).toBe(false);
});
