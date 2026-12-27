import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  boundary,
  campWindow,
  choiceLabel,
  nativeChoiceLabel,
  nativeFirstPayload,
  compare,
  compareInputs,
  equipmentWindow,
  observeStoryDialogueClicks,
  sameSite,
  storyChoiceControl,
  storyVerification,
  trainingPoint,
  verifySortieTape,
} from './connected-story.mjs';

const dialogueSite = {
  file: 'R_060.eex',
  scene: 8,
  section: 0,
  instruction: 75,
};

test('verification batches dialogue readbacks and keeps every physical click observation', async () => {
  const observations = [false, true, false, true, true].map((ready, index) => ({
    visitOrdinal: index < 2 ? 0 : 1,
    waitCount: index < 2 ? 9 : 1,
    location: dialogueSite,
    ready,
  }));
  const screenshots = [
    'first-wait',
    'equipment-before',
    'equipment-after',
    'sortie-selected',
  ];
  const modes = [
    { batches: [[0], [1], [2], [3], [4]], expectedCaptures: screenshots },
    {
      testMode: 'half',
      batches: [[0, 1], [2, 3], [4]],
      expectedCaptures: ['equipment-before', 'sortie-selected'],
    },
    {
      testMode: 'eighth',
      batches: [[0, 1, 2, 3, 4]],
      expectedCaptures: [],
    },
    {
      testMode: 'quarter',
      batches: [[0, 1, 2, 3], [4]],
      expectedCaptures: ['sortie-selected'],
    },
  ];
  for (const { testMode, batches, expectedCaptures } of modes) {
    const readbacks = [];
    const captures = [];
    const verification = storyVerification(
      async (indices) => {
        readbacks.push(indices);
        return indices.map((index) => observations[index]);
      },
      async (name) => captures.push(name),
      testMode,
    );
    const inputs = [];
    for (const { visitOrdinal, waitCount, location } of observations) {
      const input = { ordinal: inputs.length, visitOrdinal, location };
      await verification.dialogue(input, waitCount);
      inputs.push(input);
    }
    assert.equal(inputs.at(-1).action, testMode ? undefined : 'advance_text');
    await verification.flushDialogue();
    for (const name of screenshots)
      await verification.intermediateScreenshot(name);

    assert.deepEqual(readbacks, batches);
    assert.deepEqual(
      inputs.map(({ action, ready }) => [action, ready]),
      [
        ['reveal_text', false],
        ['advance_text', true],
        ['reveal_text', false],
        ['advance_text', true],
        ['advance_text', true],
      ],
    );
    assert.deepEqual(captures, expectedCaptures);
    assert.deepEqual(verification.counts, {
      dialogueClicks: observations.length,
      dialogueReadbacks: batches.length,
      verifiedDialogueClicks: observations.length,
      intermediateScreenshots: expectedCaptures.length,
      skippedIntermediateScreenshots:
        screenshots.length - expectedCaptures.length,
    });
  }
});

test('quarter verification rejects a missing deferred observation and a click at the wrong visit', async () => {
  const input = { visitOrdinal: 0, location: dialogueSite };
  const wrongVisit = { ...input, visitOrdinal: 1, waitCount: 1, ready: true };
  for (const observation of [null, wrongVisit]) {
    const verification = storyVerification(
      async () => [observation],
      async () => {},
      'quarter',
    );
    await verification.dialogue({ ...input }, 1);
    await assert.rejects(
      verification.flushDialogue(),
      /Physical dialogue click did not reach/u,
    );
    assert.equal(verification.counts.verifiedDialogueClicks, 0);
  }
});

