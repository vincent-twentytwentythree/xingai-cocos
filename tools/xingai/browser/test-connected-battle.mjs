import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { dragBattleBoard, panBattleBoard, readBattleTarget } from './board.mjs';
import {
  battleEntry,
  checkBattleVisits,
  defeatTerminal,
  firstDifference,
  firstPlayerSnapshot,
  installPictureClock,
  observeSetupWaits,
  partialStop,
  pictureBatch,
  prepareAbilityInputs,
  prepareBoardInputs,
  prepareCommands,
  visibleAttackOptions,
  visibleSelectable,
} from './connected-battle.mjs';
import {
  battleTestStrides,
  measureAbilityMenu,
  observeAbilityPickers,
  replaysExtraMove,
  sampleIdleInspection,
  sampledPanHold,
  singleGlyphDialogue,
  walkBeforePrompt,
  walkToRemoval,
} from './main-battle.mjs';

test('an exposed strip of a top-row cell is clickable but a covered cell is not', async () => {
  const tile = {
    dataset: { battleCell: '1,0' },
    getBoundingClientRect: () => ({ x: 48, y: 0, width: 48, height: 48 }),
    contains: () => false,
  };
  const find = (overlayHeight) =>
    readBattleTarget(
      (code) =>
        runInNewContext(code, {
          innerWidth: 640,
          innerHeight: 480,
          document: {
            querySelectorAll: () => [tile],
            elementFromPoint: (_, y) =>
              y < overlayHeight ? { id: 'cancel' } : { id: 'GameCanvas' },
          },
        }),
      '[data-battle-cell]',
    );
  const hit = await find(38);
  assert.equal(hit.cell, '1,0');
  assert(hit.y > 38 && hit.y < 48);
  assert.equal(await find(48), undefined);
});

test('sampled battles inspect the first and subsequent idle prompts at their stride', () => {
  const sightings = [0, 0, 2, 2, 7, 12, 12, 15];
  const expected = {
    full: [0, 2, 7, 12, 15],
    half: [0, 7, 15],
    quarter: [0, 15],
    eighth: [0],
  };
  for (const [mode, stride] of Object.entries(battleTestStrides)) {
    const sampling = { eligible: 0, sampled: 0, eligibleEvents: [] };
    const selected = sightings.filter((event) =>
      sampleIdleInspection(sampling, event, stride),
    );
    assert.deepEqual(sampling.eligibleEvents, [0, 2, 7, 12, 15]);
    assert.equal(sampling.eligible, 5);
    assert.deepEqual(selected, expected[mode]);
  }
});

test('waits for a one-glyph dialogue only at its own script site', () => {
  const site = { file: 'S_076.eex', scene: 0, section: 0, pc: 169 };
  const payload = { kind: 'dialogue', text: '？' };
  const wait = {
    location: { ...site, instruction: 169 },
    request: { payload },
  };
  assert.equal(singleGlyphDialogue(wait, site), true);
  assert.equal(singleGlyphDialogue(wait, { ...site, pc: 168 }), false);
  payload.text = '什麼？';
  assert.equal(singleGlyphDialogue(wait, site), false);
});

test('a prompt can hide the HUD only after the selected unit finishes its walk', () => {
  const data = { round: 23, slot: 21 };
  const move = { kind: 'player-movement', data };
  const walk = {
    kind: 'walk',
    data: {
      ...data,
      path: [
        [22, 7],
        [23, 7],
      ],
    },
  };
  const events = [move, walk];
  assert.equal(walkBeforePrompt(events, 23, 21, '23,7'), true);
  assert.equal(walkBeforePrompt(events, 23, 21, '22,7'), false);
  assert.equal(walkBeforePrompt(events, 23, 20, '23,7'), false);
  assert.equal(walkBeforePrompt(events, 22, 21, '23,7'), false);
  assert.equal(walkBeforePrompt([walk, move], 23, 21, '23,7'), false);
  assert.equal(
    walkBeforePrompt([...events, { kind: 'effect', data }], 23, 21, '23,7'),
    true,
  );
});

test('a movement can complete when the mover is removed on its destination', () => {
  const events = [
    { kind: 'walk', data: { round: 1, slot: 1, path: [[15, 10]] } },
    { kind: 'effect', data: { round: 1, slot: 1, hpLoss: 10 } },
    {
      kind: 'remove-unit',
      data: { round: 1, slot: 1, units: [[1, 46, 0, 7, 2, 15, 10, 0]] },
    },
  ];
  assert.equal(walkToRemoval(events, 1, 1, '15,10'), true);
  assert.equal(walkToRemoval(events, 1, 1, '14,10'), false);
  assert.equal(walkToRemoval(events, 1, 2, '15,10'), false);
  assert.equal(walkToRemoval(events.slice(0, 2), 1, 1, '15,10'), false);
});

