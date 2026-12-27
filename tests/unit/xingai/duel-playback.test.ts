import { expect, it } from 'vitest';
import type { ScriptedDuelEffect } from '../../../assets/scripts/core/xingai/duel/scripted';
import {
  DuelPlayback,
  holdDuelPage,
  duelSheet,
  type DuelFrame,
} from '../../../assets/scripts/presentation/xingai/battle/duel-playback';

const enemy = Object.freeze({
  person: 134,
  slot: 60,
  name: '左',
  face: 20,
  classId: 2,
  variant: 0,
  colour: 2,
  archer: false,
  stepSound: 24,
  x: 168,
  facing: 1 as const,
  shown: false,
  hidden: false,
  grey: false,
  bubble: Object.freeze([]),
});
const player = Object.freeze({
  ...enemy,
  person: 3,
  slot: 0,
  name: '右',
  face: 9,
  colour: 0,
  variant: 33,
  x: 360,
  facing: 3 as const,
  stepSound: 23,
});
const base = {
  kind: 'scripted-duel',
  phase: 'introduced',
  backdrop: 5,
  front: 1,
  fighters: [enemy, player],
} as const;
const setup = { ...base, cue: 'setup' } as const;
const fighter = (patch: Partial<ScriptedDuelEffect['fighters'][1]> = {}) =>
  Object.freeze({ ...player, shown: true, ...patch });

function fixture(
  stop?: (kind: 'wait' | 'skip', time: number, signal: AbortSignal) => void,
) {
  const frames: DuelFrame[] = [];
  const sound: number[] = [];
  const delays: number[] = [];
  const stage = new AbortController();
  const playback = new DuelPlayback({
    draw: (frame) => frames.push(structuredClone(frame)),
    sound: (id) => sound.push(id),
    async wait(time, signal) {
      if (signal.aborted) return;
      delays.push(time);
      stop?.('wait', time, signal);
    },
    async skippable(signal, run) {
      const skip = new AbortController();
      const abort = () => skip.abort();
      signal.addEventListener('abort', abort, {
        once: true,
        signal: skip.signal,
      });
      stop?.('skip', 0, skip.signal);
      try {
        await run(skip.signal);
      } finally {
        abort();
      }
    },
  });
  return {
    frames,
    sound,
    delays,
    stage,
    apply: (cue: ScriptedDuelEffect) => playback.apply(cue, stage.signal),
    latest: () => frames.at(-1)!,
  };
}

it('introduces both sides, selects packaged strips and animates immutable entry and action cues', async () => {
  const view = fixture();
  expect(duelSheet(enemy, 'spc')).toBe('gfx/units/spc/008.png');
  expect(duelSheet(player, 'atk')).toBe('gfx/units/atk/336.png');
  await view.apply(setup);
  expect(view.delays).toEqual([500, 1000, 1000, 2150]);
  expect(
    view.frames.map((frame) => [
      frame.fighters[0].portrait,
      frame.banner,
      frame.fighters[1].portrait,
      frame.fighting,
    ]),
  ).toEqual([
    [false, '', false, false],
    [true, '', false, false],
    [true, '单挑', false, false],
    [true, '单挑', true, false],
    [true, '', true, true],
  ]);
  await view.apply({
    ...base,
    cue: 'appear',
    side: 1,
    fighters: [enemy, fighter()],
  });
  expect(view.frames.at(-12)?.fighters[1].flash).toBe(1);
  expect(view.latest().fighters[1]).toMatchObject({
    hidden: false,
    flash: 0.1,
  });
  await view.apply({
    ...base,
    cue: 'action',
    side: 1,
    action: 2,
    fighters: [enemy, fighter({ x: 264 })],
  });
  expect(
    view.frames.slice(-5).map(({ fighters }) => fighters[1].pose.x),
  ).toEqual([336, 312, 288, 264, 264]);
  expect(view.sound).toEqual([23, 23, 23, 23]);
  expect(setup.fighters[1].x).toBe(360);
});

