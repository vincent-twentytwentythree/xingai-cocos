import type { CampaignState } from '../../state/records/campaign';
import { CURRENT_PERSON, GS, UNIT_COUNT } from '../../state/records/layout';
import type { UnitPosition, UnitView } from '../../state/records/unit';
import {
  BATTLE_STATE,
  maximumResource,
  type DeploymentRules,
} from '../map/deployment';
import { BattleMovement, type BattleMoveCell } from '../map/movement';
import { battleFamily } from '../map/terrain';
import { BattleActions } from '../rules/actions';
import { battleSkillType, knowsBattleSkill } from '../rules/skills';
import { isBattleWounded } from '../rules/stats';
import { BattleStrategies, type StrategyRecord } from '../rules/strategies';
import {
  BattlePlayerTurn,
  type BattleTurnCommand,
  type BattleTurnOptions,
} from './player';
import { sameCell } from './movement';
import {
  BattlePhaseUpkeep,
  refreshBattleVisibility,
  terrainRecovery,
} from './upkeep';

const RESULT = BATTLE_STATE + 1;
const ROUND = BATTLE_STATE + 2;
const PHASE = BATTLE_STATE + 0x10;
const PLAYER_INPUT = BATTLE_STATE + 0x520;
const ORDER_DIRTY = BATTLE_STATE + 0x504;
const AI_PASS = 0x500c47;
const LAST_ACTION = 0x501bf9;
const FREE_ACTION = 0x508b00;

export interface BattleAiTurn {
  readonly phase: 'ally' | 'enemy';
  readonly round: number;
  readonly pass: 0 | 1;
  readonly slot: number;
  readonly position: UnitPosition;
  readonly moveCells: readonly BattleMoveCell[];
  readonly attackCells: readonly UnitPosition[];
}

export type BattleAiDecision =
  | { readonly kind: 'wait' }
  | { readonly kind: 'pass' }
  | { readonly kind: 'move'; readonly cell: UnitPosition }
  | { readonly kind: 'training-attack'; readonly move?: UnitPosition }
  | { readonly kind: 'family-special'; readonly move?: UnitPosition }
  | {
      readonly kind: 'attack';
      readonly cell: UnitPosition;
      readonly move?: UnitPosition;
    }
  | {
      readonly kind: 'strategy';
      readonly id: number;
      readonly cell?: UnitPosition;
      readonly move?: UnitPosition;
    };

export interface BattleAiDecisionContext {
  readonly state: CampaignState;
  readonly rules: DeploymentRules;
  readonly strategies: readonly StrategyRecord[];
}

export interface BattleAiDecisionPort {
  decide(
    turn: BattleAiTurn,
    context: BattleAiDecisionContext,
  ): BattleAiDecision;
}

type Boundary =
  | 'checkpoint'
  | 'player'
  | 'ai-actor'
  | 'ai-unavailable'
  | 'aftermath'
  | 'defeat';
type PhaseStep = Generator<Boundary, Boundary, void>;

