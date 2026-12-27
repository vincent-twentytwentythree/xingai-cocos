import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const unitFields = [
  'slot',
  'person',
  'kind',
  'ai',
  'state',
  'x',
  'y',
  'hp',
  'mp',
  'sp',
  'flags',
  'status',
  'buffs',
  'class',
  'level',
] as const;

type Field = string | number | boolean | null;
export type Value =
  Field | readonly Value[] | { readonly [key: string]: Value };
export type UnitRow = readonly (number | readonly number[])[];
type Units = Record<string, UnitRow>;

export interface Checkpoint {
  readonly kind: string;
  readonly data: Readonly<Record<string, Value>>;
  readonly units?: Units;
}

interface TraceRow {
  readonly kind: string;
  readonly scenario: string | null;
  readonly scene: number | null;
  readonly data: Record<string, unknown>;
}

interface Capture {
  readonly version: number;
  readonly matchingRuns: number;
  readonly playerProfileVerified: boolean;
  readonly traceSha256: string;
  readonly events: number;
  readonly result: Record<string, number>;
  readonly aftermath: { file: string; scene: number; gold: number };
  readonly selectedOptions: string[];
}

const battleKinds = new Set([
  'deployment',
  'phase-start',
  'player-ready',
  'commander-movement',
  'player-wait',
  'player-end',
  'phase-ready',
  'ai-start',
  'walk',
  'attack',
  'cast',
  'ai-end',
  'phase-end',
  'battle-loop-exit',
]);

export function cleanChoice(label: string): string {
  return label
    .replace(/^\d+\.\s*/, '')
    .replace(/\[C[0-9a-f]{2}/gi, '')
    .replace(/\]/g, '')
    .trim();
}

export async function loadCityReference(directory: string) {
  const [trace, metadata] = await Promise.all([
    readFile(join(directory, 'trace-1.jsonl'), 'utf8'),
    readFile(join(directory, 'capture.json'), 'utf8'),
  ]);
  const capture = JSON.parse(metadata) as Capture;
  const rows = trace
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as TraceRow);
  const digest = createHash('sha256').update(trace).digest('hex');
  if (
    capture.version !== 1 ||
    !capture.playerProfileVerified ||
    capture.matchingRuns < 2 ||
    capture.traceSha256 !== digest ||
    capture.events !== rows.length ||
    rows[0]?.kind !== 'format' ||
    JSON.stringify(rows[0].data.unitFields) !== JSON.stringify(unitFields)
  )
    throw new Error(
      'The Godot city trace does not match its verified capture metadata',
    );

  const choices: {
    file: string;
    scene: number;
    row: number;
    label: string;
    modal: boolean;
  }[] = [];
  const checkpoints: Checkpoint[] = [];
  const battleResults: Checkpoint[] = [];
  const effects: Record<string, number> = {};
  const units: Units = {};
  let seed: number | undefined;
  for (const { kind, scenario, scene, data } of rows) {
    for (const row of (data.units as UnitRow[] | undefined) ?? []) {
      const slot = row[0] as number;
      if (row.length === 1) delete units[slot];
      else units[slot] = row;
    }
    if (kind === 'input') {
      const { row, options } = (data.details ?? {}) as {
        row?: number;
        options?: string[];
      };
      if (
        (data.action === 'choice' || data.action === 'setup-option') &&
        scenario !== null &&
        scene !== null &&
        row !== undefined &&
        options?.[row]
      ) {
        const choice = {
          file: scenario,
          scene,
          row,
          label: cleanChoice(options[row]),
          modal: data.action === 'setup-option',
        };
        choices.push(choice);
        checkpoints.push({ kind: 'choice', data: choice });
      }
    } else if (kind === 'battle-seed') {
      seed = data.seed as number;
      checkpoints.push({ kind, data: { seed, map: data.map as number } });
    } else if (battleKinds.has(kind)) {
      const fields = { ...data };
      delete fields.units;
      checkpoints.push({
        kind,
        data: fields as Checkpoint['data'],
        units: { ...units },
      });
    } else if (kind === 'scenario-entry') {
      checkpoints.push({
        kind,
        data: { file: scenario, ...data } as Checkpoint['data'],
      });
    } else if (kind === 'sortie-result') {
      const fields = { ...data };
      delete fields.parameter;
      checkpoints.push({ kind, data: fields as Checkpoint['data'] });
    } else if (kind === 'aftermath-ready') {
      checkpoints.push({
        kind,
        data: { file: scenario, scene, gold: capture.aftermath.gold },
      });
    } else if (kind === 'effect' || kind === 'remove-unit') {
      const key =
        kind === 'effect' ? `effect:${String(data.effectKind)}` : kind;
      effects[key] = (effects[key] ?? 0) + 1;
      const {
        map,
        round,
        phase,
        slot,
        effectKind,
        hpLoss,
        mpLoss,
        expGain,
        weaponExp,
        armourExp,
      } = data;
      battleResults.push({
        kind: kind === 'effect' ? 'result-panel' : kind,
        data: {
          map,
          round,
          phase,
          slot,
          ...(kind === 'effect'
            ? { effectKind, hpLoss, mpLoss, expGain, weaponExp, armourExp }
            : {}),
        } as Checkpoint['data'],
      });
    }
  }
  if (
    seed !== 216 ||
    choices.length !== 10 ||
    JSON.stringify(choices.map(({ label }) => label)) !==
      JSON.stringify(capture.selectedOptions) ||
    !checkpoints.some(({ kind }) => kind === 'deployment') ||
    !checkpoints.some(
      ({ kind, data }) =>
        kind === 'battle-loop-exit' &&
        Object.entries(capture.result).every(
          ([key, value]) => data[key] === value,
        ),
    ) ||
    !checkpoints.some(
      ({ kind, data }) =>
        kind === 'aftermath-ready' &&
        Object.entries(capture.aftermath).every(
          ([key, value]) => data[key] === value,
        ),
    )
  )
    throw new Error(
      'The Godot city capture is missing required route checkpoints',
    );
  return { seed, choices, checkpoints, battleResults, effects, digest };
}

