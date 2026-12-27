import type {
  EexHandlerResult,
  EexInvocation,
  EexPending,
  EexProtocol,
  EexReply,
  EexRequest,
} from '../../../core/xingai/eex/machine/host';
import {
  rebaseEexCursor,
  type EexCursor,
  type EexFault,
  type EexMachine,
} from '../../../core/xingai/eex/machine/machine';
import type {
  CampaignCheckpoint,
  CampaignSaveCapture,
  EncodedCampaignSave,
  SavedCheckpoint,
} from '../../../core/xingai/save/campaign-slot';
import type {
  BattleEventCheckpoint,
  BattleTurnCommand,
  BattleTurnOptions,
} from '../../../core/xingai/battle/turns/player';

import type { BattleTurnPhases } from '../../../core/xingai/battle/turns/phases';
import type { BattleBoardSnapshot } from './battle-board';

import type {
  TradeCommand,
  TradeMode,
  TradeOptions,
} from '../../../core/xingai/story/trade';
import type {
  PartyCommand,
  PartyOptions,
  SortieSortButton,
} from '../../../core/xingai/story/party';

export type { TradeCommand, TradeMode } from '../../../core/xingai/story/trade';
export type { BattleTurnCommand } from '../../../core/xingai/battle/turns/player';
export type {
  PartyCommand,
  SortieSortButton,
} from '../../../core/xingai/story/party';

export interface PartySelection extends PartyOptions {
  readonly generation: number;
}

interface StageParty {
  options(): PartyOptions;
  execute(command: Exclude<PartyCommand, { kind: 'cancel' }>): boolean;
}

export interface TradeSelection extends TradeOptions {
  readonly generation: number;
}

export interface BattleTurnSelection extends BattleTurnOptions {
  readonly generation: number;
}

interface StageTrade {
  options(): TradeOptions;
  execute(command: Exclude<TradeCommand, { kind: 'cancel' }>): boolean;
}

interface StageBattle<Protocol extends EexProtocol> {
  readonly controller: BattleTurnPhases;
  readonly refresh: Protocol['effect'];
  takeMotion?(): Protocol['effect'] | undefined;
  readonly defeat: readonly {
    readonly request: EexRequest<Protocol>;
    reply(reply: EexReply<Protocol>): boolean;
    transition?(reply: EexReply<Protocol>): Protocol['transition'] | undefined;
  }[];
  checkpoint(): BattleEventCheckpoint;
}

export interface ScenarioStage<State, Protocol extends EexProtocol> {
  readonly machine: EexMachine<State, Protocol>;
  readonly finishOnIdle?: boolean;
  release(): void;
  board?(interactive: boolean): BattleBoardSnapshot | undefined;
  openBattle?(scene: number): StageBattle<Protocol> | undefined;
  prepare?(pending: EexPending<Protocol>): Promise<void> | undefined;
  click?(x: number, y: number): (() => void) | undefined;
  openTrade?(mode: TradeMode): StageTrade | undefined;
  openParty?(): StageParty;
  openSortie?(): StageSortie<Protocol['effect']> | undefined;
  openTraining?(): StageTraining<Protocol>;
  readonly checkpoint?: StageCheckpoint<Protocol>;
}

export interface StageCheckpoint<Protocol extends EexProtocol> {
  observe?(update: SessionUpdate<Protocol>): void;
  capture(cursor: EexCursor<Protocol>, battle?: BattleTurnPhases): unknown;
  verifyWait(invocation: EexInvocation, pending: EexPending<Protocol>): boolean;
  restore(
    data: unknown,
    cursor: EexCursor<Protocol>,
  ): Promise<{
    readonly effects: readonly Protocol['effect'][];
    readonly endClick?: () => void;
    readonly battle?: StageBattle<Protocol>;
  }>;
}

type TrainingStep<Protocol extends EexProtocol> = Extract<
  EexHandlerResult<Protocol>,
  { kind: 'wait' | 'complete' }
>;

interface StageTraining<Protocol extends EexProtocol> {
  readonly initial: Extract<TrainingStep<Protocol>, { kind: 'wait' }>;
  reply(reply: EexReply<Protocol>): TrainingStep<Protocol> | null;
  cancel(): void;
}

interface StageSortie<Effect> {
  readonly options: SortieOptions;
  readonly automatic?: boolean;
  sort?(people: readonly number[], button: SortieSortButton): SortieOptions;
  confirm(people: readonly number[]): Effect;
}

