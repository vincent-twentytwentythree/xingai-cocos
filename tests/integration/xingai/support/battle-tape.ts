import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';
import { PackageContent } from '../../../../assets/scripts/adapters/xingai/content/package-content';
import { createCampaignSession } from '../../../../assets/scripts/application/xingai/session/campaign';
import type { SessionUpdate } from '../../../../assets/scripts/application/xingai/session/session';
import type { BattleTurnCommand } from '../../../../assets/scripts/core/xingai/battle/turns/player';
import type { CommonEexProtocol } from '../../../../assets/scripts/core/xingai/eex/handlers/protocol';
import { EexMachine } from '../../../../assets/scripts/core/xingai/eex/machine/machine';
import type { MemorySnapshot } from '../../../../assets/scripts/core/xingai/state/memory/memory';
import { CampaignState } from '../../../../assets/scripts/core/xingai/state/records/campaign';
import { cell, observeCampaignBattle } from './battle-observer';
import { legalDestinations } from './battle-observer-shared';
import { cleanChoice } from './city-reference';

type Cell = readonly [number, number];

interface Turn {
  readonly round: number;
  readonly slot: number;
  readonly from: Cell;
  readonly to: Cell;
}

export interface BattleTape {
  readonly version: 1;
  readonly scenario: string;
  readonly seed: number;
  readonly choices: readonly number[];
  readonly turns: readonly Turn[];
  readonly stopAtRound: number;
}

export interface BattleTapeCommand {
  readonly round: number;
  readonly command: BattleTurnCommand;
}

export type BattleTapeChoice = {
  readonly file: string;
  readonly scene: number;
} & (
  | { readonly kind: 'choice'; readonly selected: readonly number[] }
  | { readonly kind: 'yes-no'; readonly yes: boolean }
);

export interface BattlePlaythroughTape {
  readonly version: 2;
  readonly scenario: string;
  readonly seed: number;
  readonly choices: readonly BattleTapeChoice[];
  readonly commands: readonly BattleTapeCommand[];
  readonly expected: {
    readonly result: number;
    readonly round: number;
    readonly successor: { readonly file: string; readonly index: number };
  };
}

export async function openBattleReplayPackage() {
  const resources = process.env.XINGAI_PACKAGE_RESOURCES ?? 'assets/resources';
  return PackageContent.open({
    async loadJson(path) {
      return JSON.parse(
        await readFile(join(resources, path + '.json'), 'utf8'),
      );
    },
    async loadBuffer(path) {
      return {
        bytes: new Uint8Array(await readFile(join(resources, path + '.bin'))),
        release() {},
      };
    },
  });
}

