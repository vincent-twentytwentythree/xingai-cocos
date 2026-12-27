import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { until, withChrome } from './devtools.mjs';
import { observeSessionEvidence } from './session-evidence.mjs';
import { campaignMetrics } from './campaign-metrics.mjs';
import {
  hashServedFile as hash,
  loadedResources,
  watchResources,
  verifyServedExport,
} from './served-export.mjs';

const root = resolve(import.meta.dirname, '../../..');
const files = ['autosave.json', 'autosave.info.json'];
const picker = '[data-xingai-slot-picker="title-load"][open]';
const chrome =
  process.env.CHROME ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const visit = ({ id, index }) => ({ file: id, index });
const site = ({ scenario, scene, section, instruction }) => ({
  file: scenario && scenario + '.eex',
  scene,
  section,
  instruction,
});

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}

export function boundary(snapshot) {
  return {
    ...snapshot.state,
    randomSeed: snapshot.randomSeed,
    memoryDigest: hash(canonical(snapshot.memory)),
  };
}

export function sameSite(expected, actual) {
  return ['file', 'scene', 'section', 'instruction'].every(
    (key) => (expected[key] ?? null) === (actual?.[key] ?? null),
  );
}

export function choiceLabel(value) {
  return value.replace(/^\d+\.\s*/u, '').replace(/\s/gu, '');
}

// The tape records the authored option. The browser records painted glyphs.
// Keep the raw wait payload and the measured window intact for strict pairing.
export function nativeChoiceLabel(value) {
  return choiceLabel(value.replace(/\[C[\dA-F]{2}([^[\]]*)\]/gu, '$1'));
}

export function storyChoiceControl(window, action, row, setupPicked) {
  const confirm = window.targets.length - 1;
  if (action === 'setup-option') {
    assert(window.modal, 'Native setup options require a modal choice');
    return setupPicked
      ? { target: confirm, action: 'setup-confirm', commit: true }
      : { target: row, action: 'setup-option', commit: false };
  }
  assert.equal(action, 'choice');
  if (window.modal && window.selected !== row)
    return { target: row, action: 'choice-option', commit: false };
  return { target: window.modal ? confirm : row, action, commit: true };
}

export function compareInputs(reference, observed) {
  const context = ({
    action,
    file,
    scene,
    section,
    instruction,
    row,
    person,
    command,
    label,
    round,
    item,
    warehouseSlot,
    equipmentSlot,
    name,
    direction,
    top,
    rowCount,
    visibleRows,
    event,
  }) => ({
    action,
    file: file ?? null,
    scene: scene ?? null,
    section: section ?? null,
    instruction: instruction ?? null,
    ...(row !== undefined && { row }),
    ...(person !== undefined && { person }),
    ...(action === 'training-command' && { command, label, round }),
    ...(action === 'equipment-scroll' && {
      direction,
      top,
      rowCount,
      visibleRows,
      event,
    }),
    ...(action === 'equipment-equip' && {
      item,
      warehouseSlot,
      name,
      ...(equipmentSlot !== undefined && { equipmentSlot }),
    }),
  });
  const expected = reference.map(
    ({ data, scenario: file, scene, section, instruction }) =>
      context({ ...data, file, scene, section, instruction }),
  );
  const actual = observed
    .filter(({ action }) => !['skip_intro', 'choice-option'].includes(action))
    .map(
      ({
        action,
        file,
        scene,
        location,
        ready,
        row,
        person,
        command,
        label,
        round,
        item,
        warehouseSlot,
        equipmentSlot,
        name,
        direction,
        top,
        rowCount,
        visibleRows,
        event,
      }) =>
        context({
          action:
            action === 'caption'
              ? ready
                ? 'advance_popup'
                : 'reveal_text'
              : action,
          ...location,
          file,
          scene: location?.scene ?? scene,
          row: action === 'continue-autosave' ? (row ?? 0) : row,
          person,
          command,
          label,
          round,
          item,
          warehouseSlot,
          equipmentSlot,
          name,
          direction,
          top,
          rowCount,
          visibleRows,
          event,
        }),
    );
  for (
    let ordinal = 0;
    ordinal < Math.max(actual.length, expected.length);
    ordinal++
  ) {
    if (canonical(actual[ordinal]) !== canonical(expected[ordinal]))
      return { ordinal, expected: expected[ordinal], actual: actual[ordinal] };
  }
  return null;
}

const playable = new Set([
  'caption',
  'choice',
  'dialogue',
  'dialogue-three',
  'grant',
  'message',
  'system-dialog',
  'yes-no',
  'training-command',
]);

export function normalizeWait(location, payload) {
  // The Godot player records the grant's displayed popup as a style-2 message.
  const kind =
    {
      'system-dialog': 'yes-no',
      grant: 'message',
    }[payload.kind] ?? payload.kind;
  const { text, speaker, style, options, persons, mask } = payload;
  if (kind === 'training-command') {
    const { entry, mode, landscape, round, fighters } =
      payload.state ?? payload;
    return {
      location,
      kind,
      entry,
      mode,
      landscape,
      round,
      fighters: fighters.map(({ person, hp, resource }) => ({
        person,
        hp,
        resource,
      })),
      commands: payload.commands,
    };
  }
  return {
    location,
    kind,
    ...(text !== undefined && { text: [text].flat().join('\n') }),
    ...(speaker !== undefined && { speaker: speaker === -1 ? null : speaker }),
    ...(payload.kind === 'grant'
      ? { style: 2 }
      : style !== undefined && { style }),
    ...(kind !== 'yes-no' && options !== undefined && { options }),
    ...(kind === 'dialogue-three' && { persons, mask }),
  };
}

function storyVisitCount(tape) {
  return (
    tape.route.length - Number(tape.destination?.kind !== 'terminal-title')
  );
}

function byVisit(tape, rows) {
  const { route, visitStarts } = tape;
  const visits = route.map(() => []);
  if (visitStarts !== undefined) {
    assert(
      visitStarts.length === route.length &&
        visitStarts.every(
          (start, index) =>
            Number.isSafeInteger(start) &&
            start >= 0 &&
            (index === 0 || start > visitStarts[index - 1]),
        ),
      'Invalid Godot visit boundaries',
    );
  }
  let ordinal = 0;
  let previousEvent = -1;
  for (const row of rows) {
    if (visitStarts !== undefined) {
      assert(
        Number.isSafeInteger(row.eventOrdinal) &&
          row.eventOrdinal >= visitStarts[0] &&
          row.eventOrdinal > previousEvent,
        'Invalid Godot tape event order',
      );
      previousEvent = row.eventOrdinal;
      while (row.eventOrdinal >= visitStarts[ordinal + 1]) ordinal++;
    } else {
      while (ordinal < route.length - 1 && route[ordinal].file !== row.scenario)
        ordinal++;
    }
    assert(
      ordinal < storyVisitCount(tape) && route[ordinal].file === row.scenario,
      'Godot tape rows depart from the recorded route',
    );
    visits[ordinal].push(row);
  }
  return visits;
}

function equipmentResults(tape) {
  return tape.equipment ? [tape.equipment] : (tape.equipmentResults ?? []);
}