test('pairs the first story entry even when it redirects before the screenshot', () => {
  const visits = [
    { id: 'S_003', index: 7, destination: 'R_004' },
    { id: 'R_004', index: 8, destination: 'R_062' },
    { id: 'R_062', index: 124 },
  ];
  const check = (rows, file = 'R_062.eex') =>
    checkBattleVisits(rows, 'S_003', { file: 'R_004', index: 8 }, file);
  check(visits);
  check(visits.slice(0, 2), 'R_004.eex');
  assert.throws(() => check([visits[0], visits[2]]));
  assert.throws(() => check(visits, 'R_005.eex'));
  assert.throws(() =>
    check([visits[0], { ...visits[1], destination: 'R_007' }, visits[2]]),
  );
});

test('accepts a direct successor battle solely at its entry', () => {
  const battle = { id: 'S_069', index: 139, destination: 'S_065' };
  const next = { id: 'S_065', index: 131 };
  const successor = { file: next.id, index: next.index };
  const check = (rows, file = 'S_065.eex') =>
    checkBattleVisits(rows, battle.id, successor, file);
  assert.deepEqual(check([battle, next]), successor);
  assert.throws(() => check([battle, { ...next, destination: 'R_066' }]));
  assert.throws(() => check([battle, next, { id: 'R_066', index: 132 }]));
  assert.throws(() => check([battle, next], 'R_066.eex'));
});

test('only an unfinished player turn can stop a diagnostic tape early', () => {
  const stop = { reason: 'player-idle', phase: 0, round: 3, result: 0 };
  assert.deepEqual(partialStop({ result: null, stop }), {
    reason: 'player-idle',
    round: 3,
  });
  assert.equal(partialStop({ result: { result: 2 }, stop }), undefined);
  for (const invalid of [
    { phase: 1 },
    { round: 0 },
    { result: 3 },
    { file: 'R_094' },
  ]) {
    assert.throws(
      () => partialStop({ result: null, stop: { ...stop, ...invalid } }),
      /native player turn/,
    );
  }
});

test('pairs native drags with board clicks without adding commands', () => {
  const commands = [
    { kind: 'select', slot: 4 },
    { kind: 'move', cell: [2, 6] },
    { kind: 'attack' },
    { kind: 'target', slot: 17 },
  ].map((command) => ({ command, round: 3 }));
  const inputs = [
    {
      action: 'pan-board',
      details: { event: 'middle_drag', logical: [320, 220], delta: [0, 48] },
    },
    {
      action: 'select-unit',
      details: { slot: 4, cell: [1, 5], logical: [72, 216] },
    },
    { action: 'move-unit', details: { cell: [2, 6], logical: [120, 264] } },
    { action: 'battle-command', details: { label: '攻击' } },
    {
      action: 'pan-board',
      details: { event: 'middle_drag', logical: [320, 220], delta: [0, 0] },
    },
    {
      action: 'attack-target',
      details: { target: 17, cell: [3, 5], logical: [168, 216] },
    },
  ].map(({ action, details }, ordinal) => ({
    data: { action, details: { ...details, round: 3, ordinal } },
  }));
  const planned = prepareBoardInputs({ inputs, commands });
  assert.deepEqual([...planned.keys()], [0, 1, 3]);
  assert.deepEqual(planned.get(0), {
    action: 'select-unit',
    nativeInput: 1,
    camera: [0, 48],
    drag: inputs[0].data.details,
  });
  assert.equal(planned.get(1).drag, undefined);
  assert.deepEqual(planned.get(3).drag.delta, [0, 0]);
  assert.deepEqual(prepareCommands({ inputs, commands })[1], commands[1]);
  assert.throws(
    () =>
      prepareBoardInputs({
        inputs: inputs.toSpliced(5, 0, inputs[3]),
        commands,
      }),
    /Unpaired native board drag/,
  );
});

