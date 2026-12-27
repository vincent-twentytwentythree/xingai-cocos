import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import {
  boundary,
  choiceLabel,
  normalizeWait,
  sameSite,
} from './connected-story.mjs';
import { until, withChrome } from './devtools.mjs';
import { readBoard } from './board.mjs';
import {
  battleTestStrides,
  runMainBattle,
  writeMainBattleEvidence,
} from './main-battle.mjs';
import {
  hashServedFile as hash,
  loadedResources,
  verifyServedExport,
} from './served-export.mjs';

const root = resolve(import.meta.dirname, '../../..');
const chrome =
  process.env.CHROME ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function checked(source) {
  const data = await readFile(source.path);
  assert.equal(hash(data), source.sha256, `Evidence changed at ${source.path}`);
  return data.toString('utf8');
}

async function provenance(path) {
  const bytes = await readFile(path);
  return { path, sha256: hash(bytes) };
}

export async function battleEntry(predecessor, path) {
  assert.equal(predecessor.firstDifference, null);
  const entry = predecessor.segments.at(-1);
  if (!predecessor.successorSave) {
    for (const [name, source] of Object.entries(entry.entrySave))
      assert.equal(source.sha256, predecessor.destinationAutosave[name].sha256);
    return entry;
  }
  const receipt = predecessor.successorSave;
  const folder = dirname(path);
  assert.equal(predecessor.segments.length, 2);
  assert.equal(predecessor.outcome.result, 2);
  assert.equal(predecessor.terminal.result, 2);
  assert.deepEqual(predecessor.errors, []);
  assert.equal(Boolean(predecessor.failure), false);
  assert.match(entry.file, /^S_\d{3}$/);
  assert.equal(entry.filename, `segment-1-${entry.file}.json`);
  assert.equal(receipt.file, entry.file);
  assert.equal(receipt.index, entry.index);
  assert.equal(receipt.body, 'autosave.json');
  assert.equal(receipt.summary, 'autosave.info.json');
  const entrySave = {};
  for (const key of ['body', 'summary']) {
    const file = receipt[key];
    entrySave[file] = await provenance(join(folder, file));
    assert.equal(entrySave[file].sha256, receipt[key + 'Sha256']);
  }
  return { ...entry, entrySave, path: join(folder, entry.filename) };
}

function location({ scenario, scene, section, instruction }) {
  return { file: scenario + '.eex', scene, section, instruction };
}

// Run in the isolated browser. Only timer arguments cross this boundary.
export function installPictureClock(host, sampled = false) {
  const listeners = new Map();
  // The native VM yields while a memory change journal is open. Deliver the
  // timer calls on the same side of that journal, so each engine independently
  // decides whether an event must be polled again.
  const polls = [];
  let cursor = 0;
  let index = 0;
  const counts = {};
  host.queuePicturePolls = (rows) => {
    for (const row of rows) polls.push(row);
  };
  const deliver = (slots) => {
    const delivered = host.advancePictureClock(slots);
    for (const [slot, n] of Object.entries(delivered))
      counts[slot] = (counts[slot] ?? 0) + n;
  };
  host.beforePictureMessage = (deadline) => {
    if (index || !polls.length || !polls[0][1]) return;
    const due = {};
    for (const [slot, times] of Object.entries(polls[0][2])) {
      let end = 0;
      while (end < times.length && times[end] <= deadline) end++;
      if (end) due[slot] = times.splice(0, end);
    }
    deliver(due);
  };
  let trailing;
  let finalCounts;
  host.queueLastPictureTicks = (slots) => {
    trailing = slots;
  };
  host.finishPictureTicks = () => {
    if (trailing && cursor === polls.length) {
      finalCounts = host.advancePictureClock(trailing);
      trailing = undefined;
    }
    return finalCounts;
  };
  host.observePicturePolls = (memory, ports) => {
    if (!polls.length) return;
    // In the sampled external-clock run only, keep the same VM work budget
    // and yield on every request without nesting zero-delay browser timers.
    if (sampled && ports && host.scheduler?.yield) {
      const prior = ports.yieldControl;
      let yields = 0;
      ports.yieldControl = () => {
        // Give rendering, input and DevTools a regular task without inherited
        // scheduler priority even during long uninterrupted checkpoint loops.
        if (++yields % 256 === 0) return prior.call(ports);
        return host.scheduler.yield();
      };
      host.restorePictureYield = () => {
        ports.yieldControl = prior;
        delete host.restorePictureYield;
      };
      host.pictureScheduler = 'scheduler.yield';
    }
    for (const [method, start] of [
      ['journalStart', true],
      ['journalStopDiff', false],
    ]) {
      const original = memory[method];
      memory[method] = function (...args) {
        if (start) index++;
        const item = polls[cursor];
        if (item && item[0] === index && item[1] === start) {
          deliver(item[2]);
          cursor++;
        }
        return original.apply(this, args);
      };
    }
  };
  host.picturePollReceipt = () => ({ delivered: cursor, counts });

  host.xingaiPictureClock = (slot, tick) => {
    if (listeners.has(slot)) throw new Error('Duplicate map picture timer');
    listeners.set(slot, tick);
    return () => listeners.delete(slot);
  };
  host.advancePictureClock = (slots) => {
    const receipt = {};
    for (const [key, times] of Object.entries(slots)) {
      const tick = listeners.get(Number(key));
      if (!tick) throw new Error('Missing map picture timer for slot ' + key);
      tick(times);
      receipt[key] = times.length;
    }
    return receipt;
  };
}