export async function replayBattleTape(
  tape: BattleTape | BattlePlaythroughTape,
  entrySave?: string,
) {
  const pack = await openBattleReplayPackage();
  const setup = vi.spyOn(CampaignState.prototype, 'newGame');
  let state: CampaignState;
  let scene = 0;
  let file = '';
  let choice = 0;
  let turn = 0;
  let inputRound = 0;
  let progress: 'select' | 'move' | 'wait' | 'end' = 'select';
  let complete = false;
  let error: string | undefined;
  let successor: { file: string; index: number } | undefined;
  let outcome: { result: number; round: number } | undefined;
  let exitMemory: MemorySnapshot | undefined;
  let successorMemory: MemorySnapshot | undefined;
  let restoreClock: (() => void) | undefined;
  const attackPrompts: {
    readonly command: 'attack' | 'wait';
    readonly slot: number;
    readonly enabled: boolean;
    readonly targets: readonly { readonly slot: number; readonly cell: Cell }[];
  }[] = [];
  const observer = observeCampaignBattle(() => state, {
    scene: () => scene,
    victory: tape.version === 2,
  });
  const { push, snapshot, round, phase, result, seedBattle } = observer;
  const advance = EexMachine.prototype.advance;
  vi.spyOn(EexMachine.prototype, 'advance').mockImplementation(function (
    this: EexMachine<unknown>,
    ...args
  ) {
    const step = advance.apply(this, args);
    scene = step.cursor.scene;
    if (
      tape.version === 2 &&
      file === tape.scenario &&
      (step.kind === 'finish' || step.kind === 'transition')
    )
      exitMemory ??= state.memory.snapshot();
    return step;
  });

  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const fail = (cause: unknown) => {
    error ??= cause instanceof Error ? cause.message : String(cause);
    finish();
  };
  const session = createCampaignSession(
    pack,
    (update) => {
      if (update.entered) {
        state ??= setup.mock.contexts[0] as CampaignState;
        const { file: entered, index } = update.entered;
        if (tape.version === 2 && file === tape.scenario) {
          successor = { file: entered.replace(/\.eex$/, ''), index };
          successorMemory = state.memory.snapshot();
          outcome = { result: result(), round: round() };
          snapshot('battle-outcome', { file, successor, ...outcome });
        }
        file = entered.replace(/\.eex$/, '');
        scene = 0;
        push('scenario-entry', {
          file,
          index,
          party: state.partyIds(),
          gold: state.gold,
        });
        if (file === tape.scenario && !outcome) {
          if (tape.version === 1) seedBattle(tape.seed);
          else {
            // Battlefield initialization reads its starting seed from the clock.
            const clock = vi
              .spyOn(performance, 'now')
              .mockReturnValue(tape.seed);
            restoreClock = () => clock.mockRestore();
            seedBattle();
          }
        }
      }
      queueMicrotask(() => {
        if (complete || error) return;
        try {
          handle(update);
        } catch (cause) {
          fail(cause);
        }
      });
    },
    observer.ai,
    undefined,
    observer.observeResult,
  );

  const accepted = (ok: boolean, command: string) => {
    if (!ok) throw new Error(`Rejected ${command} at ${file} scene ${scene}`);
  };

  function handle({
    phase: view,
    generation,
    board,
  }: SessionUpdate<CommonEexProtocol>) {
    if (tape.version === 2 && outcome && successor) {
      if (
        outcome.result !== tape.expected.result ||
        outcome.round !== tape.expected.round ||
        successor.file !== tape.expected.successor.file ||
        successor.index !== tape.expected.successor.index
      )
        throw new Error(
          `Unexpected battle outcome ${JSON.stringify({ ...outcome, successor })}`,
        );
      if (choice !== tape.choices.length || turn !== tape.commands.length)
        throw new Error('Battle finished with unused tape inputs');
      complete = true;
      finish();
      return;
    }
    if (view.kind === 'fault') throw new Error(view.message);
    if (view.kind === 'ended')
      throw new Error('Campaign ended before the tape stop');
    if (view.kind === 'idle') {
      const sortie = session.openSortie(generation);
      if (sortie) {
        if (tape.version === 2)
          push('sortie', { file, scene, people: sortie.locked });
        accepted(
          session.submitSortie(sortie, {
            kind: 'confirm',
            people: sortie.locked,
          }),
          'sortie',
        );
      }
      return;
    }
    if (view.kind === 'waiting') {
      const { token, request } = view.pending;
      if (request.kind === 'effect') {
        accepted(
          session.reply({
            ...token,
            kind: 'effect',
            payload: { kind: 'done' },
          }),
          'effect reply',
        );
        return;
      }
      const input = request.payload;
      if (
        tape.version === 2 &&
        (input.kind === 'choice' || input.kind === 'yes-no')
      ) {
        const expected = tape.choices[choice++];
        const at = { file, scene: view.location.scene };
        if (
          expected?.kind !== input.kind ||
          expected.file !== at.file ||
          expected.scene !== at.scene
        )
          throw new Error(
            `Unexpected ${input.kind} at ${file} scene ${at.scene}: ${JSON.stringify(input)}`,
          );
        const reply =
          expected.kind === 'choice'
            ? { kind: expected.kind, selected: expected.selected }
            : { kind: expected.kind, yes: expected.yes };
        if (reply.kind === 'choice' && input.kind === 'choice')
          push('story-input', {
            ...at,
            input: reply.kind,
            selected: reply.selected,
            options: input.options.map(cleanChoice),
          });
        else if (reply.kind === 'yes-no' && input.kind === 'yes-no')
          push('story-input', {
            ...at,
            input: reply.kind,
            yes: reply.yes,
            text: input.text,
          });
        accepted(
          session.reply({ ...token, kind: 'input', payload: reply }),
          input.kind,
        );
        return;
      }
      if (input.kind === 'yes-no')
        throw new Error(
          `Unexpected yes/no at ${file} scene ${view.location.scene}`,
        );
      if (input.kind === 'choice' && tape.version === 1) {
        const row = tape.choices[choice++];
        if (row === undefined || input.options[row] === undefined)
          throw new Error(
            `Unexpected choice ${choice} at ${file} scene ${view.location.scene}`,
          );
        push('choice', {
          file,
          scene: view.location.scene,
          row,
          options: input.options.map(cleanChoice),
        });
        accepted(
          session.reply({
            ...token,
            kind: 'input',
            payload: { kind: 'choice', selected: [row] },
          }),
          'choice',
        );
      } else {
        accepted(
          session.reply({ ...token, kind: 'input', payload: { kind: 'ack' } }),
          'acknowledgment',
        );
      }
      return;
    }
    if (view.kind !== 'battle-turn') return;
    if (view.location.file !== `${tape.scenario}.eex`)
      throw new Error(`Unexpected player input in ${view.location.file}`);
    const selection = view.turn.selection;
    const submit = (action: Parameters<typeof session.submitBattleTurn>[1]) =>
      accepted(session.submitBattleTurn(view.turn, action), action.kind);
    if (tape.version === 2) {
      restoreClock?.();
      restoreClock = undefined;
      const step = tape.commands[turn++];
      if (!step || step.round !== round())
        throw new Error(
          `Missing tape command for round ${round()} at step ${turn}`,
        );
      const { command } = step;
      if (inputRound !== round()) {
        inputRound = round();
        snapshot('player-input');
      }
      if (command.kind === 'select') {
        const unit = state.unit(command.slot);
        push('select-unit', { slot: unit.slot, cell: cell(unit.position) });
      } else if (command.kind === 'move' && selection) {
        snapshot('player-movement', {
          slot: selection.slot,
          legalDestinations: legalDestinations(selection.moveCells),
        });
        push('move-unit', { slot: selection.slot, cell: cell(command.cell) });
      } else {
        push('battle-command', { command: command.kind });
      }
      if (
        selection?.mode === 'action' &&
        (command.kind === 'attack' || command.kind === 'wait')
      )
        attackPrompts.push({
          command: command.kind,
          slot: selection.slot,
          enabled: selection.attackCells.length > 0,
          targets: (selection.attackOccupants ?? []).map(({ slot, cell }) => ({
            slot,
            cell: [cell.x, cell.y] as const,
          })),
        });
      snapshot('player-command', {
        command: command.kind,
        slot:
          command.kind === 'select' ? command.slot : (selection?.slot ?? null),
        ...('cell' in command && command.cell
          ? { cell: cell(command.cell) }
          : {}),
        ...('id' in command && command.id !== undefined
          ? { id: command.id }
          : {}),
      });
      submit(step.command);
      return;
    }
    const command = tape.turns[turn];

    switch (progress) {
      case 'select': {
        if (selection) throw new Error('Unexpected existing unit selection');
        snapshot('player-input');
        if (!command && round() === tape.stopAtRound) {
          if (choice !== tape.choices.length)
            throw new Error('Battle reached the stop with unused choices');
          push('capture-stop', {
            round: round(),
            phase: phase(),
            result: result(),
          });
          complete = true;
          finish();
          return;
        }
        const unit =
          command && board?.units.find(({ slot }) => slot === command.slot);
        if (
          !command ||
          command.round !== round() ||
          !unit ||
          !view.turn.selectable.includes(command.slot) ||
          cell(unit.cell).some((value, index) => value !== command.from[index])
        )
          throw new Error(
            `Round ${round()} did not expose the tape's selectable unit at its origin`,
          );
        progress = 'move';
        push('select-unit', { slot: unit.slot, cell: cell(unit.cell) });
        submit({ kind: 'select', slot: unit.slot });
        return;
      }
      case 'move': {
        if (selection?.slot !== command.slot)
          throw new Error(`Selection did not settle on slot ${command.slot}`);
        const legal = selection.moveCells
          .filter(({ legal }) => legal)
          .map(({ cell }) => cell)
          .sort((left, right) => left.y - right.y || left.x - right.x);
        snapshot('player-movement', {
          slot: command.slot,
          legalDestinations: legal.map(cell),
        });
        const destination = legal.find(
          ({ x, y }) => x === command.to[0] && y === command.to[1],
        );
        if (!destination)
          throw new Error(`Illegal tape destination ${command.to.join(', ')}`);
        progress = 'wait';
        push('move-unit', { slot: command.slot, cell: cell(destination) });
        submit({ kind: 'move', cell: destination });
        return;
      }
      case 'wait': {
        const unit = board?.units.find(({ slot }) => slot === command.slot);
        if (
          selection?.slot !== command.slot ||
          !unit ||
          cell(unit.cell).some((value, index) => value !== command.to[index])
        )
          throw new Error(
            `Slot ${command.slot} did not move to ${command.to.join(', ')}`,
          );
        progress = 'end';
        push('battle-command', { command: 'wait' });
        submit({ kind: 'wait' });
        return;
      }
      case 'end':
        if (selection) throw new Error('Wait did not finish its selection');
        progress = 'select';
        turn++;
        push('battle-command', { command: 'end-phase' });
        submit({ kind: 'end-phase' });
    }
  }

  const timeout = setTimeout(
    () => fail('Timed out replaying the battle tape'),
    150_000,
  );
  try {
    if (entrySave === undefined) {
      await session.newGame();
    } else if ((await session.restoreCheckpoint(entrySave)) === undefined) {
      throw new Error('Battle entry save could not be restored');
    }
    await done;
  } catch (cause) {
    fail(cause);
  } finally {
    clearTimeout(timeout);
    restoreClock?.();
    // Teardown is outside the tape.
    vi.restoreAllMocks();
    session.returnToTitle();
  }
  return {
    ...observer,
    error,
    complete,
    choices: choice,
    turns: turn,
    outcome,
    successor,
    exitMemory,
    successorMemory,
    attackPrompts,
  };
}