test('pairs the physical overview close before a board click or drag', () => {
  const commands = [{ command: { kind: 'select', slot: 0 }, round: 1 }];
  const close = {
    action: 'close-overview',
    details: { event: 'left_click', logical: [625, 13], round: 1, ordinal: 0 },
  };
  const pan = {
    action: 'pan-board',
    details: {
      event: 'middle_drag',
      logical: [320, 220],
      delta: [24, 0],
      round: 1,
      ordinal: 1,
    },
  };
  const click = {
    action: 'select-unit',
    details: {
      slot: 0,
      cell: [23, 2],
      logical: [616, 120],
      round: 1,
      ordinal: 2,
    },
  };
  const withDrag = prepareBoardInputs({
    commands,
    inputs: [close, pan, click].map((data) => ({ data })),
  }).get(0);
  assert.deepEqual(withDrag.closeOverview, close.details);
  assert.deepEqual(withDrag.drag, pan.details);
  const direct = { ...click, details: { ...click.details, ordinal: 1 } };
  const withoutDrag = prepareBoardInputs({
    commands,
    inputs: [close, direct].map((data) => ({ data })),
  }).get(0);
  assert.deepEqual(withoutDrag.closeOverview, close.details);
  assert.equal(withoutDrag.drag, undefined);
  assert.throws(
    () =>
      prepareBoardInputs({
        commands,
        inputs: [close, { action: 'battle-command', details: {} }, click].map(
          (data) => ({ data }),
        ),
      }),
    /Unpaired native overview close/,
  );
});

test('pairs a single targeted ability with its menu, row, target and drag', () => {
  const kind = 'item';
  const round = 4;
  const id = 206;
  const cell = [6, 7];
  const slot = 21;
  const target = 254;
  const command = { kind, id, cell };
  const controls = [{ id, row: 0, label: '陷阱', enabled: true }];
  const menu = { slot, title: '道具', controls };
  const picker = {
    slot,
    id,
    mode: 4,
    itemMode: 2,
    legalCells: [cell],
    targets: [],
  };
  const commands = [{ round, command }];
  const waits = [
    { kind: 'item-select', payload: menu },
    { kind: 'item-target', payload: picker },
  ].map((data) => ({ data }));
  const inputs = [
    { action: 'battle-command', details: { label: '道具' } },
    { action: 'item-select', details: { id, slot, row: 0, label: '陷阱' } },
    {
      action: 'pan-board',
      details: { logical: [320, 220], delta: [0, 48], event: 'middle_drag' },
    },
    {
      action: 'item-target',
      details: { id, slot, cell, target, logical: [120, 72] },
    },
  ].map(({ action, details }, ordinal) => ({
    data: { action, details: { ...details, ordinal, round } },
  }));
  const reference = { commands, waits, inputs };
  assert.deepEqual(prepareCommands(reference), commands);
  assert.deepEqual(prepareAbilityInputs(reference).get(0), {
    menu,
    picker,
    select: inputs[1].data.details,
    target: inputs[3].data.details,
  });
  assert.deepEqual(prepareBoardInputs(reference).get(0), {
    action: 'item-target',
    nativeInput: 3,
    camera: [192, 288],
    drag: inputs[2].data.details,
  });
  const altered = globalThis.structuredClone(reference);
  altered.inputs[3].data.details.target = 71;
  assert.throws(() => prepareAbilityInputs(altered));

  const scrolled = globalThis.structuredClone(reference);
  const scroll = {
    action: 'scroll-ability-menu',
    details: {
      kind,
      id,
      round,
      slot,
      row: 0,
      event: 'key_press',
      key: 'ArrowUp',
    },
  };
  scrolled.inputs.splice(1, 0, { data: scroll });
  scrolled.inputs.forEach(({ data }, ordinal) => {
    data.details.ordinal = ordinal;
  });
  assert.deepEqual(prepareAbilityInputs(scrolled).get(0), {
    menu,
    picker,
    select: scrolled.inputs[2].data.details,
    target: scrolled.inputs[4].data.details,
  });
  assert.deepEqual(prepareBoardInputs(scrolled).get(0), {
    ...prepareBoardInputs(reference).get(0),
    nativeInput: 4,
    drag: scrolled.inputs[3].data.details,
  });
  scroll.details.id++;
  assert.throws(() => prepareAbilityInputs(scrolled));
});