// A setup dialogue can replace a picture before command zero. Deliver the
// elapsed part to the currently visible picture, never to its replacement.
export function pictureBatch(slots) {
  const positions = {};
  return (deadline = Infinity) => {
    const due = {};
    for (const [slot, times] of Object.entries(slots)) {
      const start = positions[slot] ?? 0;
      let end = start;
      while (end < times.length && times[end] <= deadline) end++;
      if (end > start) due[slot] = times.slice(start, end);
      positions[slot] = end;
    }
    return due;
  };
}

export function prepareCommands(reference) {
  const actions = { select: 'select-unit', target: 'attack-target' };
  const inputs = reference.inputs.filter(({ data }) =>
    Object.values(actions).includes(data.action),
  );
  const commands = reference.commands.map(({ command, round }) => {
    const action = actions[command.kind];
    if (!action) return { command, round };
    const input = inputs.shift()?.data;
    assert.equal(input?.action, action);
    assert.equal(input.details.round, round);
    assert.equal(
      input.details[action === 'attack-target' ? 'target' : 'slot'],
      command.slot,
    );
    assert.equal(input.details.cell.length, 2);
    return { command: { ...command, cell: input.details.cell }, round };
  });
  assert.equal(
    inputs.length,
    0,
    'Unpaired Godot select or attack-target input',
  );
  return commands;
}

const abilities = { strategy: '策略', item: '道具', skill: '必杀' };
const isAbility = (command) => Object.hasOwn(abilities, command.kind);

export function prepareAbilityInputs(reference) {
  const actions = Object.keys(abilities).flatMap((kind) => [
    kind + '-select',
    kind + '-target',
  ]);
  const inputs = reference.inputs.map(({ data }) => data);
  const waits = reference.waits
    .filter(({ data }) => actions.includes(data.kind))
    .map(({ data }) => data);
  const pairs = new Map();
  let index = 0;
  for (const [
    commandIndex,
    { command, round },
  ] of reference.commands.entries()) {
    if (!isAbility(command)) continue;
    const { kind, id, cell } = command;
    while (index < inputs.length && !actions.includes(inputs[index].action))
      index++;
    const select = inputs[index++];
    assert.equal(select?.action, kind + '-select');
    let menuIndex = index - 2;
    while (inputs[menuIndex]?.action === 'scroll-ability-menu') {
      const scroll = inputs[menuIndex--].details;
      assert.equal(scroll.event, 'key_press');
      assert(['ArrowUp', 'ArrowDown'].includes(scroll.key));
      assert.deepEqual(
        [scroll.kind, scroll.id, scroll.round, scroll.slot, scroll.row],
        [kind, id, round, select.details.slot, select.details.row],
      );
    }
    const menu = inputs[menuIndex];
    assert.equal(menu?.action, 'battle-command');
    assert.equal(menu.details.label, abilities[kind]);
    if (inputs[index]?.action === 'close-overview') index++;
    if (inputs[index]?.action === 'pan-board') index++;
    const target = inputs[index++];
    assert.equal(target?.action, kind + '-target');
    assert.equal(select.details.round, round);
    assert.equal(target.details.round, round);
    assert.equal(select.details.slot, target.details.slot);
    assert.equal(select.details.id, id);
    assert.equal(target.details.id, id);
    assert.deepEqual(target.details.cell, cell);
    const selectWait = waits.shift();
    const targetWait = waits.shift();
    assert.equal(selectWait?.kind, select.action);
    assert.equal(targetWait?.kind, target.action);
    const picker = targetWait.payload;
    assert.equal(selectWait.payload.slot, select.details.slot);
    assert.equal(picker.slot, select.details.slot);
    assert.equal(picker.id, id);
    const row = selectWait.payload.controls.find(
      ({ row }) => row === select.details.row,
    );
    assert.equal(row?.id, id);
    assert.equal(row.label, select.details.label);
    assert.equal(row.enabled, true);
    assert(picker.legalCells.some((point) => isDeepStrictEqual(point, cell)));
    const occupant = picker.targets.find((unit) =>
      isDeepStrictEqual(unit.cell, cell),
    );
    if (kind === 'skill') {
      assert.equal(picker.mode, 1);
      assert.equal(picker.itemMode, 0);
      assert(occupant, 'Targeted native skill requires an occupied cell');
    }
    assert.equal(occupant?.slot ?? 254, target.details.target);
    pairs.set(commandIndex, {
      menu: selectWait.payload,
      picker,
      select: select.details,
      target: target.details,
    });
  }
  assert(
    !inputs.slice(index).some(({ action }) => actions.includes(action)),
    'Unpaired native ability input',
  );
  assert.equal(waits.length, 0, 'Unpaired native ability wait');
  return pairs;
}