test('requires the visible, enabled warehouse row for the recorded person and item', (t) => {
  const globals = {
    document: globalThis.document,
    xingaiEvidence: globalThis.xingaiEvidence,
  };
  t.after(() => Object.assign(globalThis, globals));
  const details = { person: 0, item: 118, warehouseSlot: 2, name: '英雄面具' };
  const person = {
    value: '0',
    selectedIndex: 0,
    options: [{ value: '0' }, { value: '16' }],
  };
  const worn = { innerText: '輔具 · —' };
  const armour = {
    innerText: 'other text 白银铠',
    querySelector: () => ({ textContent: '护具 · 白银铠' }),
  };
  const next = {
    innerText: '下一武将',
    disabled: false,
    getBoundingClientRect: () => ({ x: 280, y: 414, width: 50, height: 18 }),
  };
  const row = {
    innerText: '英雄面具',
    disabled: false,
    getBoundingClientRect: () => ({ x: 80, y: 120, width: 50, height: 16 }),
  };
  const modal = {
    querySelector: (selector) =>
      ({
        '[data-xingai-equipment-person] select': person,
        '[data-xingai-equipment-slot="1"]': armour,
        '[data-xingai-equipment-slot="2"]': worn,
        '[data-xingai-warehouse-slot="2"]': row,
      })[selector],
    querySelectorAll: () => [next],
  };
  let hit = row;
  globalThis.document = {
    querySelector: () => modal,
    elementFromPoint: () => ({ closest: () => hit }),
    getElementById: () => ({
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 640, height: 480 }),
    }),
  };
  globalThis.xingaiEvidence = [
    {
      id: 'R_007',
      idle: { activeScene: 3 },
      events: [1],
      viewport: [640, 480],
    },
  ];
  const measurement = equipmentWindow('equipment-equip', details);
  assert.deepEqual(measurement.point.logical, [105, 128]);
  assert.deepEqual(measurement.equipment.details, details);
  assert.deepEqual(
    equipmentWindow('equipment-equip', details, [99, 125]).point.logical,
    [99, 125],
  );
  assert.deepEqual(
    equipmentWindow('equipment-equip', details, [105, 95]).point.logical,
    [105, 128],
  );
  assert.equal(
    equipmentWindow('equipment-equip', { ...details, warehouseSlot: 7 }),
    undefined,
  );
  assert.equal(
    equipmentWindow('equipment-equip', { ...details, person: 1 }),
    undefined,
  );
  row.disabled = true;
  assert.equal(equipmentWindow('equipment-equip', details), undefined);
  row.disabled = false;
  hit = null;
  assert.equal(equipmentWindow('equipment-equip', details), undefined);
  hit = next;
  assert.deepEqual(
    equipmentWindow('equipment-next', { person: 16 }).equipment.details,
    { person: 16 },
  );
  assert.equal(equipmentWindow('equipment-next', { person: 12 }), undefined);
  hit = row;
  const gear = equipmentWindow('equipment-equip', {
    ...details,
    equipmentSlot: 1,
  });
  assert.equal(gear.worn, '护具 · 白银铠');
});

test('only speakerless dialogue uses the native narrator sentinel', () => {
  const narration = {
    kind: 'dialogue',
    text: '旁白',
    speaker: null,
    style: 32,
  };
  assert.deepEqual(nativeFirstPayload(narration), {
    ...narration,
    speaker: -1,
  });
  assert.equal(narration.speaker, null);
  for (const other of [
    { ...narration, speaker: 0 },
    { ...narration, kind: 'message' },
    { kind: 'dialogue', text: '旁白' },
  ])
    assert.equal(nativeFirstPayload(other), other);
});

test('replays both native setup clicks even when the option is already selected', () => {
  const window = { modal: true, selected: 0, targets: [{}, {}, {}] };
  assert.deepEqual(storyChoiceControl(window, 'setup-option', 0, false), {
    target: 0,
    action: 'setup-option',
    commit: false,
  });
  assert.deepEqual(storyChoiceControl(window, 'setup-option', 0, true), {
    target: 2,
    action: 'setup-confirm',
    commit: true,
  });
  assert.deepEqual(storyChoiceControl(window, 'choice', 1, false), {
    target: 1,
    action: 'choice-option',
    commit: false,
  });
  assert.throws(
    () =>
      storyChoiceControl({ ...window, modal: false }, 'setup-option', 0, false),
    /require a modal choice/u,
  );
});