test('ability picker observes actual legal cells and grid occupants', async () => {
  const cell = { x: 6, y: 7 };
  class BattleTurnPhases {
    rules = { items: new Map([[206, { type: 0x41 }]]) };
    movement = { map: { slotAt: ({ x }) => (x === 6 ? 71 : 255) } };
    game = { unit: (slot) => ({ hp: slot + 70 }) };

    options() {
      return {
        selection: {
          slot: 21,
          mode: 'action',
          items: [{ id: 206, cells: [cell, { x: 7, y: 7 }] }],
          strategies: [{ strategy: { id: 53 }, pick: 'enemy', cells: [cell] }],
          skills: { choices: [{ id: 0, cells: [cell, { x: 7, y: 7 }] }] },
        },
      };
    }
  }
  const context = { System: { import: async () => ({ BattleTurnPhases }) } };
  await runInNewContext(`(${observeAbilityPickers.toString()})()`, context);
  const phases = new BattleTurnPhases();
  phases.options();
  const observe = (...args) =>
    JSON.parse(JSON.stringify(context.xingaiAbilityPicker(...args)));
  assert.deepEqual(observe('item', 206, [7, 7]), {
    slot: 21,
    mode: 2,
    itemMode: 1,
    cells: [
      [6, 7],
      [7, 7],
    ],
    occupants: [{ slot: 71, cell: [6, 7], hp: 141 }],
    chosen: { cell: [7, 7], target: 254 },
  });
  assert.deepEqual(observe('strategy', 53, [6, 7]).chosen, {
    cell: [6, 7],
    target: 71,
  });
  assert.deepEqual(observe('skill', 0, [6, 7]), {
    slot: 21,
    mode: 1,
    itemMode: 0,
    cells: [[6, 7]],
    occupants: [{ slot: 71, cell: [6, 7], hp: 141 }],
    chosen: { cell: [6, 7], target: 71 },
  });
});

test('pairs a targeted skill with the native command, row, and occupied cell', () => {
  const round = 14;
  const id = 0;
  const cell = [10, 5];
  const slot = 21;
  const label = '重击　20';
  const menu = {
    slot,
    title: '必杀　（气 40）',
    controls: [{ id, row: 0, label, enabled: true }],
  };
  const picker = {
    slot,
    id,
    mode: 1,
    itemMode: 0,
    legalCells: [cell],
    targets: [{ slot: 71, cell }],
  };
  const commands = [{ round, command: { kind: 'skill', id, cell } }];
  const waits = [
    { data: { kind: 'skill-select', payload: menu } },
    { data: { kind: 'skill-target', payload: picker } },
  ];
  const inputs = [
    { action: 'battle-command', details: { label: '必杀' } },
    { action: 'skill-select', details: { id, slot, row: 0, label } },
    {
      action: 'skill-target',
      details: { id, slot, cell, target: 71, logical: [120, 72] },
    },
  ].map(({ action, details }, ordinal) => ({
    data: { action, details: { ...details, ordinal, round } },
  }));
  const reference = { commands, waits, inputs };
  assert.deepEqual(prepareAbilityInputs(reference).get(0), {
    menu,
    picker,
    select: inputs[1].data.details,
    target: inputs[2].data.details,
  });
  assert.deepEqual(prepareBoardInputs(reference).get(0), {
    action: 'skill-target',
    nativeInput: 2,
    camera: [384, 192],
    drag: undefined,
  });
  const altered = globalThis.structuredClone(reference);
  altered.waits[1].data.payload.targets = [];
  altered.inputs[2].data.details.target = 254;
  assert.throws(
    () => prepareAbilityInputs(altered),
    /Targeted native skill requires an occupied cell/,
  );
});

test('ability menu reports clipped rows and their scroll distance', () => {
  let shown = false;
  const bounds = (x, y, width, height) => ({
    x,
    y,
    width,
    height,
    top: y,
    bottom: y + height,
  });
  const button = {
    textContent: '反間計 4',
    getAttribute: () => '53',
    getBoundingClientRect: () => bounds(25, shown ? 60 : 120, 200, 16),
    contains: (element) => element === button,
  };
  const list = {
    querySelectorAll: () => [button],
    get scrollTop() {
      return shown ? 60 : 0;
    },
    getBoundingClientRect: () => bounds(20, 40, 220, 60),
  };
  const panel = {
    querySelector: (selector) =>
      selector === 'p' ? { textContent: '策略' } : list,
    getBoundingClientRect: () => bounds(15, 20, 230, 92),
  };
  const document = {
    querySelector: () => ({
      querySelector: () => panel,
      dataset: { battleSelected: '21' },
    }),
    getElementById: () => ({
      getBoundingClientRect: () => bounds(0, 0, 640, 480),
    }),
    elementFromPoint: () => (shown ? button : list),
  };
  const measure = () =>
    runInNewContext(`(${measureAbilityMenu.toString()})('strategy', 53)`, {
      document,
    });
  const opening = measure();
  assert.equal(opening.chosen.hit, null);
  assert.equal(opening.controls.length, 0);
  assert.equal(opening.scroll.deltaY, 36);
  shown = true;
  const after = measure();
  assert.equal(after.controls.length, 1);
  assert.deepEqual(Array.from(after.chosen.hit), [125, 68]);
  assert.equal(after.scrollTop, 60);
});

