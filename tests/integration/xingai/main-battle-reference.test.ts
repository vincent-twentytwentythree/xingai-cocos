import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  HEAP_BASE,
  PAGE_SIZE,
  SAVE_RANGES,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import type { MemorySnapshot } from '../../../assets/scripts/core/xingai/state/memory/memory';
import { fieldCheckpoints } from './support/battle-observer';
import {
  replayBattleTape,
  type BattlePlaythroughTape,
  type BattleTape,
} from './support/battle-tape';
import {
  cleanChoice,
  compactJournal,
  firstDifference,
  unitFields,
  type Checkpoint,
  type UnitRow,
  type Value,
} from './support/city-reference';

const columns = [...unitFields, 'facing', 'maxHp', 'maxMp', 'target', 'order'];
const battleEvents = new Set([
  ...fieldCheckpoints,
  'script-checkpoint',
  'player-ready',
  'player-movement',
  'player-wait',
  'ai-start',
  'ai-end',
  'walk',
  'attack',
  'cast',
  'effect',
  'remove-unit',
]);
const victoryFields = new Set([...fieldCheckpoints, 'battle-loop-exit']);

interface ReferenceRow {
  readonly kind: string;
  readonly scenario: string | null;
  readonly scene: number | null;
  readonly data: Record<string, Value>;
}