export interface SortieOptions {
  readonly candidates: readonly number[];
  readonly locked: readonly number[];
  readonly minimum: number;
  readonly maximum: number;
  readonly sort?: {
    readonly left: number;
    readonly right: number;
    readonly current: number;
  };
}

export interface SortieSelection extends SortieOptions {
  readonly generation: number;
}

export type SortieAction =
  | { readonly kind: 'cancel' }
  | { readonly kind: 'confirm'; readonly people: readonly number[] };

export interface SessionPorts<State, Protocol extends EexProtocol> {
  newCampaign(): Promise<{
    readonly state: State;
    readonly firstScenario: number;
  }>;
  openScenario(
    index: number,
    state: State,
  ): Promise<ScenarioStage<State, Protocol>>;
  nextScenario(state: State, index: number): number | undefined;
  yieldControl(): Promise<void>;
  publish(update: SessionUpdate<Protocol>): void;
  waitForBattleView?(): Promise<void>;
  activate?(state: State, restored?: RestoredCampaignMetadata): void;
  readonly checkpoints?: {
    chapterTitle?(): string;
    manualSaveEnabled?(state: State): boolean;
    encode(
      state: State,
      capture: CampaignSaveCapture<Protocol, unknown>,
    ): EncodedCampaignSave;
    decode(body: string): Promise<{
      readonly state: State;
      readonly index: number;
      readonly metadata: RestoredCampaignMetadata;
      readonly checkpoint: SavedCheckpoint;
    }>;
  };
}

export interface RestoredCampaignMetadata {
  readonly playTime: number;
  readonly chapterTitle: string;
}

type CheckpointMetadata<Protocol extends EexProtocol> = Omit<
  CampaignSaveCapture<Protocol, unknown>,
  'checkpoint' | 'chapterTitle'
> & { readonly chapterTitle?: string };

export type ManualCheckpoint =
  | { readonly kind: 'captured'; readonly save: EncodedCampaignSave }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'disabled' };

export interface SessionLocation {
  readonly index: number;
  readonly file: string;
  readonly scene: number;
  readonly section?: number;
  readonly instruction?: number;
}

export type SessionPhase<Protocol extends EexProtocol> =
  | { readonly kind: 'title' | 'ended' }
  | { readonly kind: 'loading'; readonly index?: number }
  | {
      readonly kind: 'running' | 'idle';
      readonly location: SessionLocation;
    }
  | {
      readonly kind: 'battle-turn';
      readonly location: SessionLocation;
      readonly turn: BattleTurnSelection;
    }
  | {
      readonly kind: 'waiting';
      readonly location: SessionLocation;
      readonly pending: EexPending<Protocol>;
      readonly rejected?: string;
    }
  | {
      readonly kind: 'transition';
      readonly location: SessionLocation;
      readonly transition: Protocol['transition'];
    }
  | {
      readonly kind: 'fault';
      readonly message: string;
      readonly fault?: EexFault;
      readonly index?: number;
    };

export interface SessionUpdate<Protocol extends EexProtocol> {
  readonly generation: number;
  readonly phase: SessionPhase<Protocol>;
  /** Present once the battle EEX creates its field, including during setup and waits. */
  readonly board?: BattleBoardSnapshot;
  readonly effects: readonly Protocol['effect'][];
  readonly entered?: SessionLocation;
  readonly restored?: RestoredCampaignMetadata;
  readonly accepted?: {
    readonly location: SessionLocation;
    readonly request: EexPending<Protocol>['request'];
    readonly reply: EexReply<Protocol>;
  };
}

interface Active<State, Protocol extends EexProtocol> {
  readonly stage: ScenarioStage<State, Protocol>;
  readonly index: number;
  readonly state: State;
  cursor: EexCursor<Protocol>;
  entering?: boolean;
  ready?: 'idle' | 'waiting';
  endClick?: () => void;
  battle?: StageBattle<Protocol> & {
    selection?: BattleTurnSelection;
    polling?: BattleEventCheckpoint;
    defeatPrompt?: {
      readonly index: number;
      readonly pending: EexPending<Protocol>;
    };
  };
  trade?: {
    readonly selection: TradeSelection;
    readonly stage: StageTrade;
  };
  party?: {
    readonly selection: PartySelection;
    readonly stage: StageParty;
  };
  sortie?: {
    readonly selection: SortieSelection;
    readonly stage: StageSortie<Protocol['effect']>;
  };
  training?: {
    readonly stage: StageTraining<Protocol>;
    pending?: EexPending<Protocol>;
  };
}