test('only an explicit same-round connected move overrides finishing extra movement', () => {
  const move = { round: 4, command: { kind: 'move', cell: [4, 17] } };
  assert.equal(replaysExtraMove({}, move, 4), true);
  assert.equal(replaysExtraMove({}, move, 5), false);
  assert.equal(replaysExtraMove(undefined, move, 4), false);
  assert.equal(
    replaysExtraMove({}, { round: 4, command: { kind: 'select' } }, 4),
    false,
  );
  assert.equal(replaysExtraMove({}, undefined, 4), false);
});

test('adjusts the physical middle-drag origin without changing its delta', async () => {
  const canvas = {
    getBoundingClientRect: () => ({ x: 24, y: 30, width: 960, height: 720 }),
  };
  const document = {
    getElementById: () => canvas,
    elementFromPoint: () => canvas,
  };
  const sent = [];
  const result = await dragBattleBoard(
    {
      evaluate: (source) => runInNewContext(source, { document }),
      send: async (method, event) => sent.push({ method, ...event }),
    },
    { logical: [320, 220], delta: [0, -288] },
  );
  assert.deepEqual(Array.from(result.logicalStart), [320, 191]);
  assert.deepEqual(
    sent.map(({ type }) => type),
    ['mouseMoved', 'mousePressed', 'mouseMoved', 'mouseReleased'],
  );
  assert.equal(sent[1].button, 'middle');
  assert.equal(sent[1].buttons, 4);
  assert.equal(sent[2].buttons, 4);
  assert.equal(sent[2].y - sent[1].y, 288 * 1.5);
  assert.equal(sent[3].button, 'middle');
  assert.equal(sent[3].buttons, 0);
});

function cameraInput(before, appliesDrag = true, hitsCanvas = () => true) {
  const canvas = {
    getBoundingClientRect: () => ({ x: 24, y: 30, width: 960, height: 720 }),
  };
  const document = {
    getElementById: () => canvas,
    elementFromPoint: (x, y) =>
      hitsCanvas((x - 24) / 1.5, (y - 30) / 1.5) ? canvas : null,
  };
  let camera = before;
  let start;
  const events = [];
  return {
    events,
    evaluate(source) {
      if (source.startsWith('(async')) return { camera };
      if (source.startsWith('new Promise')) return true;
      return runInNewContext(source, { document });
    },
    async send(method, event) {
      assert.equal(method, 'Input.dispatchMouseEvent');
      events.push(event);
      if (event.type === 'mousePressed') start = event;
      const dragNumber = events.filter(
        ({ type }) => type === 'mousePressed',
      ).length;
      if (
        event.type === 'mouseMoved' &&
        event.buttons === 4 &&
        (typeof appliesDrag === 'function'
          ? appliesDrag(dragNumber)
          : appliesDrag)
      ) {
        camera = [
          camera[0] + (start.x - event.x) / 1.5,
          camera[1] + (start.y - event.y) / 1.5,
        ];
      }
    },
  };
}

test('reaches the S_004 camera with two in-bounds physical middle drags', async () => {
  const before = [0, 480];
  const io = cameraInput(before);
  const result = await panBattleBoard(io, {
    logical: [320, 220],
    target: [320, 0],
    before,
  });
  assert.equal(result.gap, undefined);
  assert.deepEqual(result.after, [320, 0]);
  assert.deepEqual(
    result.gestures.map(({ delta, after }) => [delta, after]),
    [
      [
        [160, -240],
        [160, 240],
      ],
      [
        [160, -240],
        [320, 0],
      ],
    ],
  );
  assert.deepEqual(
    io.events
      .filter(({ button }) => button)
      .map(({ type, button, buttons }) => [type, button, buttons]),
    [
      ['mousePressed', 'middle', 4],
      ['mouseReleased', 'middle', 0],
      ['mousePressed', 'middle', 4],
      ['mouseReleased', 'middle', 0],
    ],
  );
  assert(io.events.every(({ x, y }) => x > 24 && x < 984 && y > 30 && y < 750));
});