export function compare(tape, segments) {
  assert(
    tape.visitStarts !== undefined || !repeatsStoryVisit(tape),
    'Godot tape needs explicit event boundaries for repeated story visits',
  );
  const states = [
    tape.initialState,
    ...tape.intermediate.map(({ state }) => state),
    ...(tape.destination?.kind === 'terminal-title'
      ? []
      : [tape.destinationState]),
  ];
  const expectedWaits = byVisit(
    tape,
    tape.waits.filter(
      ({ scenario, data }) => scenario && playable.has(data.kind),
    ),
  );
  const expectedChoices = byVisit(tape, tape.choiceResults ?? []);
  const expectedTraining = byVisit(tape, tape.trainingResults ?? []);
  const expectedEquipment = byVisit(tape, equipmentResults(tape));
  for (
    let ordinal = 0;
    ordinal < Math.max(segments.length, tape.route.length);
    ordinal++
  ) {
    const segment = segments[ordinal];
    const expectedVisit = tape.route[ordinal];
    const actualVisit = segment && visit(segment);
    if (canonical(actualVisit) !== canonical(expectedVisit))
      return {
        kind: segment ? 'route' : 'missing-route',
        ordinal,
        expected: expectedVisit,
        actual: actualVisit,
      };
    const actual = boundary(segment.entry);
    const expected = states[ordinal];
    const fields = Object.keys(expected).filter(
      (key) => canonical(expected[key]) !== canonical(actual[key]),
    );
    if (fields.length)
      return {
        kind: 'stage-entry',
        ordinal,
        visit: actualVisit,
        expected: Object.fromEntries(fields.map((key) => [key, expected[key]])),
        actual: Object.fromEntries(fields.map((key) => [key, actual[key]])),
      };
    // An entry-save destination has no observed story beyond its entry.
    if (ordinal >= storyVisitCount(tape)) continue;
    if (
      ordinal < (tape.automaticBeforeFirstWait ?? 0) &&
      (segment.destination !== tape.route[ordinal + 1].file ||
        !['scenario-end', 'scenes-exhausted'].includes(segment.finish) ||
        segment.waits.some(
          ({ request }) =>
            request.kind === 'input' || request.payload.kind === 'caption',
        ) ||
        segment.sorties?.length)
    )
      return { kind: 'automatic-story', ordinal, visit: actualVisit };
    const waits = segment.waits.filter(({ request }) =>
      playable.has(request.payload.kind),
    );
    const replies = segment.replies.filter(
      ({ request }) => request.payload.kind === 'choice',
    );
    const reference = expectedWaits[ordinal];
    let choice = 0;
    for (let i = 0; i < Math.max(reference.length, waits.length); i++) {
      const row = reference[i];
      const expectedWait =
        row &&
        normalizeWait(site(row), {
          kind: row.data.kind,
          ...row.data.payload,
        });
      const wait = waits[i];
      const observed =
        wait &&
        normalizeWait(
          {
            file: wait.location.file,
            scene: wait.location.scene,
            section: wait.location.section,
            instruction: wait.location.instruction,
          },
          wait.request.payload,
        );
      if (canonical(expectedWait) !== canonical(observed))
        return {
          kind: 'wait',
          ordinal,
          index: i,
          expected: expectedWait,
          actual: observed,
        };
      if (observed.kind !== 'choice') continue;
      const referenceChoice = expectedChoices[ordinal][choice];
      const reply = replies[choice++];
      const details =
        referenceChoice && sameSite(site(row), site(referenceChoice))
          ? referenceChoice.data.details
          : undefined;
      const expectedReply = details && {
        ...(details.selected
          ? { selected: details.selected }
          : { row: details.row }),
        register: details.register,
      };
      const actualReply = reply && {
        ...(details?.selected
          ? { selected: reply.reply.payload.selected }
          : { row: reply.reply.payload.selected[0] }),
        register: reply.snapshot.choiceRegister,
      };
      if (!expectedReply || canonical(expectedReply) !== canonical(actualReply))
        return {
          kind: 'choice-result',
          ordinal,
          location: observed.location,
          expected: expectedReply,
          actual: actualReply,
        };
    }
    if (choice !== expectedChoices[ordinal].length || choice !== replies.length)
      return {
        kind: 'extra-choice-result',
        ordinal,
        expected: expectedChoices[ordinal][choice],
        actual: replies[choice],
      };
    const expectedResults = expectedTraining[ordinal].map((row) => ({
      location: site(row),
      data: row.data,
    }));
    const observedResults = (segment.trainingResults ?? []).map(
      ({ location, data }) => ({
        location: {
          file: location.file,
          scene: location.scene,
          section: location.section,
          instruction: location.instruction,
        },
        data,
      }),
    );
    if (canonical(expectedResults) !== canonical(observedResults))
      return {
        kind: 'training-result',
        ordinal,
        expected: expectedResults,
        actual: observedResults,
      };
    const equipped = expectedEquipment[ordinal].map((row) => ({
      location: site(row),
      data: row.data,
    }));
    if (canonical(equipped) !== canonical(segment.equipmentResults ?? []))
      return {
        kind: 'equipment-result',
        ordinal,
        expected: equipped,
        actual: segment.equipmentResults ?? [],
      };
  }
  if (tape.destination?.kind === 'terminal-title') {
    const last = segments.at(-1);
    const actualSite = last?.exitSite;
    const expectedSite = {
      ...site(tape.terminal.exit),
      operation: tape.destination.operation,
    };
    const observed = actualSite && {
      file: actualSite.file,
      scene: actualSite.scene,
      section: actualSite.section,
      instruction: actualSite.pc,
      operation: actualSite.operation,
    };
    const ordinal = tape.route.length - 1;
    if (
      canonical(last?.finish) !== canonical({ kind: 'title' }) ||
      canonical(observed) !== canonical(expectedSite) ||
      canonical(last?.lastSite) !== canonical(actualSite) ||
      last?.destination !== undefined ||
      !last?.exit
    )
      return {
        kind: 'terminal-transition',
        ordinal,
        expected: { transition: { kind: 'title' }, site: expectedSite },
        actual: { transition: last?.finish, site: observed },
      };
    const actual = boundary(last.exit);
    const expected = tape.destinationState;
    const fields = Object.keys(expected).filter(
      (key) => canonical(expected[key]) !== canonical(actual[key]),
    );
    if (fields.length)
      return {
        kind: 'terminal-exit',
        ordinal,
        visit: tape.route[ordinal],
        expected: Object.fromEntries(fields.map((key) => [key, expected[key]])),
        actual: Object.fromEntries(fields.map((key) => [key, actual[key]])),
      };
  }
  return null;
}

function repeatsStoryVisit(tape) {
  const stories = tape.route
    .slice(0, storyVisitCount(tape))
    .map(({ file }) => file);
  return new Set(stories).size !== stories.length;
}

async function checkedBytes(source) {
  const contents = await readFile(source.path);
  assert.equal(
    hash(contents),
    source.sha256,
    `Evidence changed at ${source.path}`,
  );
  return contents;
}

async function withVisitStarts(tape, source) {
  if (tape.visitStarts !== undefined || !repeatsStoryVisit(tape)) return tape;
  const receipt = JSON.parse(
    await readFile(join(dirname(source.path), 'capture.json')),
  );
  assert.deepEqual(
    receipt.tape,
    source,
    'Godot receipt names a different tape',
  );
  const events = (await checkedBytes(receipt.trace))
    .toString('utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  const entries = events.flatMap((row, ordinal) =>
    row.kind === 'state' && row.data.checkpoint === 'scenario-entry'
      ? [{ file: row.scenario, index: row.data.details.index, ordinal }]
      : [],
  );
  assert.deepEqual(
    entries.map(({ file, index }) => ({ file, index })),
    tape.route,
    'Godot trace has a different route',
  );
  for (const rows of [
    tape.waits,
    tape.choiceResults ?? [],
    tape.trainingResults ?? [],
  ])
    for (const { eventOrdinal, ...row } of rows)
      assert.deepEqual(
        events[eventOrdinal],
        row,
        'Godot tape row differs from its trace',
      );
  return { ...tape, visitStarts: entries.map(({ ordinal }) => ordinal) };
}

