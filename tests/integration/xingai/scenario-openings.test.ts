import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { BattleBoardSnapshot } from '../../../assets/scripts/application/xingai/session/battle-board';
import { createCampaignSession } from '../../../assets/scripts/application/xingai/session/campaign';
import type { BattleTurnSelection } from '../../../assets/scripts/application/xingai/session/session';
import { BattlePictures } from '../../../assets/scripts/core/xingai/battle/map/pictures';
import type { BattleTurnCommand } from '../../../assets/scripts/core/xingai/battle/turns/player';
import type { EexInvocation } from '../../../assets/scripts/core/xingai/eex/machine/host';
import { EexMachine } from '../../../assets/scripts/core/xingai/eex/machine/machine';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import { SORTIE_LIST } from '../../../assets/scripts/core/xingai/state/records/layout';
import { legalDestinations } from './support/battle-observer-shared';
import { openBattleReplayPackage } from './support/battle-tape';

const output = process.env.XINGAI_OPENINGS_OUTPUT;
const play = process.env.XINGAI_OPENINGS_PLAY === '1';
const movesInput = process.env.XINGAI_OPENINGS_MOVES;
type Tick = { afterOps: number; slot: number; now: number; frames: number };
const timers = process.env.XINGAI_OPENINGS_CLOCK ?? movesInput;
type Cell = readonly [number, number];
type MoveCommand =
  | { kind: 'select' | 'move' | 'move-again'; cell: Cell }
  | { kind: 'wait' | 'script-choice'; row: number }
  | { kind: 'confirm' };
type MoveActor = {
  ordinal: number;
  slot: number;
  pid: number;
  to: Cell | null;
};
type MoveInput = MoveActor & { commands: MoveCommand[] };
type MoveSample = MoveActor & {
  from: Cell | null;
  legal: number[][];
  commands: MoveCommand[];
  after?: Cell;
  acted?: boolean;
  error: string | null;
};
type NativePlay = { pictureClock?: Tick[]; moves?: MoveInput[] };
type Op = [number, number, number, string];
type Prompt = {
  kind: string;
  next?: string;
  text?: string;
  options?: readonly string[];
  round?: number;
  turn?: number;
  map?: number;
  scene?: number;
  toolbar?: boolean;
  rng?: number;
  units?: { slot: number; pid: number; x: number; y: number; hp: number }[];
};
type Probe = {
  invocation(cursor: { pending?: unknown }): EexInvocation | undefined;
};

async function readPlay(directory: string, id: string): Promise<NativePlay> {
  return JSON.parse(await readFile(join(directory, id + '.json'), 'utf8'));
}

function battlePrompt(board: BattleBoardSnapshot, rng: number) {
  return {
    kind: 'battle-player',
    round: board.round,
    turn: board.round,
    map: board.map.id,
    rng,
    units: board.units.map(({ slot, person, cell, hp }) => ({
      slot,
      pid: person,
      x: cell.x,
      y: cell.y,
      hp,
    })),
  };
}