export function prepareBoardInputs(reference) {
  const actions = {
    select: 'select-unit',
    move: 'move-unit',
    target: 'attack-target',
    strategy: 'strategy-target',
    item: 'item-target',
    skill: 'skill-target',
  };
  const inputs = [];
  for (const [index, row] of reference.inputs.entries()) {
    const { action, details } = row.data;
    if (action === 'close-overview') {
      const next = reference.inputs[index + 1]?.data;
      assert(
        next &&
          (next.action === 'pan-board' ||
            Object.values(actions).includes(next.action)),
        'Unpaired native overview close',
      );
      assert.equal(details.event, 'left_click');
      assert.equal(details.round, next.details.round);
      assert.equal(details.ordinal + 1, next.details.ordinal);
      assert(
        details.logical?.length === 2 && details.logical.every(Number.isFinite),
        'Invalid native overview close point',
      );
    }
    if (action === 'pan-board') {
      const next = reference.inputs[index + 1]?.data;
      assert(
        Object.values(actions).includes(next?.action),
        'Unpaired native board drag',
      );
      assert.equal(details.event, 'middle_drag');
      assert.equal(details.round, next.details.round);
      assert.equal(details.ordinal + 1, next.details.ordinal);
      for (const point of [details.logical, details.delta])
        assert(
          point?.length === 2 && point.every(Number.isFinite),
          'Invalid native board drag',
        );
    }
    if (Object.values(actions).includes(action)) {
      const previous = reference.inputs[index - 1]?.data;
      const close =
        reference.inputs[index - (previous?.action === 'pan-board' ? 2 : 1)]
          ?.data;
      inputs.push({
        action,
        details,
        drag: previous?.action === 'pan-board' ? previous.details : undefined,
        ...(close?.action === 'close-overview' && {
          closeOverview: close.details,
        }),
      });
    }
  }
  const boardInputs = new Map();
  for (const [index, { command, round }] of reference.commands.entries()) {
    if (!actions[command.kind]) continue;
    const input = inputs.shift();
    assert.equal(
      input?.action,
      actions[command.kind],
      'Native board click order differs from the command tape',
    );
    const { details } = input;
    assert.equal(details.round, round);
    if (command.kind === 'move' || isAbility(command))
      assert.deepEqual(details.cell, command.cell);
    else
      assert.equal(
        details[command.kind === 'target' ? 'target' : 'slot'],
        command.slot,
      );
    assert(
      details.logical?.length === 2 && details.logical.every(Number.isFinite),
      'Missing native board click',
    );
    const camera = details.cell.map(
      (value, axis) => value * 48 + 24 - details.logical[axis],
    );
    boardInputs.set(index, {
      action: command.kind === 'move' ? 'move' : input.action,
      nativeInput: details.ordinal,
      camera,
      drag: input.drag,
      ...(input.closeOverview && { closeOverview: input.closeOverview }),
    });
  }
  assert.equal(inputs.length, 0, 'Unpaired native board click');
  return boardInputs;
}

export function partialStop(reference) {
  if (reference.result != null) return;
  const { reason, round, phase, result, file } = reference.stop;
  assert(
    reason === 'player-idle' &&
      Number.isInteger(round) &&
      round > 0 &&
      phase === 0 &&
      result === 0 &&
      file == null,
    'Incomplete tape must end at a native player turn',
  );
  return { reason, round };
}

// A story may immediately jump again before the next screenshot. Pair the
// original battle exit with its first successor. The strict verifier checks
// the full tail, including every transition, input and memory boundary.
export function checkBattleVisits(visits, scenario, successor, currentFile) {
  const [battle, next] = visits;
  assert.equal(battle.id, scenario);
  assert.deepEqual({ file: next.id, index: next.index }, successor);
  assert.equal(battle.destination, next.id);
  if (next.id.startsWith('S_')) {
    assert.equal(
      visits.length,
      2,
      'Replay continued past the successor battle entry',
    );
    assert.equal(currentFile, next.id + '.eex');
    assert.equal(next.destination, undefined);
    return { file: next.id, index: next.index };
  }
  assert(visits.slice(1).some(({ id }) => id + '.eex' === currentFile));
  for (let i = 1; i < visits.length; i++) {
    assert(visits[i].id.startsWith('R_'));
    if (i + 1 < visits.length)
      assert.equal(visits[i].destination, visits[i + 1].id);
  }
  return { file: next.id, index: next.index };
}