test('records each trusted dialogue click with the measured window at its press', (t) => {
  const globals = {
    document: globalThis.document,
    xingaiEvidence: globalThis.xingaiEvidence,
    xingaiPlayerWindow: globalThis.xingaiPlayerWindow,
    xingaiStoryDialogueClicks: globalThis.xingaiStoryDialogueClicks,
  };
  t.after(() => Object.assign(globalThis, globals));
  const listeners = new Map();
  const button = { closest: () => button };
  globalThis.document = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    elementFromPoint: () => button,
  };
  const location = {
    file: 'R_060.eex',
    scene: 8,
    section: 0,
    instruction: 75,
  };
  const segment = { id: 'R_060', waits: [{}], windows: [] };
  globalThis.xingaiEvidence = [segment];
  let ready = false;
  globalThis.xingaiPlayerWindow = () => ({
    location,
    ready,
    lines: ['？'],
    targets: [{ x: 320, y: 240, hit: 0 }],
  });
  observeStoryDialogueClicks();
  const event = {
    isTrusted: true,
    button: 0,
    target: button,
    clientX: 320,
    clientY: 240,
  };
  listeners.get('pointerdown')(event);
  ready = true; // The typewriter can finish while the button is held.
  listeners.get('click')({ ...event, isTrusted: false });
  assert.equal(segment.windows.length, 0);
  listeners.get('click')(event);
  listeners.get('pointerdown')(event);
  listeners.get('click')(event);
  assert.deepEqual(
    globalThis.xingaiStoryDialogueClicks,
    [false, true].map((ready) => ({
      visitOrdinal: 0,
      waitCount: 1,
      location,
      ready,
    })),
  );
  assert.deepEqual(
    segment.windows.map(({ ready, lines, hit }) => ({ ready, lines, hit })),
    [false, true].map((ready) => ({ ready, lines: ['？'], hit: 0 })),
  );
  listeners.get('pointerdown')(event);
  listeners.get('pointercancel')(event);
  listeners.get('click')(event);
  assert.equal(segment.windows.length, 2);
});

test('preserves the caller-selected order of sortie candidates', () => {
  const tape = {
    sortie: { forced: [0, 16, 18], selected: [0, 16, 18, 1, 22, 5] },
    decisions: [
      { action: 'sortie-open' },
      ...[1, 22, 5].map((person) => ({ action: 'sortie-select', person })),
      { action: 'sortie-confirm' },
    ],
  };
  verifySortieTape(tape);
  assert.throws(
    () =>
      verifySortieTape({ ...tape, decisions: [...tape.decisions].reverse() }),
    /do not reproduce the committed roster in order/,
  );
  verifySortieTape({ decisions: [] });
});

test('replays the native sortie click only when it hits the enabled browser button', (t) => {
  const canvas = {
    getBoundingClientRect: () => ({ x: 10, y: 20, width: 1280, height: 960 }),
  };
  const rect = {
    x: 604.5,
    y: 121.8,
    width: 112.5,
    height: 126.5,
    right: 717,
    bottom: 248.3,
  };
  const lineup = {
    children: [],
    querySelectorAll: () => [],
    getBoundingClientRect: () => rect,
  };
  const button = {
    dataset: { xingaiSortieCandidate: '5' },
    getBoundingClientRect: () => rect,
    getAttribute: () => '曹仁',
  };
  const modal = {
    querySelectorAll: () => [button],
    querySelector: () => lineup,
    getBoundingClientRect: () => rect,
  };
  let blocked = false;
  const previousDocument = globalThis.document;
  const previousEvidence = globalThis.xingaiEvidence;
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.xingaiEvidence = previousEvidence;
  });
  globalThis.document = {
    querySelector: (selector) =>
      selector.includes('modal') ? modal : undefined,
    getElementById: () => canvas,
    elementFromPoint: () => ({ closest: () => (blocked ? null : button) }),
  };
  globalThis.xingaiEvidence = [
    { idle: { activeScene: 4 }, id: 'R_002', viewport: [640, 480], events: [] },
  ];
  const logical = [314.830871582031, 68.4793014526367];
  const measured = campWindow('sortie-select', 5, logical);
  assert.equal(measured.camp.hit, 0);
  assert.equal(measured.point.x, 10 + 2 * logical[0]);
  assert.equal(measured.point.y, 20 + 2 * logical[1]);
  assert.equal(campWindow('sortie-select', 5, [328, 116]), undefined);
  blocked = true;
  assert.equal(campWindow('sortie-select', 5, logical), undefined);
  blocked = false;
  button.disabled = true;
  assert.equal(campWindow('sortie-select', 5, logical), undefined);
});