async function loadReference(directory: string, version: 1 | 2) {
  const [trace, repeat, captureText, tapeText] = await Promise.all(
    ['trace-1.jsonl', 'trace-2.jsonl', 'capture.json', 'tape.json'].map(
      (file) => readFile(join(directory, file), 'utf8'),
    ),
  );
  const capture = JSON.parse(captureText);
  const tape = JSON.parse(tapeText) as BattleTape | BattlePlaythroughTape;
  const rows = trace
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as ReferenceRow);
  expect(capture).toMatchObject({
    version: 1,
    matchingRuns: 2,
    playerProfileVerified: true,
    events: rows.length,
    seed: tape.seed,
    ...(tape.version === 1
      ? { checkpoint: { phase: 0, result: 0, round: tape.stopAtRound } }
      : tape.expected),
  });
  expect(trace === repeat, 'Godot reruns must be byte-identical').toBe(true);
  expect(rows[0]).toMatchObject({
    kind: 'format',
    data: {
      version: 2,
      unitFields: columns,
      gridFields: ['cellIndex', 'terrain', 'occupant'],
      emptyOccupant: 255,
    },
  });
  expect(tape.version).toBe(version);
  if (tape.version === 1) {
    expect(tape.turns.map(({ round }) => round)).toEqual(
      Array.from(
        { length: tape.turns.length },
        (_, index) => tape.stopAtRound - tape.turns.length + index,
      ),
    );
    expect(rows.at(-1)).toMatchObject({
      kind: 'capture-stop',
      scenario: tape.scenario,
      data: capture.checkpoint,
    });
  } else {
    expect(rows.at(-1)).toMatchObject({
      kind: 'aftermath-ready',
      scenario: tape.expected.successor.file,
      data: { rngDraws: capture.battleDraws },
    });
    const successor = rows
      .filter(
        ({ kind, scenario }) =>
          kind === 'scenario-entry' &&
          scenario === tape.expected.successor.file,
      )
      .at(-1);
    expect(successor?.data).toMatchObject({
      index: tape.expected.successor.index,
    });
    const { initialState } = JSON.parse(
      await readFile(join(directory, 'successor', 'entry.json'), 'utf8'),
    );
    expect(successor?.data).toEqual({
      index: initialState.scenarioIndex,
      party: initialState.party,
      gold: initialState.gold,
    });
    expect(rows).toContainEqual(
      expect.objectContaining({
        kind: 'campaign-state',
        scenario: tape.expected.successor.file,
        data: expect.objectContaining({
          checkpoint: 'scenario-entry',
          ...initialState,
        }),
      }),
    );
  }

  const checkpoints: Checkpoint[] = [];
  const boundaries = new Map<string, ReferenceRow>();
  const units: Record<number, UnitRow> = {};
  const grid: Value[] = [];
  const memory: Record<string, Value> = {};
  let dimensions: { width: number; height: number } | undefined;
  let deployed = false;
  const push = (kind: string, data: Checkpoint['data']) =>
    checkpoints.push({ kind, data });

  for (const { kind, scenario, scene, data } of rows) {
    if (kind === 'campaign-state')
      boundaries.set(`${scenario}:${data.checkpoint}`, {
        kind,
        scenario,
        scene,
        data,
      });
    if (kind === 'scenario-entry') {
      push(kind, { file: scenario, ...data });
      continue;
    }
    if (kind === 'choice') {
      push(tape.version === 1 ? kind : 'story-input', {
        file: scenario,
        scene,
        ...(tape.version === 1
          ? { row: data.row }
          : { input: 'choice', selected: [data.row] }),
        options: (data.options as string[]).map(cleanChoice),
      });
      continue;
    }
    if (scenario !== tape.scenario) continue;
    if (
      kind === 'battle-seed' ||
      kind === 'random' ||
      kind === 'capture-stop'
    ) {
      push(kind, data);
      continue;
    }
    if (kind === 'grid-format') {
      const { width, height } = data;
      if (typeof width !== 'number' || typeof height !== 'number')
        throw new Error('Invalid Godot grid dimensions');
      dimensions = { width, height };
      continue;
    }
    if (kind === 'input') {
      const details = data.details as Record<string, Value>;
      if (data.action === 'select-unit' || data.action === 'move-unit')
        push(data.action, { slot: details.slot, cell: details.cell });
      else if (data.action === 'battle-command') {
        const command =
          details.label === '待命'
            ? 'wait'
            : details.label === '是'
              ? 'end-phase'
              : undefined;
        if (!command)
          throw new Error(`Unexpected Godot battle command ${details.label}`);
        push('battle-command', { command });
      }
      continue;
    }
    if (
      !battleEvents.has(kind) &&
      !(tape.version === 2 && kind === 'battle-loop-exit')
    )
      continue;
    const {
      units: unitChanges,
      grid: gridChanges,
      memory: memoryChanges,
      battleDraws,
      ...details
    } = data;
    expect(battleDraws).toBe(details.rngDraws);
    for (const row of unitChanges as UnitRow[]) {
      const slot = row[0] as number;
      if (row.length === 1) delete units[slot];
      else {
        expect(row).toHaveLength(columns.length);
        units[slot] = row;
      }
    }
    deployed ||= kind === 'deployment';
    if (!deployed && kind === 'remove-unit') {
      const { map, round, phase, slot } = details;
      push(kind, { map, round, phase, slot });
      continue;
    }
    if ((tape.version === 1 ? fieldCheckpoints : victoryFields).has(kind)) {
      for (const row of gridChanges as number[][]) grid[row[0]] = row;
      Object.assign(memory, memoryChanges);
      if (!dimensions) throw new Error('Missing Godot grid dimensions');
      const { width, height } = dimensions;
      expect(grid.filter(Boolean)).toHaveLength(width * height);
      Object.assign(details, {
        grid: [...grid],
        dimensions,
        memory: { ...memory },
      });
    }
    checkpoints.push({ kind, data: details, units: { ...units } });
  }
  if (tape.version === 1) {
    expect(
      checkpoints
        .filter(({ kind }) => kind === 'choice')
        .map(({ data }) => data.row),
    ).toEqual(tape.choices);
  } else {
    expect(
      checkpoints
        .filter(({ kind }) => kind === 'story-input')
        .map(({ data }) => {
          const { file, scene, input, selected } = data;
          return { file, scene, kind: input, selected };
        }),
    ).toEqual(tape.choices);
  }
  expect(
    checkpoints
      .filter(({ kind }) => kind === 'player-input')
      .map(({ data }) => data.round),
  ).toEqual(
    tape.version === 1
      ? [...tape.turns.map(({ round }) => round), tape.stopAtRound]
      : [...new Set(tape.commands.map(({ round }) => round))],
  );
  const random = checkpoints.filter(({ kind }) => kind === 'random');
  expect(
    random.filter(({ data }) => data.consumed).map(({ data }) => data.ordinal),
  ).toEqual(
    Array.from({ length: capture.battleDraws }, (_, index) => index + 1),
  );
  return {
    tape,
    checkpoints,
    boundaries,
    digest: createHash('sha256').update(trace).digest('hex'),
  };
}

