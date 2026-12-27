import { describe, expect, it, vi } from 'vitest';
import {
  advanceScriptedEffectCamera,
  advanceScriptedPoseCamera,
  battleCellOnScreen,
  battleMarkArtwork,
  battleTintAlpha,
  scriptedPoseFrame,
  scriptedPoseSteps,
} from '../../../assets/scripts/presentation/xingai/battle/effects';
import {
  battleAbilityMenuLayout,
  battleActionMenuPosition,
  battleCameraDuration,
  battleCameraNeedsFocus,
  ScriptedBattleCamera,
} from '../../../assets/scripts/presentation/xingai/battle/layout';
import { battleTalkBox } from '../../../assets/scripts/presentation/xingai/windows/layout';

vi.mock('cc', () => ({
  Color: { WHITE: {} },
  Graphics: class {},
  Node: class {
    isValid = true;
    setSiblingIndex = vi.fn();
    addComponent = vi.fn();
    destroy = vi.fn();
  },
}));

describe('battle ability menu', () => {
  it.each([
    [7, 134, 212, 168],
    [13, 62, 356, 96],
    [14, 50, 380, 84],
    [17, 14, 452, 48],
    [23, 14, 452, 48],
  ])(
    'centers a native-height menu with %i rows',
    (count, y, height, firstRow) => {
      const layout = battleAbilityMenuLayout(count, 130, 0);
      expect(layout).toEqual({
        width: 196,
        height,
        listHeight: Math.min(count, 17) * 24,
        rowTop: 34,
        scrollTop: 0,
      });
      expect((640 - layout.width) / 2).toBe(222);
      expect((480 - layout.height) / 2).toBe(y);
      expect(y + layout.rowTop).toBe(firstRow);
    },
  );

  it('scrolls to the first enabled row and expands the frame for long labels', () => {
    expect(battleAbilityMenuLayout(25, 220, 20)).toEqual({
      width: 256,
      height: 452,
      listHeight: 408,
      rowTop: 34,
      scrollTop: 96,
    });
    expect(battleAbilityMenuLayout(1, 700, 0).width).toBe(632);
  });
});

describe('battle action menu', () => {
  it('keeps Wait and Cancel visible for a bottom-row unit with eight commands', () => {
    const position = battleActionMenuPosition({ x: 96, y: 432 }, 76, 208);
    expect(position).toEqual({ x: 152, y: 236 });
  });

  it('fits the rendered menu after panning and preserves an unclipped anchor', () => {
    expect(battleActionMenuPosition({ x: 400, y: 200 }, 76, 208)).toEqual({
      x: 292,
      y: 140,
    });
    for (const x of [-32, 0, 319, 320, 630, 800]) {
      for (const y of [-20, 0, 240, 440, 540]) {
        for (const height of [58, 208, 232]) {
          const at = battleActionMenuPosition({ x, y }, 154, height);
          expect(at.x).toBeGreaterThanOrEqual(6);
          expect(at.x + 154).toBeLessThanOrEqual(634);
          expect(at.y).toBeGreaterThanOrEqual(30);
          expect(at.y + height).toBeLessThanOrEqual(444);
        }
      }
    }
  });
});