function fields(value: Value | undefined): value is Record<string, Value> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function firstField(
  expected: Value | undefined,
  actual: Value | undefined,
  path: string,
):
  | {
      field: string;
      expected: Value | undefined;
      actual: Value | undefined;
    }
  | undefined {
  if (expected === actual) return;
  if (Array.isArray(expected) && Array.isArray(actual)) {
    for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
      const difference = firstField(expected[i], actual[i], `${path}[${i}]`);
      if (difference) return difference;
    }
  } else if (fields(expected) && fields(actual)) {
    for (const key of new Set([
      ...Object.keys(expected),
      ...Object.keys(actual),
    ])) {
      const difference = firstField(
        expected[key],
        actual[key],
        path ? `${path}.${key}` : key,
      );
      if (difference) return difference;
    }
  } else {
    return { field: path, expected, actual };
  }
}

export function firstDifference(
  expected: Checkpoint[],
  actual: Checkpoint[],
  columns: readonly string[] = unitFields,
) {
  for (
    let index = 0;
    index < Math.max(expected.length, actual.length);
    index++
  ) {
    const left = expected[index];
    const right = actual[index];
    const difference =
      firstField(left?.kind, right?.kind, 'kind') ??
      firstField(left?.data, right?.data, '') ??
      firstField(left?.units, right?.units, 'units');
    if (difference) {
      const field = difference.field.replace(
        /^units\.(\d+)\[(\d+)\]/,
        (_, slot: string, column: string) =>
          `units.${slot}.${columns[Number(column)]}`,
      );
      return {
        checkpoint: index + 1,
        kind: left?.kind,
        round: left?.data.round,
        phase: left?.data.phase,
        ...difference,
        field,
      };
    }
  }
}

export function compactJournal(checkpoints: Checkpoint[]): string {
  let previous: Units = {};
  return (
    checkpoints
      .map(({ kind, data, units }) => {
        if (!units) return JSON.stringify({ kind, ...data });
        const changes: UnitRow[] = [];
        for (const slot of new Set([
          ...Object.keys(previous),
          ...Object.keys(units),
        ])) {
          if (JSON.stringify(previous[slot]) !== JSON.stringify(units[slot])) {
            changes.push(units[slot] ?? [Number(slot)]);
          }
        }
        previous = units;
        return JSON.stringify({ kind, ...data, units: changes });
      })
      .join('\n') + '\n'
  );
}