export function firstDifference(expected, actual, path = '') {
  if (isDeepStrictEqual(expected, actual)) return null;
  if (
    expected &&
    actual &&
    typeof expected === 'object' &&
    typeof actual === 'object' &&
    Array.isArray(expected) === Array.isArray(actual)
  ) {
    if (Array.isArray(expected) && expected.length !== actual.length)
      return {
        path: path + '.length',
        expected: expected.length,
        actual: actual.length,
      };
    for (const key of new Set([
      ...Object.keys(expected),
      ...Object.keys(actual),
    ])) {
      const difference = firstDifference(
        expected[key],
        actual[key],
        path ? path + '.' + key : key,
      );
      if (difference) return difference;
    }
  }
  return { path, expected: expected ?? null, actual: actual ?? null };
}

export function firstPlayerSnapshot(trace) {
  const units = new Map();
  const grid = [];
  const memory = {};
  for (const { kind, data } of trace.events) {
    for (const row of data.units ?? []) {
      if (row.length === 1) units.delete(row[0]);
      else units.set(row[0], row);
    }
    for (const row of data.grid ?? []) grid[row[0]] = row;
    Object.assign(memory, data.memory);
    if (kind === 'player-input') {
      const {
        map,
        round,
        phase,
        result,
        vmScene,
        rngState,
        rngDraws,
        selectable,
      } = data;
      return {
        map,
        round,
        phase,
        result,
        vmScene,
        rngState,
        rngDraws,
        selectable,
        units: [...units.values()].sort(([a], [b]) => a - b),
        grid,
        memory,
      };
    }
  }
  throw new Error('No observed tactical player checkpoint');
}

function setupWait(where, payload) {
  const { kind, layout } = payload;
  const { text, speaker, persons, mask } = normalizeWait(where, payload);
  return {
    location: where,
    kind: layout === 'battle-goal' ? 'objectives' : kind,
    ...(kind === 'dialogue' && layout !== 'battle-goal' && { speaker }),
    ...(kind === 'dialogue-three' && { persons, mask }),
    text:
      layout === 'battle-goal'
        ? text.replace(/\n回合限制：\d+回合$/u, '')
        : text,
  };
}

export function observeSetupWaits({ waits, replies, duelPages }) {
  const authored = [];
  const duelWaits = [];
  for (const [index, row] of waits.entries()) {
    const { location: where, request } = row;
    if (request.kind !== 'input') continue;
    const { file, scene, section, instruction } = where;
    const logical = setupWait(
      { file, scene, section, instruction },
      request.payload,
    );
    if (request.payload.layout !== 'scripted-duel') {
      authored.push(logical);
      continue;
    }
    const reply = replies[index];
    duelWaits.push({
      ...logical,
      acknowledged:
        Boolean(reply) &&
        reply.after === row.after &&
        isDeepStrictEqual(reply.location, where) &&
        isDeepStrictEqual(reply.request, request) &&
        reply.reply?.kind === 'input' &&
        isDeepStrictEqual(reply.reply.payload, { kind: 'ack' }),
    });
  }
  const pages = duelPages.map((page) => ({
    location: location(page),
    kind: 'dialogue',
    speaker: page.speaker,
    text: page.lines.join('\n'),
    acknowledged: true,
  }));
  return { authored, duelWaits, pages };
}

function visibleBattleCell([x, y], [left, top]) {
  return (
    x * 48 + 48 > left &&
    x * 48 < left + 640 &&
    y * 48 + 48 > top &&
    y * 48 < top + 480
  );
}

export function visibleSelectable(selectable, camera) {
  return selectable.filter(({ cell }) => visibleBattleCell(cell, camera));
}

export function defeatTerminal({ prompt, lastSite }) {
  if (!prompt?.battle) return;
  // The controller's timeout prompt has a scene but no authored instruction.
  const {
    scene,
    section = lastSite.section,
    instruction = lastSite.pc,
  } = prompt.location;
  return {
    ...prompt.battle,
    vmScene: lastSite.activeScene,
    site: { scene, section, instruction },
  };
}

export function visibleAttackOptions({ targets, legalCells }, camera) {
  const visible = (cell) => visibleBattleCell(cell, camera);
  // Older native tapes only measured occupied cells. Keep their stricter
  // comparison, so an unexplained extra cell still fails those replays.
  const legal = legalCells ?? targets.map(({ cell }) => cell);
  return {
    cells: [
      ...new Set(legal.filter(visible).map((cell) => cell.join(','))),
    ].sort(),
    occupants: targets.filter(({ cell }) => visible(cell)),
  };
}