function location<State, Protocol extends EexProtocol>(
  active: Active<State, Protocol>,
): SessionLocation {
  const { cursor, index, stage } = active;
  const body = cursor.phase.kind === 'body' ? cursor.phase : undefined;
  return {
    index,
    file: stage.machine.document.file,
    scene: body?.scene ?? cursor.scene,
    ...(body && { section: body.section, instruction: body.pc }),
  };
}

export function describeEexFault(fault: EexFault): string {
  const site = fault.site;
  if (!site) return `${fault.file}: ${fault.reason}`;
  const extension =
    site.extension === undefined ? '' : ` extension ${site.extension}`;
  const special =
    site.specialFunction === undefined
      ? ''
      : ` function ${site.specialFunction}`;
  return `${site.file} scene ${site.scene} section ${site.section} ${site.block} #${site.pc} ${site.operation}${extension}${special}: ${fault.reason}`;
}

/** Owns the campaign lifetime and the single current EEX cursor. */
export class XingaiSession<State, Protocol extends EexProtocol> {
  private lifetime = 0;
  private generation = 0;
  private active?: Active<State, Protocol>;
  private restoreRequest = 0;

  constructor(private readonly ports: SessionPorts<State, Protocol>) {}

  captureCheckpoint(
    metadata: CheckpointMetadata<Protocol>,
  ): EncodedCampaignSave | undefined {
    const result = this.capture(metadata, false);
    return result.kind === 'captured' ? result.save : undefined;
  }

  captureManualCheckpoint(
    metadata: CheckpointMetadata<Protocol>,
  ): ManualCheckpoint {
    return this.capture(metadata, true);
  }

  private capture(
    metadata: CheckpointMetadata<Protocol>,
    manual: boolean,
  ): ManualCheckpoint {
    const active = this.active;
    const codec = this.ports.checkpoints;
    const battle = active?.battle;
    if (
      !codec ||
      !active ||
      (manual && active.ready !== 'idle' && !battle?.selection) ||
      (!active.entering && !active.ready && !battle?.selection) ||
      (battle &&
        (!battle.selection || battle.polling || battle.defeatPrompt)) ||
      active.trade ||
      active.party ||
      active.sortie ||
      active.training
    )
      return { kind: 'unavailable' };
    const stage = active.entering
      ? { kind: 'entry' }
      : active.stage.checkpoint?.capture(active.cursor, battle?.controller);
    if (stage === undefined) return { kind: 'unavailable' };
    if (manual && codec.manualSaveEnabled?.(active.state) === false)
      return { kind: 'disabled' };
    const checkpoint: CampaignCheckpoint<Protocol, unknown> = {
      kind: active.stage.machine.document.kind,
      cursor: active.cursor,
      stage,
    };
    return {
      kind: 'captured',
      save: codec.encode(active.state, {
        ...metadata,
        chapterTitle: metadata.chapterTitle ?? codec.chapterTitle?.() ?? '',
        checkpoint,
      }),
    };
  }