async function compareBoundaryMemory(
  directory: string,
  boundary: ReferenceRow | undefined,
  actual: MemorySnapshot | undefined,
) {
  const file = boundary?.data.memoryDump;
  if (!boundary || typeof file !== 'string' || !actual)
    throw new Error(
      `Missing memory for ${boundary?.data.checkpoint ?? 'battle boundary'}`,
    );
  const [first, repeat] = await Promise.all(
    ['trace-1', 'trace-2'].map((run) => readFile(join(directory, run, file))),
  );
  expect(first.equals(repeat), `${file} repeat`).toBe(true);
  expect(createHash('sha256').update(first).digest('hex')).toBe(
    boundary.data.memoryDigest,
  );
  const expected = JSON.parse(first.toString('utf8')) as {
    ranges: [string, string];
    heap: string;
    pages: Record<string, string>;
  };
  const compare = (start: number, encoded: string, bytes: Uint8Array) => {
    const godot = Buffer.from(encoded, 'base64');
    if (godot.equals(bytes)) return;
    const index = godot.findIndex((byte, i) => byte !== bytes[i]);
    if (index < 0)
      throw new Error(
        `${file} memory at 0x${start.toString(16)} length: Godot=${godot.length}, Cocos=${bytes.length}`,
      );
    throw new Error(
      `${file} differs at 0x${(start + index).toString(16)}: Godot=${godot[index]}, Cocos=${bytes[index]}`,
    );
  };
  SAVE_RANGES.forEach(([start], i) =>
    compare(start, expected.ranges[i], actual.ranges[i]),
  );
  compare(HEAP_BASE, expected.heap, actual.heap);
  expect([...actual.pages.keys()].sort(), `${file} sparse pages`).toEqual(
    Object.keys(expected.pages).map(Number).sort(),
  );
  for (const [page, bytes] of actual.pages)
    compare(page * PAGE_SIZE, expected.pages[page], bytes);
}