// Match the original game's WG_START / WG_PARTY development launcher. These
// independent fixtures must never generate campaign saves or successor links.
async function capture(
  pack: Awaited<ReturnType<typeof openBattleReplayPackage>>,
  id: string,
) {
  const index = Number(id.slice(2)) * 2 + Number(id.startsWith('S'));
  const ops: Op[] = [];
  const choices: {
    scene: number;
    section: number | undefined;
    pc: number | undefined;
    kind: string;
    selected: number[];
  }[] = [];
  let random!: CampaignState['random'];
  let unitAt!: CampaignState['unit'];
  const native = movesInput ? await readPlay(movesInput, id) : undefined;
  const nativeMoves = native?.moves;
  if (native && !Array.isArray(nativeMoves))
    throw new Error(`Missing native move samples for ${id}`);
  const evidence = {
    initialBoard: null as Prompt | null,
    moves: [] as MoveSample[],
    moveBlocker: null as string | null,
  };
  type Turn = { turn: BattleTurnSelection; board: BattleBoardSnapshot };
  let nextTurn: ((value: Turn) => void) | undefined;
  let sample: MoveSample | undefined;
  let latestBoard: BattleBoardSnapshot | undefined;
  let started = false;
  let departed = false;
  let updates = 0;
  let toolbar = false;
  let initialSeed: number | undefined;
  const seed = index % 2 ? index + 1 : null;
  const clock =
    play && seed !== null
      ? vi.spyOn(performance, 'now').mockReturnValue(seed)
      : undefined;
  const ticks =
    play && timers
      ? ((timers === movesInput ? native : await readPlay(timers, id))
          ?.pictureClock ?? [])
      : [];
  const animations = ticks.length
    ? (
        JSON.parse(
          new TextDecoder().decode(await pack.read('gfx/effects/index.json')),
        ) as { dt: { anims: Record<string, { records: unknown[] }> } }
      ).dt.anims
    : {};
  let pictures!: BattlePictures;
  let delivered = 0;
  function advancePictures() {
    while (
      delivered < ticks.length &&
      ticks[delivered].afterOps === ops.length
    ) {
      const { slot, now, frames } = ticks[delivered++];
      const picture = pictures.read(slot);
      if (!picture) throw new Error('Inactive map picture at timer tick');
      const count =
        animations[String(picture.id).padStart(2, '0')].records.length;
      if (count !== frames) throw new Error('Picture frame count mismatch');
      pictures.step(slot, now, count);
    }
  }
  const reset = CampaignState.prototype.newGame;
  const setup = vi
    .spyOn(CampaignState.prototype, 'newGame')
    .mockImplementation(function (this: CampaignState) {
      reset.call(this);
      unitAt = this.unit.bind(this);
      random = this.random;
      pictures = new BattlePictures(this.memory);
      this.scenario = index;
      initialSeed = this.random.seed;
      for (let person = 0; person < 12; person++) this.joinParty(person);
      if (index % 2) {
        const party = this.partyIds().slice(0, 20);
        [...party, 0xffff].forEach((person, slot) =>
          this.memory.w16(SORTIE_LIST + 2 * slot, person),
        );
      }
    });
  const prototype = EexMachine.prototype as unknown as Probe;
  const invoke = prototype.invocation;
  prototype.invocation = function (this: Probe, cursor) {
    if (ticks.length) advancePictures();
    const result = invoke.call(this, cursor);
    const site = result?.site;
    // Resuming a suspended effect revisits its instruction in the Cocos VM.
    if (
      !departed &&
      !cursor.pending &&
      site?.block === 'body' &&
      site.scenarioIndex === index
    ) {
      ops.push([site.scene, site.section, site.pc, site.operation]);
      if (ops.length > (play ? 1_000_000 : 20_000))
        throw new Error('Opening command limit');
    }
    return result;
  };
  let stop!: (prompt: Prompt) => void;
  let fail!: (cause: unknown) => void;
  const done = new Promise<Prompt>((resolve, reject) => {
    stop = (prompt) => {
      if (native && !evidence.initialBoard)
        evidence.moveBlocker =
          'The scenario exited before a commandable player turn';
      if (sample) {
        evidence.moveBlocker = 'The battle ended during a sampled action';
        sample.error = evidence.moveBlocker;
        if (latestBoard) prompt = battlePrompt(latestBoard, random.seed);
      }
      nextTurn = undefined;
      resolve(prompt);
    };
    fail = reject;
  });
  const timeout = setTimeout(() => fail(new Error('Opening timeout')), 15000);
  const session = createCampaignSession(
    pack,
    ({ phase, entered, board, effects }) => {
      latestBoard = board ?? latestBoard;
      if (++updates > 30000)
        return fail(
          new Error('Update limit at ' + JSON.stringify(phase).slice(0, 350)),
        );
      if (phase.kind === 'waiting' && phase.rejected)
        return fail(new Error(phase.rejected));
      for (const effect of effects)
        if (effect.kind === 'menu') toolbar = effect.visible && effect.buttons;
      if (entered && started) {
        departed = true;
        return stop({
          kind: 'transition',
          next: entered.file.replace(/\.eex$/, ''),
        });
      }
      if (entered) started = true;
      if (phase.kind === 'fault') return fail(new Error(phase.message));
      if (phase.kind === 'waiting') {
        const { token, request } = phase.pending;
        if (request.kind === 'effect') {
          const effect = request.payload;
          if (!play && effect.kind === 'caption' && effect.text.trim())
            return stop({ kind: 'caption', text: effect.text });
          if (
            !play &&
            effect.kind === 'label' &&
            effect.label === 'chapter' &&
            effect.text.trim()
          )
            return stop({ kind: 'chapter', text: effect.text });
          queueMicrotask(() => {
            try {
              if (
                !session.reply({
                  ...token,
                  kind: 'effect',
                  payload: { kind: 'done' },
                })
              )
                fail(new Error('Effect rejected'));
            } catch (cause) {
              fail(cause);
            }
          });
          return;
        }
        const payload = request.payload;
        if (play) {
          const { scene, section, instruction: pc } = phase.location;
          if (sample) {
            sample.commands.push(
              payload.kind === 'choice'
                ? { kind: 'script-choice', row: 0 }
                : { kind: 'confirm' },
            );
          } else if (payload.kind === 'choice' || payload.kind === 'yes-no')
            choices.push({
              scene,
              section,
              pc,
              kind: payload.kind,
              selected: [0],
            });
          queueMicrotask(() => {
            try {
              if (payload.kind === 'training-command') {
                // Training._auto_choice uses the first command for ordinary
                // practice and a random enabled combat command in duel mode.
                const commands = payload.commands.filter(
                  (command) => command !== 'flee',
                );
                const i =
                  commands.length > 1
                    ? random.draw(commands.length, 'training autoplay')
                    : 0;
                if (
                  !commands[i] ||
                  !session.reply({
                    ...token,
                    kind: 'input',
                    payload: { kind: 'training-command', command: commands[i] },
                  })
                )
                  fail(new Error('Training input rejected'));
                return;
              }
              const answer =
                payload.kind === 'choice'
                  ? { kind: 'choice' as const, selected: [0] }
                  : payload.kind === 'yes-no'
                    ? { kind: 'yes-no' as const, yes: true }
                    : { kind: 'ack' as const };
              if (!session.reply({ ...token, kind: 'input', payload: answer }))
                fail(new Error('Rejected ' + payload.kind));
            } catch (cause) {
              fail(cause);
            }
          });
          return;
        }
        stop({
          kind: payload.kind,
          ...('text' in payload ? { text: payload.text } : {}),
          ...('options' in payload ? { options: payload.options } : {}),
        });
      } else if (play && phase.kind === 'battle-turn') {
        if (!board) return fail(new Error('Missing board'));
        if (!nativeMoves) return stop(battlePrompt(board, random.seed));
        // Ticks due at player input run before the next command opens a poll journal.
        advancePictures();
        if (!evidence.initialBoard) {
          evidence.initialBoard = battlePrompt(board, random.seed);
          queueMicrotask(() =>
            replayMoves({ turn: phase.turn, board }, nativeMoves),
          );
        } else if (nextTurn) {
          const resume = nextTurn;
          nextTurn = undefined;
          resume({ turn: phase.turn, board });
        }
      } else if (play && phase.kind === 'idle') {
        stop({
          kind: index % 2 ? 'battle-idle' : 'story-player',
          scene: phase.location.scene,
          toolbar,
          rng: random.seed,
        });
      } else if (
        phase.kind === 'battle-turn' ||
        phase.kind === 'idle' ||
        phase.kind === 'ended' ||
        phase.kind === 'transition'
      ) {
        stop(
          phase.kind === 'transition'
            ? { kind: 'transition', next: phase.transition.kind }
            : { kind: phase.kind },
        );
      }
    },
    undefined,
    async () => {},
  );
  function submit(
    turn: BattleTurnSelection,
    command: BattleTurnCommand,
    rejection = `Battle command rejected: ${command.kind}`,
  ) {
    return new Promise<Turn>((resolve, reject) => {
      nextTurn = resolve;
      if (!session.submitBattleTurn(turn, command)) {
        nextTurn = undefined;
        reject(new Error(rejection));
      }
    });
  }
  async function replayMoves(initial: Turn, inputs: MoveInput[]) {
    let current = initial;
    try {
      for (const input of inputs) {
        const { ordinal, slot, pid } = input;
        const unit = current.board.units.find((unit) => unit.slot === slot);
        sample = {
          ordinal,
          slot,
          pid: unit?.person ?? -1,
          from: unit ? [unit.cell.x, unit.cell.y] : null,
          to: null,
          legal: [],
          commands: [],
          error: null,
        };
        evidence.moves.push(sample);
        if (sample.pid !== pid)
          throw new Error('Sampled actor differs from the native actor');
        if (!sample.from)
          throw new Error('Sampled unit is no longer commandable');
        const selectionError = 'Selecting the unit did not open its move range';
        sample.commands.push({ kind: 'select', cell: sample.from });
        current = await submit(
          current.turn,
          { kind: 'select', slot },
          selectionError,
        );
        const selection = current.turn.selection;
        if (!selection || selection.slot !== slot)
          throw new Error(selectionError);
        sample.legal = legalDestinations(selection.moveCells);
        if (!input.to)
          throw new Error('Native sample did not provide a destination');
        const [x, y] = input.to;
        sample.to = [x, y];
        sample.commands.push({ kind: 'move', cell: sample.to });
        current = await submit(current.turn, { kind: 'move', cell: { x, y } });
        const moved = current.board.units.find((unit) => unit.slot === slot);
        const actionEnded = !current.turn.selection && unitAt(slot).acted;
        if (
          !actionEnded &&
          (!current.turn.selection?.destinationChosen ||
            moved?.cell.x !== x ||
            moved?.cell.y !== y)
        )
          throw new Error(
            'The move did not open the command menu at the requested destination',
          );
        if (!actionEnded) {
          sample.commands.push({ kind: 'wait', row: 6 });
          current = await submit(current.turn, { kind: 'wait' });
        }
        for (const followUp of input.commands) {
          if (followUp.kind !== 'move-again') continue;
          if (
            current.turn.selection?.mode !== 'extra-move' ||
            current.turn.selection.slot !== slot
          )
            throw new Error('The native extra move was not offered');
          const [x, y] = followUp.cell;
          sample.commands.push({ kind: 'move-again', cell: [x, y] });
          current = await submit(current.turn, {
            kind: 'move',
            cell: { x, y },
          });
        }
        if (current.turn.selection)
          throw new Error(
            'The Wait command opened a subsequent unit selection',
          );
        const actor = unitAt(slot);
        sample.after = [actor.position.x, actor.position.y];
        sample.acted = actor.acted;
        sample = undefined;
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (sample) sample.error = message;
      sample = undefined;
      evidence.moveBlocker = message;
    }
    stop(battlePrompt(latestBoard ?? current.board, random.seed));
  }
  const scheduler = play
    ? vi
        .spyOn(
          Reflect.get(session, 'ports') as { yieldControl(): Promise<void> },
          'yieldControl',
        )
        .mockImplementation(
          () => new Promise<void>((resolve) => setImmediate(resolve)),
        )
    : undefined;
  try {
    session.newGame().catch(fail);
    const prompt = await done;
    if (delivered !== ticks.length)
      throw new Error('Undelivered map picture timers');

    return {
      id,
      ops,
      prompt,
      error: null,
      ...(play ? { choices, seed, initialSeed } : {}),
      ...(ticks.length ? { pictureClock: ticks } : {}),
      ...(native ? evidence : {}),
    };
  } catch (cause) {
    return {
      id,
      ops,
      prompt: null,
      error: String(cause),
      ...(native ? evidence : {}),
    };
  } finally {
    clearTimeout(timeout);
    session.returnToTitle();
    scheduler?.mockRestore();
    clock?.mockRestore();
    prototype.invocation = invoke;
    setup.mockRestore();
  }
}

it.skipIf(!output)(
  'records independent scenario openings through the packaged campaign session',
  async () => {
    if (movesInput && !play)
      throw new Error('XINGAI_OPENINGS_MOVES requires XINGAI_OPENINGS_PLAY=1');
    const ids =
      process.env.XINGAI_OPENINGS_IDS?.split(',') ??
      (
        JSON.parse(await readFile('docs/SCENARIO_TESTS.json', 'utf8')) as {
          scenarios: { id: string }[];
        }
      ).scenarios
        .map((row) => row.id)
        .filter((id) => !movesInput || id.startsWith('S_'));
    expect(ids.length).toBeGreaterThan(0);
    const pack = await openBattleReplayPackage();
    await mkdir(output!);
    const faults: string[] = [];
    for (const id of ids) {
      expect(id).toMatch(/^[RS]_\d{3}$/);
      const result = await capture(pack, id);
      await writeFile(
        join(output!, id + '.json'),
        JSON.stringify(result) + '\n',
        { flag: 'wx' },
      );
      if (result.error || !result.ops.length) faults.push(id);
    }
    expect(faults).toEqual([]);
  },
  600000,
);