  /** Validate a replacement campaign before invalidating any live callbacks. */
  async restoreCheckpoint(
    body: string,
    canCommit: () => boolean = () => true,
  ): Promise<number | undefined> {
    const codec = this.ports.checkpoints;
    if (!codec) return undefined;
    const request = ++this.restoreRequest;
    const lifetime = this.lifetime;
    const current = () =>
      this.restoreRequest === request &&
      this.lifetime === lifetime &&
      canCommit();
    let staged: ScenarioStage<State, Protocol> | undefined;
    let loaded: Awaited<ReturnType<typeof codec.decode>>;
    let cursor: EexCursor<Protocol>;
    let restored:
      Awaited<ReturnType<StageCheckpoint<Protocol>['restore']>> | undefined;
    try {
      loaded = await codec.decode(body);
      if (!current()) return undefined;
      staged = await this.ports.openScenario(loaded.index, loaded.state);
      if (!current()) {
        staged.release();
        return undefined;
      }
      const { machine, checkpoint } = staged;
      if (
        machine.document.scenario_index !== loaded.index ||
        machine.document.kind !== loaded.checkpoint.kind
      )
        throw new Error(
          'Campaign checkpoint does not match a restorable scenario',
        );
      const data = loaded.checkpoint.stage;
      if (
        data &&
        typeof data === 'object' &&
        'kind' in data &&
        data.kind === 'entry'
      ) {
        cursor = machine.checkpointCursor(
          loaded.checkpoint.cursor,
          () => false,
        );
        if (
          Object.keys(data).length !== 1 ||
          cursor.scene !== 0 ||
          cursor.phase.kind !== 'select' ||
          cursor.lastIf !== -1 ||
          cursor.nextWaitId !== 1 ||
          cursor.impure !== undefined
        )
          throw new TypeError('Invalid campaign entry checkpoint');
      } else {
        if (!checkpoint)
          throw new Error(
            'Campaign checkpoint does not match a restorable scenario',
          );
        cursor = machine.checkpointCursor(
          loaded.checkpoint.cursor,
          checkpoint.verifyWait,
        );
        restored = await checkpoint.restore(data, cursor);
        if (restored.battle) staged.board?.(true);
      }
    } catch (error) {
      staged?.release();
      if (current()) throw error;
      return undefined;
    }
    if (!current()) {
      restored?.battle?.controller.close();
      staged.release();
      return undefined;
    }
    this.generation = Math.max(this.generation, cursor.generation);
    const resumedLifetime = this.invalidate();
    if (!restored) {
      try {
        await this.start(
          resumedLifetime,
          staged,
          loaded.index,
          loaded.state,
          loaded.metadata,
        );
      } catch (error) {
        this.failed(resumedLifetime, error, loaded.index);
      }
      return loaded.metadata.playTime;
    }
    cursor = rebaseEexCursor(cursor, this.generation);
    const active: Active<State, Protocol> = {
      stage: staged,
      state: loaded.state,
      index: loaded.index,
      cursor,
      ready: restored.battle ? undefined : cursor.pending ? 'waiting' : 'idle',
      endClick: restored.endClick,
      battle: restored.battle,
    };
    this.active = active;
    this.ports.activate?.(loaded.state, loaded.metadata);
    const entered = location(active);
    if (active.battle) {
      this.publishBattleTurn(
        active,
        active.battle,
        restored.effects,
        undefined,
        { entered, restored: loaded.metadata },
      );
      return loaded.metadata.playTime;
    }
    this.emit(
      cursor.pending
        ? { kind: 'waiting', location: entered, pending: cursor.pending }
        : { kind: 'idle', location: entered },
      { entered, effects: restored.effects, restored: loaded.metadata },
    );
    return loaded.metadata.playTime;
  }

  async newGame(): Promise<void> {
    const lifetime = this.invalidate();
    try {
      this.emit({ kind: 'loading' });
      const { state, firstScenario } = await this.ports.newCampaign();
      if (this.lifetime === lifetime)
        await this.open(lifetime, firstScenario, state);
    } catch (error) {
      this.failed(lifetime, error);
    }
  }

  returnToTitle(): void {
    this.invalidate();
    this.emit({ kind: 'title' });
  }

  reply(reply: EexReply<Protocol>): boolean {
    const active = this.active;
    const training = active?.training;
    if (active && training) {
      const pending = training.pending;
      if (
        !pending ||
        reply.generation !== pending.token.generation ||
        reply.waitId !== pending.token.waitId ||
        reply.kind !== pending.request.kind
      )
        return false;
      const step = training.stage.reply(reply);
      if (!step) return false;
      this.publishTraining(active, training, step, {
        location: location(active),
        request: pending.request,
        reply,
      });
      return true;
    }
    const battle = active?.battle;
    if (active && battle?.defeatPrompt) {
      const { index, pending } = battle.defeatPrompt;
      const prompt = battle.defeat[index];
      if (
        reply.generation !== pending.token.generation ||
        reply.waitId !== pending.token.waitId ||
        reply.kind !== pending.request.kind ||
        !prompt.reply(reply)
      )
        return false;
      const here = location(active);
      const accepted = { location: here, request: pending.request, reply };
      const transition = prompt.transition?.(reply);
      if (transition !== undefined) {
        this.release();
        this.emit(
          { kind: 'transition', location: here, transition },
          { accepted },
        );
      } else {
        this.publishDefeat(
          active,
          battle,
          index + 1,
          this.battleEffects(battle),
          accepted,
        );
      }
      return true;
    }
    const pending = active?.cursor.pending;
    if (
      active?.ready !== 'waiting' ||
      !pending ||
      reply.generation !== pending.token.generation ||
      reply.waitId !== pending.token.waitId ||
      reply.kind !== pending.request.kind
    )
      return false;
    active.ready = undefined;
    this.resume(active, reply);
    return true;
  }

  openTraining(generation: number): boolean {
    const active = this.active;
    if (
      active?.ready !== 'idle' ||
      generation !== active.cursor.generation ||
      active.sortie ||
      active.trade ||
      active.party
    )
      return false;
    const stage = active.stage.openTraining?.();
    if (!stage) return false;
    const training = { stage };
    active.training = training;
    this.publishTraining(active, training, stage.initial);
    return true;
  }

