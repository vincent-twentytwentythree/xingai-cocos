import { expect, it, vi } from 'vitest';
import { ScriptedBattleCamera } from '../../../assets/scripts/presentation/xingai/battle/layout';

vi.mock('cc', () => ({
  Color: { WHITE: {} },
}));

it('settles the board camera on the item recipient before a skipped lift returns', async () => {
  // Vitest supplies the engine mock. The Node typecheck has no browser or Cocos types.
  const rendererModule =
    '../../../assets/scripts/presentation/xingai/battle/renderer';
  const { BattleRenderer } = await import(rendererModule);
  const cell = { x: 16, y: 24 };
  const slot = 27;
  const renderer = Object.assign(Object.create(BattleRenderer.prototype), {
    map: { width: 36, height: 32 },
    world: { setPosition: vi.fn() },
    camera: { x: 1088, y: 312 },
    scriptedCamera: new ScriptedBattleCamera(),
    life: new AbortController(),
    units: new Map([
      [slot, { unit: { resource: 'unit/mov/sprite.png' }, sprite: {} }],
    ]),
    animate: () => Promise.resolve(),
    loadFrames: () => Promise.resolve([]),
    optionalFrames: () => Promise.resolve([]),
    pose: vi.fn(),
  });

  await renderer.playItemLift(
    { kind: 'battle-item-lift', slot, facing: 0, cell, focus: cell, icon: 1 },
    new AbortController().signal,
    AbortSignal.abort(),
  );

  expect(renderer.cameraOrigin).toEqual({ x: 472, y: 936 });
  expect(renderer.dialogueOrigin).toEqual(renderer.cameraOrigin);
});