const entry = {
  state: { gold: 12 },
  randomSeed: 3,
  memory: { ranges: [], heap: '', pages: {} },
};
const state = boundary(entry);
const route = [
  { file: 'R_001', index: 2 },
  { file: 'R_072', index: 144 },
  { file: 'R_001', index: 2 },
];
const referenceWait = (scenario, text) => ({
  scenario,
  scene: 1,
  section: 0,
  instruction: 48,
  data: { kind: 'dialogue', payload: { text, speaker: 157, style: 32 } },
});
const waits = [
  referenceWait('R_001', 'First visit'),
  referenceWait('R_072', 'Second visit'),
];
const tape = {
  route,
  initialState: state,
  intermediate: [{ state }],
  destinationState: state,
  waits,
};
const actualWait = ({ scenario, scene, section, instruction, data }) => ({
  location: { file: scenario + '.eex', scene, section, instruction },
  request: { payload: { kind: data.kind, ...data.payload } },
});
function segments() {
  return route.map(({ file: id, index }, ordinal) => ({
    id,
    index,
    entry,
    replies: [],
    waits:
      ordinal < waits.length
        ? [
            { request: { payload: { kind: 'fade' } } },
            actualWait(waits[ordinal]),
          ]
        : [],
  }));
}

test('compares a repeated scenario by visit and skips autonomous waits', () => {
  assert.equal(compare(tape, segments()), null);
  const observed = segments();
  observed[2].entry = { ...entry, randomSeed: 8 };
  assert.deepEqual(compare(tape, observed), {
    kind: 'stage-entry',
    ordinal: 2,
    visit: route[2],
    expected: { randomSeed: 3 },
    actual: { randomSeed: 8 },
  });
});

test('checks the equipped accessory and the exact warehouse slot', () => {
  const action = 'equipment-equip';
  const scenario = route[0].file;
  const location = {
    file: scenario + '.eex',
    scene: 1,
    section: null,
    instruction: null,
  };
  const data = { person: 0, item: 118, warehouseSlot: 2, name: '英雄面具' };
  const observed = { action, ...data, file: scenario, location };
  const native = {
    scenario,
    scene: 1,
    section: null,
    instruction: null,
    data: { action, ...data },
  };
  assert.equal(compareInputs([native], [observed]), null);
  assert.equal(
    compareInputs([native], [{ ...observed, warehouseSlot: 7 }]).ordinal,
    0,
  );

  const routeTape = {
    ...tape,
    equipment: { ...native, data, eventOrdinal: 2 },
    visitStarts: [0, 3, 6],
    waits: waits.map((row, index) => ({ ...row, eventOrdinal: 1 + 3 * index })),
  };
  const observedSegments = segments();
  observedSegments[0].equipmentResults = [{ location, data }];
  assert.equal(compare(routeTape, observedSegments), null);
  observedSegments[0].equipmentResults[0].data = { ...data, warehouseSlot: 7 };
  assert.equal(compare(routeTape, observedSegments).kind, 'equipment-result');
});

test('compares every equipment receipt and preserves the worn slot', () => {
  const scenario = route[0].file;
  const location = {
    file: scenario + '.eex',
    scene: 1,
    section: null,
    instruction: null,
  };
  const results = [
    {
      person: 16,
      item: 118,
      equipmentSlot: 2,
      warehouseSlot: 2,
      name: '英雄面具',
    },
    {
      person: 12,
      item: 91,
      equipmentSlot: 1,
      warehouseSlot: 8,
      name: '漆黑道服',
    },
  ];
  const equipmentResults = results.map((data, index) => ({
    scenario,
    scene: location.scene,
    section: null,
    instruction: null,
    eventOrdinal: 2 + index,
    data,
  }));
  const routeTape = {
    ...tape,
    equipmentResults,
    visitStarts: [0, 4, 8],
    waits: waits.map((row, index) => ({ ...row, eventOrdinal: 1 + 4 * index })),
  };
  const observed = segments();
  observed[0].equipmentResults = results.map((data) => ({ location, data }));
  assert.equal(compare(routeTape, observed), null);
  observed[0].equipmentResults.reverse();
  assert.equal(compare(routeTape, observed).kind, 'equipment-result');
  const input = {
    ...equipmentResults[1],
    data: { action: 'equipment-equip', ...results[1] },
  };
  const action = {
    action: 'equipment-equip',
    ...results[1],
    file: scenario,
    location,
  };
  assert.equal(compareInputs([input], [action]), null);
  assert.equal(
    compareInputs([input], [{ ...action, equipmentSlot: 2 }]).ordinal,
    0,
  );
});

test('reports a changed wait before a later changed stage boundary', () => {
  const observed = segments();
  observed[0].waits[1].request.payload.text = 'Changed';
  observed[1].entry = { ...entry, randomSeed: 8 };
  assert.equal(compare(tape, observed).kind, 'wait');
  assert.equal(compare(tape, observed).ordinal, 0);
});