test('avoids the overview at the drag endpoint and splits when no full drag fits', async () => {
  const before = [320, 24];
  const target = [88, 216];
  const logical = [320, 220];
  const outsideOverview = (x, y) => x < 500 || y >= 160;
  assert(outsideOverview(...logical));
  assert(!outsideOverview(552, 28));
  const clearEndpoints = (gestures, hitsCanvas) =>
    gestures.every(({ from, to }) =>
      [from, to].every(([x, y]) => hitsCanvas((x - 24) / 1.5, (y - 30) / 1.5)),
    );

  const shifted = await panBattleBoard(
    cameraInput(before, true, outsideOverview),
    {
      logical,
      target,
      before,
    },
  );
  assert.equal(shifted.gap, undefined);
  assert.deepEqual(shifted.after, target);
  assert.equal(shifted.gestures.length, 1);
  assert(clearEndpoints(shifted.gestures, outsideOverview));

  const narrowCanvas = (x) => x >= 240 && x <= 390;
  const split = await panBattleBoard(cameraInput(before, true, narrowCanvas), {
    logical,
    target,
    before,
  });
  assert.equal(split.gap, undefined);
  assert.deepEqual(split.after, target);
  assert.deepEqual(
    split.gestures.map(({ delta }) => delta),
    [
      [-116, 96],
      [-116, 96],
    ],
  );
  assert(clearEndpoints(split.gestures, narrowCanvas));
});

test('pans from the observed camera and retries a zero-motion drag once', async () => {
  const before = [144, 192];
  const replay = { logical: [320, 220], target: [320, 216], before };
  const matched = await panBattleBoard(cameraInput(before), replay);
  assert.deepEqual(
    matched.gestures.map(({ delta }) => delta),
    [[176, 24]],
  );
  assert.deepEqual(matched.after, replay.target);
  assert.equal(matched.gap, undefined);

  const retried = await panBattleBoard(
    cameraInput(before, (drag) => drag === 2),
    replay,
  );
  assert.equal(retried.gap, undefined);
  assert.deepEqual(retried.after, replay.target);
  assert.deepEqual(
    retried.gestures.map(({ after }) => after),
    [before, replay.target],
  );
  assert.notDeepEqual(
    retried.gestures[0].logicalStart,
    retried.gestures[1].logicalStart,
  );

  const missed = await panBattleBoard(cameraInput(before, false), replay);
  assert.equal(missed.gap, 'observed_pan_delta_differs');
  assert.equal(missed.gestures.length, 2);
  assert.deepEqual(missed.after, before);
});

test('uses the last EEX instruction when a timeout shows an engine-generated prompt', () => {
  const lastSite = { activeScene: 1, section: 0, pc: 2187 };
  const battle = { result: 3, round: 21 };
  assert.deepEqual(
    defeatTerminal({ prompt: { battle, location: { scene: 1 } }, lastSite }),
    {
      ...battle,
      vmScene: 1,
      site: { scene: 1, section: 0, instruction: 2187 },
    },
  );
  assert.deepEqual(
    defeatTerminal({
      prompt: { battle, location: { scene: 1, section: 34, instruction: 2 } },
      lastSite,
    }),
    { ...battle, vmScene: 1, site: { scene: 1, section: 34, instruction: 2 } },
  );
});

test('pairs each attack target with the cell from its matching Godot input', () => {
  const commands = [
    { kind: 'select', slot: 4 },
    { kind: 'move', cell: [2, 1] },
    { kind: 'attack' },
    { kind: 'target', slot: 17 },
    { kind: 'target', slot: 17 },
  ].map((command) => ({ command, round: 3 }));
  const inputs = [
    { action: 'select-unit', details: { slot: 4, cell: [1, 1], round: 3 } },
    {
      action: 'attack-target',
      details: { target: 17, cell: [3, 1], round: 3 },
    },
    {
      action: 'attack-target',
      details: { target: 17, cell: [3, 2], round: 3 },
    },
  ].map((data) => ({ data }));
  assert.deepEqual(
    prepareCommands({ commands, inputs }).map(({ command }) => command),
    [
      { kind: 'select', slot: 4, cell: [1, 1] },
      { kind: 'move', cell: [2, 1] },
      { kind: 'attack' },
      { kind: 'target', slot: 17, cell: [3, 1] },
      { kind: 'target', slot: 17, cell: [3, 2] },
    ],
  );
  assert.throws(() =>
    prepareCommands({ commands, inputs: inputs.toReversed() }),
  );
});