  private publishTraining(
    active: Active<State, Protocol>,
    training: NonNullable<Active<State, Protocol>['training']>,
    step: TrainingStep<Protocol>,
    accepted?: SessionUpdate<Protocol>['accepted'],
  ): void {
    const here = location(active);
    if (step.kind === 'complete') {
      active.training = undefined;
      active.ready = 'idle';
      this.emit(
        { kind: 'idle', location: here },
        { effects: step.effects ?? [], accepted },
      );
      return;
    }
    const { generation, nextWaitId } = active.cursor;
    const pending = Object.freeze({
      token: Object.freeze({ generation, waitId: nextWaitId }),
      request: Object.freeze(step.request),
      continuation: step.continuation,
    });
    active.cursor = { ...active.cursor, nextWaitId: nextWaitId + 1 };
    training.pending = pending;
    active.ready = 'waiting';
    this.emit(
      { kind: 'waiting', location: here, pending },
      { effects: step.effects ?? [], accepted },
    );
  }

  private publishDefeat(
    active: Active<State, Protocol>,
    battle: NonNullable<Active<State, Protocol>['battle']>,
    index: number,
    effects: readonly Protocol['effect'][],
    accepted?: SessionUpdate<Protocol>['accepted'],
  ): void {
    const pending = {
      token: {
        generation: active.cursor.generation,
        waitId: active.cursor.nextWaitId + index,
      },
      request: battle.defeat[index].request,
    };
    battle.defeatPrompt = { index, pending };
    this.emit(
      { kind: 'waiting', location: location(active), pending },
      { effects, accepted },
    );
  }

  poll(generation: number): boolean {
    const active = this.active;
    if (
      active?.ready !== 'idle' ||
      generation !== active.cursor.generation ||
      active.sortie ||
      active.trade ||
      active.party
    )
      return false;
    active.ready = undefined;
    this.resume(active);
    return true;
  }

  submitBattleTurn(
    turn: BattleTurnSelection,
    command: BattleTurnCommand,
  ): boolean {
    const active = this.active;
    const battle = active?.battle;
    if (
      !active ||
      !battle ||
      battle.selection !== turn ||
      active.party ||
      !battle.controller.execute(command)
    )
      return false;
    const motion = battle.takeMotion?.();
    const effects = motion ? [motion, battle.refresh] : [battle.refresh];
    if (battle.controller.needsCheckpoint) {
      battle.selection = undefined;
      battle.polling = battle.checkpoint();
      this.emit({ kind: 'running', location: location(active) }, { effects });
      const playing = motion && this.ports.waitForBattleView?.();
      this.resume(active, undefined, playing || undefined);
    } else {
      this.publishBattleTurn(active, battle, effects);
    }
    return true;
  }

  private battleEffects(
    battle: StageBattle<Protocol>,
    effects: readonly Protocol['effect'][] = [],
    motion = battle.takeMotion?.(),
  ): readonly Protocol['effect'][] {
    return motion
      ? [...effects, motion, battle.refresh]
      : [...effects, battle.refresh];
  }

  private publishBattleTurn(
    active: Active<State, Protocol>,
    battle: NonNullable<Active<State, Protocol>['battle']>,
    effects: readonly Protocol['effect'][],
    accepted?: SessionUpdate<Protocol>['accepted'],
    activation?: Pick<SessionUpdate<Protocol>, 'entered' | 'restored'>,
  ): void {
    const turn = {
      generation: active.cursor.generation,
      ...battle.controller.options(),
    };
    battle.selection = turn;
    this.emit(
      { kind: 'battle-turn', location: location(active), turn },
      { effects, accepted, ...activation },
    );
  }

  click(generation: number, x: number, y: number): boolean {
    const active = this.active;
    if (
      active?.ready !== 'idle' ||
      generation !== active.cursor.generation ||
      active.sortie ||
      active.trade ||
      active.party
    )
      return false;
    const endClick = active.stage.click?.(x, y);
    if (!endClick) return false;
    active.endClick = endClick;
    active.ready = undefined;
    this.resume(active);
    return true;
  }

  openTrade(generation: number, mode: TradeMode): TradeSelection | undefined {
    const active = this.active;
    if (
      active?.ready !== 'idle' ||
      generation !== active.cursor.generation ||
      active.sortie ||
      active.trade ||
      active.party
    )
      return undefined;
    const stage = active.stage.openTrade?.(mode);
    if (!stage) return undefined;
    const selection = Object.freeze({ ...stage.options(), generation });
    active.trade = { selection, stage };
    return selection;
  }