test('compares a choice label and its exact scenario, scene and instruction', () => {
  assert.equal(choiceLabel('2. 不開啟'), choiceLabel('2.不開啟'));
  assert.equal(choiceLabel('2.不開啟'), '不開啟');
  assert.equal(nativeChoiceLabel('1.想看[C0D刺激]的頭像'), '想看刺激的頭像');
  assert.equal(nativeChoiceLabel('[C01甲][C02乙]'), '甲乙');
  assert.equal(nativeChoiceLabel('甲[乙][C0Z丙]'), '甲[乙][C0Z丙]');
  assert.notEqual(choiceLabel('[C01甲]'), nativeChoiceLabel('[C01甲]'));
  const { location } = actualWait(waits[0]);
  assert(sameSite(location, { ...location, index: 2 }));
  assert(!sameSite(location, { ...location, instruction: 49 }));
});

test('normalizes narrator and grant popup representations across engines', () => {
  const reference = {
    ...tape,
    waits: [
      {
        ...waits[0],
        data: { kind: 'dialogue', payload: { text: 'Narration', speaker: -1 } },
      },
      {
        ...waits[1],
        data: {
          kind: 'message',
          payload: { text: 'Obtained an item', style: 2 },
        },
      },
    ],
  };
  const observed = segments();
  observed[0].waits[1].request.payload = {
    kind: 'dialogue',
    text: 'Narration',
    speaker: null,
  };
  observed[1].waits[1].request.payload = {
    kind: 'grant',
    text: 'Obtained an item',
    item: 3,
  };
  assert.equal(compare(reference, observed), null);
});

test('compares the people and speaker mask in three-portrait dialogue waits', () => {
  const row = {
    ...waits[0],
    data: {
      kind: 'dialogue-three',
      payload: { text: '先生，', persons: [-1, 804, -1], mask: 2 },
    },
  };
  const reference = { ...tape, waits: [row, waits[1]] };
  const observed = segments();
  observed[0].waits[1] = actualWait(row);
  assert.equal(compare(reference, observed), null);
  observed[0].waits[1].request.payload.mask = 4;
  assert.equal(compare(reference, observed).kind, 'wait');
  observed[0].waits[1].request.payload.mask = 2;
  observed[0].waits[1].request.payload.persons = [804, -1, -1];
  assert.equal(compare(reference, observed).kind, 'wait');
});

test('compares training fighter state, clicked command and observed result', () => {
  const kind = 'training-command';
  const training = {
    entry: 'script',
    mode: 1,
    landscape: 3,
    round: 1,
    fighters: [
      { person: 0, hp: 300, resource: 40 },
      { person: 75, hp: 200, resource: 50 },
    ],
  };
  const row = { ...waits[0], scene: 3, section: 10, instruction: 21 };
  const scripted = [
    { ...row, data: { kind, payload: { ...training, commands: ['start'] } } },
    { ...row, data: { kind, payload: { ...training, commands: ['attack'] } } },
  ];
  const data = { player: 0, opponent: 75, landscape: 3, mode: 1, result: 2 };
  const reference = {
    ...tape,
    waits: [...scripted, waits[1]],
    trainingResults: [{ ...row, data }],
  };
  const observed = segments();
  const location = actualWait(row).location;
  observed[0].waits = ['start', 'attack'].map((command) => ({
    location,
    request: {
      payload: {
        kind,
        state: {
          ...training,
          fighters: training.fighters.map((fighter) => ({
            ...fighter,
            name: 'name',
          })),
        },
        commands: [command],
      },
    },
  }));
  observed[0].trainingResults = [{ location, data: { ...data } }];
  assert.equal(compare(reference, observed), null);
  observed[0].waits[1].request.payload.state.fighters[1].hp--;
  assert.equal(compare(reference, observed).kind, 'wait');
  observed[0].waits[1].request.payload.state.fighters[1].hp++;
  observed[0].trainingResults[0].data.result = 0;
  assert.equal(compare(reference, observed).kind, 'training-result');

  const input = { action: kind, label: '攻击', command: 'attack', round: 1 };
  assert.equal(
    compareInputs(
      [{ ...row, data: input }],
      [{ ...input, file: row.scenario, location }],
    ),
    null,
  );
  const mismatch = compareInputs(
    [{ ...row, data: input }],
    [{ ...input, file: row.scenario, location, round: 2 }],
  );
  assert.equal(mismatch.actual.round, 2);
});