test('reconstructs the first player checkpoint from grid, memory and unit deltas', () => {
  const selectable = [
    { slot: 22, cell: [11, 19] },
    { slot: 24, cell: [9, 18] },
    { slot: 29, cell: [16, 6] },
  ];
  const trace = {
    events: [
      {
        kind: 'deployment',
        data: {
          grid: [
            [0, 2, 9],
            [1, 2, 2],
          ],
          units: [
            [9, 19],
            [2, 12],
          ],
          memory: { weather: 1, gold: 10 },
        },
      },
      {
        kind: 'player-input',
        data: {
          grid: [[0, 2, 255]],
          units: [[9]],
          memory: { weather: 2 },
          map: 8,
          round: 2,
          phase: 0,
          result: 0,
          vmScene: 1,
          rngState: 5,
          rngDraws: 4,
          selectable,
        },
      },
      { kind: 'player-input', data: { round: 3 } },
    ],
  };
  const actual = firstPlayerSnapshot(trace);
  assert.deepEqual(actual, {
    map: 8,
    round: 2,
    phase: 0,
    result: 0,
    vmScene: 1,
    rngState: 5,
    rngDraws: 4,
    selectable,
    grid: [
      [0, 2, 255],
      [1, 2, 2],
    ],
    units: [[2, 12]],
    memory: { weather: 2, gold: 10 },
  });
  assert.deepEqual(
    visibleSelectable(actual.selectable, [184, 480]),
    selectable.slice(0, 2),
  );
  assert.deepEqual(
    firstDifference(actual, { ...actual, memory: { weather: 3, gold: 10 } }),
    { path: 'memory.weather', expected: 2, actual: 3 },
  );
});

test('pairs acknowledged setup duel pages separately from scripted dialogue', () => {
  const encounter = { file: 'S_060.eex', scene: 0, section: 0 };
  const duel = {
    after: 1,
    location: { ...encounter, instruction: 414 },
    request: {
      kind: 'input',
      payload: {
        kind: 'dialogue',
        layout: 'scripted-duel',
        speaker: 13,
        text: 'Duel page one\nDuel page two',
      },
    },
  };
  const authored = {
    after: 2,
    location: { ...encounter, instruction: 415 },
    request: {
      kind: 'input',
      payload: { kind: 'dialogue', speaker: 2, text: 'After the duel' },
    },
  };
  const opening = {
    waits: [duel, authored],
    replies: [{ ...duel, reply: { kind: 'input', payload: { kind: 'ack' } } }],
    duelPages: [
      {
        scenario: 'S_060',
        scene: 0,
        section: 0,
        instruction: 414,
        speaker: 13,
        lines: ['Duel page one', 'Duel page two'],
      },
    ],
  };
  const result = observeSetupWaits(opening);
  assert.deepEqual(
    result.authored,
    [authored.request.payload].map((payload) => ({
      location: authored.location,
      ...payload,
    })),
  );
  assert.deepEqual(result.duelWaits, result.pages);
  assert.notDeepEqual(
    observeSetupWaits({ ...opening, replies: [] }).duelWaits,
    result.pages,
  );
  assert.notDeepEqual(
    observeSetupWaits({ ...opening, duelPages: [] }).pages,
    result.duelWaits,
  );
});

test('area attacks include accepted empty cells without adding occupants', () => {
  const targets = [
    { slot: 65, cell: [4, 12] },
    { slot: 63, cell: [2, 10] },
  ];
  const legalCells = [
    [4, 12],
    [2, 10],
    [3, 10],
    [5, 12],
    [3, 9],
  ];
  assert.deepEqual(visibleAttackOptions({ targets, legalCells }, [0, 480]), {
    cells: ['2,10', '3,10', '4,12', '5,12'],
    occupants: targets,
  });
  assert.deepEqual(visibleAttackOptions({ targets }, [0, 480]).cells, [
    '2,10',
    '4,12',
  ]);
});

test('direct battle successor requires both unchanged saves and victory', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'battle-handoff-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'replay.json');
  const next = { file: 'S_062', index: 125 };
  const save = {
    ...next,
    body: 'autosave.json',
    summary: 'autosave.info.json',
  };
  for (const key of ['body', 'summary']) {
    await writeFile(join(folder, save[key]), key);
    save[key + 'Sha256'] = createHash('sha256').update(key).digest('hex');
  }
  const prior = {
    firstDifference: null,
    errors: [],
    outcome: { result: 2, successor: next },
    terminal: { result: 2 },
    segments: [
      { file: 'S_060' },
      { ...next, filename: 'segment-1-S_062.json' },
    ],
    successorSave: save,
  };
  const loaded = await battleEntry(prior, path);
  assert.equal(loaded.entrySave[save.body].sha256, save.bodySha256);
  await assert.rejects(
    battleEntry({ ...prior, terminal: { result: 3 } }, path),
  );
  await writeFile(join(folder, save.summary), 'changed');
  await assert.rejects(battleEntry(prior, path));
});

