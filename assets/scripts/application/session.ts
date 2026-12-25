import { chooseBattleAction } from '../core/ai/tactics';
import {
  applyBattleCommand,
  legalActions,
  startBattle,
} from '../core/battle/engine';
import type { BattleCommand } from '../core/battle/engine';
import type { DomainEvent } from '../core/events/domain';
import { grantReward } from '../core/inventory/progression';
import type { Reward } from '../core/inventory/progression';
import type { Catalog, GameState } from '../core/model/types';
import { byId, DataError } from '../core/model/validation';
import { advanceScript, startScript } from '../core/narrative/runner';
import type { Checkpoint, Request, Response } from '../core/narrative/runner';
import type { Script } from '../core/narrative/script';
import { decodeSave, encodeSave } from '../core/save/codec';
import type { SavedMode } from '../core/save/codec';
import { createGameState } from '../core/state/game';
import type { GameStart } from '../core/state/game';
import type { SaveSlot, SaveSlots } from './save-slots';

export type Mode = 'menu' | SavedMode;

let nextScope = 1;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface SessionView {
  readonly mode: Mode;
  readonly state: GameState | null;
  readonly request: Request | null;
  readonly actions: readonly BattleCommand[];
}

export interface Update {
  readonly view: SessionView;
  readonly events: readonly DomainEvent[];
  readonly error?: string;
}

export interface Campaign {
  readonly catalog: Catalog;
  readonly script: Script;
  readonly start: GameStart;
  readonly seed: number;
  readonly rewards: readonly Reward[];
}

export class GameSession {
  private state: GameState | null = null;
  private checkpoint: Checkpoint | null = null;
  private request: Request | null = null;
  private mode: Mode = 'menu';
  private generation = 0;
  private revision = 0;
  private loadAttempt = 0;
  private auto: Promise<string | undefined> = Promise.resolve(undefined);

  constructor(
    readonly campaign: Campaign,
    private readonly slots: SaveSlots,
  ) {
    for (const step of campaign.script.steps) {
      if (step.op === 'battle')
        byId(campaign.catalog.maps, step.map, 'story.' + step.id + '.map');
      if (step.op === 'reward')
        byId(campaign.rewards, step.reward, 'story.' + step.id + '.reward');
    }
  }

  view(): SessionView {
    const actions =
      this.mode === 'battle' && this.state?.battle?.faction === 'player'
        ? legalActions(this.campaign.catalog, this.state)
        : [];
    return {
      mode: this.mode,
      state: this.state,
      request: this.request,
      actions,
    };
  }

  start(): Update {
    const { catalog, script, seed } = this.campaign;
    const start = createGameState(catalog, this.campaign.start, seed);
    return this.advance(undefined, start.events, {
      state: start.state,
      checkpoint: startScript(script),
      generation: nextScope++,
    });
  }

  menu(): Update {
    this.revision++;
    this.mode = 'menu';
    this.request = null;
    this.checkpoint = null;
    this.state = null;
    return this.update([]);
  }

  respond(response: Response): Update {
    if (this.mode !== 'story')
      return this.update([], 'Story input is unavailable.');
    return this.advance(response);
  }

  command(command: BattleCommand): Update {
    if (this.state?.battle?.faction !== 'player')
      return this.update([], 'Wait for the player phase.');
    return this.commitBattle(command);
  }

  advanceAI(): Update {
    if (
      this.mode !== 'battle' ||
      !this.state?.battle ||
      this.state.battle.faction === 'player'
    )
      return this.update([]);
    const command = chooseBattleAction(this.campaign.catalog, this.state);
    return command
      ? this.commitBattle(command)
      : this.update([], 'AI produced no action for an active battle.');
  }

  continueBattle(): Update {
    const outcome = this.state?.battle?.outcome;
    if (this.mode !== 'result' || this.request?.op !== 'battle' || !outcome) {
      return this.update([], 'There is no battle result to continue.');
    }
    return this.advance({ kind: 'result', token: this.request.token, outcome });
  }

  equip(characterId: string, equipmentId: string): Update {
    const state = this.state;
    if (!state || this.mode !== 'story')
      return this.update([], 'Equipment can be changed between battles.');
    const member = state.party.members.find(
      (entry) => entry.characterId === characterId,
    );
    const gear = this.campaign.catalog.equipment.find(
      (entry) => entry.id === equipmentId,
    );
    const stock =
      state.inventory.stacks.find((entry) => entry.id === equipmentId)
        ?.quantity ?? 0;
    if (!member || !gear || !stock)
      return this.update([], 'Equipment is unavailable.');
    const current = member.equipment[gear.slot];
    if (current === gear.id) return this.update([]);
    const quantities = new Map(
      state.inventory.stacks.map((entry) => [entry.id, entry.quantity]),
    );
    quantities.set(gear.id, stock - 1);
    if (current) quantities.set(current, (quantities.get(current) ?? 0) + 1);
    this.state = {
      ...state,
      party: {
        members: state.party.members.map((entry) =>
          entry === member
            ? {
                ...entry,
                equipment: { ...entry.equipment, [gear.slot]: gear.id },
              }
            : entry,
        ),
      },
      inventory: {
        stacks: Array.from(quantities)
          .filter(([, quantity]) => quantity > 0)
          .map(([id, quantity]) => ({ id, quantity })),
      },
    };
    return this.changed([
      { type: 'equipment-changed', characterId, equipmentId },
    ]);
  }