it('preserves speech pages through impact and result, then honors the three second hold', async () => {
  const view = fixture();
  await view.apply(setup);
  const bubble = Object.freeze(['第一', '第二']);
  const fighters = [
    Object.freeze({ ...enemy, shown: true }),
    fighter({ bubble }),
  ] as const;
  await view.apply({
    ...base,
    cue: 'speech',
    side: 1,
    page: 1,
    mode: 1,
    fighters,
  });
  expect(
    view.frames.slice(-5).map(({ fighters }) => fighters[1].bubble),
  ).toEqual([
    ['第', ''],
    ['第一', ''],
    ['第一', '第'],
    ['第一', '第二'],
    ['第一', '第二'],
  ]);
  await view.apply({
    ...base,
    phase: 'fighting',
    cue: 'exchange',
    side: 1,
    move: 0,
    argument: 0,
    fighters,
  });
  expect(view.sound).toEqual([32, 36, 36]);
  expect(
    view.frames.some(
      (frame) => frame.fighters[0].flash === 0.4 && frame.fighters[0].red,
    ),
  ).toBe(true);
  const after = [
    Object.freeze({ ...fighters[0], grey: true }),
    fighters[1],
  ] as const;
  await view.apply({
    ...base,
    phase: 'result',
    cue: 'result',
    winner: 1,
    fighters: after,
  });
  expect(view.latest().fighters.map(({ data }) => data.grey)).toEqual([
    true,
    false,
  ]);
  expect(view.latest().fighters[1]).toMatchObject({ bubble, page: 1 });
  await view.apply({
    ...base,
    phase: 'closing',
    cue: 'close',
    skippableMilliseconds: 3000,
    fighters: after,
  });
  expect(view.delays.at(-1)).toBe(3000);
  const count = view.frames.length;
  await view.apply({
    ...base,
    phase: 'closed',
    cue: 'closed',
    fighters: after,
  });
  expect(view.frames).toHaveLength(count);
});

it('ends close on skip and emits no more draw or sound work after a stage abort', async () => {
  let abortOnTick = false;
  const view = fixture((kind) => {
    if (kind === 'wait' && abortOnTick) view.stage.abort();
  });
  await view.apply(setup);
  abortOnTick = true;
  const count = view.frames.length;
  const fighters = [enemy, fighter({ x: 264 })] as const;
  await view.apply({ ...base, cue: 'action', side: 1, action: 2, fighters });
  expect(view.frames).toHaveLength(count + 1);
  expect(view.latest().fighters[1].pose.x).toBe(336);
  expect(view.sound).toEqual([23]);
  await view.apply({ ...base, cue: 'action', side: 1, action: 2, fighters });
  expect(view.frames).toHaveLength(count + 1);

  const skip = new AbortController();
  const waits: number[] = [];
  const playback = new DuelPlayback({
    draw: () => undefined,
    sound: () => undefined,
    wait: async (time, signal) => {
      if (!signal.aborted) waits.push(time);
    },
    skippable: async (_signal, run) => {
      skip.abort();
      await run(skip.signal);
    },
  });
  const signal = new AbortController().signal;
  await playback.apply(setup, signal);
  await playback.apply(
    { ...base, phase: 'closing', cue: 'close', skippableMilliseconds: 3000 },
    signal,
  );
  expect(waits).not.toContain(3000);
  expect(signal.aborted).toBe(false);
});

it.each([
  [0, 500],
  [1, 1200],
  [2, 2000],
  [3, 0],
])(
  'advances a duel page at speed %i without requiring a click',
  async (speed, delay) => {
    const stage = new AbortController();
    const waits: number[] = [];
    let advances = 0;
    await holdDuelPage(
      speed,
      stage.signal,
      async (ms) => {
        waits.push(ms);
      },
      () => true,
      () => advances++,
    );
    expect(waits).toEqual(delay ? [delay] : []);
    expect(advances).toBe(1);
  },
);

it('does not advance underneath a menu or repeat an already clicked duel page', async () => {
  const stage = new AbortController();
  let advances = 0;
  const waits: number[] = [];
  await holdDuelPage(
    1,
    stage.signal,
    async (ms) => {
      waits.push(ms);
      if (waits.length === 2) stage.abort();
    },
    () => false,
    () => advances++,
  );
  expect(waits).toEqual([1200, 50]);
  expect(advances).toBe(0);
});