export async function profileAutosave(save) {
  const database = await new Promise((done, fail) => {
    const request = globalThis.indexedDB.open('xingai.campaign-slots', 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore('slots', { keyPath: 'slot' });
    request.onsuccess = () => done(request.result);
    request.onerror = () => fail(request.error);
  });
  try {
    return await new Promise((done, fail) => {
      const transaction = database.transaction(
        'slots',
        save ? 'readwrite' : 'readonly',
      );
      const store = transaction.objectStore('slots');
      const read = store.getAll();
      let result;
      read.onsuccess = () => {
        result = read.result;
        if (save && result.length === 0) store.add({ slot: -1, ...save });
      };
      transaction.oncomplete = () => done(result);
      transaction.onabort = () => fail(transaction.error);
    });
  } finally {
    database.close();
  }
}

export async function primeNativeAutosave(evaluate, save) {
  const access = (row) =>
    evaluate(`(${profileAutosave})(${row ? JSON.stringify(row) : ''})`);
  assert.deepEqual(
    await access(save),
    [],
    'Temporary profile already had slots',
  );
  assert.deepEqual(await access(), [{ slot: -1, ...save }]);
}

function screenState() {
  const { document } = globalThis;
  const segment = globalThis.xingaiEvidence.at(-1);
  if (!segment) return;
  const { id: file, index, idleCount, faults, waits, lastSite } = segment;
  const phase = document.documentElement.dataset.xingaiPhase;
  const window = globalThis.xingaiPlayerWindow(file, true);
  const label = document.querySelector('[data-xingai-label="chapter"]');
  const controls = [
    ...document.querySelectorAll('[data-xingai-window-modal="sortie"] button'),
  ];
  return {
    file,
    index,
    idleCount,
    phase,
    window,
    lastSite,
    visitCount: globalThis.xingaiEvidence.length,
    waitCount: waits.length,
    wait: waits.at(-1),
    faults,
    entrySaved: Boolean(segment.entrySave),
    terminalTransition: phase === 'title' ? segment.finish : undefined,
    chapter: label && {
      text: label.textContent,
      fading: label
        .getAnimations()
        .some(({ playState }) => playState === 'running'),
    },
    sortie: controls.length > 0,
    selected: [
      ...document.querySelectorAll('[data-xingai-sortie-selected]'),
    ].map(({ dataset }) => Number(dataset.xingaiSortieSelected)),
  };
}

export function observeStoryDialogueClicks() {
  const { document } = globalThis;
  const presses = new WeakMap();
  const clicks = [];
  globalThis.xingaiStoryDialogueClicks = clicks;
  const advanceButton = (event) =>
    event.isTrusted && event.button === 0
      ? event.target.closest('button[data-xingai-advance]')
      : undefined;
  document.addEventListener(
    'pointerdown',
    (event) => {
      const button = advanceButton(event);
      if (
        !button?.closest(
          '[data-xingai-wait="dialogue"], [data-xingai-wait="dialogue-three"]',
        ) ||
        document
          .elementFromPoint(event.clientX, event.clientY)
          ?.closest('button') !== button
      )
        return;
      const segments = globalThis.xingaiEvidence;
      const segment = segments.at(-1);
      const window = globalThis.xingaiPlayerWindow(segment.id, true);
      if (!window || window.targets[0]?.hit !== 0) return;
      presses.set(button, {
        segment,
        window,
        visitOrdinal: segments.length - 1,
        waitCount: segment.waits.length,
      });
    },
    true,
  );
  document.addEventListener(
    'click',
    (event) => {
      const button = advanceButton(event);
      const press = button && presses.get(button);
      if (!press) return;
      presses.delete(button);
      const { segment, window, visitOrdinal, waitCount } = press;
      segment.windows.push({ ...window, hit: 0 });
      clicks.push({
        visitOrdinal,
        waitCount,
        location: window.location,
        ready: window.ready,
      });
    },
    true,
  );
  document.addEventListener(
    'pointercancel',
    (event) => {
      const button = event.target.closest('button[data-xingai-advance]');
      if (button) presses.delete(button);
    },
    true,
  );
}

function canvasPoint(logical) {
  const { document } = globalThis;
  const rect = document.getElementById('GameCanvas').getBoundingClientRect();
  const scale = Math.min(rect.width / 640, rect.height / 480);
  const x = rect.x + rect.width / 2 + (logical[0] - 320) * scale;
  const y = rect.y + rect.height / 2 + (logical[1] - 240) * scale;
  const hit = document.elementFromPoint(x, y);
  return hit?.id === 'GameCanvas' && { x, y };
}

async function terminalTitleFrame() {
  const { document, System } = globalThis;
  const { xingaiPhase: phase, xingaiEndings } =
    document.documentElement.dataset;
  if (phase !== 'title' || xingaiEndings === undefined) return;
  const canvas = document.getElementById('GameCanvas');
  const rect = canvas.getBoundingClientRect();
  if (
    !rect.width ||
    !rect.height ||
    document.activeElement !== canvas ||
    document.querySelector('dialog[open]')
  )
    return;
  const { director, Sprite } = await System.import('cc');
  const findArtwork = (node) => {
    if (node.activeInHierarchy && node.name === 'Title Artwork') return node;
    for (const child of node.children) {
      const artwork = findArtwork(child);
      if (artwork) return artwork;
    }
  };
  const artwork = findArtwork(director.getScene());
  const controls = ['new-game', 'load', 'settings', 'exit'];
  if (
    !['Background', ...controls].every((name) => {
      const node = artwork?.getChildByName(name);
      const sprite = node?.getComponent(Sprite);
      return node?.activeInHierarchy && sprite?.enabled && sprite.spriteFrame;
    })
  )
    return;
  return {
    phase,
    endings: Number(xingaiEndings),
    canvas: { width: rect.width, height: rect.height, focused: true },
    controls,
  };
}

function controlPoint(selector, index) {
  const { document } = globalThis;
  const button = document.querySelectorAll(selector)[index];
  if (!button || button.disabled) return;
  const rect = button.getBoundingClientRect();
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  if (button === document.elementFromPoint(x, y)?.closest('button'))
    return {
      x,
      y,
      label: button.getAttribute('aria-label') ?? button.innerText,
    };
}

export function trainingPoint(command, logical) {
  const { document } = globalThis;
  const buttons = document.querySelectorAll(
    '[data-xingai-training-command]:enabled',
  );
  const button = [...buttons].find(
    (node) => node.dataset.xingaiTrainingCommand === command,
  );
  if (!button) return;
  const canvas = document.getElementById('GameCanvas').getBoundingClientRect();
  const scale = Math.min(canvas.width / 640, canvas.height / 480);
  const x = canvas.x + canvas.width / 2 + (logical[0] - 320) * scale;
  const y = canvas.y + canvas.height / 2 + (logical[1] - 240) * scale;
  if (document.elementFromPoint(x, y)?.closest('button') === button)
    return { x, y, label: button.innerText };
}

export function campWindow(action, person, logical) {
  const { document, xingaiEvidence } = globalThis;
  const active = xingaiEvidence.at(-1);
  const modal = document.querySelector('[data-xingai-window-modal="sortie"]');
  const toolbar = document.querySelector(
    '[data-xingai-sortie-toolbar]:not([hidden])',
  );
  const opening = action === 'sortie-open';
  if (!active.idle || (opening ? !toolbar || modal : !modal)) return;
  const nodes = opening
    ? [toolbar]
    : [
        ...modal.querySelectorAll(
          '[data-xingai-sortie-candidate], [data-xingai-sortie-confirm]',
        ),
      ];
  const hit = nodes.findIndex((node) =>
    action === 'sortie-select'
      ? node.dataset.xingaiSortieCandidate === String(person)
      : opening || node.hasAttribute('data-xingai-sortie-confirm'),
  );
  if (!nodes[hit] || nodes[hit].disabled) return;
  const [width, height] = active.viewport;
  const canvas = document.getElementById('GameCanvas').getBoundingClientRect();
  const scale = Math.min(canvas.width / width, canvas.height / height);
  const originX = canvas.x + (canvas.width - width * scale) / 2;
  const originY = canvas.y + (canvas.height - height * scale) / 2;
  const x = originX + logical[0] * scale;
  const y = originY + logical[1] * scale;
  const target = nodes[hit].getBoundingClientRect();
  if (
    x < target.x ||
    x >= target.right ||
    y < target.y ||
    y >= target.bottom ||
    nodes[hit] !== document.elementFromPoint(x, y)?.closest('button')
  )
    return;
  const bounds = (node) => {
    const rect = node.getBoundingClientRect();
    return [
      (rect.x - originX) / scale,
      (rect.y - originY) / scale,
      rect.width / scale,
      rect.height / scale,
    ];
  };
  const targets = nodes.map((node) => {
    const candidate = node.dataset.xingaiSortieCandidate;
    return {
      action: opening
        ? 'sortie-open'
        : candidate === undefined
          ? 'sortie-confirm'
          : 'sortie-select',
      bounds: bounds(node),
      label: opening
        ? node.title
        : (node.getAttribute('aria-label') ?? node.innerText),
      enabled: !node.disabled,
      ...(candidate !== undefined && { person: Number(candidate) }),
    };
  });
  const roster = modal?.querySelector('[data-xingai-sortie-roster]');
  const lineup = modal?.querySelector('[data-xingai-sortie-lineup]');
  if (!opening && (!roster || !lineup)) return;
  return {
    point: {
      x,
      y,
      label: targets[hit].label,
      logical: [(x - originX) / scale, (y - originY) / scale],
    },
    location: {
      file: `${active.id}.eex`,
      scene: active.idle.activeScene,
      section: null,
      instruction: null,
    },
    after: active.events.length,
    viewport: active.viewport,
    boxes: (opening ? [toolbar] : [modal, roster, lineup]).map(bounds),
    camp: {
      hit,
      targets,
      roster: opening
        ? {}
        : {
            selected: [
              ...lineup.querySelectorAll('[data-xingai-sortie-selected]'),
            ].map((node) => Number(node.dataset.xingaiSortieSelected)),
            maximum: lineup.children.length,
          },
    },
  };
}

export function equipmentWindow(action, details, logical) {
  const { document, xingaiEvidence } = globalThis;
  const active = xingaiEvidence.at(-1);
  if (!active?.idle) return;
  const modal = document.querySelector('[data-xingai-party-mode="equipment"]');
  const opening = action === 'equipment-open';
  if (opening ? modal : !modal) return;
  const select = modal?.querySelector('[data-xingai-equipment-person] select');
  const worn = modal?.querySelector(
    `[data-xingai-equipment-slot="${details.equipmentSlot ?? 2}"]`,
  );
  const equipping = action === 'equipment-equip';
  const scrolling = action === 'equipment-scroll';
  if (equipping && (select?.value !== String(details.person) || !worn)) return;
  const rows = modal?.querySelector('[data-xingai-warehouse-rows]');
  let warehouse;
  let wheel;
  if (rows && (scrolling || equipping)) {
    const rowHeight = parseFloat(
      globalThis.getComputedStyle(rows).getPropertyValue('--warehouse-row'),
    );
    const { scrollTop, clientHeight, childElementCount: rowCount } = rows;
    const visibleRows = Math.floor(clientHeight / rowHeight);
    const maximum = Math.max(0, rows.scrollHeight - clientHeight);
    const atBottom = scrollTop === maximum;
    const top = atBottom
      ? Math.max(0, rowCount - visibleRows)
      : scrollTop / rowHeight;
    if (!Number.isInteger(top)) return;
    if (scrolling) {
      if (
        select?.value !== String(details.person) ||
        top !== details.top ||
        rowCount !== details.rowCount ||
        visibleRows !== details.visibleRows
      )
        return;
      const nextTop = Math.max(
        0,
        Math.min(top + 3 * details.direction, rowCount - visibleRows),
      );
      wheel = {
        top,
        deltaY: Math.min(maximum, nextTop * rowHeight) - scrollTop,
      };
    } else if (top * rowHeight !== scrollTop) {
      warehouse = {
        top,
        rowCount,
        visibleRows,
        scrollTop,
        rowHeight,
        clientHeight,
      };
    }
  } else if (scrolling) {
    return;
  }
  const step = { 'equipment-next': 1, 'equipment-previous': -1 }[action];
  if (
    step &&
    select?.options[select.selectedIndex + step]?.value !==
      String(details.person)
  )
    return;
  let node;
  if (opening) {
    node = document.querySelector(
      '[data-xingai-equipment-toolbar]:not([hidden])',
    );
  } else if (equipping) {
    node = modal.querySelector(
      `[data-xingai-warehouse-slot="${details.warehouseSlot}"]`,
    );
  } else if (scrolling) {
    node = rows;
  } else if (step) {
    const label = step === 1 ? '下一武将' : '上一武将';
    node = [...modal.querySelectorAll('button')].find(
      (button) => button.innerText === label,
    );
  } else {
    node = modal.querySelector('[data-xingai-party-done]');
  }
  if (!node || node.disabled || (equipping && node.innerText !== details.name))
    return;
  const target = node.getBoundingClientRect();
  const [width, height] = active.viewport;
  const canvas = document.getElementById('GameCanvas').getBoundingClientRect();
  const scale = Math.min(canvas.width / width, canvas.height / height);
  const left = canvas.x + (canvas.width - width * scale) / 2;
  const top = canvas.y + (canvas.height - height * scale) / 2;
  const targetWidth = scrolling ? rows.clientWidth * scale : target.width;
  const candidates = [
    ...(logical ? [[left + logical[0] * scale, top + logical[1] * scale]] : []),
    [target.x + targetWidth / 2, target.y + target.height / 2],
  ];
  const point = candidates.find(([x, y]) => {
    if (
      x < target.x ||
      x >= target.x + targetWidth ||
      y < target.y ||
      y >= target.y + target.height
    )
      return false;
    const hit = document.elementFromPoint(x, y);
    return scrolling
      ? hit?.closest('[data-xingai-warehouse-rows]') === rows
      : hit?.closest('button') === node;
  });
  if (!point) return;
  const [x, y] = point;
  const bounds = [
    (target.x - left) / scale,
    (target.y - top) / scale,
    targetWidth / scale,
    target.height / scale,
  ];
  const label = scrolling ? '' : opening ? node.title : node.innerText;
  return {
    point: { x, y, label, logical: [(x - left) / scale, (y - top) / scale] },
    location: {
      file: `${active.id}.eex`,
      scene: active.idle.activeScene,
      section: null,
      instruction: null,
    },
    after: active.events.length,
    viewport: active.viewport,
    equipment: { action, bounds, label, enabled: true, details },
    ...(wheel && { wheel }),
    ...(warehouse && { warehouse }),
    worn:
      worn?.querySelector?.('[data-xingai-equipment-slot-title]')
        ?.textContent ?? worn?.innerText,
  };
}

export function verifySortieTape({ sortie, decisions }) {
  const selections = decisions.filter(
    ({ action }) => action === 'sortie-select',
  );
  if (!sortie && !selections.length) return;
  assert(sortie, 'Native sortie clicks lack a committed roster');
  assert.deepEqual(
    [...sortie.forced, ...selections.map(({ person }) => person)],
    sortie.selected,
    'Native sortie clicks do not reproduce the committed roster in order',
  );
}

// Entry manifests keep the original engine's sentinel for narrator text.
// Later wait comparisons normalize both sides to the browser's null instead.
export function nativeFirstPayload(payload) {
  return payload.kind === 'dialogue' && payload.speaker === null
    ? { ...payload, speaker: -1 }
    : payload;
}

const verificationStrides = new Map([
  ['half', 2],
  ['quarter', 4],
  ['eighth', 8],
]);

export function storyVerification(readDialogueClicks, screenshot, testMode) {
  const stride = verificationStrides.get(testMode) ?? 1;
  const counts = {
    dialogueClicks: 0,
    dialogueReadbacks: 0,
    verifiedDialogueClicks: 0,
    intermediateScreenshots: 0,
    skippedIntermediateScreenshots: 0,
  };
  const pending = [];
  const flushDialogue = async () => {
    if (!pending.length) return;
    counts.dialogueReadbacks++;
    const observations = await readDialogueClicks(
      pending.map(({ index }) => index),
    );
    for (const [i, { input, waitCount }] of pending.entries()) {
      const observed = observations[i];
      assert(
        observed &&
          observed.visitOrdinal === input.visitOrdinal &&
          observed.waitCount === waitCount &&
          sameSite(input.location, observed.location),
        `Physical dialogue click did not reach ${JSON.stringify(input.location)}`,
      );
      input.action = observed.ready ? 'advance_text' : 'reveal_text';
      input.ready = observed.ready;
      counts.verifiedDialogueClicks++;
    }
    pending.length = 0;
  };
  return {
    counts,
    async dialogue(input, waitCount) {
      pending.push({ index: counts.dialogueClicks++, input, waitCount });
      if (pending.length === stride) await flushDialogue();
    },
    flushDialogue,
    async intermediateScreenshot(name) {
      const occurrence =
        counts.intermediateScreenshots +
        counts.skippedIntermediateScreenshots +
        1;
      if (occurrence % stride !== 0) {
        counts.skippedIntermediateScreenshots++;
        return;
      }
      await screenshot(name);
      counts.intermediateScreenshots++;
    },
  };
}

async function run(
  { send, evaluate, errors },
  url,
  output,
  entry,
  tape,
  save,
  result,
  metrics,
) {
  await send('Runtime.enable');
  await send('Page.enable');
  await metrics?.install();
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: watchResources,
  });
  await send('Emulation.setDeviceMetricsOverride', {
    width: 640,
    height: 480,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const call = (fn, ...args) =>
    evaluate(
      `(${fn})(${args.map((arg) => JSON.stringify(arg) ?? 'undefined').join(',')})`,
    );
  const wait = (check, label, timeout = 180_000, interval) =>
    until(
      async () => {
        if (errors.length) throw new Error(errors.join('\n'));
        return check();
      },
      label,
      timeout,
      interval ?? (verificationStrides.has(result.testMode) ? 20 : undefined),
    );
  const screenshot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const path = join(output, name + '.png');
    const bytes = Buffer.from(data, 'base64');
    await writeFile(path, bytes);
    return { path, sha256: hash(bytes) };
  };
  const { testMode } = result;
  const verification = storyVerification(
    testMode
      ? (indices) =>
          evaluate(
            `${JSON.stringify(indices)}.map(index => xingaiStoryDialogueClicks[index])`,
          )
      : async ([index]) => [
          await evaluate(`xingaiStoryDialogueClicks[${index}]`),
        ],
    screenshot,
    testMode,
  );
  if (testMode) result.verification = verification.counts;
  const dispatchMouse = (type, { x, y }) =>
    send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      ...(type !== 'mouseMoved' && { button: 'left', clickCount: 1 }),
    });
  const clickInput = (action, { x, y, label }, details) => ({
    ordinal: result.inputs.length,
    action,
    x,
    y,
    label,
    ...details,
  });
  const click = async (action, point, details = {}) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await dispatchMouse(type, point);
    result.inputs.push(clickInput(action, point, details));
  };
  const control = async (action, selector, index = 0, details) =>
    click(
      action,
      await wait(() => call(controlPoint, selector, index), action),
      details,
    );

  await send('Page.navigate', { url: url.href });
  metrics?.start();
  const title = "document.documentElement?.dataset.xingaiPhase === 'title'";
  const intro = await wait(
    () =>
      evaluate(`(${title}) ? 'title' :
    document.querySelector('[data-xingai-intro]') && 'intro'`),
    'intro or title',
  );
  if (intro === 'intro') {
    const skip = await wait(async () => {
      if (await evaluate(title)) return 'title';
      return call(controlPoint, '[data-xingai-intro] button:last-of-type', 0);
    }, 'intro skip control');
    if (skip !== 'title') await click('skip_intro', skip);
  }
  await wait(() => evaluate(title), 'title');
  await primeNativeAutosave(evaluate, save);
  await call(observeSessionEvidence, {
    entrySaves: true,
    observeStoryActors: true,
  });
  await call(observeStoryDialogueClicks);
  const load = await wait(() => call(canvasPoint, [520, 170]), 'title load');
  await click('title-load', load);
  await control('continue-autosave', `${picker} [data-xingai-slot="-1"]`, 0, {
    row: 0,
  });
  assert.deepEqual(
    boundary(
      await wait(
        () => evaluate('globalThis.xingaiEvidence?.[0]?.entry'),
        'verified story entry',
      ),
    ),
    tape.initialState,
  );
  const expectedWait = entry.firstWait ?? tape.firstWait;
  const automatic = tape.automaticBeforeFirstWait ?? 0;
  const terminal = tape.destination.kind === 'terminal-title';
  if (expectedWait === null) {
    assert.equal(
      automatic,
      storyVisitCount(tape),
      'No first story wait on an interactive route',
    );
    result.firstWait = null;
  } else {
    assert.equal(expectedWait.visitOrdinal ?? 0, automatic);
    const first = await wait(async () => {
      const current = await call(screenState);
      if (current?.faults.length) throw new Error(current.faults.join('\n'));
      if (
        !current?.window?.targets.some(({ hit }) => hit >= 0) ||
        !current.wait
      )
        return;
      assert.equal(
        current.visitCount - 1,
        automatic,
        'First input appeared in the wrong story visit',
      );
      assert.equal(
        current.wait.location.file,
        tape.route[automatic].file + '.eex',
      );
      return current.wait;
    }, 'first story wait');
    const { scene, section, instruction } = first.location;
    let payload = first.request.payload;
    if (payload.kind === 'training-command') {
      const observed = normalizeWait(first.location, payload);
      delete observed.location;
      payload = observed;
    }
    result.firstWait = {
      ...(automatic && { visitOrdinal: automatic }),
      scene,
      section,
      instruction,
      payload: nativeFirstPayload(payload),
    };
    assert.deepEqual(
      result.firstWait,
      expectedWait,
      'Initial native-load wait differs',
    );
    await verification.intermediateScreenshot('first-wait');
  }

  let decision = 0;
  let setupPicked = false;
  let previous;
  let chapterClicked = false;
  const chapterInputs = new Set();
  const budget = tape.inputs.length * 2 + 30;
  for (let n = 0; n < budget; n++) {
    const next = tape.decisions[decision];
    const state = await wait(
      async () => {
        const current = await call(screenState);
        if (!current) return;
        if (current.faults.length) throw new Error(current.faults.join('\n'));
        const expected = tape.route[current.visitCount - 1];
        assert.deepEqual(
          visit({ id: current.file, index: current.index }),
          expected,
          `Unexpected visit ${current.visitCount - 1}`,
        );
        if (terminal && current.phase === 'title') {
          assert.equal(current.visitCount, tape.route.length);
          assert.deepEqual(current.terminalTransition, { kind: 'title' });
          return current;
        }
        if (!terminal && current.visitCount === tape.route.length)
          return current.entrySaved && current;
        if (current.visitCount - 1 < automatic) {
          assert(
            current.phase !== 'idle' &&
              !current.sortie &&
              !current.window?.targets.some(({ hit }) => hit >= 0),
            'Unexpected input during an automatic story visit',
          );
          return;
        }
        if (current.sortie || current.phase === 'idle') return current;
        if (!current.chapter || current.chapter.fading) chapterClicked = false;
        if (current.chapter && !current.chapter.fading && !chapterClicked) {
          const location = current.wait?.location;
          const input = tape.inputs.find(
            (row) =>
              row.data.action === 'advance_text' &&
              !chapterInputs.has(row.data.ordinal) &&
              sameSite(site(row), location),
          );
          if (input) return { ...current, chapterInput: input.data };
        }
        if (!current.window?.targets.some(({ hit }) => hit >= 0)) return;
        if (setupPicked && current.window.selected !== next?.row) return;
        const signature = canonical([
          current.visitCount,
          current.waitCount,
          current.window,
          setupPicked,
        ]);
        if (signature !== previous) return { ...current, signature };
      },
      'story input or stage entry',
      undefined,
      8,
    );
    if (
      state.visitCount === tape.route.length &&
      (!terminal || state.phase === 'title')
    ) {
      await verification.flushDialogue();
      assert.equal(
        decision,
        tape.decisions.length,
        'Unplayed decisions at destination',
      );
      if (tape.sortie)
        assert.deepEqual(
          await evaluate(
            'xingaiEvidence.flatMap(({ sorties }) => sorties.map(({ data }) => data))',
          ),
          [tape.sortie],
          'Actual committed sortie differs',
        );
      const equipment = equipmentResults(tape);
      if (equipment.length)
        assert.deepEqual(
          await evaluate(
            'xingaiEvidence.flatMap(({ equipmentResults }) => equipmentResults ?? [])',
          ),
          equipment.map((row) => ({ location: site(row), data: row.data })),
          'Actual committed equipment differs',
        );
      if (terminal) {
        const { finish, exitSite, exit } = await evaluate(
          'xingaiEvidence.at(-1)',
        );
        assert(exit, 'Missing terminal exit snapshot');
        assert.equal(exitSite?.operation, tape.destination.operation);
        assert(
          sameSite(site(tape.terminal.exit), {
            ...exitSite,
            instruction: exitSite.pc,
          }),
        );
        const frame = await wait(
          () => call(terminalTitleFrame),
          'visible title artwork',
        );
        await evaluate(
          'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
        );
        const image = await screenshot('terminal-title');
        const settings = '[data-xingai-title-settings][open]';
        const button = await wait(
          () => call(canvasPoint, [520, 238]),
          'title settings button',
        );
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
          await dispatchMouse(type, button);
        const cancel = await wait(
          () =>
            call(controlPoint, settings + ' [data-xingai-settings-cancel]', 0),
          'title settings dialog opened by the rendered menu',
        );
        const dialog = await evaluate(
          `document.querySelector('${settings}').getAttribute('aria-label')`,
        );
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
          await dispatchMouse(type, cancel);
        await wait(
          () => call(terminalTitleFrame),
          'title usable after closing settings',
        );
        assert.equal(
          await evaluate('xingaiEvidence.length'),
          tape.route.length,
        );
        result.terminal = {
          transition: finish,
          exitSite,
          title: { ...frame, settings: { button, dialog, cancel } },
          screenshot: image,
        };
        return;
      }
      const checkpoint = await evaluate('xingaiEvidence.at(-1).entrySave');
      const native = await wait(async () => {
        const records = await call(profileAutosave);
        return (
          records.length === 1 &&
          JSON.parse(records[0].summary).scenario === state.index &&
          records[0].body === checkpoint.body &&
          records[0].summary === checkpoint.summary &&
          records[0]
        );
      }, 'persisted destination autosave');
      metrics?.saved(native);
      result.destinationAutosave = await saveFiles(output, native);
      await screenshot('destination');
      return;
    }
    previous = state.signature;
    const details = { file: state.file, visitOrdinal: state.visitCount - 1 };
    if (state.chapterInput) {
      const { ordinal, logical } = state.chapterInput;
      const point = await wait(
        () => call(canvasPoint, logical),
        'chapter title input',
      );
      await click(
        'advance_text',
        { ...point, label: state.chapter.text },
        {
          ...details,
          kind: 'chapter-title',
          location: state.wait.location,
          ready: true,
        },
      );
      chapterInputs.add(ordinal);
      chapterClicked = true;
      continue;
    }
    if (state.sortie || state.phase === 'idle') {
      assert(next?.scenario === state.file, 'Unplanned story idle or sortie');
      if (!state.sortie && next.action.startsWith('equipment-')) {
        const equipping = next.action === 'equipment-equip';
        const scrolling = next.action === 'equipment-scroll';
        const selecting = ['equipment-next', 'equipment-previous'].includes(
          next.action,
        );
        const equipment = equipping
          ? {
              person: next.person,
              item: next.item,
              warehouseSlot: next.warehouseSlot,
              ...(next.equipmentSlot !== undefined && {
                equipmentSlot: next.equipmentSlot,
              }),
              name: next.name,
            }
          : scrolling
            ? {
                person: next.person,
                direction: next.direction,
                top: next.top,
                rowCount: next.rowCount,
                visibleRows: next.visibleRows,
              }
            : selecting
              ? { person: next.person }
              : {};
        const observed = await wait(
          () => call(equipmentWindow, next.action, equipment, next.logical),
          next.action,
        );
        const { point, worn, wheel, ...measurement } = observed;
        assert(
          sameSite(site(next), measurement.location),
          'Equipment input reached the wrong scene',
        );
        let equipmentFrame = '';
        if (equipping) {
          if (next.equipmentSlot !== undefined) {
            const ordinal = await evaluate(
              'xingaiEvidence.flatMap(({ equipmentResults }) => equipmentResults ?? []).length + 1',
            );
            equipmentFrame = `-${String(ordinal).padStart(2, '0')}`;
          }
          assert(
            !worn.endsWith(` · ${next.name}`),
            'Requested accessory was already worn',
          );
          await verification.intermediateScreenshot(
            `equipment-before${equipmentFrame}`,
          );
        }
        const inputOrdinal = result.inputs.length;
        const input = {
          ...details,
          ...equipment,
          location: measurement.location,
          logical: point.logical,
          ready: true,
        };
        if (scrolling) {
          const { deltaY } = wheel;
          assert.equal(
            Math.sign(deltaY),
            next.direction,
            'Warehouse wheel direction differs',
          );
          await dispatchMouse('mouseMoved', point);
          await send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: point.x,
            y: point.y,
            deltaX: 0,
            deltaY,
          });
          result.inputs.push(
            clickInput(next.action, point, {
              ...input,
              event: 'wheel',
              deltaY,
            }),
          );
          const top = Math.max(
            0,
            Math.min(
              next.top + 3 * next.direction,
              next.rowCount - next.visibleRows,
            ),
          );
          const settled = await wait(
            () =>
              call(
                equipmentWindow,
                next.action,
                { ...equipment, top },
                next.logical,
              ),
            'warehouse wheel response',
          );
          assert(
            sameSite(measurement.location, settled.location),
            'Warehouse wheel moved to a different scene',
          );
          measurement.scrollResult = { top: settled.wheel.top };
        }
        await evaluate(
          `(xingaiEvidence.at(-1).equipmentWindows ??= []).push(${JSON.stringify(
            {
              ...measurement,
              inputOrdinal,
            },
          )})`,
        );
        if (!scrolling) await click(next.action, point, input);
        if (equipping) {
          await wait(
            () =>
              evaluate(`(() => {
              const modal = document.querySelector('[data-xingai-party-mode="equipment"]');
              return modal?.querySelector('[data-xingai-equipment-person] select')?.value === ${JSON.stringify(String(next.person))}
                && modal?.querySelector('[data-xingai-equipment-slot="${next.equipmentSlot ?? 2}"] [data-xingai-equipment-slot-title]')?.textContent.endsWith(${JSON.stringify(` · ${next.name}`)})
                && !modal.querySelector('[data-xingai-warehouse-slot="${next.warehouseSlot}"]')?.innerText.includes(${JSON.stringify(next.name)});
            })()`),
            'warehouse item equipped',
          );
          await evaluate(
            `(xingaiEvidence.at(-1).equipmentResults ??= []).push(${JSON.stringify(
              {
                location: measurement.location,
                data: equipment,
              },
            )})`,
          );
          await verification.intermediateScreenshot(
            `equipment-after${equipmentFrame}`,
          );
        } else if (selecting) {
          await wait(
            () =>
              evaluate(
                `document.querySelector('[data-xingai-equipment-person] select')?.value === ${JSON.stringify(String(next.person))}`,
              ),
            'equipment recipient selected',
          );
        } else if (!scrolling) {
          await wait(
            () =>
              evaluate(
                `Boolean(document.querySelector('[data-xingai-party-mode="equipment"]')) === ${next.action === 'equipment-open'}`,
              ),
            'equipment dialog response',
          );
        }
        decision++;
        continue;
      }
      if (state.sortie) {
        assert(
          ['sortie-select', 'sortie-confirm'].includes(next.action),
          'Unexpected action in sortie picker',
        );
        if (next.action === 'sortie-confirm') {
          assert.deepEqual(state.selected, tape.sortie.selected);
          await verification.intermediateScreenshot('sortie-selected');
        }
      } else {
        assert(
          ['story-actor', 'sortie-open'].includes(next.action),
          'Story idle before next planned interaction',
        );
        const idleSite = await evaluate('xingaiEvidence.at(-1).idle');
        assert.equal(idleSite?.activeScene, next.scene);
        await wait(async () => {
          const current = await call(screenState);
          return !current.window || current.window.kind === 'sortie-open';
        }, 'camp ready');
      }
      if (next.action === 'story-actor') {
        const ordinal = await evaluate(
          'xingaiEvidence.at(-1).actorClicks?.length ?? 0',
        );
        const point = await wait(
          () => call(canvasPoint, next.logical),
          'story actor on canvas',
        );
        await click(next.action, point, {
          ...details,
          scene: next.scene,
          person: next.person,
          ready: true,
          logical: next.logical,
        });
        const observed = await wait(
          () =>
            evaluate(
              `xingaiEvidence[${state.visitCount - 1}].actorClicks?.[${ordinal}]`,
            ),
          'camp actor hit',
        );
        assert.equal(
          observed.actor?.person,
          next.person,
          'Camp click reached the wrong actor',
        );
        assert.deepEqual(
          observed.logical,
          next.logical,
          'Camp click reached the wrong logical point',
        );
        assert.equal(
          observed.location.scene,
          next.scene,
          'Camp click reached the wrong scene',
        );
      } else {
        const observed = await wait(
          () => call(campWindow, next.action, next.person, next.logical),
          next.action,
        );
        const { point, ...measurement } = observed;
        await evaluate(
          `(xingaiEvidence.at(-1).campWindows ??= []).push(${JSON.stringify({
            ...measurement,
            inputOrdinal: result.inputs.length,
          })})`,
        );
        await click(next.action, point, {
          ...details,
          location: measurement.location,
          logical: point.logical,
          ready: true,
          person: next.person,
        });
        if (next.action === 'sortie-select') {
          const expected = [...state.selected, next.person];
          const actual = await wait(async () => {
            const current = await call(screenState);
            return current?.sortie &&
              current.selected.length === expected.length
              ? current.selected
              : undefined;
          }, 'sortie selection committed');
          assert.deepEqual(
            actual,
            expected,
            'Browser added a different sortie candidate',
          );
        }
      }
      decision++;
      if (!state.sortie)
        await wait(async () => {
          const current = await call(screenState);
          return (
            current?.sortie ||
            current?.phase !== 'idle' ||
            current.idleCount !== state.idleCount
          );
        }, 'camp interaction response');
      continue;
    }
    const window = state.window;
    const { kind, location, ready } = window;
    if (kind === 'training-command') {
      assert(
        next?.action === kind && sameSite(site(next), location),
        `Unplanned training input at ${JSON.stringify(location)}`,
      );
      assert.equal(
        state.wait.request.payload.state.round,
        next.round,
        'Training round differs',
      );
      const hit = window.trainingControls.findIndex(
        ({ command, enabled }) => enabled && command === next.command,
      );
      assert.notEqual(
        hit,
        -1,
        `Training command ${next.command} is unavailable`,
      );
      const point = await call(trainingPoint, next.command, next.logical);
      assert(point, `Native training click did not hit ${next.command}`);
      assert.equal(point.label, next.label, 'Training control label differs');
      await evaluate(
        `xingaiEvidence.at(-1).windows.push(${JSON.stringify({ ...window, hit })})`,
      );
      await click(kind, point, {
        ...details,
        kind,
        location,
        ready,
        command: next.command,
        round: next.round,
        logical: next.logical,
      });
      decision++;
      continue;
    }
    const interactive = ['choice', 'yes-no'].includes(kind);
    let target = 0;
    let action = ready
      ? kind === 'caption'
        ? 'advance_popup'
        : 'advance_text'
      : 'reveal_text';
    let label;
    if (interactive) {
      assert(
        next && sameSite(site(next), location),
        `Unplanned ${kind} at ${JSON.stringify(location)}`,
      );
      const row = next.row;
      if (kind === 'choice') {
        const control = storyChoiceControl(
          window,
          next.action,
          row,
          setupPicked,
        );
        ({ target, action } = control);
        setupPicked = action === 'setup-option';
        if (control.commit) decision++;
        label = window.lines[row];
        assert.equal(
          choiceLabel(label ?? ''),
          nativeChoiceLabel(next.label),
          `Choice label at ${JSON.stringify(location)}`,
        );
      } else {
        assert.equal(next.action, 'confirm_dialog');
        action = 'confirm_dialog';
        target = row;
        label = window.buttonLabels[row];
        assert.equal(label, next.button);
        decision++;
      }
    }
    const point = window.targets[target];
    assert.equal(
      point?.hit,
      target,
      `Control not clickable at ${JSON.stringify(location)}`,
    );
    if (kind === 'dialogue' || kind === 'dialogue-three') {
      await Promise.all([
        dispatchMouse('mousePressed', point),
        dispatchMouse('mouseReleased', point),
      ]);
      const input = clickInput(undefined, point, {
        ...details,
        kind,
        location,
      });
      await verification.dialogue(input, state.waitCount);
      result.inputs.push(input);
      continue;
    }
    await evaluate(
      `xingaiEvidence.at(-1).windows.push(${JSON.stringify({ ...window, hit: point.hit })})`,
    );
    await click(
      action,
      { ...point, label },
      {
        ...details,
        kind,
        location,
        ready,
        ...(interactive && { row: next.row }),
        ...(kind === 'yes-no' && { logical: point.logical }),
      },
    );
  }
  throw new Error('Exceeded connected story input budget');
}

