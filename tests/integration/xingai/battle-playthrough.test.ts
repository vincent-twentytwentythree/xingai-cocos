import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  replayBattleTape,
  type BattlePlaythroughTape,
} from './support/battle-tape';
import { compactJournal, type Checkpoint } from './support/city-reference';

const output =
  process.env.XINGAI_VICTORY_OUTPUT ?? '.xingai/evidence/t28-victory';

const victory: BattlePlaythroughTape = {
  version: 2,
  scenario: 'S_000',
  seed: 2,
  choices: [
    { file: 'R_150', scene: 2, kind: 'choice', selected: [1] },
    { file: 'R_150', scene: 2, kind: 'choice', selected: [0] },
    { file: 'R_150', scene: 2, kind: 'choice', selected: [1] },
    { file: 'R_150', scene: 2, kind: 'choice', selected: [1] },
    { file: 'R_150', scene: 3, kind: 'choice', selected: [1] },
    { file: 'R_150', scene: 3, kind: 'choice', selected: [0] },
    { file: 'R_150', scene: 3, kind: 'choice', selected: [0] },
    { file: 'R_150', scene: 3, kind: 'choice', selected: [1] },
    { file: 'R_150', scene: 3, kind: 'choice', selected: [1] },
    { file: 'R_150', scene: 3, kind: 'choice', selected: [0] },
    { file: 'R_150', scene: 3, kind: 'choice', selected: [1] },
  ],
  commands: [
    { round: 2, command: { kind: 'select', slot: 0 } },
    { round: 2, command: { kind: 'move', cell: { x: 9, y: 1 } } },
    { round: 2, command: { kind: 'wait' } },
    ...Array.from({ length: 9 }, (_, index) => ({
      round: index + 2,
      command: { kind: 'end-phase' } as const,
    })),
  ],
  expected: {
    result: 2,
    round: 10,
    successor: { file: 'R_001', index: 2 },
  },
};

function unitEvidence(checkpoint: Checkpoint | undefined, slot: number) {
  const row = checkpoint?.units?.[slot];
  if (!checkpoint || !row) return undefined;
  const [, person, , , state, x, y, hp, , , , , , , level] = row;
  return {
    slot,
    person,
    state,
    cell: [x, y],
    hp,
    level,
    round: checkpoint.data.round,
    phase: checkpoint.data.phase,
  };
}

it('wins S_000 through player commands and repeats the natural entry to R_001', async () => {
  await mkdir(output, { recursive: true });
  const write = (file: string, data: object) =>
    writeFile(join(output, file), JSON.stringify(data, null, 2) + '\n');
  await write('tape.json', victory);

  const runs = [];
  for (const count of [1, 2]) {
    const run = await replayBattleTape(victory);
    const journal = compactJournal(run.checkpoints);
    const digest = createHash('sha256').update(journal).digest('hex');
    await writeFile(join(output, `run-${count}.jsonl`), journal);
    runs.push({ run, journal, digest });
  }

  const [first, second] = runs;
  const { checkpoints } = first.run;
  const entry = checkpoints.filter(({ kind }) => kind === 'scenario-entry');
  const playerCommands = checkpoints.filter(
    ({ kind }) => kind === 'player-command',
  );
  const origin = unitEvidence(playerCommands[0], 0);
  const destination = unitEvidence(
    checkpoints.find(({ kind }) => kind === 'player-wait'),
    0,
  );
  const bossDefeats = checkpoints
    .filter(
      ({ kind, data }) =>
        kind === 'remove-unit' && (data.slot === 60 || data.slot === 61),
    )
    .map((checkpoint) =>
      unitEvidence(checkpoint, Number(checkpoint.data.slot)),
    );
  const outcome = checkpoints.find(({ kind }) => kind === 'battle-outcome');
  const finalBosses = [60, 61].map((slot) => unitEvidence(outcome, slot));
  const openingChoices = checkpoints.filter(
    ({ kind }) => kind === 'story-input',
  );
  const repeated = first.journal === second.journal;
  await write('run.json', {
    matchedRuns: repeated ? runs.length : 1,
    seedSource: 'fixed monotonic clock at battlefield initialization',
    seed: checkpoints.find(({ kind }) => kind === 'deployment')?.data.rngState,
    runs: runs.map(({ run, digest }) => ({
      sha256: digest,
      complete: run.complete,
      error: run.error ?? null,
      outcome: run.outcome,
      successor: run.successor,
      choices: run.choices,
      commands: run.turns,
    })),
    entries: entry.map(({ data }) => data),
    openingChoices: openingChoices.map(({ data }) => data),
    origin,
    destination,
    bossDefeats,
    finalBosses,
  });

  for (const { run } of runs) {
    expect(run.error).toBeUndefined();
    expect(run.complete).toBe(true);
    expect(run.outcome).toEqual({ result: 2, round: 10 });
    expect(run.successor).toEqual(victory.expected.successor);
  }
  expect(repeated, 'battle journals must be byte-identical').toBe(true);
  expect(entry.map(({ data }) => data.file)).toEqual([
    'R_000',
    'R_001',
    'R_150',
    'S_000',
    'R_001',
  ]);
  expect(
    checkpoints.find(({ kind }) => kind === 'deployment')?.data.rngState,
  ).toBe(2);
  expect(origin).toMatchObject({ cell: [10, 6], hp: 224, level: 3, round: 2 });
  expect(destination).toMatchObject({
    cell: [9, 1],
    hp: 224,
    level: 3,
    round: 2,
  });
  expect(bossDefeats).toMatchObject([
    { person: 146, cell: [9, 11], hp: 0, round: 7, phase: 1 },
    { person: 146, cell: [8, 11], hp: 0, round: 9, phase: 1 },
    { person: 147, cell: [4, 12], hp: 0, round: 10, phase: 1 },
  ]);
  expect(finalBosses).toMatchObject([
    { person: 146, state: 3, hp: 0 },
    { person: 147, state: 3, hp: 0 },
  ]);
}, 320_000);