  submitTrade(
    selection: TradeSelection,
    command: TradeCommand,
  ): TradeSelection | undefined {
    const active = this.active;
    const trade = active?.trade;
    if (active?.ready !== 'idle' || trade?.selection !== selection)
      return undefined;
    if (command.kind === 'cancel') {
      active.trade = undefined;
      return undefined;
    }
    if (!trade.stage.execute(command)) return undefined;
    const next = Object.freeze({
      ...trade.stage.options(),
      generation: selection.generation,
    });
    active.trade = { selection: next, stage: trade.stage };
    return next;
  }

  openParty(generation: number): PartySelection | undefined {
    const active = this.active;
    if (
      active?.ready !== 'idle' ||
      generation !== active.cursor.generation ||
      active.sortie ||
      active.trade ||
      active.party
    )
      return undefined;
    return this.beginParty(active, generation);
  }

  openBattleParty(turn: BattleTurnSelection): PartySelection | undefined {
    const active = this.active;
    if (
      !active ||
      active.battle?.selection !== turn ||
      turn.selection ||
      turn.confirmEndPhase ||
      active.party
    )
      return undefined;
    return this.beginParty(active, turn.generation);
  }

  private beginParty(
    active: Active<State, Protocol>,
    generation: number,
  ): PartySelection | undefined {
    const stage = active.stage.openParty?.();
    if (!stage) return undefined;
    const selection = Object.freeze({ ...stage.options(), generation });
    active.party = { selection, stage };
    return selection;
  }

  submitParty(
    selection: PartySelection,
    command: PartyCommand,
  ): PartySelection | undefined {
    const active = this.active;
    const party = active?.party;
    if (
      !active ||
      party?.selection !== selection ||
      (active.ready !== 'idle' && !active.battle?.selection)
    )
      return undefined;
    if (command.kind === 'cancel') {
      active.party = undefined;
      return undefined;
    }
    if (!party.stage.execute(command)) return undefined;
    const next = Object.freeze({
      ...party.stage.options(),
      generation: selection.generation,
    });
    active.party = { selection: next, stage: party.stage };
    return next;
  }

  openSortie(generation: number): SortieSelection | undefined {
    const active = this.active;
    if (
      active?.ready !== 'idle' ||
      generation !== active.cursor.generation ||
      active.sortie ||
      active.trade ||
      active.party
    )
      return undefined;
    const stage = active.stage.openSortie?.();
    if (!stage) return undefined;
    if (stage.automatic) {
      this.commitSortie(active, stage, stage.options.locked);
      return undefined;
    }
    const selection = this.sortieSelection(generation, stage.options);
    active.sortie = { selection, stage };
    return selection;
  }

  sortSortie(
    selection: SortieSelection,
    button: SortieSortButton,
  ): SortieSelection | undefined {
    const active = this.active;
    const sortie = active?.sortie;
    if (
      active?.ready !== 'idle' ||
      sortie?.selection !== selection ||
      (button !== 'left' && button !== 'right')
    )
      return undefined;
    const options = sortie.stage.sort?.(selection.candidates, button);
    if (!options) return undefined;
    const next = this.sortieSelection(selection.generation, options);
    active.sortie = { selection: next, stage: sortie.stage };
    return next;
  }

  private sortieSelection(
    generation: number,
    options: SortieOptions,
  ): SortieSelection {
    return Object.freeze({
      ...options,
      generation,
      candidates: Object.freeze([...options.candidates]),
      locked: Object.freeze([...options.locked]),
      sort: options.sort && Object.freeze({ ...options.sort }),
    });
  }

  submitSortie(selection: SortieSelection, action: SortieAction): boolean {
    const active = this.active;
    const sortie = active?.sortie;
    if (
      active?.ready !== 'idle' ||
      selection.generation !== active.cursor.generation ||
      sortie?.selection !== selection
    )
      return false;
    if (action.kind === 'cancel') {
      active.sortie = undefined;
      return true;
    }
    const { candidates, locked, minimum, maximum } = selection;
    const people = new Set(action.people);
    const chosen = Array.from(people);
    if (
      people.size !== action.people.length ||
      people.size < minimum ||
      people.size > maximum ||
      locked.some((person) => !people.has(person)) ||
      chosen.some((person) => !candidates.includes(person))
    )
      return false;
    active.sortie = undefined;
    this.commitSortie(
      active,
      sortie.stage,
      locked.concat(chosen.filter((person) => !locked.includes(person))),
    );
    return true;
  }