async function main(predecessorPath, referencePath, output) {
  assert(
    predecessorPath && referencePath && output,
    'Usage: node tools/xingai/browser/connected-battle.mjs PREDECESSOR_REPLAY GODOT_TAPE OUTPUT',
  );
  output = resolve(output);
  const build = resolve(
    process.env.XINGAI_WEB_BUILD ?? join(root, 'build/xingai-web'),
  );
  const [predecessorSource, tapeSource] = await Promise.all(
    [predecessorPath, referencePath].map((path) => provenance(resolve(path))),
  );
  const [predecessor, reference] = await Promise.all(
    [predecessorSource, tapeSource].map(async (source) =>
      JSON.parse(await checked(source)),
    ),
  );
  const url = new URL(process.env.XINGAI_BROWSER_URL ?? predecessor.url);
  const testMode = process.env.XINGAI_TEST_MODE ?? 'full';
  assert(
    Object.hasOwn(battleTestStrides, testMode),
    'Invalid XINGAI_TEST_MODE',
  );
  assert(
    predecessor.testMode === testMode ||
      (predecessor.testMode ?? 'full') === 'full',
    `A ${testMode} battle replay requires a full or matching Chrome predecessor`,
  );
  const openingDialogueHoldMs = Number(
    process.env.XINGAI_BATTLE_OPENING_HOLD_MS ?? 0,
  );
  const messageHoldMs = Number(process.env.XINGAI_BATTLE_MESSAGE_HOLD_MS ?? 0);
  assert(
    Number.isSafeInteger(openingDialogueHoldMs) && openingDialogueHoldMs >= 0,
    'Expected a nonnegative XINGAI_BATTLE_OPENING_HOLD_MS',
  );
  assert(
    Number.isSafeInteger(messageHoldMs) && messageHoldMs >= 0,
    'Expected a nonnegative XINGAI_BATTLE_MESSAGE_HOLD_MS',
  );
  assert(
    !openingDialogueHoldMs || !messageHoldMs,
    'Use only one connected battle text hold option',
  );
  const identify = async () => {
    const { stdout } = await promisify(execFile)(
      'python3',
      ['-m', 'tools.xingai.report', '--identify-build', '--build', build],
      { cwd: root },
    );
    return JSON.parse(stdout).build;
  };
  const entry = await battleEntry(predecessor, predecessorSource.path);
  assert.deepEqual(
    [entry.file, entry.index],
    [reference.entry.file, reference.entry.index],
  );
  const state = JSON.parse(await checked(entry)).entry;
  const seed = entry.entrySave;
  const save = {
    body: await checked(seed['autosave.json']),
    summary: await checked(seed['autosave.info.json']),
  };
  const identity = await identify();
  assert.deepEqual(
    identity,
    predecessor.build,
    'Build differs from predecessor capture',
  );
  const { file: scenario } = reference.entry;
  const { file, index } = reference.stop;
  const successor = file ? { file, index } : undefined;
  const choices = reference.decisions.map(({ label, row, site, options }) => {
    const [scene, section, instruction] = site.split('.').map(Number);
    return {
      file: scenario,
      scene,
      section,
      instruction,
      selected: [row],
      options,
      label,
    };
  });
  const tape = {
    scenario,
    choices,
    seed: reference.options.seed,
    commands: prepareCommands(reference),
    expected: partialStop(reference) ?? {
      result: reference.result.result,
      round: reference.result.round,
      successor,
    },
  };
  const boardInputs = prepareBoardInputs(reference);
  const abilityInputs = prepareAbilityInputs(reference);
  const movement = reference.waits.filter(
    ({ data }) => data.kind === 'player-movement',
  );
  const targets = reference.waits.filter(
    ({ data }) => data.kind === 'attack-target',
  );
  const commandsByLabel = {
    攻击: 'attack',
    策略: 'strategy',
    道具: 'item',
    交换: 'exchange',
    围攻: 'siege',
    必杀: 'skill',
    待命: 'wait',
  };
  const actionMenus = reference.waits.filter(
    ({ data }) =>
      data.kind === 'command-menu' &&
      data.payload.controls.some(({ label }) => label === '攻击'),
  );
  const objectives = reference.waits.find(
    ({ data }) => data.kind === 'objectives',
  );
  const beforePlayer = reference.waits
    .slice(
      0,
      reference.waits.findIndex(({ data }) => data.kind === 'player-idle'),
    )
    .filter((row) => row.scenario === scenario);

  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  await withChrome(chrome, async (browser) => {
    const clockRun = reference.pictureClock?.some((row) => row.polls?.length);
    if (clockRun) {
      const read = browser.evaluate;
      browser = {
        ...browser,
        evaluate: (expression) => read(expression, 180_000),
      };
    }
    const { evaluate, send, errors, warnings, version } = browser;
    const log = {
      browser: version,
      url: url.href,
      build: identity,
      tape,
      sources: { predecessor: predecessorSource, reference: tapeSource, seed },
      captureSuccessorSave: Boolean(successor),
      firstDifference: null,
      comparisons: [],
      choices: [],
      inputs: [],
      states: [],
      errors,
      warnings,
      completedCommands: 0,
      openingDialogueHoldMs,
      messageHoldMs,
      testMode,
      nativePanHolds: reference.inputs
        .map(({ data }) => data.details?.messageTiming)
        .filter(Boolean)
        .map(({ readyCamera, actionCamera, requestedMs, panHoldMs }) =>
          panHoldMs === 600
            ? panHoldMs
            : readyCamera?.some((v, i) => v !== actionCamera?.[i])
              ? requestedMs
              : 0,
        ),
      idleInspectionSampling: { eligible: 0, sampled: 0, eligibleEvents: [] },
    };
    function compare(stage, expected, actual) {
      const difference = firstDifference(expected, actual);
      log.comparisons.push({ stage, difference });
      if (difference && !log.firstDifference)
        log.firstDifference = { stage, ...difference };
    }
    const clock = reference.pictureClock ?? [];
    let delivered = 0;
    const polls = clock.flatMap((batch) => batch.polls ?? []);
    const setup =
      !polls.length && clock[0]?.beforeCommand === 0
        ? pictureBatch(clock[0].slots)
        : undefined;
    const actions = reference.inputs
      .map(({ data }) => data.details?.messageTiming)
      .filter(Boolean);
    const setupCounts = {};
    async function deliver(slots, counts) {
      if (!Object.keys(slots).length) return;
      const result = await evaluate(
        'globalThis.advancePictureClock(' + JSON.stringify(slots) + ')',
      );
      for (const [slot, count] of Object.entries(result))
        counts[slot] = (counts[slot] ?? 0) + count;
    }
    let trailingIndex;
    async function verifyTimers() {
      if (!polls.length || log.picturePollReceipt) return;
      log.pictureScheduler = await evaluate(
        "globalThis.pictureScheduler ?? 'default'",
      );
      log.picturePollReceipt = await evaluate(
        'globalThis.picturePollReceipt()',
      );
      assert.equal(
        log.picturePollReceipt.delivered,
        polls.length,
        'Missing picture poll deliveries',
      );
      if (trailingIndex !== undefined) {
        const counts = await evaluate('globalThis.finishPictureTicks()');
        assert.ok(counts, 'Missing final timer receipt');
        (log.pictureClock ??= []).push({
          beforeCommand: trailingIndex,
          counts,
        });
      }
    }
    const connected = {
      clockRun,
      async prepareTimers() {
        for (let i = 0; i < polls.length; i += 500) {
          await evaluate(
            'globalThis.queuePicturePolls(' +
              JSON.stringify(polls.slice(i, i + 500)) +
              ')',
          );
        }
      },
      async beforeMessage(ordinal) {
        if (polls.length && !delivered && actions[ordinal]) {
          const time = actions[ordinal].actionAtMs;
          assert.ok(Number.isFinite(time));
          await evaluate('globalThis.beforePictureMessage(' + time + ')');
        }
        if (!setup || delivered || !actions[ordinal]) return;
        const deadline = actions[ordinal].actionAtMs;
        assert.ok(Number.isFinite(deadline));
        const slots = setup(deadline);
        await deliver(slots, setupCounts);
        if (Object.keys(slots).length)
          (log.setupPictureClock ??= []).push({
            ordinal,
            deadline,
            counts: { ...setupCounts },
          });
      },
      async beforeCommand(index) {
        // The final command can end the stage synchronously. Deliver its
        // trailing timer callbacks before the view is torn down.
        const limit = index === tape.commands.length - 1 ? index + 1 : index;
        while (
          delivered < clock.length &&
          clock[delivered].beforeCommand <= limit
        ) {
          const { beforeCommand, slots } = clock[delivered];
          if (polls.length && beforeCommand === tape.commands.length) {
            // Exit ticks follow the final checkpoint, even when it ends the
            // stage synchronously and destroys the view before the next click.
            await evaluate(
              'globalThis.queueLastPictureTicks(' + JSON.stringify(slots) + ')',
            );
            trailingIndex = beforeCommand;
            delivered++;
            continue;
          }
          const opening = beforeCommand === 0 && setup;
          const counts = opening ? setupCounts : {};
          await deliver(opening ? setup() : slots, counts);
          (log.pictureClock ??= []).push({ beforeCommand, counts });
          delivered++;
        }
      },
      save,
      boardInputs,
      abilityInputs,
      budget: reference.inputs.length * 2 + 30,
      async checkEntry() {
        const first = await until(
          () =>
            evaluate(
              "globalThis.xingaiEvidence[0]?.waits.find(({ request }) => request.payload.kind === 'dialogue')",
            ),
          'first native battle wait',
        );
        const expected = reference.waits.find(
          (row) => row.scenario === scenario,
        );
        const payload = first.request.payload;
        log.firstWait = first;
        // Godot reports the laid-out dialogue mode. Web records the authored style byte.
        const nativeWait = normalizeWait(location(expected), {
          kind: expected.data.kind,
          text: expected.data.payload.text,
          speaker: expected.data.payload.speaker,
        });
        const chromeWait = normalizeWait(
          location({ scenario, ...first.location }),
          {
            kind: payload.kind,
            text: payload.text,
            speaker: payload.speaker,
          },
        );
        compare('first dialogue', nativeWait, chromeWait);
        assert(
          sameSite(location(expected), first.location),
          'Native battle entered a different script site',
        );
        assert.equal(chromeWait.speaker, nativeWait.speaker);
        const loaded = await evaluate('globalThis.xingaiEvidence[0].entry');
        compare('predecessor checkpoint', boundary(state), boundary(loaded));
        compare('Godot entry state', reference.initialState, boundary(loaded));
      },
      async checkChoice(screen, planned) {
        const actual = await evaluate(`(() => {
          const wait = globalThis.xingaiEvidence.at(-1).waits.at(-1);
          return { site: wait.location, options: wait.request.payload.options };
        })()`);
        compare(
          'setup choice site',
          true,
          sameSite({ ...planned, file: planned.file + '.eex' }, actual.site),
        );
        compare(
          'setup choice options',
          planned.options.map(choiceLabel),
          actual.options?.map(choiceLabel),
        );
        assert.equal(screen.file, planned.file + '.eex');
      },
      async checkFirstTurn(first) {
        const actual = firstPlayerSnapshot(
          await evaluate('xingaiEvidence[0].tactical'),
        );
        const expected = reference.firstPlayerTurn;
        const opening = observeSetupWaits(
          await evaluate(`({
          waits: xingaiEvidence[0].waits,
          replies: xingaiEvidence[0].replies,
          duelPages: globalThis.xingaiDuelEvidence?.pages ?? [],
        })`),
        );
        compare(
          'authored setup waits',
          beforePlayer.map((row) =>
            setupWait(location(row), {
              kind: row.data.kind,
              ...row.data.payload,
            }),
          ),
          opening.authored,
        );
        compare('setup duel waits', opening.pages, opening.duelWaits);
        actual.battleDraws = await evaluate(
          'xingaiEvidence[0].random.filter(({ consumed }) => consumed).length',
        );
        actual.camera = first.board.camera;
        const visibleUnits = first.hud.units
          .filter(({ selectable }) => selectable)
          .map(({ slot, cell }) => ({
            slot,
            cell: cell.split(',').map(Number),
          }));
        compare(
          'first player turn visible selectable',
          visibleSelectable(expected.selectable, actual.camera),
          visibleUnits,
        );
        const objectiveWait = await evaluate(`xingaiEvidence[0].waits
          .find(({ location }) => location.scene === ${objectives.scene} &&
            location.section === ${objectives.section} &&
            location.instruction === ${objectives.instruction})`);
        actual.objectives = objectiveWait?.request.payload.text.replace(
          /\n回合限制：\d+回合$/u,
          '',
        );
        log.firstPlayerTurn = actual;
        const { menuInput, ...fields } = expected;
        log.systemMenu = {
          referenceInput: menuInput,
          commands: first.hud.commands,
        };
        assert(
          first.hud.commands.includes('end-phase'),
          'Missing visible end-phase control',
        );
        compare('grid dimensions', reference.gridFormat, {
          width: first.board.width / 48,
          height: first.board.height / 48,
        });
        compare('first player turn', fields, actual);
      },
      async checkMove(index, screen) {
        const expected = movement.shift()?.data.payload;
        assert(expected, 'No reference movement wait for command ' + index);
        const actual = await evaluate(`xingaiEvidence[0].tactical.events
          .findLast(({ kind }) => kind === 'player-movement')?.data`);
        compare(
          'movement options before command ' + index,
          {
            slot: expected.slot,
            legalDestinations: expected.legalDestinations,
          },
          { slot: actual?.slot, legalDestinations: actual?.legalDestinations },
        );
        const legal = new Set(
          expected.legalDestinations.map((cell) => cell.join(',')),
        );
        const observation = {
          index,
          slot: expected.slot,
          visibleHighlights: screen.hud.reachable,
        };
        (log.movement ??= []).push(observation);
        if (actual?.legalDestinations) {
          const observed = new Set(
            actual.legalDestinations.map((cell) => cell.join(',')),
          );
          const missing = [...legal].filter((cell) => !observed.has(cell));
          const extra = [...observed].filter((cell) => !legal.has(cell));
          if (missing.length || extra.length)
            (log.movementDifferences ??= []).push({
              index,
              slot: expected.slot,
              missing,
              extra,
            });
          compare(
            'visible Web highlights outside Web movement options before command ' +
              index,
            [],
            screen.hud.reachable.filter((cell) => !observed.has(cell)),
          );
        }
      },
      async checkTargets(index, screen) {
        const expected = targets.shift()?.data.payload;
        assert(expected, 'No reference target wait for command ' + index);
        const {
          camera: [left, top],
        } = await readBoard(evaluate);
        const { cells, occupants: visible } = visibleAttackOptions(expected, [
          left,
          top,
        ]);
        const highlights = [...new Set(screen.hud.attackCells)].sort();
        (log.attackPrompts ??= []).push({
          index,
          camera: [left, top],
          cells: highlights,
          occupants: screen.hud.attackOccupants,
          nativeMeasuredLegalCells: Boolean(expected.legalCells),
        });
        compare(
          'visible attack targets before command ' + index,
          cells,
          highlights,
        );
        compare(
          'visible attack occupants before command ' + index,
          visible
            .map(({ slot, cell }) => ({ slot, cell: cell.join(',') }))
            .sort((a, b) => a.slot - b.slot),
          screen.hud.units
            .filter(({ slot, cell }) =>
              screen.hud.attackOccupants.some(
                (occupant) => occupant.slot === slot && occupant.cell === cell,
              ),
            )
            .map(({ slot, cell }) => ({ slot, cell }))
            .sort((a, b) => a.slot - b.slot),
        );
      },
      checkActionMenu(index, screen) {
        const controls = actionMenus.shift()?.data.payload.controls;
        assert(controls, 'No reference action menu for command ' + index);
        const kinds = new Set(Object.values(commandsByLabel));
        const expected = controls
          .filter(({ label, enabled }) => enabled && commandsByLabel[label])
          .map(({ label }) => commandsByLabel[label])
          .sort();
        const actual = screen.hud.commands
          .filter((kind) => kinds.has(kind))
          .sort();
        (log.actionMenus ??= []).push({ index, expected, actual });
        compare(
          'enabled unit commands before command ' + index,
          expected,
          actual,
        );
      },
      async finish({ state, gameOver }) {
        await verifyTimers();
        assert.equal(
          delivered,
          clock.length,
          'Unconsumed map picture timer samples',
        );
        assert(reference.result, 'Battle ended before the diagnostic stop');
        compare(
          'setup decisions',
          choices.map(({ selected }) => selected[0]),
          log.choices,
        );
        if (successor) {
          assert(!gameOver, 'Game over reached before the recorded successor');
          const observedSuccessor = checkBattleVisits(
            await evaluate(
              'xingaiEvidence.map(({ id, index, destination }) => ({ id, index, destination }))',
            ),
            scenario,
            successor,
            state.file,
          );
          log.terminal = await evaluate(`(() => {
            const battle = xingaiEvidence[0];
            const boundary = battle.tactical.events.findLast(({ kind }) => kind === 'battle-loop-exit');
            if (!boundary?.site) return;
            const { scene, section, pc: instruction } = boundary.site;
            const { result, round, vmScene } = boundary.data;
            return { result, round, vmScene, site: { scene, section, instruction } };
          })()`);
          assert(
            log.terminal,
            'Battle changed scenarios without a loop outcome',
          );
          log.outcome = {
            ...(await evaluate('xingaiEvidence[0].exit?.battle')),
            successor: observedSuccessor,
          };
        } else {
          assert(gameOver, 'Defeat tape changed scenario before game over');
          const terminal = await evaluate(`(() => {
            const battle = xingaiEvidence.at(-1);
            return { prompt: battle.waits.at(-1), lastSite: battle.lastSite };
          })()`);
          log.terminal = defeatTerminal(terminal);
          log.outcome = {
            result: log.terminal?.result,
            round: log.terminal?.round,
          };
        }
        compare('outcome', tape.expected, {
          ...log.outcome,
          successor: log.outcome.successor,
        });
        compare('terminal script state', reference.result, log.terminal);
      },
    };
    try {
      await send('Page.enable');
      await send('Runtime.enable');
      if (clock.length)
        await send('Page.addScriptToEvaluateOnNewDocument', {
          source:
            '(' +
            installPictureClock.toString() +
            ')(globalThis,' +
            (testMode === 'eighth') +
            ')',
        });
      await send('Emulation.setDeviceMetricsOverride', {
        width: 640,
        height: 480,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await runMainBattle(browser, { output, url, log, tape, connected });
      await verifyTimers();
    } catch (error) {
      log.failure = error.stack;
      log.firstDifference ??= {
        stage: 'browser replay',
        error: error.message,
        command: log.command,
      };
      const shot = await send('Page.captureScreenshot', {
        format: 'png',
      }).catch(() => undefined);
      if (shot)
        await writeFile(
          join(output, 'failure.png'),
          Buffer.from(shot.data, 'base64'),
        );
    } finally {
      try {
        if (log.failure) {
          const resources = await evaluate(loadedResources);
          log.servedFiles = await verifyServedExport(resources, build, url);
        }
      } catch (error) {
        log.servedFilesFailure = error.stack;
      }
      try {
        await writeMainBattleEvidence(browser, output, log);
        assert.deepEqual(
          await identify(),
          identity,
          'Build changed during capture',
        );
      } catch (error) {
        log.evidenceFailure = error.stack;
      }
      await writeFile(
        join(output, 'replay.json'),
        JSON.stringify(log, null, 2) + '\n',
      );
      process.stdout.write(
        JSON.stringify({
          completedCommands: log.completedCommands,
          firstDifference: log.firstDifference,
          failure: log.failure?.split('\n')[0],
          evidenceFailure: log.evidenceFailure?.split('\n')[0],
        }) + '\n',
      );
      if (
        log.failure ||
        log.evidenceFailure ||
        log.servedFilesFailure ||
        log.firstDifference
      )
        process.exitCode = 1;
    }
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main(...process.argv.slice(2));