export async function saveFiles(folder, { body, summary }) {
  await mkdir(folder, { recursive: true });
  return Object.fromEntries(
    await Promise.all(
      files.map(async (name, index) => {
        const text = [body, summary][index];
        const path = join(folder, name);
        await writeFile(path, text);
        return [name, { path, sha256: hash(text) }];
      }),
    ),
  );
}

async function main(entryFile, tapeFile, output, measure = false) {
  assert(
    entryFile && tapeFile && output,
    'Usage: node tools/xingai/browser/connected-story.mjs [--metrics] ENTRY TAPE OUTPUT',
  );
  output = resolve(output);
  const build = resolve(
    process.env.XINGAI_WEB_BUILD ?? join(root, 'build/xingai-web'),
  );
  const url = new URL(
    process.env.XINGAI_BROWSER_URL ?? 'http://127.0.0.1:18835/',
  );
  async function load(path) {
    const full = resolve(path);
    const bytes = await readFile(full);
    return {
      data: JSON.parse(bytes),
      source: { path: full, sha256: hash(bytes) },
    };
  }
  const [
    { data: entry, source: entrySource },
    { data: tape, source: tapeSource },
  ] = await Promise.all([load(entryFile), load(tapeFile)]);
  assert.deepEqual(tape.entry, entry.visit);
  verifySortieTape(tape);
  assert.deepEqual(tape.route.at(-1), {
    file: tape.destination.file,
    index: tape.destination.index,
  });
  if (tape.destination.kind === 'terminal-title') {
    assert(
      tape.visitStarts,
      'Terminal story tape needs actual visit boundaries',
    );
    assert.equal(tape.intermediate.length + 1, tape.route.length);
  }
  const comparisonTape = await withVisitStarts(tape, tapeSource);
  const save = {};
  for (const [index, name] of files.entries()) {
    const expected = entry.chrome.save[name];
    const bytes = await readFile(expected.path);
    assert.equal(hash(bytes), expected.sha256, 'Native Chrome save changed');
    save[['body', 'summary'][index]] = bytes.toString('utf8');
  }
  const identify = async () => {
    const { stdout } = await promisify(execFile)(
      'python3',
      ['-m', 'tools.xingai.report', '--identify-build', '--build', build],
      { cwd: root },
    );
    return JSON.parse(stdout).build;
  };
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  const identity = await identify();
  const testMode = process.env.XINGAI_TEST_MODE;
  await withChrome(chrome, async (browser) => {
    const metrics = measure ? campaignMetrics(browser) : undefined;
    const result = {
      build: identity,
      url: url.href,
      browser: browser.version,
      sources: {
        entry: entrySource,
        tape: tapeSource,
        seed: entry.chrome.save,
      },
      inputs: [],
      errors: browser.errors,
      warnings: browser.warnings,
      ...(verificationStrides.has(testMode) && { testMode }),
    };
    try {
      await run(browser, url, output, entry, tape, save, result, metrics);
    } catch (error) {
      result.failure = error.stack;
      result.last = await browser
        .evaluate(`globalThis.xingaiEvidence && (${screenState})()`)
        .catch(() => undefined);
      try {
        const { data } = await browser.send('Page.captureScreenshot', {
          format: 'png',
        });
        await writeFile(
          join(output, 'failure.png'),
          Buffer.from(data, 'base64'),
        );
      } catch (diagnosticError) {
        result.screenshotError = diagnosticError.message;
      }
    } finally {
      if (metrics) {
        const measured = await metrics.finish().catch((error) => ({
          error: error.message,
        }));
        await writeFile(
          join(output, 'metrics.json'),
          JSON.stringify(
            {
              build: identity,
              browser: browser.version,
              complete: Boolean(result.destinationAutosave || result.terminal),
              ...measured,
            },
            null,
            2,
          ) + '\n',
        );
      }
      const count = await browser.evaluate(
        'globalThis.xingaiEvidence?.length ?? 0',
      );
      const segments = [];
      result.segments = [];
      for (let ordinal = 0; ordinal < count; ordinal++) {
        const segment = await browser.evaluate(`xingaiEvidence[${ordinal}]`);
        const prefix = `segment-${ordinal}-${segment.id}`;
        const { entrySave, ...observation } = segment;
        const path = join(output, prefix + '.json');
        const text = JSON.stringify(observation) + '\n';
        await writeFile(path, text);
        result.segments.push({
          ...visit(segment),
          path,
          sha256: hash(text),
          ...(entrySave && {
            entrySave: await saveFiles(
              join(output, 'entries', prefix),
              entrySave,
            ),
          }),
        });
        segments.push(observation);
      }
      result.firstDifference = compare(comparisonTape, segments);
      result.firstInputDifference = compareInputs(tape.inputs, result.inputs);
      try {
        const resources = await browser.evaluate(loadedResources);
        result.servedFiles = await verifyServedExport(resources, build, url);
        assert.deepEqual(
          await identify(),
          identity,
          'Build changed during capture',
        );
      } catch (error) {
        result.failure ??= error.stack;
      }
      await writeFile(
        join(output, 'replay.json'),
        JSON.stringify(result, null, 2) + '\n',
      );
    }
    assert(!result.failure, result.failure);
    process.stdout.write(
      `Chrome reached ${result.segments.map(({ file }) => file).join(' → ')} with ${result.inputs.length} inputs\n`,
    );
  });
}