  private commitSortie(
    active: Active<State, Protocol>,
    stage: StageSortie<Protocol['effect']>,
    people: readonly number[],
  ): void {
    active.ready = undefined;
    const effect = stage.confirm(people);
    this.emit(
      { kind: 'running', location: location(active) },
      { effects: [effect] },
    );
    this.resume(active);
  }

  private resume(
    active: Active<State, Protocol>,
    reply?: EexReply<Protocol>,
    playing?: Promise<void>,
  ): void {
    const lifetime = this.lifetime;
    const run = () => this.run(lifetime, active, reply);
    void (playing ? playing.then(run) : run()).catch((error: unknown) => {
      if (this.active === active) this.failed(lifetime, error, active.index);
    });
  }

  private invalidate(): number {
    this.lifetime += 1;
    this.generation += 1;
    this.release();
    return this.lifetime;
  }

  private release(): void {
    const active = this.active;
    this.active = undefined;
    active?.endClick?.();
    active?.training?.stage.cancel();
    active?.battle?.polling?.cancel();
    active?.battle?.controller.close();
    active?.stage.release();
  }

  private emit(
    phase: SessionPhase<Protocol>,
    details: Partial<
      Pick<
        SessionUpdate<Protocol>,
        'effects' | 'entered' | 'accepted' | 'restored'
      >
    > = {},
  ): void {
    const board = this.active?.stage.board?.(phase.kind === 'battle-turn');
    const update = {
      generation: this.generation,
      effects: [],
      phase,
      ...(board && { board }),
      ...details,
    };
    this.active?.stage.checkpoint?.observe?.(update);
    this.ports.publish(update);
  }

  private failed(lifetime: number, error: unknown, index?: number): void {
    if (this.lifetime !== lifetime) return;
    this.release();
    const message = error instanceof Error ? error.message : String(error);
    this.emit({ kind: 'fault', index, message });
  }

  private async open(
    lifetime: number,
    index: number,
    state: State,
  ): Promise<void> {
    this.generation += 1;
    this.emit({ kind: 'loading', index });
    try {
      const stage = await this.ports.openScenario(index, state);
      if (this.lifetime !== lifetime) {
        stage.release();
        return;
      }
      if (stage.machine.document.scenario_index !== index) {
        stage.release();
        throw new Error(
          `Stage ${stage.machine.document.file} does not match scenario ${index}`,
        );
      }
      await this.start(lifetime, stage, index, state);
    } catch (error) {
      this.failed(lifetime, error, index);
    }
  }

  private async start(
    lifetime: number,
    stage: ScenarioStage<State, Protocol>,
    index: number,
    state: State,
    restored?: RestoredCampaignMetadata,
  ): Promise<void> {
    let cursor: EexCursor<Protocol>;
    try {
      cursor = stage.machine.start(this.generation);
    } catch (error) {
      stage.release();
      throw error;
    }
    const active: Active<State, Protocol> = { stage, cursor, state, index };
    this.active = active;
    this.ports.activate?.(state, restored);
    const entered = location(active);
    active.entering = true;
    try {
      this.emit(
        { kind: 'running', location: entered },
        { entered, ...(restored && { restored }) },
      );
    } finally {
      active.entering = false;
    }
    await this.run(lifetime, active);
  }

