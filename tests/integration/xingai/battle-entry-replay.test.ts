import { readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { expect, it } from 'vitest';
import type { BattleTurnCommand } from '../../../assets/scripts/core/xingai/battle/turns/player';
import type { MemorySnapshot } from '../../../assets/scripts/core/xingai/state/memory/memory';
import {
  replayBattleTape,
  type BattlePlaythroughTape,
  type BattleTapeCommand,
} from './support/battle-tape';

type Cell = readonly [x: number, y: number];

interface NativeBattleTape {
  readonly entry: { readonly file: string; readonly index: number };
  readonly options: { readonly seed: number };
  readonly decisions: readonly {
    readonly site: string;
    readonly row: number;
  }[];
  readonly commands: readonly {
    readonly round: number;
    readonly command:
      | { readonly kind: 'select' | 'target'; readonly slot: number }
      | { readonly kind: 'move'; readonly cell: Cell }
      | { readonly kind: 'attack' | 'wait' | 'end-phase' };
  }[];
  readonly inputs: readonly {
    readonly data: {
      readonly action: string;
      readonly details: {
        readonly cell: Cell;
        readonly target: number;
        readonly round: number;
      };
    };
  }[];
  readonly waits: readonly {
    readonly data: {
      readonly kind: string;
      readonly payload: {
        readonly slot: number;
        readonly legalDestinations: readonly Cell[];
        readonly controls?: readonly {
          readonly label: string;
          readonly enabled: boolean;
        }[];
        readonly targets?: readonly {
          readonly slot: number;
          readonly cell: Cell;
        }[];
      };
    };
  }[];
  readonly result: { readonly result: number; readonly round: number };
  readonly stop: { readonly file: string; readonly index: number };
}

function fromNativeTape(native: NativeBattleTape): BattlePlaythroughTape {
  const commands: BattleTapeCommand[] = [];
  const targets = native.inputs.filter(
    ({ data }) => data.action === 'attack-target',
  );
  let attackRound: number | undefined;
  const at = ([x, y]: Cell) => ({ x, y });
  for (const { command, round } of native.commands) {
    if (command.kind === 'target') expect(attackRound).toBe(round);
    else expect(attackRound).toBeUndefined();
    let action: BattleTurnCommand;
    switch (command.kind) {
      case 'attack':
        attackRound = round;
        continue;
      case 'target': {
        const hit = targets.shift()?.data.details;
        expect(hit).toMatchObject({ target: command.slot, round });
        attackRound = undefined;
        action = { kind: 'attack', cell: at(hit!.cell) };
        break;
      }
      case 'move':
        action = { kind: 'move', cell: at(command.cell) };
        break;
      case 'select':
        action = { kind: 'select', slot: command.slot };
        break;
      case 'wait':
      case 'end-phase':
        action = { kind: command.kind };
        break;
      default:
        throw new Error(
          `Unsupported battle tape command ${JSON.stringify(command)}`,
        );
    }
    commands.push({ round, command: action });
  }
  expect(attackRound).toBeUndefined();
  expect(targets).toHaveLength(0);
  return {
    version: 2,
    scenario: native.entry.file,
    seed: native.options.seed,
    choices: native.decisions.map(({ site, row }) => ({
      kind: 'choice',
      file: native.entry.file,
      scene: Number(site.split('.')[0]),
      selected: [row],
    })),
    commands,
    expected: {
      result: native.result.result,
      round: native.result.round,
      successor: { file: native.stop.file, index: native.stop.index },
    },
  };
}

function serializeMemory({ ranges, heap, pages }: MemorySnapshot) {
  const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
  return {
    ranges: ranges.map(encode),
    heap: encode(heap),
    pages: Object.fromEntries(
      [...pages].map(([page, bytes]) => [page, encode(bytes)]),
    ),
  };
}

const save = process.env.XINGAI_BATTLE_ENTRY_SAVE;
const tape = process.env.XINGAI_BATTLE_NATIVE_TAPE;
const successor = process.env.XINGAI_BATTLE_NATIVE_SUCCESSOR;
const output = process.env.XINGAI_BATTLE_ENTRY_REPLAY_OUTPUT;

it.skipIf(!save || !tape)(
  'replays a recorded native battle from a campaign entry save',
  async () => {
    const [body, text] = await Promise.all([
      readFile(save!, 'utf8'),
      readFile(tape!, 'utf8'),
    ]);
    const native: NativeBattleTape = JSON.parse(text);
    const plan = fromNativeTape(native);
    const run = await replayBattleTape(plan, body);
    for (const checkpoint of run.checkpoints) {
      if (checkpoint.kind !== 'walk') continue;
      const widths = new Set(
        Object.values(checkpoint.units ?? {}).map((unit) => unit.length),
      );
      expect([...widths], 'V2 scripted and tactical walk unit columns').toEqual(
        [20],
      );
    }
    const memory = run.successorMemory && serializeMemory(run.successorMemory);
    const movement = run.checkpoints
      .filter(({ kind }) => kind === 'player-movement')
      .map(({ data }) => ({
        slot: data.slot,
        legalDestinations: data.legalDestinations,
      }));
    const attackMenus = run.attackPrompts.map(({ enabled }) => enabled);
    const attackPickers = run.attackPrompts
      .filter(({ command }) => command === 'attack')
      .map(({ slot, targets }) => ({ slot, targets }));
    if (output)
      await writeFile(
        output,
        JSON.stringify({
          error: run.error,
          nativeCommands: native.commands.length,
          campaignCommands: run.turns,
          outcome: run.outcome,
          successor: run.successor,
          memory,
          movement,
          attackMenus,
          attackPickers,
        }) + '\n',
        { flag: 'wx' },
      );
    expect(run.error).toBeUndefined();
    expect(run.complete).toBe(true);
    expect(run.turns).toBe(plan.commands.length);
    expect(run.successor).toEqual(plan.expected.successor);
    expect(memory).toBeDefined();
    const expectedMovement = native.waits
      .filter(({ data }) => data.kind === 'player-movement')
      .map(
        ({
          data: {
            payload: { slot, legalDestinations },
          },
        }) => ({
          slot,
          legalDestinations,
        }),
      );
    expect(movement).toHaveLength(expectedMovement.length);
    for (const [index, prompt] of expectedMovement.entries())
      expect(movement[index], `movement prompt ${index + 1}`).toEqual(prompt);
    const expectedAttackMenus = native.waits
      .flatMap(({ data }) =>
        data.kind === 'command-menu'
          ? (data.payload.controls?.filter(({ label }) => label === '攻击') ??
            [])
          : [],
      )
      .map(({ enabled }) => enabled);
    expect(attackMenus).toHaveLength(expectedAttackMenus.length);
    for (const [index, enabled] of expectedAttackMenus.entries())
      expect(attackMenus[index], `attack menu ${index + 1}`).toBe(enabled);
    const expectedAttackPickers = native.waits
      .filter(({ data }) => data.kind === 'attack-target')
      .map(({ data: { payload } }) => ({
        slot: payload.slot,
        targets: payload.targets!.map(({ slot, cell }) => ({ slot, cell })),
      }));
    expect(attackPickers).toHaveLength(expectedAttackPickers.length);
    for (const [index, picker] of expectedAttackPickers.entries())
      expect(attackPickers[index], `attack picker ${index + 1}`).toEqual(
        picker,
      );
    if (successor) {
      const expected = JSON.parse(await readFile(successor, 'utf8'));
      expect(expected.scenario).toBe(run.successor?.index);
      expect(
        isDeepStrictEqual(memory, expected.mem),
        'successor memory differs from the native autosave',
      ).toBe(true);
    }
  },
  180_000,
);