async function compareReference(
  directory: string,
  output: string,
  version: 1 | 2,
) {
  const reference = await loadReference(directory, version);
  const actual = await replayBattleTape(reference.tape);
  const expected = reference.checkpoints;
  const comparable = actual.checkpoints
    .filter(
      ({ kind }) => kind !== 'player-command' && kind !== 'battle-outcome',
    )
    .map((point) => {
      if (point.kind !== 'random') return point;
      // The Godot hook records the draw itself. Cocos also records its call-site label.
      const data = Object.fromEntries(
        Object.entries(point.data).filter(([key]) => key !== 'purpose'),
      );
      return { ...point, data };
    });
  const difference = firstDifference(expected, comparable, columns);
  const compare = (
    kinds: ReadonlySet<string>,
    select = (point: Checkpoint): Checkpoint => point,
  ) =>
    firstDifference(
      expected.filter(({ kind }) => kinds.has(kind)).map(select),
      comparable.filter(({ kind }) => kinds.has(kind)).map(select),
      columns,
    ) ?? null;
  const counts = (journal: Checkpoint[]) => {
    const counts: Record<string, number> = {};
    for (const { kind } of journal) counts[kind] = (counts[kind] ?? 0) + 1;
    return counts;
  };
  const field = ({ kind, data }: Checkpoint) => ({
    kind,
    data: {
      round: data.round,
      phase: data.phase,
      dimensions: data.dimensions,
      grid: data.grid,
    },
  });
  const firstRandomDifference = compare(new Set(['random']));
  const randomAt = (journal: Checkpoint[], index: number) => {
    const draws = journal.filter(({ kind }) => kind === 'random');
    return draws[index - 1]?.data ?? null;
  };
  const report = {
    reference: {
      directory,
      traceSha256: reference.digest,
      tape: reference.tape,
    },
    matched: actual.complete && !difference && !actual.error,
    completed: actual.complete,
    commands: { choices: actual.choices, turns: actual.turns },
    sessionError: actual.error ?? null,
    firstDifference: difference ?? null,
    firstRandomDifference: firstRandomDifference && {
      ...firstRandomDifference,
      godot: randomAt(expected, firstRandomDifference.checkpoint),
      cocos: randomAt(actual.checkpoints, firstRandomDifference.checkpoint),
    },
    firstFieldDifference: compare(
      version === 1 ? fieldCheckpoints : victoryFields,
      field,
    ),
    firstTriggerDifference: compare(new Set(['script-checkpoint'])),
    firstAiDifference: compare(new Set(['ai-start', 'ai-end'])),
    firstActionDifference: compare(
      new Set(['walk', 'attack', 'cast', 'effect', 'remove-unit']),
    ),
    firstPlayerDifference: compare(
      new Set([
        'player-ready',
        'player-input',
        'select-unit',
        'player-movement',
        'move-unit',
        'player-wait',
        'battle-command',
        'player-end',
      ]),
    ),
    firstOutcomeDifference: compare(
      new Set(['battle-loop-exit', 'scenario-entry']),
    ),
    outcome: actual.outcome,
    successor: actual.successor,
    counts: { godot: counts(expected), cocos: counts(comparable) },
    decisions: actual.decisions,
  };
  await mkdir(output, { recursive: true });
  await Promise.all([
    writeFile(join(output, 'godot.jsonl'), compactJournal(expected)),
    writeFile(join(output, 'cocos.jsonl'), compactJournal(actual.checkpoints)),
    writeFile(
      join(output, 'report.json'),
      JSON.stringify(report, null, 2) + '\n',
    ),
  ]);

  if (difference)
    throw new Error(
      `First battle difference at event ${difference.checkpoint} (${difference.kind}), ${difference.field}: Godot=${JSON.stringify(difference.expected)}, Cocos=${JSON.stringify(difference.actual)}. See ${output}/report.json`,
    );
  expect(actual.error).toBeUndefined();
  expect(actual.complete).toBe(true);
  if (reference.tape.version === 2) {
    const { result, round, successor } = reference.tape.expected;
    expect(actual.outcome).toEqual({ result, round });
    expect(actual.successor).toEqual(successor);
    await compareBoundaryMemory(
      directory,
      reference.boundaries.get(`${reference.tape.scenario}:scenario-exit`),
      actual.exitMemory,
    );
    await compareBoundaryMemory(
      directory,
      reference.boundaries.get(`${successor.file}:scenario-entry`),
      actual.successorMemory,
    );
  }
}

const mainDirectory = process.env.XINGAI_MAIN_REFERENCE;
it.skipIf(!mainDirectory)(
  'replays the Godot main battle tape through the packaged campaign',
  () =>
    compareReference(
      mainDirectory!,
      process.env.XINGAI_MAIN_OUTPUT ?? '.xingai/evidence/t28-main-compare',
      1,
    ),
  160_000,
);

const victoryDirectory = process.env.XINGAI_VICTORY_REFERENCE;
it.skipIf(!victoryDirectory)(
  'matches the Godot S_000 victory and successor through the packaged campaign',
  () =>
    compareReference(
      victoryDirectory!,
      process.env.XINGAI_VICTORY_COMPARE_OUTPUT ??
        '.xingai/evidence/t28-victory-compare',
      2,
    ),
  160_000,
);