test('replays the training control only at its observed native click point', (t) => {
  const button = {
    dataset: { xingaiTrainingCommand: 'attack' },
    innerText: '攻击',
  };
  const oldDocument = globalThis.document;
  t.after(() => (globalThis.document = oldDocument));
  let enabled = true;
  globalThis.document = {
    querySelectorAll: () => (enabled ? [button] : []),
    getElementById: () => ({
      getBoundingClientRect: () => ({ x: 10, y: 20, width: 1280, height: 960 }),
    }),
    elementFromPoint: (x, y) => ({
      closest: () => (x === 940 && y === 454 ? button : null),
    }),
  };
  assert.deepEqual(trainingPoint('attack', [465, 217]), {
    x: 940,
    y: 454,
    label: '攻击',
  });
  assert.equal(trainingPoint('attack', [466, 217]), undefined);
  assert.equal(trainingPoint('start', [465, 217]), undefined);
  enabled = false;
  assert.equal(trainingPoint('attack', [465, 217]), undefined);
});

test('reports the observed choice register at the accepted wait', () => {
  const reference = {
    ...tape,
    waits: [
      {
        ...waits[0],
        data: { kind: 'choice', payload: { options: ['A', 'B'] } },
      },
      waits[1],
    ],
    choiceResults: [
      { ...waits[0], data: { details: { row: 1, register: 2 } } },
    ],
  };
  const observed = segments();
  observed[0].waits[1] = actualWait(reference.waits[0]);
  observed[0].replies = [
    {
      request: { payload: { kind: 'choice' } },
      reply: { payload: { selected: [1] } },
      snapshot: { choiceRegister: 1 },
    },
  ];
  assert.deepEqual(compare(reference, observed), {
    kind: 'choice-result',
    ordinal: 0,
    location: observed[0].waits[1].location,
    expected: { row: 1, register: 2 },
    actual: { row: 1, register: 1 },
  });
  reference.choiceResults[0].data.details = { selected: [1], register: 2 };
  observed[0].replies[0].snapshot.choiceRegister = 2;
  assert.equal(compare(reference, observed), null);
  observed[0].replies[0].reply.payload.selected = [1, 0];
  assert.equal(compare(reference, observed).kind, 'choice-result');
});

test('compares the choice in the interactive return to a zero-input story', () => {
  const redirect = { file: 'R_004', index: 8 };
  const destination = { file: 'R_062', index: 124 };
  const battle = { file: 'S_004', index: 9 };
  const choice = {
    ...referenceWait(redirect.file, ''),
    eventOrdinal: 25,
    data: { kind: 'choice', payload: { options: ['A', 'B'] } },
  };
  const message = {
    ...referenceWait(destination.file, 'First actual wait'),
    eventOrdinal: 15,
  };
  const reference = {
    route: [redirect, destination, redirect, battle],
    visitStarts: [1, 10, 20, 30],
    automaticBeforeFirstWait: 1,
    initialState: state,
    intermediate: [{ state }, { state }],
    destinationState: state,
    waits: [message, choice],
    choiceResults: [
      {
        ...choice,
        eventOrdinal: 28,
        data: { details: { row: 0, register: 1 } },
      },
    ],
  };
  const observed = reference.route.map(({ file: id, index }) => ({
    id,
    index,
    entry,
    waits: [],
    replies: [],
    sorties: [],
  }));
  observed[0].destination = destination.file;
  observed[0].finish = 'scenario-end';
  observed[1].waits.push(actualWait(message));
  observed[2].waits.push(actualWait(choice));
  const reply = {
    request: { payload: { kind: 'choice' } },
    reply: { payload: { selected: [0] } },
    snapshot: { choiceRegister: 1 },
  };
  observed[2].replies.push(reply);
  assert.equal(compare(reference, observed), null);
  reply.snapshot.choiceRegister = 2;
  assert.equal(compare(reference, observed).kind, 'choice-result');
  assert.equal(compare(reference, observed).ordinal, 2);
  observed[0].destination = redirect.file;
  assert.equal(compare(reference, observed).kind, 'automatic-story');
  observed[0].destination = destination.file;
  observed[0].waits.push({
    ...actualWait(choice),
    request: { ...actualWait(choice).request, kind: 'input' },
  });
  assert.equal(compare(reference, observed).kind, 'automatic-story');
});