async function compareCapture(path) {
  const bytes = await readFile(path);
  const replay = JSON.parse(bytes);
  async function checked(source) {
    return JSON.parse(await checkedBytes(source));
  }
  const [tape, segments] = await Promise.all([
    checked(replay.sources.tape),
    Promise.all(replay.segments.map(checked)),
  ]);
  for (const [ordinal, segment] of segments.entries()) {
    const save = replay.segments[ordinal].entrySave;
    if (!save) continue;
    const [encoded, summary] = await Promise.all(
      files.map((name) => checked(save[name])),
    );
    const { checkpoint, memory, random } = JSON.parse(encoded.payload);
    assert.equal(checkpoint.stage.kind, 'entry');
    assert.equal(checkpoint.cursor.id, segment.id);
    assert.equal(summary.scenario, segment.index);
    assert.equal(random.seed, segment.entry.randomSeed);
    assert.deepEqual(
      {
        ranges: memory.ranges,
        heap: memory.heap,
        pages: Object.fromEntries(memory.pages),
      },
      segment.entry.memory,
    );
  }
  const result = {
    replay: { path: resolve(path), sha256: hash(bytes) },
    route: segments.map(visit),
    firstDifference: compare(
      await withVisitStarts(tape, replay.sources.tape),
      segments,
    ),
    firstInputDifference: compareInputs(tape.inputs, replay.inputs),
  };
  if (replay.destinationAutosave) {
    const saved = replay.segments.at(-1).entrySave;
    for (const name of files) {
      assert.equal(replay.destinationAutosave[name].sha256, saved[name].sha256);
      await checked(replay.destinationAutosave[name]);
    }
  }
  if (tape.destination.kind === 'terminal-title') {
    const { terminal } = replay;
    assert(
      !replay.destinationAutosave,
      'Terminal replay unexpectedly recorded a successor save',
    );
    assert.deepEqual(terminal.transition, segments.at(-1).finish);
    assert.deepEqual(terminal.exitSite, segments.at(-1).exitSite);
    assert.equal(terminal.title.phase, 'title');
    assert(
      terminal.title.settings.dialog,
      'Missing observed title settings dialog',
    );
    await checkedBytes(terminal.screenshot);
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  if (args[0] === '--compare') await compareCapture(args[1]);
  else if (args[0] === '--metrics') await main(args[1], args[2], args[3], true);
  else await main(...args);
}
