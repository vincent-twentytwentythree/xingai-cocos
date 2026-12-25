import type {
  EexPending,
  EexProtocol,
  EexReply,
  EexRequest,
} from '../../../core/xingai/eex/machine/host';
import type {
  EexCursor,
  EexFault,
  EexMachine,
} from '../../../core/xingai/eex/machine/machine';
import type {
  BattleEventCheckpoint,
  BattleTurnCommand,
  BattleTurnOptions,
} from '../../../core/xingai/battle/turns/player';

import type { BattleTurnPhases } from '../../../core/xingai/battle/turns/phases';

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
  openBattle?(scene: number): StageBattle<Protocol> | undefined;
  prepare?(pending: EexPending<Protocol>): Promise<void> | undefined;
  click?(x: number, y: number): (() => void) | undefined;
  openTrade?(mode: TradeMode): StageTrade | undefined;
  openParty?(): StageParty;
  openSortie?(): StageSortie<Protocol['effect']> | undefined;
}

interface StageSortie<Effect> {
  readonly options: SortieOptions;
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
}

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
  readonly effects: readonly Protocol['effect'][];
  readonly entered?: SessionLocation;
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

  constructor(private readonly ports: SessionPorts<State, Protocol>) {}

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
          [battle.refresh],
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
      !battle.controller.execute(command)
    )
      return false;
    if (battle.controller.needsCheckpoint) {
      battle.selection = undefined;
      battle.polling = battle.checkpoint();
      this.emit(
        { kind: 'running', location: location(active) },
        { effects: [battle.refresh] },
      );
      this.resume(active);
    } else {
      this.publishBattleTurn(active, battle, [battle.refresh]);
    }
    return true;
  }

  private publishBattleTurn(
    active: Active<State, Protocol>,
    battle: NonNullable<Active<State, Protocol>['battle']>,
    effects: readonly Protocol['effect'][],
    accepted?: SessionUpdate<Protocol>['accepted'],
  ): void {
    const turn = {
      generation: active.cursor.generation,
      ...battle.controller.options(),
    };
    battle.selection = turn;
    this.emit(
      { kind: 'battle-turn', location: location(active), turn },
      { effects, accepted },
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
    if (active?.ready !== 'idle' || party?.selection !== selection)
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
    active.ready = undefined;
    const effect = sortie.stage.confirm(
      locked.concat(chosen.filter((person) => !locked.includes(person))),
    );
    this.emit(
      { kind: 'running', location: location(active) },
      { effects: [effect] },
    );
    this.resume(active);
    return true;
  }

  private resume(
    active: Active<State, Protocol>,
    reply?: EexReply<Protocol>,
  ): void {
    const lifetime = this.lifetime;
    void this.run(lifetime, active, reply).catch((error: unknown) => {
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
    active?.battle?.polling?.cancel();
    active?.battle?.controller.close();
    active?.stage.release();
  }

  private emit(
    phase: SessionPhase<Protocol>,
    details: Partial<
      Pick<SessionUpdate<Protocol>, 'effects' | 'entered' | 'accepted'>
    > = {},
  ): void {
    this.ports.publish({
      generation: this.generation,
      effects: [],
      phase,
      ...details,
    });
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
      let cursor: EexCursor<Protocol>;
      try {
        if (stage.machine.document.scenario_index !== index) {
          throw new Error(
            `Stage ${stage.machine.document.file} does not match scenario ${index}`,
          );
        }
        cursor = stage.machine.start(this.generation);
      } catch (error) {
        stage.release();
        throw error;
      }
      const active = { stage, cursor, state, index };
      this.active = active;
      const entered = location(active);
      this.emit({ kind: 'running', location: entered }, { entered });
      await this.run(lifetime, active);
    } catch (error) {
      this.failed(lifetime, error, index);
    }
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
          battleTurn.controller.close();
          active.battle = undefined;
        } else if (
          step.reason === 'idle' ||
          (step.reason === 'poll-complete' &&
            !battleTurn.polling.finishPoll(step.pure))
        ) {
          battleTurn.polling.cancel();
          battleTurn.polling = undefined;
          battleTurn.controller.finishCheckpoint();
          while (battleTurn.controller.current === 'ai-actor') {
            this.emit(
              { kind: 'running', location: here },
              { effects: [...effects, battleTurn.refresh], accepted },
            );
            effects = [];
            accepted = undefined;
            await this.ports.yieldControl();
            if (this.active !== active || this.lifetime !== lifetime) return;
            battleTurn.controller.next();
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
