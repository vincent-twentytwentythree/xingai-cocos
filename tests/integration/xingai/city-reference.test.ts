import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createCampaignSession } from '../../../assets/scripts/application/xingai/session/campaign';
import type { SessionUpdate } from '../../../assets/scripts/application/xingai/session/session';
import { BATTLE_STATE } from '../../../assets/scripts/core/xingai/battle/map/deployment';
import type { CommonEexProtocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  NO_PERSON,
  SORTIE_LIST,
} from '../../../assets/scripts/core/xingai/state/records/layout';
import { cell, observeCampaignBattle } from './support/battle-observer';
import { openBattleReplayPackage } from './support/battle-tape';
import {
  cleanChoice,
  compactJournal,
  firstDifference,
  loadCityReference,
} from './support/city-reference';

const referenceDirectory = process.env.XINGAI_CITY_REFERENCE;
const output =
  process.env.XINGAI_CITY_OUTPUT ?? '.xingai/evidence/t22-cocos-city-compare';
it.skipIf(!referenceDirectory)(
  'compares the S_107 city route with the verified Godot run',
  async () => {
    const reference = await loadCityReference(referenceDirectory!);
    const pack = await openBattleReplayPackage();

    let choiceIndex = 0;
    let waited = false;
    let openedSortie = false;
    let enteredBattle = false;
    let exitedBattle = false;
    let returned = false;
    let state: CampaignState;
    let sessionError: string | undefined;
    const setup = vi.spyOn(CampaignState.prototype, 'newGame');
    const {
      ai,
      battleResults,
      checkpoints,
      countEffect,
      decisions,
      effects,
      observeResult,
      push,
      seedBattle,
      snapshot,
    } = observeCampaignBattle(() => state);

    let finish: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const session = createCampaignSession(
      pack,
      (update) => {
        if (update.entered) observeEntry(update.entered);
        // Replies and player commands must run after the session publishes its wait.
        queueMicrotask(() => {
          try {
            handle(update);
          } catch (error) {
            sessionError =
              error instanceof Error ? error.message : String(error);
            finish();
          }
        });
      },
      ai,
      undefined,
      observeResult,
    );

    function observeEntry({
      file,
      index,
    }: NonNullable<SessionUpdate<CommonEexProtocol>['entered']>) {
      state ??= setup.mock.contexts[0] as CampaignState;
      const name = file.replace(/\.eex$/, '');
      push('scenario-entry', {
        file: name,
        index,
        party: state.partyIds(),
        gold: state.gold,
      });
      if (name === 'S_107') {
        enteredBattle = true;
        seedBattle(reference.seed);
      } else if (enteredBattle) {
        returned = name === 'R_107';
      }
    }

    function handle(update: SessionUpdate<CommonEexProtocol>) {
      if (sessionError) return;
      for (const effect of update.effects) {
        if (effect.kind === 'battle-motion') {
          for (const motion of effect.motions) countEffect(motion.kind);
        } else if (
          effect.kind.startsWith('battle-') &&
          effect.kind !== 'battle-refresh'
        ) {
          countEffect(effect.kind);
        }
      }
      const view = update.phase;
      if (view.kind === 'fault') throw new Error(view.message);
      if (view.kind === 'ended')
        throw new Error('The campaign ended before the R_107 aftermath');
      if (!('location' in view)) return;
      const { file, scene } = view.location;
      if (file === 'S_107.eex' && scene === 2 && !exitedBattle) {
        snapshot('battle-loop-exit', {
          result: state.memory.r8(BATTLE_STATE + 1),
          vmScene: scene,
        });
        exitedBattle = true;
      }
      if (view.kind === 'idle') {
        if (file !== 'R_107.eex' || openedSortie)
          throw new Error(`Unexpected idle at ${file} scene ${scene}`);
        openedSortie = true;
        const maximum = state.sortieMax;
        const forced: number[] = [];
        for (let i = 0; i < 20; i++) {
          const person = state.sortiePerson('forced', i);
          if (person !== NO_PERSON) forced.push(person);
        }
        const selection = session.openSortie(update.generation);
        const selected: number[] = [];
        for (let i = 0; i < maximum; i++) {
          const person = state.memory.r16(SORTIE_LIST + i * 2);
          if (person !== NO_PERSON) selected.push(person);
        }
        push('sortie-result', {
          forced,
          maximum,
          selected,
          showedDialog: !!selection,
        });
        if (selection) {
          expect(
            session.submitSortie(selection, {
              kind: 'confirm',
              people: forced,
            }),
          ).toBe(true);
        }
        return;
      }
      if (view.kind === 'waiting') {
        const { token, request } = view.pending;
        if (request.kind === 'effect') {
          expect(
            session.reply({
              ...token,
              kind: 'effect',
              payload: { kind: 'done' },
            }),
          ).toBe(true);
          return;
        }
        if (returned) {
          push('aftermath-ready', { file: 'R_107', scene, gold: state.gold });
          finish();
          return;
        }
        const input = request.payload;
        if (input.kind === 'choice') {
          const choice = reference.choices[choiceIndex++];
          if (!choice || input.options[choice.row] === undefined)
            throw new Error(`Unexpected choice at ${file} scene ${scene}`);
          push('choice', {
            file: file.replace(/\.eex$/, ''),
            scene,
            row: choice.row,
            label: cleanChoice(input.options[choice.row]),
            modal: input.modal,
          });
          expect(
            session.reply({
              ...token,
              kind: 'input',
              payload: { kind: 'choice', selected: [choice.row] },
            }),
          ).toBe(true);
        } else if (input.kind === 'yes-no') {
          throw new Error(`Unexpected yes/no prompt at ${file} scene ${scene}`);
        } else {
          expect(
            session.reply({
              ...token,
              kind: 'input',
              payload: { kind: 'ack' },
            }),
          ).toBe(true);
        }
      } else if (view.kind === 'battle-turn') {
        const { turn } = view;
        if (!waited && !turn.selection) {
          const commander = update.board?.units.find(
            ({ cell: { x, y } }) => x === 11 && y === 0,
          );
          if (!commander) throw new Error('Missing city commander at (11, 0)');
          expect(
            session.submitBattleTurn(turn, {
              kind: 'select',
              slot: commander.slot,
            }),
          ).toBe(true);
        } else if (!waited && turn.selection) {
          const { slot, moveCells } = turn.selection;
          const origin = state.unit(slot).position;
          const legalDestinations = moveCells
            .filter(
              (move) =>
                move.legal &&
                (move.cell.x !== origin.x || move.cell.y !== origin.y),
            )
            .map((move) => cell(move.cell));
          snapshot('commander-movement', { slot, legalDestinations });
          waited = true;
          expect(session.submitBattleTurn(turn, { kind: 'wait' })).toBe(true);
        } else {
          expect(session.submitBattleTurn(turn, { kind: 'end-phase' })).toBe(
            true,
          );
        }
      }
    }

    const timeout = setTimeout(() => {
      sessionError = 'The city route stalled before the R_107 aftermath';
      finish();
    }, 150_000);
    try {
      await session.newGame();
      await done;
    } finally {
      clearTimeout(timeout);
      session.returnToTitle();
      vi.restoreAllMocks();
    }
    const difference = firstDifference(reference.checkpoints, checkpoints);
    const resultDifference = firstDifference(
      reference.battleResults,
      battleResults,
    );
    await mkdir(output, { recursive: true });
    await Promise.all([
      writeFile(join(output, 'cocos.jsonl'), compactJournal(checkpoints)),
      writeFile(
        join(output, 'cocos-results.jsonl'),
        compactJournal(battleResults),
      ),
      writeFile(
        join(output, 'godot-results.jsonl'),
        compactJournal(reference.battleResults),
      ),
      writeFile(
        join(output, 'report.json'),
        JSON.stringify(
          {
            reference: {
              directory: referenceDirectory,
              traceSha256: reference.digest,
              seed: reference.seed,
            },
            firstDifference: difference ?? null,
            firstBattleResultDifference: resultDifference ?? null,
            battleResultCounts: Object.fromEntries(
              ['result-panel', 'remove-unit'].map((kind) => [
                kind,
                {
                  godot: reference.battleResults.filter(
                    (row) => row.kind === kind,
                  ).length,
                  cocos: battleResults.filter((row) => row.kind === kind)
                    .length,
                },
              ]),
            ),
            sessionError: sessionError ?? null,
            checkpointCounts: {
              godot: reference.checkpoints.length,
              cocos: checkpoints.length,
            },
            playerRounds: checkpoints
              .filter(({ kind }) => kind === 'player-ready')
              .map(({ data }) => data.round),
            battleExit:
              checkpoints.find(({ kind }) => kind === 'battle-loop-exit')
                ?.data ?? null,
            aftermath:
              checkpoints.find(({ kind }) => kind === 'aftermath-ready')
                ?.data ?? null,
            effects: { godot: reference.effects, cocos: effects },
            decisions,
          },
          null,
          2,
        ) + '\n',
      ),
    ]);
    if (difference)
      throw new Error(
        `First city difference at ${difference.kind ?? 'end of Godot trace'} checkpoint ${difference.checkpoint}, round ${difference.round ?? '-'}, phase ${difference.phase ?? '-'}, ${difference.field}: Godot=${JSON.stringify(difference.expected)}, Cocos=${JSON.stringify(difference.actual)}. See ${output}/report.json`,
      );
    if (sessionError) throw new Error(sessionError);
    if (resultDifference)
      throw new Error(
        `First city battle result difference at ${resultDifference.kind ?? 'end of Godot trace'} event ${resultDifference.checkpoint}, round ${resultDifference.round ?? '-'}, phase ${resultDifference.phase ?? '-'}, ${resultDifference.field}: Godot=${JSON.stringify(resultDifference.expected)}, Cocos=${JSON.stringify(resultDifference.actual)}. See ${output}/report.json`,
      );
  },
  160_000,
);