test('map picture clocks deliver native timer arguments to live slots only', () => {
  const host = {};
  installPictureClock(host);
  const ticks = [];
  const stop = host.xingaiPictureClock(1, (times) => ticks.push(...times));
  assert.throws(() => host.xingaiPictureClock(1, () => undefined), /Duplicate/);
  assert.deepEqual(host.advancePictureClock({ 1: [7, 7, 12] }), { 1: 3 });
  assert.deepEqual(ticks, [7, 7, 12]);
  stop();
  assert.throws(() => host.advancePictureClock({ 1: [20] }), /Missing/);
});

test('preserve a moving Chrome camera even when the native shot was stationary', () => {
  assert.equal(sampledPanHold([712, 623], [712, 556], 75), 600);
  assert.equal(sampledPanHold([712, 552], [712, 552], 75), 75);
  assert.equal(sampledPanHold([712, 552], undefined, 75), 75);
  assert.equal(sampledPanHold([712, 623], [712, 556], 800), 800);
});

test('picture timers advance before setup dialogue replaces a slot and each tick is delivered once', () => {
  const batch = pictureBatch({ 0: [2, 2, 5, 8], 1: [7, 9] });
  assert.deepEqual(batch(2.5), { 0: [2, 2] });
  assert.deepEqual(batch(2.9), {});
  assert.deepEqual(batch(7), { 0: [5], 1: [7] });
  assert.deepEqual(batch(), { 0: [8], 1: [9] });
  assert.deepEqual(batch(), {});
});

test('map timer calls preserve setup and the order around each change journal', () => {
  const host = {};
  installPictureClock(host);
  const result = [];
  host.xingaiPictureClock(0, (times) => result.push(...times));
  host.queuePicturePolls([
    [1, true, { 0: [2, 3] }],
    [1, false, { 0: [7] }],
    [3, false, { 0: [12] }],
  ]);
  host.beforePictureMessage(2.5);
  assert.deepEqual(result, [2]);
  const memory = {
    journalStart() {
      result.push('in');
    },
    journalStopDiff() {
      result.push('out');
      return 17;
    },
  };
  host.observePicturePolls(memory);
  for (let i = 0; i < 3; i++) {
    memory.journalStart();
    assert.equal(memory.journalStopDiff(), 17);
  }
  assert.deepEqual(result, [
    2,
    3,
    'in',
    7,
    'out',
    'in',
    'out',
    'in',
    12,
    'out',
  ]);
  assert.deepEqual(host.picturePollReceipt(), {
    delivered: 3,
    counts: { 0: 4 },
  });
});

test('only eighth timer replays opt into browser task yields and restore the normal scheduler', async () => {
  for (const sampled of [false, true]) {
    const original = async () => 'normal';
    const ports = { yieldControl: original };
    const host = { scheduler: { yield: async () => 'browser' } };
    installPictureClock(host, sampled);
    host.queuePicturePolls([[1, true, {}]]);
    host.observePicturePolls(
      { journalStart() {}, journalStopDiff() {} },
      ports,
    );
    assert.equal(await ports.yieldControl(), sampled ? 'browser' : 'normal');
    host.restorePictureYield?.();
    assert.equal(ports.yieldControl, original);
  }
});

test('final map ticks cannot run before the last checkpoint closes', () => {
  const host = {};
  installPictureClock(host);
  const times = [];
  host.xingaiPictureClock(1, (values) => times.push(...values));
  host.queuePicturePolls([[1, false, { 1: [13] }]]);
  host.queueLastPictureTicks({ 1: [14, 15] });
  const memory = { journalStart() {}, journalStopDiff() {} };
  host.observePicturePolls(memory);
  memory.journalStart();
  assert.equal(host.finishPictureTicks(), undefined);
  memory.journalStopDiff();
  assert.deepEqual(host.finishPictureTicks(), { 1: 2 });
  assert.deepEqual(host.finishPictureTicks(), { 1: 2 });
  assert.deepEqual(times, [13, 14, 15]);
});
