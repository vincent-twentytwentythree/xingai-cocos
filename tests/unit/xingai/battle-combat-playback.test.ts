import { describe, expect, it, vi } from 'vitest';
import type { BattleMotion } from '../../../assets/scripts/core/xingai/battle/turns/motion';
import { ScriptedBattleCamera } from '../../../assets/scripts/presentation/xingai/battle/layout';

vi.mock('cc', () => ({
  Color: class Color {
    static WHITE = new Color();
  },
}));

const attacker = { slot: 0, cell: { x: 5, y: 4 }, facing: 1 };
const target = { slot: 60, cell: { x: 6, y: 4 }, facing: 3 };
const strike = {
  kind: 'strike',
  attacker,
  target,
  damage: 30,
  mpDamage: 0,
  primary: true,
  critical: false,
  defeated: false,
  bow: false,
  soundKind: 1,
} as const;
const spell = {
  kind: 'strategy',
  caster: attacker,
  cell: target.cell,
  meff: 7,
  mcall: 255,
  targets: [
    { ...target, code: 0x40, value: 15, mp: false },
    { slot: 61, cell: { x: 6, y: 5 }, code: 0x50, value: -5, mp: false },
    { slot: 62, cell: { x: 6, y: 6 }, code: 0, value: 0, mp: false },
  ],
} as const;

async function scene() {
  const rendererModule =
    '../../../assets/scripts/presentation/xingai/battle/renderer';
  const { BattleRenderer } = await import(rendererModule);
  const units = new Map(
    [attacker, ...spell.targets].map((unit) => [
      unit.slot,
      {
        unit: {
          ...unit,
          facing: 3,
          hp: 100,
          resource: 'gfx/units/mov/001.png',
        },
        sprite: { node: { setPosition: vi.fn() }, color: undefined },
        action: undefined as { frame: number; mirror: boolean } | undefined,
      },
    ]),
  );
  const frames: number[][] = [];
  const stage = new AbortController();
  const timeline = vi.fn(
    async (
      duration: number,
      draw: (elapsed: number) => void,
      signal?: AbortSignal,
    ) => {
      if (signal?.aborted) return;
      draw(duration / 4);
      frames.push([...units.values()].map((u) => u.action?.frame ?? -1));
      draw(duration);
    },
  );
  const renderer = Object.assign(Object.create(BattleRenderer.prototype), {
    units,
    map: { width: 22, height: 20 },
    camera: { x: 0, y: 0 },
    life: new AbortController(),
    scriptedCamera: new ScriptedBattleCamera(),
    look: vi.fn(),
    settleCamera: vi.fn(),
    pose: vi.fn(),
    animate: timeline,
    sound: vi.fn(async () => {}),
    optionalFrames: vi.fn(async () => Array.from({ length: 12 }, (_, i) => i)),
    targetMarker: () => ({ removeFromParent: vi.fn(), destroy: vi.fn() }),
    playCellAnimation: vi.fn(
      async (_type: string, _id: number, _cells: unknown, hit: () => void) => {
        hit();
        hit();
      },
    ),
    floatText: vi.fn(async () => {}),
  });
  const show = async () => {};
  const play = (motion: BattleMotion, fast = false) =>
    renderer.playMotions(
      { kind: 'battle-motion', motions: [motion] },
      [],
      vi.fn(),
      show,
      show,
      show,
      show,
      stage.signal,
      () => fast,
    );
  return { units, frames, stage, timeline, renderer, play };
}

describe('battle combat playback', () => {
  it.each([false, true])(
    'shows the swing, hit and recovery with fast-forward %s',
    async (fast) => {
      const { play, frames, units, timeline } = await scene();
      await play(strike, fast);
      expect(frames.slice(0, 4).map((row) => row[0])).toEqual([8, 9, 10, 11]);
      expect(frames[4][1]).toBe(3);
      expect(timeline.mock.calls.slice(0, 5).map(([ms]) => ms)).toEqual(
        fast ? [50, 50, 50, 50, 150] : [100, 300, 200, 50, 550],
      );
      const victim = units.get(60)!;
      expect(victim.sprite.node.setPosition).toHaveBeenCalledWith(317, -216);
      expect(victim.sprite.node.setPosition).toHaveBeenLastCalledWith(
        312,
        -216,
      );
      expect(victim.unit.cell).toEqual({ x: 6, y: 4 });
      expect([...units.values()].every((item) => !item.action)).toBe(true);
    },
  );
  it.each([false, true])(
    'releases the cast and reacts once across targets with fast-forward %s',
    async (fast) => {
      const { play, frames, units } = await scene();
      await play(spell, fast);
      expect(frames.slice(0, 4).map((row) => row[0])).toEqual([8, 9, 10, 11]);
      expect(frames.filter((row) => row[1] !== -1)).toEqual([[-1, 3, 4, 2]]);
      expect([...units.values()].every((item) => !item.action)).toBe(true);
    },
  );
  it('uses the directional guard on a miss and the longer bow timing', async () => {
    const { play, frames, timeline } = await scene();
    await play({ ...strike, bow: true, damage: 0 });
    expect(timeline.mock.calls[2][0]).toBe(600);
    expect(frames[4][1]).toBe(2);
  });
  it('cancels shortened playback on a stage change', async () => {
    const { play, stage, units, timeline } = await scene();
    timeline.mockImplementationOnce(async () => stage.abort());
    await play(strike, true);
    expect(timeline).toHaveBeenCalledTimes(1);
    expect(units.get(0)?.action).toBeUndefined();
  });
  it('animates scripted impacts even when HP is already capped', async () => {
    const { renderer, frames } = await scene();
    await renderer.apply({
      kind: 'battle-group-effect',
      id: 7,
      cells: [target.cell],
      impacts: [{ slot: 60, cell: target.cell, change: 0, recovery: true }],
    });
    expect(frames[0][1]).toBe(4);
  });
});