  private async run(
    lifetime: number,
    active: Active<State, Protocol>,
    reply?: EexReply<Protocol>,
  ): Promise<void> {
    const machine = active.stage.machine;
    while (this.active === active && this.lifetime === lifetime) {
      const before = location(active);
      const request = active.cursor.pending?.request;
      const submitted = reply;
      const battleTurn = active.battle;
      battleTurn?.polling?.startPoll();
      const step = machine.advance(active.state, active.cursor, {
        generation: active.cursor.generation,
        reply,
        budget: reply ? 1 : undefined,
      });
      reply = undefined;
      active.cursor = step.cursor;
      const here = location(active);
      let effects = step.effects;
      let accepted =
        submitted &&
        request &&
        !(step.kind === 'fault' && step.fault.recoverable)
          ? { location: before, request, reply: submitted }
          : undefined;
      if (step.kind === 'wait') {
        const preparation = active.stage.prepare?.(step.pending);
        if (preparation) {
          await preparation;
          if (this.active !== active || this.lifetime !== lifetime) return;
        }
        active.ready = 'waiting';
        this.emit(
          { kind: 'waiting', location: here, pending: step.pending },
          { effects, accepted },
        );
        return;
      }
      if (step.kind === 'fault') {
        if (step.fault.recoverable && active.cursor.pending) {
          active.ready = 'waiting';
          this.emit(
            {
              kind: 'waiting',
              location: here,
              pending: active.cursor.pending,
              rejected: describeEexFault(step.fault),
            },
            { effects },
          );
        } else {
          this.release();
          this.emit(
            {
              kind: 'fault',
              index: active.index,
              message: describeEexFault(step.fault),
              fault: step.fault,
            },
            { effects, accepted },
          );
        }
        return;
      }
      if (step.kind === 'transition') {
        this.release();
        this.emit(
          { kind: 'transition', location: here, transition: step.transition },
          { effects, accepted },
        );
        return;
      }
      if (
        step.kind === 'finish' ||
        (step.reason === 'idle' &&
          active.stage.finishOnIdle &&
          !battleTurn?.polling)
      ) {
        this.emit({ kind: 'running', location: here }, { effects, accepted });
        if (this.active !== active || this.lifetime !== lifetime) return;
        this.release();
        const next = this.ports.nextScenario(active.state, active.index);
        if (next === undefined) this.emit({ kind: 'ended' });
        else {
          await this.ports.yieldControl();
          if (this.lifetime === lifetime)
            void this.open(lifetime, next, active.state);
        }
        return;
      }
      if (battleTurn?.polling) {
        if (step.reason === 'scene-advanced') {
          battleTurn.polling.cancel();
          battleTurn.controller.finishCheckpoint(true);
          active.battle = undefined;
          const motion = battleTurn.takeMotion?.();
          if (motion) effects = [...effects, motion, battleTurn.refresh];
        } else if (
          step.reason === 'idle' ||
          (step.reason === 'poll-complete' &&
            !battleTurn.polling.finishPoll(step.pure))
        ) {
          battleTurn.polling.cancel();
          battleTurn.polling = undefined;
          battleTurn.controller.finishCheckpoint();
          while (battleTurn.controller.current === 'ai-actor') {
            const motion = battleTurn.takeMotion?.();
            if (effects.length || accepted || motion) {
              this.emit(
                { kind: 'running', location: here },
                {
                  effects: motion
                    ? [...effects, motion, battleTurn.refresh]
                    : effects,
                  accepted,
                },
              );
              effects = [];
              accepted = undefined;
            }
            await ((motion && this.ports.waitForBattleView?.()) ??
              this.ports.yieldControl());
            if (this.active !== active || this.lifetime !== lifetime) return;
            battleTurn.controller.next();
          }
          const motion = battleTurn.takeMotion?.();
          if (motion) {
            this.emit(
              { kind: 'running', location: here },
              { effects: [...effects, motion, battleTurn.refresh], accepted },
            );
            effects = [];
            accepted = undefined;
            await (this.ports.waitForBattleView?.() ??
              this.ports.yieldControl());
            if (this.active !== active || this.lifetime !== lifetime) return;
          }
          if (battleTurn.controller.needsCheckpoint) {
            battleTurn.polling = battleTurn.checkpoint();
          } else {
            const refreshed = [...effects, battleTurn.refresh];
            switch (battleTurn.controller.current) {
              case 'player':
                this.publishBattleTurn(active, battleTurn, refreshed, accepted);
                return;
              case 'ai-unavailable':
                this.emit(
                  { kind: 'idle', location: here },
                  { effects: refreshed, accepted },
                );
                return;
              case 'defeat':
                this.publishDefeat(active, battleTurn, 0, refreshed, accepted);
                return;
              case 'aftermath':
                active.battle = undefined;
                this.emit(
                  { kind: 'running', location: here },
                  { effects: refreshed, accepted },
                );
                await this.ports.yieldControl();
                continue;
            }
          }
        }
        if (battleTurn.polling) {
          this.emit({ kind: 'running', location: here }, { effects, accepted });
          await this.ports.yieldControl();
          continue;
        }
      }
      if (step.reason !== 'budget') {
        active.endClick?.();
        active.endClick = undefined;
      }
      const battle =
        step.reason === 'scene-advanced'
          ? active.stage.openBattle?.(here.scene)
          : undefined;
      if (battle) {
        active.battle = battle;
        const boundary = battle.controller.next();
        if (boundary === 'defeat') {
          this.publishDefeat(active, active.battle, 0, effects, accepted);
          return;
        }
        active.battle.polling = battle.checkpoint();
        this.emit({ kind: 'running', location: here }, { effects, accepted });
        await this.ports.yieldControl();
        continue;
      }
      if (step.reason === 'idle') {
        active.ready = 'idle';
        this.emit({ kind: 'idle', location: here }, { effects, accepted });
        return;
      }
      this.emit({ kind: 'running', location: here }, { effects, accepted });
      await this.ports.yieldControl();
    }
  }
}