test('uses measured event boundaries for consecutive visits with the same dialogue and training sites', () => {
  const story = { file: 'R_028', index: 56 };
  const battle = { file: 'S_028', index: 57 };
  const first = {
    ...referenceWait(story.file, 'First visit'),
    eventOrdinal: 5,
  };
  const second = {
    ...referenceWait(story.file, 'Second visit'),
    eventOrdinal: 18,
  };
  const firstResult = { ...first, eventOrdinal: 9, data: { result: 1 } };
  const secondResult = { ...second, eventOrdinal: 21, data: { result: 2 } };
  const reference = {
    route: [story, story, battle],
    visitStarts: [1, 10, 25],
    initialState: state,
    intermediate: [{ state }],
    destinationState: state,
    waits: [first, second],
    trainingResults: [firstResult, secondResult],
  };
  const observed = reference.route.map(({ file: id, index }) => ({
    id,
    index,
    entry,
    waits: [],
    replies: [],
  }));
  observed[0].waits.push(actualWait(first));
  observed[1].waits.push(actualWait(second));
  observed[0].trainingResults = [
    { location: actualWait(first).location, data: firstResult.data },
  ];
  observed[1].trainingResults = [
    { location: actualWait(second).location, data: secondResult.data },
  ];
  assert.equal(compare(reference, observed), null);
  assert.throws(
    () => compare({ ...reference, visitStarts: undefined }, observed),
    /explicit event boundaries/u,
  );
  observed[1].trainingResults[0].data = firstResult.data;
  assert.equal(compare(reference, observed).kind, 'training-result');
  assert.equal(compare(reference, observed).ordinal, 1);
});

test('compares the final played visit and its scripted title exit', () => {
  const ending = { file: 'R_116', index: 232 };
  const endingWait = {
    ...referenceWait(ending.file, 'Final line'),
    eventOrdinal: 16,
  };
  const exitSite = {
    file: 'R_116.eex',
    scene: 2,
    section: 0,
    pc: 380,
    operation: 'op_6a',
  };
  const exit = { ...entry, randomSeed: 215 };
  const reference = {
    route: [ending, ending],
    visitStarts: [1, 10],
    initialState: state,
    intermediate: [{ state }],
    destination: { ...ending, kind: 'terminal-title', operation: 'op_6a' },
    destinationState: boundary(exit),
    terminal: {
      exit: { scenario: ending.file, scene: 2, section: 0, instruction: 380 },
    },
    waits: [endingWait],
  };
  const first = {
    id: ending.file,
    index: ending.index,
    entry,
    waits: [],
    replies: [],
  };
  const last = {
    ...first,
    waits: [actualWait(endingWait)],
    finish: { kind: 'title' },
    lastSite: exitSite,
    exitSite,
    exit,
  };
  assert.equal(compare(reference, [first, last]), null);
  assert.equal(
    compare(reference, [first, { ...last, waits: [] }]).kind,
    'wait',
  );
  for (const changes of [
    { finish: 'scenario-end' },
    { exitSite: { ...exitSite, pc: 379 } },
    { lastSite: { ...exitSite, operation: 'end' } },
    { destination: 'R_117' },
    { exit: undefined },
  ]) {
    assert.equal(
      compare(reference, [first, { ...last, ...changes }]).kind,
      'terminal-transition',
    );
  }
  assert.equal(
    compare(reference, [first, { ...last, exit: entry }]).kind,
    'terminal-exit',
  );
  assert.equal(compare(reference, [first, last, first]).kind, 'route');
});

test('compares the clicked chapter slides in order with the other inputs', () => {
  const chapter = {
    scenario: 'R_072',
    scene: 2,
    section: 0,
    instruction: 531,
    data: { action: 'advance_text' },
  };
  const popup = { ...chapter, instruction: 534 };
  const actual = (row) => ({
    action: row.data.action,
    file: row.scenario,
    location: actualWait({ ...row, data: { kind: 'label', payload: {} } })
      .location,
  });
  const reference = [chapter, chapter, popup];
  const observed = [{ action: 'skip_intro' }, ...reference.map(actual)];
  assert.equal(compareInputs(reference, observed), null);
  observed.splice(2, 1);
  assert.equal(compareInputs(reference, observed).ordinal, 1);
});