export class BattleTurnPhases {
  private readonly movement: BattleMovement;
  private readonly actions: BattleActions;
  private readonly upkeep: BattlePhaseUpkeep;
  private readonly strategies: BattleStrategies;
  private readonly player: BattlePlayerTurn;
  private readonly loop: PhaseStep;
  private boundary?: Boundary;

  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
    private readonly ai?: BattleAiDecisionPort,
    strategies: readonly StrategyRecord[] = [],
    createStrategies?: () => BattleStrategies,
  ) {
    this.movement = new BattleMovement(game, rules);
    this.strategies =
      createStrategies?.() ??
      new BattleStrategies(game, rules, strategies, this.movement);
    this.actions = new BattleActions(
      game,
      rules,
      this.movement,
      {},
      this.strategies,
    );
    this.upkeep = new BattlePhaseUpkeep(
      game,
      rules,
      this.movement,
      this.actions,
    );
    this.player = new BattlePlayerTurn(
      game,
      rules,
      this.movement,
      this.actions,
      this.strategies,
    );
    this.loop = this.rounds();
  }

  private get result(): number {
    return this.game.memory.r8(RESULT);
  }

  next(): Boundary {
    this.boundary = this.loop.next().value;
    return this.boundary;
  }

  options(): BattleTurnOptions {
    return this.player.options();
  }

  execute(command: BattleTurnCommand): boolean {
    if (this.boundary !== 'player' || this.result) return false;
    if (command.kind === 'end-phase') {
      if (this.player.options().selection) return false;
      this.next();
      return true;
    }
    return this.player.execute(command);
  }

  get current(): Boundary | undefined {
    return this.boundary;
  }

  get needsCheckpoint(): boolean {
    return (
      this.boundary === 'checkpoint' ||
      (this.boundary === 'player' && this.player.needsCheckpoint)
    );
  }

  finishCheckpoint(): void {
    this.refresh();
    if (this.boundary === 'player') {
      this.player.finishCheckpoint();
      if (!this.result) return;
    }
    this.next();
  }

  close(): void {
    this.player.close();
    this.game.memory.w8(PLAYER_INPUT, 0);
    this.loop.return('aftermath');
  }

  retreatOnTimeout(): void {
    let lead = this.game.unit(0);
    for (let slot = 0; slot < 60; ++slot) {
      const unit = this.game.unit(slot);
      if (unit.personId !== 0) continue;
      lead = unit;
      break;
    }
    this.actions.retreat(lead, false);
    this.refresh();
    this.game.memory.w8(RESULT, 3);
    this.game.memory.w8(GS + 5, 0);
  }

  private refresh(): void {
    this.movement.map.rebuildOccupancy();
    refreshBattleVisibility(this.game, this.movement);
  }

  private *rounds(): PhaseStep {
    const { memory } = this.game;
    while (!this.result) {
      const round = memory.r8(ROUND);
      const limit = memory.r8(BATTLE_STATE + 3);
      if (round >= limit) return 'defeat';
      memory.w8(0x4b4238, 0);
      if (round !== 0) this.advanceWeather();
      this.resetPhase(false);
      memory.w8(PHASE, 0);
      yield 'checkpoint';
      if (round === 0) yield 'checkpoint';
      if (!this.result) {
        this.upkeep.side(0);
        this.upkeep.playerRound();
        this.refresh();
        if (this.hasPlayerUnits()) {
          memory.w8(PLAYER_INPUT, 1);
          yield 'player';
          memory.w8(PLAYER_INPUT, 0);
        }
      }
      if (!this.result) {
        memory.w32(ORDER_DIRTY, 0);
        if (yield* this.aiPhase('ally')) return 'ai-unavailable';
        if (!this.result && (yield* this.aiPhase('enemy')))
          return 'ai-unavailable';
      }
      if (this.result === 5) break;
      memory.w8(ROUND, round + 1);
    }
    if (this.result === 2) this.victory();
    return this.result === 3 ? 'defeat' : 'aftermath';
  }

  private hasPlayerUnits(): boolean {
    for (let slot = 0; slot < 60; ++slot) {
      const unit = this.game.unit(slot);
      if (unit.onMap && unit.ai === 7 && (unit.flags & 0x80) === 0) return true;
    }
    return false;
  }

  private advanceWeather(): void {
    const { map } = this.movement;
    const roll = this.game.random.draw(8, 'phase-weather');
    let next = (map.weatherLevel + 1) & 0xff;
    next += Math.sign(roll - next);
    map.weatherLevel = next === 0 ? 5 : next === 7 ? 0 : next - 1;
  }

  private resetPhase(enemy: boolean): void {
    const { memory } = this.game;
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const unit = this.game.unit(slot);
      unit.flags &= ~6;
      memory.w32(unit.address + 0x22, 0);
      memory.w8(FREE_ACTION + slot, 0);
    }
    memory.w8(LAST_ACTION, 0xff);
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const unit = this.game.unit(slot);
      if (!unit.onMap) continue;
      const swapped = this.movement.effects.query(unit, 0x46, 0x68, 0, 1) !== 0;
      const removable =
        unit.kind >= 5 && (swapped || memory.r8(0x501ad8 + slot) === 0);
      if (slot < 60) {
        if (!enemy) unit.kind = Number(slot >= 20);
        else if (swapped) unit.kind = 2;
      } else if (!enemy && swapped) unit.kind += 3;
      else if (removable) unit.kind -= 3;
    }
    this.refresh();
  }

  private *aiPhase(
    phase: BattleAiTurn['phase'],
  ): Generator<Boundary, boolean, void> {
    const { memory } = this.game;
    const enemy = phase === 'enemy';
    if (enemy) this.resetPhase(true);
    memory.w8(PHASE, enemy ? 2 : 1);
    yield 'checkpoint';
    if (this.result) return false;
    if (enemy) {
      this.upkeep.side(1);
      this.refresh();
    }
    const start = enemy ? 60 : 0;
    const end = enemy ? UNIT_COUNT : 60;
    this.computeOrder(start, enemy ? end : 59);
    for (const pass of [0, 1] as const) {
      memory.w8(AI_PASS, pass);
      let order = 0;
      while (!this.result && order < UNIT_COUNT) {
        const unit = this.orderedActor(start, end, order);
        if (unit) {
          if (!this.ai) return true;
          yield 'ai-actor';
          this.prepareActor(unit);
          if (!unit.statusTurns(2)) this.decide(unit, phase, pass, this.ai);
          memory.w16(0x500e9a, 0);
          memory.w8(0x500c48, 0);
          if (unit.acted && unit.onMap) yield 'checkpoint';
          this.actions.postAction();
          if (this.restoreAction(unit)) --order;
          else {
            while (memory.r8(0x500e9c)) {
              const count = memory.r8(0x500e9c) - 1;
              memory.w8(0x500e9c, count);
              this.freeAction(this.game.unit(memory.r8(0x500e9d + count)));
            }
          }
          if (!this.result && unit.acted) yield 'checkpoint';
        }
        if (memory.r32(ORDER_DIRTY)) {
          this.computeOrder(start, enemy ? end : 59);
          memory.w32(ORDER_DIRTY, 0);
          order = 0;
        } else ++order;
      }
    }
    memory.w8(AI_PASS, 2);
    return false;
  }

  private orderedActor(
    start: number,
    end: number,
    order: number,
  ): UnitView | undefined {
    for (let slot = start; slot < end; ++slot) {
      const unit = this.game.unit(slot);
      if (
        unit.onMap &&
        unit.order === order &&
        unit.ai !== 7 &&
        (unit.flags & 6) === 0
      )
        return unit;
    }
  }

  private computeOrder(start: number, end: number): void {
    const { memory, variables } = this.game;
    const units: UnitView[] = [];
    for (let slot = start; slot < end; ++slot) {
      const unit = this.game.unit(slot);
      unit.order = 0xff;
      if (unit.onMap && unit.personId >= 0) units.push(unit);
    }
    const mode = variables.ev(4063) & 0xff;
    let order = 0;
    const familyOf = (unit: UnitView) =>
      battleFamily(this.game.person(unit.personId).classId);
    for (let pass = 0; pass <= 8; ++pass) {
      if (pass === 4 && mode === 0) continue;
      if (pass === 3 && mode === 2) {
        const before = order;
        for (let priority = 0; priority < 6; ++priority)
          for (const unit of units)
            if (
              unit.order === 0xff &&
              memory.r8(0x44dccc + familyOf(unit)) === priority
            )
              unit.order = order++;
        if (order !== before) {
          pass = 7;
          continue;
        }
      }
      for (const unit of units) {
        const family = familyOf(unit);
        const attribute = (row: number) =>
          memory.r8(0x4d20c0 + 40 * row + family);
        if (
          pass === 0 &&
          battleSkillType(this.game, unit, this.rules.skills) &&
          attribute(8) === 9
        ) {
          unit.order = 0x75;
          continue;
        }
        if (pass === 8) {
          if (unit.order === 0x75) unit.order = order++;
          continue;
        }
        if (unit.order !== 0xff) continue;
        const person = this.game.person(unit.personId);
        const growth = this.rules.classes.get(person.classId)?.growth;
        const wounded = () =>
          isBattleWounded(
            unit,
            person.classId,
            family,
            maximumResource(this.game, person, this.rules, 5),
          );
        const matches = [
          () => battleSkillType(this.game, unit, this.rules.skills) !== 0,
          () => terrainRecovery(this.movement.terrainAt(unit.position)) !== 0,
          wounded,
          () => family !== 9 && (family >= 40 || attribute(5) !== 2),
          () => (growth?.attack ?? 0) >= 4 || (growth?.defense ?? 0) >= 4,
          () => attribute(3) !== 0,
          () => family <= 39 && attribute(1) === 0,
          () => true,
        ][pass];
        if (matches()) unit.order = order++;
      }
    }
  }

  private prepareActor(unit: UnitView): void {
    const { memory } = this.game;
    unit.setByte(0x24, unit.byte(0x24) & 0x7f);
    memory.w16(CURRENT_PERSON, unit.personId);
    memory.w8(0x500ac0, unit.slot);
    memory.w32(0x4b2c1c, 0);
    memory.w8(LAST_ACTION, 0xff);
    if (
      unit.target !== 0xff &&
      (unit.target >= UNIT_COUNT || !this.game.unit(unit.target).onMap)
    ) {
      unit.target = 0xff;
      unit.ai = 1;
    }
    const person = this.game.person(unit.personId);
    if (battleSkillType(this.game, unit, this.rules.skills) !== 1) return;
    const skill =
      this.rules.skills?.findIndex(
        (record, id) =>
          id > 0 &&
          id < 0x50 &&
          record.sp_cost <= person.sp &&
          knowsBattleSkill(this.game, person.id, id),
      ) ?? -1;
    memory.w16(0x500e9a, 2 | (Math.max(skill, 0) << 8));
  }

  private decide(
    unit: UnitView,
    phase: BattleAiTurn['phase'],
    pass: 0 | 1,
    ai: BattleAiDecisionPort,
  ): void {
    const moveCells = this.movement.moveRange(unit).cells;
    const decision = ai.decide(
      {
        phase,
        pass,
        round: this.game.memory.r8(ROUND) + 1,
        slot: unit.slot,
        position: unit.position,
        moveCells,
        attackCells: this.movement.attackRange(unit),
      },
      {
        state: this.game,
        rules: this.rules,
        strategies: this.strategies.records,
      },
    );
    if (decision.kind === 'pass') {
      if (
        unit.target === 0xff &&
        (unit.ai === 0 || unit.ai === 4) &&
        sameCell(unit.position, unit.point) &&
        (unit.flags & 0x80) === 0
      )
        unit.ai = 3;
      return;
    }
    if (decision.kind === 'wait') {
      unit.flags |= 6;
      this.game.memory.w8(LAST_ACTION, 4);
      return;
    }
    const move = decision.kind === 'move' ? decision.cell : decision.move;
    const arrives =
      unit.target === 0xff &&
      (unit.ai === 0 || unit.ai === 4) &&
      sameCell(move ?? unit.position, unit.point);
    const target =
      decision.kind === 'attack'
        ? this.actions.attackTargetAt(unit, decision.cell, move)
        : undefined;
    if (
      decision.kind === 'attack' &&
      (!target || (unit.ai === 4 && !arrives) || unit.flags & 0x80)
    )
      throw new Error(`Illegal AI attack for slot ${unit.slot}`);
    const trainingTarget =
      decision.kind === 'training-attack' ? this.game.unit(0) : undefined;
    if (
      trainingTarget &&
      (!this.game.variables.ev(4087) ||
        !trainingTarget.active ||
        unit.slot === trainingTarget.slot ||
        (unit.ai === 4 && !arrives) ||
        unit.flags & 0x80)
    )
      throw new Error(`Illegal AI training attack for slot ${unit.slot}`);
    if (
      decision.kind === 'family-special' &&
      ((unit.ai === 4 && !arrives) ||
        unit.flags & 0x80 ||
        !this.strategies.canUseFamilySpecial(unit))
    )
      throw new Error(`Illegal AI family special for slot ${unit.slot}`);
    if (decision.kind === 'strategy') {
      if (
        !this.strategies.aiCastLegal(unit, decision.id, decision.cell, move) ||
        unit.ai === 4 ||
        unit.flags & 0x80
      )
        throw new Error(`Illegal AI strategy for slot ${unit.slot}`);
    }
    if (move) {
      const walked = this.player.movementActions.walk(unit, move);
      if (walked === 'illegal')
        throw new Error(`Illegal AI move for slot ${unit.slot}`);
      if (walked === 'interrupted') return;
    }
    if (arrives) unit.ai = 3;
    if (decision.kind === 'family-special') this.strategies.familySpecial(unit);
    if (trainingTarget)
      this.actions.attackCommand(unit, trainingTarget, false, false);
    if (target) {
      if (
        !(this.game.variables.ev(4087) & 0xff) &&
        battleSkillType(this.game, unit, this.rules.skills) === 1
      )
        this.actions.aiSpecialAttack(unit, target, this.strategies);
      else if (!this.actions.aiSiege(unit, target))
        this.actions.attackCommand(unit, target, false);
    }
    if (decision.kind === 'strategy') {
      if (this.strategies.cast(unit, decision.id, decision.cell).performed)
        unit.flags |= 6;
      this.game.memory.w8(LAST_ACTION, 2);
      if (decision.id === 0x39) this.game.memory.w32(ORDER_DIRTY, 1);
    }
    if ((unit.flags & 0x80) === 0 && unit.moved) unit.acted = true;
  }

  private restoreAction(unit: UnitView): boolean {
    const count = unit.byte(0x24);
    if (count & 0x80) {
      unit.setByte(0x24, (count & 0x7f) + Number(unit.onMap));
      if (unit.onMap) unit.flags &= ~6;
      return true;
    }
    return this.freeAction(unit);
  }

  private freeAction(unit: UnitView): boolean {
    const { memory } = this.game;
    const address = FREE_ACTION + unit.slot;
    if (
      !unit.active ||
      memory.r8(address) ||
      !this.movement.effects.query(unit, 0x38, 0x5a, 1, 1)
    )
      return false;
    unit.flags &= ~6;
    memory.w8(address, 0xff);
    return true;
  }

  private victory(): void {
    const { memory, variables } = this.game;
    const bonus = ((memory.r8(BATTLE_STATE + 3) - memory.r8(ROUND)) & 0xff) * 4;
    for (let slot = 0; slot < 35; ++slot) {
      const unit = this.game.unit(slot);
      if (!unit.onMap || !this.game.isMember(unit.personId)) continue;
      for (let stat = 0; stat < 5; ++stat)
        this.actions.progression.addMerit(unit, stat, bonus);
      const wins = this.game.person(unit.personId).address + 0x28;
      memory.w8(wins, Math.min(memory.r8(wins) + 1, 255));
    }
    if (!variables.ev(4047)) return;
    for (let id = 0; id < 102; ++id)
      for (let stat = 0; stat < 5; ++stat) {
        if (memory.r8(this.game.person(id).address + 2) & (1 << stat)) continue;
        const address = 0x508000 + 10 * id + 2 * stat;
        variables.setEv(4048, variables.ev(4048) + memory.r16(address));
        memory.w16(address, 0);
      }
  }
}