  async save(): Promise<Update> {
    const payload = this.snapshot();
    if (!payload) return this.update([], 'There is no expedition to save.');
    try {
      await this.slots.write('manual', payload);
      return this.update([]);
    } catch (error) {
      return this.update([], 'Save failed. ' + message(error));
    }
  }

  autosaveStatus(): Promise<string | undefined> {
    return this.auto;
  }

  async load(slot: SaveSlot): Promise<Update> {
    const revision = this.revision;
    const attempt = ++this.loadAttempt;
    try {
      const raw = await this.slots.read(slot);
      if (attempt !== this.loadAttempt || revision !== this.revision)
        return this.update(
          [],
          'The session changed before the slot could be loaded.',
        );
      if (raw === null) return this.update([], 'This save slot is empty.');
      const saved = decodeSave(raw, this.campaign);
      const generation = nextScope++;
      const next = advanceScript(
        this.campaign.script,
        saved.checkpoint,
        saved.state.scenario,
        String(generation),
      );
      if (next.kind === 'rejected')
        return this.update([], 'Invalid saved script checkpoint.');
      this.generation = generation;
      this.revision++;
      this.mode = saved.mode;
      this.state = saved.state;
      this.checkpoint = saved.checkpoint;
      this.request = next.kind === 'waiting' ? next.request : null;
      return this.update([]);
    } catch (error) {
      return this.update([], 'Load failed. ' + message(error));
    }
  }

  private snapshot(): string | null {
    if (this.mode === 'menu' || !this.state || !this.checkpoint) return null;
    return encodeSave(
      { mode: this.mode, state: this.state, checkpoint: this.checkpoint },
      this.campaign,
    );
  }

  private changed(events: readonly DomainEvent[]): Update {
    this.revision++;
    const payload = this.snapshot();
    if (payload) {
      this.auto = this.slots.write('auto', payload).then(
        () => undefined,
        (error: unknown) => 'Autosave failed. ' + message(error),
      );
    }
    return this.update(events);
  }

  private update(events: readonly DomainEvent[], error?: string): Update {
    return { view: this.view(), events, error };
  }

  private advance(
    response?: Response,
    prior: readonly DomainEvent[] = [],
    from = {
      state: this.state,
      checkpoint: this.checkpoint,
      generation: this.generation,
    },
  ): Update {
    if (!from.state || !from.checkpoint)
      return this.update([], 'There is no active story.');
    const { script, catalog } = this.campaign;
    const result = advanceScript(
      script,
      from.checkpoint,
      from.state.scenario,
      String(from.generation),
      response,
    );
    if (result.kind === 'rejected')
      return this.update(
        [],
        'Story ' + result.code + ' at ' + result.step + '.',
      );
    let state: GameState = {
      ...from.state,
      scenario: result.scenario,
      battle: null,
    };
    const events = [...prior, ...result.events];
    const request = result.kind === 'waiting' ? result.request : null;
    let mode: Mode = result.kind === 'done' ? 'complete' : 'story';
    try {
      if (response?.kind === 'confirm' && this.request?.op === 'reward') {
        const reward = byId(
          this.campaign.rewards,
          this.request.reward,
          'story.reward',
        );
        const next = grantReward(state, reward);
        if (next !== state)
          events.push({
            type: 'reward-granted',
            reward: reward.id,
            xp: reward.xp,
          });
        state = next;
      }
      if (request?.op === 'battle') {
        const battle = startBattle(catalog, state, request.map);
        state = battle.state;
        events.push(...battle.events);
        mode = 'battle';
      }
    } catch (error) {
      if (error instanceof DataError) return this.update([], error.message);
      throw error;
    }
    this.generation = from.generation;
    this.state = state;
    this.checkpoint = result.checkpoint;
    this.request = request;
    this.mode = mode;
    return this.changed(events);
  }

  private commitBattle(command: BattleCommand): Update {
    if (this.mode !== 'battle' || !this.state)
      return this.update([], 'There is no active battle.');
    const result = applyBattleCommand(
      this.campaign.catalog,
      this.state,
      command,
    );
    if (!result.ok) return this.update([], result.reason);
    this.state = result.state;
    if (result.state.battle?.outcome) this.mode = 'result';
    return this.changed(result.events);
  }
}