describe('battle camera', () => {
  it('keeps the whole cell inside a one-and-a-half-cell margin', () => {
    const cell = { x: 2, y: 2 };
    expect(battleCameraNeedsFocus({ x: 24, y: 24 }, cell)).toBe(false);
    expect(battleCameraNeedsFocus({ x: 24.01, y: 24 }, cell)).toBe(true);
    expect(battleCameraNeedsFocus({ x: 8, y: 0 }, { x: 11, y: 2 })).toBe(false);
    expect(battleCameraNeedsFocus({ x: 7.99, y: 0 }, { x: 11, y: 2 })).toBe(
      true,
    );
  });

  it('uses the linear scroll duration with the source bounds and snap threshold', () => {
    const start = { x: 0, y: 0 };
    expect(battleCameraDuration(start, { x: 0.5, y: 0.5 })).toBe(0);
    expect(battleCameraDuration(start, { x: 48, y: 0 })).toBe(120);
    expect(battleCameraDuration(start, { x: 162, y: 216 })).toBe(300);
    expect(battleCameraDuration(start, { x: 0, y: 480 })).toBe(450);
  });

  it('places dialogue after the authored camera steps of a two-cell scripted walk', () => {
    const camera = new ScriptedBattleCamera();
    for (const destination of [0, 40]) {
      camera.reset();
      camera.focus({ x: 232, y: 0 }, { x: destination, y: 0 });
      camera.walk(100, 2);
      expect(camera.position?.x).toBeCloseTo(52, 5);
      // Reading or loading frames does not advance the authored position.
      expect(camera.position?.x).toBeCloseTo(52, 5);
    }
  });

  it('opens S_073 dialogue after two walks at different speeds and a delay', () => {
    const camera = new ScriptedBattleCamera();
    const initial = { x: 512, y: 0 };
    const destination = { x: 0, y: 480 };
    camera.focus(initial, destination);
    camera.walk(100, 1);
    camera.focus(initial, destination);
    camera.walk(200, 1);
    camera.wait(100);

    expect(camera.position?.x).toBeCloseTo(103.2428, 3);
    expect(camera.position?.y).toBeCloseTo(383.2099, 3);
    const { mark, portrait, box } = battleTalkBox(
      true,
      destination,
      { x: 3, y: 17 },
      camera.position,
    );
    expect(mark?.x).toBeCloseTo(73.7572, 3);
    expect(portrait.y).toBeCloseTo(289.7901, 3);
    expect(box.y).toBeCloseTo(313.7901, 3);
  });

  it('opens S_117 dialogue after a turn started by the goal-area timer', async () => {
    const rendererModule =
      '../../../assets/scripts/presentation/xingai/battle/renderer';
    const { BattleRenderer } = await import(rendererModule);
    const renderer = Object.assign(Object.create(BattleRenderer.prototype), {
      camera: { x: 40, y: 0 },
      scriptedCamera: new ScriptedBattleCamera(),
      map: { width: 30, height: 22 },
      world: { addChild: vi.fn(), setPosition: vi.fn() },
      markLayer: { getSiblingIndex: () => 0 },
      life: new AbortController(),
      animate: () => Promise.resolve(),
    });
    const goal = { x: 25, y: 20 };
    await renderer.apply({
      kind: 'battle-goal-area',
      from: goal,
      to: { x: 26, y: 20 },
      focus: goal,
    });
    expect(renderer.dialogueOrigin).toEqual({ x: 800, y: 576 });

    const speaker = { x: 8, y: 2 };
    await renderer.playTurnWait(speaker, new AbortController().signal);
    expect(renderer.dialogueOrigin.x).toBeCloseTo(114.3704, 3);
    expect(renderer.dialogueOrigin.y).toBeCloseTo(21.3333, 3);
    const { mark, portrait, box } = battleTalkBox(
      true,
      renderer.cameraDestination,
      speaker,
      renderer.dialogueOrigin,
    );
    expect(mark?.x).toBeCloseTo(290.6296, 3);
    expect(portrait.y).toBeCloseTo(107.6667, 3);
    expect(box.y).toBeCloseTo(131.6667, 3);
  });

  it('resumes a scripted wait before the camera tween advances that step', () => {
    const camera = new ScriptedBattleCamera();
    camera.focus({ x: 0, y: 0 }, { x: 704, y: 0 });
    advanceScriptedPoseCamera(camera, 8, scriptedPoseSteps(4), 0);
    expect(camera.position?.x).toBeCloseTo(625.778, 3);
    const dialogue = battleTalkBox(
      true,
      { x: 704, y: 0 },
      { x: 21, y: 0 },
      camera.position,
    );
    expect(dialogue.portrait.x).toBeCloseTo(158.222, 3);
    expect(dialogue.box.x).toBeCloseTo(278.222, 3);
    expect(dialogue.mark?.y).toBe(0);

    camera.reset();
    camera.wait(50);
    camera.focus({ x: 184, y: 0 }, { x: 704, y: 0 });
    advanceScriptedPoseCamera(camera, 8, scriptedPoseSteps(1), 0);
    expect(camera.position?.x).toBeCloseTo(684.741, 3);
  });

  it('starts the next pose pan on the frame after a scripted walk finishes', () => {
    const camera = new ScriptedBattleCamera();
    camera.focus({ x: 520, y: 72 }, { x: 472, y: 72 });
    camera.walk(100, 4);
    const destination = { x: 88, y: 0 };
    camera.focus({ x: 472, y: 72 }, destination);
    advanceScriptedPoseCamera(camera, 8, scriptedPoseSteps(5), 0);

    expect(camera.position?.x).toBeCloseTo(118.166, 3);
    expect(camera.position?.y).toBeCloseTo(5.656, 3);
    const dialogue = battleTalkBox(
      false,
      destination,
      { x: 8, y: 0 },
      camera.position,
    );
    expect(dialogue.mark?.x).toBeCloseTo(286.834, 3);
    expect(dialogue.mark?.y).toBe(0);
    expect(dialogue.portrait.x).toBeCloseTo(433.834, 3);
    expect(dialogue.portrait.y).toBeCloseTo(27.344, 3);
  });

  it('opens S_060 dialogue after a pose started by the choice flash timer', async () => {
    const rendererModule =
      '../../../assets/scripts/presentation/xingai/battle/renderer';
    const { BattleRenderer } = await import(rendererModule);
    const cell = { x: 10, y: 19 };
    const renderer = Object.assign(Object.create(BattleRenderer.prototype), {
      camera: { x: 320, y: 72 },
      scriptedCamera: new ScriptedBattleCamera(),
      map: { width: 20, height: 20 },
      world: { setPosition: vi.fn() },
      life: new AbortController(),
      units: new Map([[0, { sprite: {}, unit: { resource: '/mov/0' } }]]),
      animate: () => Promise.resolve(),
      optionalFrames: () => Promise.resolve([]),
      pose: vi.fn(),
      sound: () => Promise.resolve(),
    });
    renderer.resumeAuthoredFromTimer();
    await renderer.playScriptedPose(
      {
        kind: 'battle-unit-pose',
        slot: 0,
        action: 5,
        facing: 0,
        preTicks: 8,
        postTicks: 0,
        focus: cell,
      },
      new AbortController().signal,
    );

    const { mark, portrait, box } = battleTalkBox(
      true,
      renderer.cameraDestination,
      cell,
      renderer.dialogueOrigin,
    );
    expect(mark).toEqual({
      x: expect.closeTo(311.963, 3),
      y: expect.closeTo(429.111, 3),
      width: 24,
      height: 24,
    });
    expect(portrait).toEqual({
      x: expect.closeTo(66.963, 3),
      y: expect.closeTo(304.111, 3),
      width: 120,
      height: 120,
    });
    expect(box).toEqual({
      x: expect.closeTo(186.963, 3),
      y: expect.closeTo(328.111, 3),
      width: 344,
      height: 84,
    });
  });

  it('starts the first turn pose after the phase banner tween', async () => {
    const rendererModule =
      '../../../assets/scripts/presentation/xingai/battle/renderer';
    const { BattleRenderer } = await import(rendererModule);
    const camera = new ScriptedBattleCamera();
    camera.wait(300);
    const renderer = Object.assign(Object.create(BattleRenderer.prototype), {
      camera: { x: 704, y: 24 },
      scriptedCamera: camera,
    });
    renderer.enterBattleTurns();
    const destination = { x: 184, y: 24 };
    camera.focus(renderer.dialogueOrigin, destination);
    advanceScriptedPoseCamera(camera, 8, scriptedPoseSteps(1), 0);

    expect(camera.position?.x).toBeCloseTo(241.778, 3);
    expect(camera.position?.y).toBe(24);
    const dialogue = battleTalkBox(
      false,
      destination,
      { x: 10, y: 5 },
      camera.position,
    );
    expect(dialogue.mark?.x).toBeCloseTo(259.222, 3);
    expect(dialogue.portrait.x).toBeCloseTo(406.222, 3);
  });

  it.each([false, true])(
    'starts the S_014 pose from the retreat timer with fast-forward %s',
    async (fastForward) => {
      const rendererModule =
        '../../../assets/scripts/presentation/xingai/battle/renderer';
      const { BattleRenderer } = await import(rendererModule);
      const camera = new ScriptedBattleCamera();
      const slot = 61;
      const renderer = Object.assign(Object.create(BattleRenderer.prototype), {
        camera: { x: 328, y: 740 },
        scriptedCamera: camera,
        map: { width: 30, height: 30 },
        world: { setPosition: vi.fn() },
        life: new AbortController(),
        units: new Map([[slot, { sprite: { node: { active: true } } }]]),
        animate: () => Promise.resolve(),
        sound: () => Promise.resolve(),
      });
      const show = () => Promise.resolve();
      await renderer.playMotions(
        {
          kind: 'battle-motion',
          authoredCamera: true,
          motions: [
            {
              kind: 'retreat',
              unit: { slot, cell: { x: 13, y: 21 }, facing: 2 },
              silent: false,
              focus: true,
            },
          ],
        },
        [],
        () => undefined,
        show,
        show,
        show,
        show,
        new AbortController().signal,
        () => fastForward,
      );

      expect(renderer.dialogueOrigin).toEqual({ x: 328, y: 792 });
      const destination = { x: 232, y: 0 };
      camera.focus(renderer.dialogueOrigin, destination);
      advanceScriptedPoseCamera(camera, 8, scriptedPoseSteps(2), 0);
      expect(camera.position?.x).toBeCloseTo(235.556, 3);
      expect(camera.position?.y).toBeCloseTo(29.333, 3);
      const dialogue = battleTalkBox(
        true,
        destination,
        { x: 11, y: 2 },
        camera.position,
      );
      expect(dialogue.mark?.y).toBeCloseTo(48.667, 3);
      expect(dialogue.portrait.x).toBeCloseTo(68.444, 3);
      expect(dialogue.portrait.y).toBeCloseTo(99.667, 3);
    },
  );

  it.each([false, true])(
    'opens S_046 dialogue after the ordinary retreat with fast-forward %s',
    async (fastForward) => {
      const rendererModule =
        '../../../assets/scripts/presentation/xingai/battle/renderer';
      const { BattleRenderer } = await import(rendererModule);
      const speaker = { x: 19, y: 21 };
      const enemy = { slot: 25, cell: { x: 13, y: 16 }, facing: 2 };
      const node = { active: true };
      const blinkFrames: boolean[] = [];
      const animate = vi.fn(
        (duration: number, draw: (elapsed: number) => void) => {
          if (duration === 600)
            for (const elapsed of [0, 150, 300, 450]) {
              draw(elapsed);
              blinkFrames.push(node.active);
            }
          return Promise.resolve();
        },
      );
      const renderer = Object.assign(Object.create(BattleRenderer.prototype), {
        camera: { x: 280, y: 552 },
        scriptedCamera: new ScriptedBattleCamera(),
        map: { width: 30, height: 38 },
        world: { setPosition: vi.fn() },
        life: new AbortController(),
        units: new Map([[enemy.slot, { sprite: { node } }]]),
        animate,
        sound: () => Promise.resolve(),
      });
      const show = () => Promise.resolve();
      const focus = { kind: 'battle-camera', cell: speaker };
      await renderer.apply(focus);
      expect(battleCellOnScreen(speaker, renderer.dialogueOrigin)).toBe(false);
      await renderer.playMotions(
        {
          kind: 'battle-motion',
          authoredCamera: true,
          motions: [{ kind: 'retreat', unit: enemy, silent: false }],
        },
        [],
        () => undefined,
        show,
        show,
        show,
        show,
        new AbortController().signal,
        () => fastForward,
      );
      await renderer.apply(focus);

      expect(blinkFrames).toEqual(
        fastForward ? [] : [false, true, false, true],
      );
      expect(renderer.dialogueOrigin).toEqual({ x: 616, y: 792 });
      expect(
        battleTalkBox(
          true,
          renderer.cameraDestination,
          speaker,
          renderer.dialogueOrigin,
        ),
      ).toMatchObject({
        mark: { x: 317, y: 198 },
        portrait: { x: 72, y: 73 },
        box: { x: 192, y: 97 },
      });
    },
  );

  it.each([false, true])(
    'keeps the S_095 dialogue artwork after a silent retreat with fast-forward %s',
    async (fastForward) => {
      const rendererModule =
        '../../../assets/scripts/presentation/xingai/battle/renderer';
      const { BattleRenderer } = await import(rendererModule);
      const cell = { x: 20, y: 0 };
      const animate = vi.fn<(duration: number) => Promise<void>>(() =>
        Promise.resolve(),
      );
      const renderer = Object.assign(Object.create(BattleRenderer.prototype), {
        camera: { x: 328, y: 864 },
        scriptedCamera: new ScriptedBattleCamera(),
        map: { width: 21, height: 28 },
        world: { setPosition: vi.fn() },
        life: new AbortController(),
        units: new Map([
          [25, { sprite: { node: { active: true } } }],
          [0, { sprite: {}, unit: { resource: '/mov/0' } }],
        ]),
        animate,
        optionalFrames: () => Promise.resolve([]),
        pose: vi.fn(),
        sound: () => Promise.resolve(),
      });
      const show = () => Promise.resolve();
      const { signal } = new AbortController();
      await renderer.playMotions(
        {
          kind: 'battle-motion',
          authoredCamera: true,
          motions: [
            {
              kind: 'retreat',
              unit: { slot: 25, cell: { x: 13, y: 23 }, facing: 2 },
              silent: true,
            },
          ],
        },
        [],
        () => undefined,
        show,
        show,
        show,
        show,
        signal,
        () => fastForward,
      );
      expect(animate.mock.calls.map(([duration]) => duration)).toEqual(
        fastForward ? [] : [200, 600],
      );
      await renderer.playScriptedPose(
        {
          kind: 'battle-unit-pose',
          slot: 0,
          facing: 0,
          action: 4,
          focus: cell,
          preTicks: 8,
          postTicks: 0,
        },
        signal,
      );
      expect(renderer.dialogueOrigin).toEqual({
        x: expect.closeTo(366.5185, 3),
        y: expect.closeTo(32, 3),
      });
      expect(
        battleTalkBox(true, { x: 368, y: 0 }, cell, renderer.dialogueOrigin),
      ).toMatchObject({
        mark: { x: expect.closeTo(614.4815, 3), y: 0 },
        portrait: { x: expect.closeTo(81.4815, 3), y: expect.closeTo(1, 3) },
        box: { x: expect.closeTo(201.4815, 3), y: expect.closeTo(25, 3) },
      });
    },
  );

  it('advances authored pose timing independently of visual playback', () => {
    const camera = new ScriptedBattleCamera();
    const initiallyVisible = { x: 704, y: 312 };
    const revived = { x: 0, y: 0 };

    camera.focus(initiallyVisible, revived);
    camera.focus(revived, revived);
    advanceScriptedPoseCamera(camera, 0, scriptedPoseSteps(1), 8);
    expect(camera.position?.x).toBeCloseTo(78.222, 3);
    expect(camera.position?.y).toBeCloseTo(34.667, 3);

    camera.reset();
    camera.wait(400);
    camera.focus({ x: 664, y: 168 }, { x: 0, y: 672 });
    advanceScriptedPoseCamera(camera, 8, scriptedPoseSteps(1), 0);
    expect(camera.position?.x).toBeCloseTo(24.593, 3);
    expect(camera.position?.y).toBeCloseTo(653.333, 3);

    camera.reset();
    camera.wait(100);
    camera.focus({ x: 704, y: 0 }, { x: 232, y: 0 });
    advanceScriptedPoseCamera(camera, 8, scriptedPoseSteps(5), 0);
    expect(camera.position?.x).toBeCloseTo(249.481, 3);

    camera.reset();
    camera.focus({ x: 100, y: 0 }, { x: 500, y: 0 });
    advanceScriptedPoseCamera(camera, 1, scriptedPoseSteps(6), 1);
    expect(camera.position?.x).toBeCloseTo(430, 5);
  });

  it('opens S_001 dialogue after seven camera steps from a dismissed grant', () => {
    const camera = new ScriptedBattleCamera();
    const destination = { x: 320, y: 72 };
    camera.focus({ x: 88, y: 264 }, destination);
    advanceScriptedPoseCamera(camera, 0, scriptedPoseSteps(6), 0);
    expect(camera.position?.x).toBeCloseTo(249.7828, 4);
    expect(camera.position?.y).toBeCloseTo(130.1108, 4);

    const dialogue = battleTalkBox(
      true,
      destination,
      { x: 19, y: 6 },
      camera.position,
    );
    expect(dialogue.mark?.x).toBe(616);
    expect(dialogue.mark?.y).toBeCloseTo(137.8892, 4);
    expect(dialogue.portrait.x).toBeCloseTo(150.2172, 4);
    expect(dialogue.portrait.y).toBeCloseTo(190.8892, 4);
  });

  it.each([
    [744, true, 1028.444, 393.556, 268.556],
    [648, false, 989.333, 432.667, 307.667],
  ])(
    'keeps S_081 dialogue placement after a group effect and attack pose from y=%i',
    (start, left, opening, markY, portraitY) => {
      const camera = new ScriptedBattleCamera();
      const destination = { x: 320, y: 1224 };
      const speaker = { x: 13, y: 30 };
      advanceScriptedEffectCamera(camera, 50, 20);
      camera.focus({ x: 320, y: start }, destination);
      advanceScriptedPoseCamera(camera, 0, scriptedPoseSteps(6), 0);
      expect(camera.position?.y).toBeCloseTo(opening, 3);

      const dialogue = battleTalkBox(
        left,
        destination,
        speaker,
        camera.position,
      );
      expect(dialogue.mark?.y).toBeCloseTo(markY, 3);
      expect(dialogue.portrait.y).toBeCloseTo(portraitY, 3);

      camera.reset();
      camera.focus({ x: 320, y: start }, destination);
      advanceScriptedPoseCamera(camera, 0, scriptedPoseSteps(6), 0);
      expect(camera.position?.y).toBeCloseTo(
        start + ((1224 - start) * 7) / 13.5,
        5,
      );
    },
  );

  it('retargets an authored pan from its logical position without consuming a scene step', () => {
    const camera = new ScriptedBattleCamera();
    camera.wait(50);
    camera.focus({ x: 704, y: 0 }, { x: 0, y: 0 });
    camera.focus({ x: 590, y: 0 }, { x: 0, y: 0 });
    expect(camera.position?.x).toBe(704);
    camera.wait(400);
    expect(camera.position?.x).toBeCloseTo(26.074, 3);
    camera.reset();
    expect(camera.position).toBeUndefined();
  });

  it('keeps the S_082 dialogue dock after a status effect and a short pan', () => {
    const camera = new ScriptedBattleCamera();
    const initial = { x: 760, y: 216 };
    camera.focus(initial, initial);
    advanceScriptedEffectCamera(camera, 50, 13);
    camera.focus(initial, { x: 568, y: 216 });
    camera.wait(100);
    expect(camera.position).toEqual({ x: 640, y: 216 });
    expect(
      battleTalkBox(
        true,
        { x: 1000, y: 168 },
        { x: 27, y: 8 },
        camera.position,
      ),
    ).toMatchObject({
      mark: { x: 616, y: 148, width: 24, height: 24 },
      portrait: { x: 144, y: 201, width: 120, height: 120 },
      box: { x: 264, y: 225, width: 344, height: 84 },
    });
  });

  it('opens revival dialogue after a pan from the completed AI walk', () => {
    const camera = new ScriptedBattleCamera();
    const preview = { x: 320, y: 456 };
    const arrived = { x: 320, y: 264 };
    const revive = { x: 320, y: 0 };
    expect(battleCameraNeedsFocus(preview, { x: 15, y: 10 })).toBe(true);
    camera.wait(500);
    camera.focus(arrived, revive);
    camera.wait(300);
    expect(camera.position).toEqual(revive);
  });
});

describe('battle visual effects', () => {
  it('plays the authored pose durations, cues, and held frames', () => {
    const summary = Array.from({ length: 13 }, (_, action) => {
      const steps = scriptedPoseSteps(action);
      return [
        steps.reduce((ticks, step) => ticks + (step.ticks ?? 0), 0),
        steps.flatMap(({ cue }) => (cue === undefined ? [] : [cue])),
        steps.at(-1)?.pose,
      ];
    });
    expect(summary).toEqual([
      [0, [], 'stand'],
      [0, [8], 'cheer'],
      [0, [8], 'defend'],
      [0, [8], 'hurt'],
      [0, [8], 'weak'],
      [0, [8], 'attack'],
      [4, [7], 'stand'],
      [16, [7, 7], 'stand'],
      [32, [6, 6], 'stand'],
      [48, [8], 'weak'],
      [5, [8], 'stand'],
      [18, [], 'cheer'],
      [27, [], 'stand'],
    ]);
    expect(scriptedPoseSteps(10).map(({ dim }) => dim)).toEqual([
      true,
      undefined,
      undefined,
    ]);
    expect(
      scriptedPoseSteps(11)
        .slice(0, 9)
        .map(({ facing }) => facing),
    ).toEqual([2, 3, 0, 1, 2, 3, 0, 1, 2]);
  });

  it('uses the directional rows of the shipped movement, attack, and special sheets', () => {
    expect(scriptedPoseFrame(scriptedPoseSteps(6)[3], 1, 0)).toEqual({
      sheet: 'atk',
      index: 11,
      mirror: true,
    });
    expect(scriptedPoseFrame(scriptedPoseSteps(8)[2], 1, 1)).toEqual({
      sheet: 'mov',
      index: 3,
      mirror: false,
    });
    expect(scriptedPoseFrame(scriptedPoseSteps(2)[0], 0, 0)).toEqual({
      sheet: 'spc',
      index: 1,
      mirror: false,
    });
    expect(scriptedPoseFrame(scriptedPoseSteps(1)[0], 1, 0)).toEqual({
      sheet: 'spc',
      index: 4,
      mirror: false,
    });
  });

  it('culls by the cell center with inclusive top and left edges', () => {
    const cell = { x: 2, y: 2 };
    expect(battleCellOnScreen(cell, { x: 120, y: 120 })).toBe(true);
    expect(battleCellOnScreen(cell, { x: 121, y: 120 })).toBe(false);
    expect(battleCellOnScreen({ x: 13, y: 10 }, { x: 8, y: 24 })).toBe(false);
    expect(battleCellOnScreen({ x: 13, y: 10 }, { x: 9, y: 25 })).toBe(true);
  });

  it('selects the shipped mark strips and honors the hidden white frame', () => {
    expect(battleMarkArtwork(0, 7, false)).toEqual({
      key: 'gfx/ui/u_select/19.png',
      frame: 3,
      alpha: 179,
    });
    expect(battleMarkArtwork(1, 0, false)?.frame).toBe(4);
    expect(battleMarkArtwork(2, 1, false)?.frame).toBe(7);
    expect(battleMarkArtwork(3, 0, false)?.frame).toBe(3);
    expect(battleMarkArtwork(3, 0, true)).toBeUndefined();
    expect(battleMarkArtwork(0xcb, 0, false)?.frame).toBe(1);
    expect(battleMarkArtwork(0xcd, 0, false)).toBeUndefined();
  });

  it('separates uniform tint from fog and uses the player visibility mask', () => {
    const tint = { color: 0, level: 80, mode: 20 };
    expect(battleTintAlpha({ ...tint, mode: 0 })).toBe(0);
    expect(battleTintAlpha({ ...tint, mode: 1 }, 1)).toBe(204);
    expect(battleTintAlpha(tint, 2)).toBe(204);
    expect(battleTintAlpha(tint, 8)).toBe(51);
    expect(battleTintAlpha(tint, 1)).toBe(51);
    expect(battleTintAlpha({ ...tint, level: 255 })).toBe(255);
  });
});
