import type { XingaiMemory } from '../../state/memory/memory';
import type { CampaignState } from '../../state/records/campaign';
import { CURRENT_PERSON, UNIT_COUNT } from '../../state/records/layout';
import type { UnitPosition, UnitView } from '../../state/records/unit';
import { BATTLE_STATE, type DeploymentRules } from '../map/deployment';
import { BattleMovement, type BattleMoveCell } from '../map/movement';
import { BattleActions } from '../rules/actions';
import {
  BattleStrategies,
  type StrategyCastStep,
  type StrategyChoice,
  type StrategySelection,
  type StrategyPick,
} from '../rules/strategies';
import { BattleTurnMovement, sameCell } from './movement';
import { refreshBattleVisibility } from './upkeep';

const CURRENT_UNIT = 0x500ac0;
const LAST_ACTION = 0x501bf9;
const WALKED = 0x500c48;
const FREE_ACTION = 0x508b00;
const KILL_ACTION = 0x24;
const ACTION_FLAGS = 6;

export type BattleTurnCommand =
  | { readonly kind: 'select'; readonly slot: number }
  | { readonly kind: 'move' | 'attack'; readonly cell: UnitPosition }
  | {
      readonly kind: 'strategy' | 'item';
      readonly id: number;
      readonly cell?: UnitPosition;
    }
  | { readonly kind: 'undo' | 'wait' | 'cancel' }
  | { readonly kind: 'end-phase' };

export interface BattleTurnOptions {
  readonly selectable: readonly number[];
  readonly selection?: {
    readonly slot: number;
    readonly mode:
      'action' | 'extra-move' | 'strategy-move' | 'strategy-attack';
    readonly strategies?: readonly (StrategyChoice & {
      readonly cells: readonly UnitPosition[];
      readonly pick: StrategyPick;
    })[];
    readonly items?: readonly {
      readonly id: number;
      readonly count: number;
      readonly cells: readonly UnitPosition[];
    }[];
    readonly moveCells: readonly BattleMoveCell[];
    readonly attackCells: readonly UnitPosition[];
  };
}

interface Selection {
  readonly unit: UnitView;
  readonly origin: UnitPosition;
  readonly facing: number;
  readonly mode: 'action' | 'extra-move';
}

function commandable(unit: UnitView): boolean {
  return (
    unit.active &&
    unit.side === 1 &&
    unit.ai === 7 &&
    (unit.flags & 0x80) === 0 &&
    !unit.acted &&
    !unit.statusTurns(2)
  );
}

export class BattlePlayerTurn {
  private readonly movement: BattleMovement;
  private readonly actions: BattleActions;
  readonly movementActions: BattleTurnMovement;
  private selection?: Selection;
  private aftermath?: UnitView;
  private pendingCheckpoint = false;
  private strategy?: {
    readonly cast: StrategyCastStep;
    readonly request: StrategySelection;
  };

  get ended(): boolean {
    return this.game.memory.r8(BATTLE_STATE + 1) !== 0;
  }

  get needsCheckpoint(): boolean {
    return this.pendingCheckpoint && !this.ended;
  }

  constructor(
    private readonly game: CampaignState,
    rules: DeploymentRules,
    movement = new BattleMovement(game, rules),
    actions: BattleActions | undefined = undefined,
    private readonly strategies = new BattleStrategies(
      game,
      rules,
      [],
      movement,
    ),
  ) {
    this.movement = movement;
    this.actions =
      actions ?? new BattleActions(game, rules, movement, {}, this.strategies);
    this.movementActions = new BattleTurnMovement(game, movement, this.actions);
  }

  options(): BattleTurnOptions {
    const selection = this.selection;
    if (!selection) {
      const selectable: number[] = [];
      for (let slot = 0; slot < UNIT_COUNT; ++slot)
        if (commandable(this.game.unit(slot))) selectable.push(slot);
      return { selectable };
    }
    const { unit, mode } = selection;
    const request = this.strategy?.request;
    if (request) {
      return {
        selectable: [],
        selection: {
          slot: request.unit.slot,
          mode: request.kind === 'move' ? 'strategy-move' : 'strategy-attack',
          moveCells:
            request.kind === 'move'
              ? this.strategyMoveCells(request.unit, request.points)
              : [],
          attackCells:
            request.kind === 'attack' ? this.legalAttacks(request.unit) : [],
        },
      };
    }
    return {
      selectable: [],
      selection: {
        slot: unit.slot,
        mode,
        moveCells: unit.moved ? [] : this.movement.moveRange(unit).cells,
        attackCells: mode === 'action' ? this.movement.attackRange(unit) : [],
        ...(mode === 'action' && {
          strategies: this.strategies.selection(unit).map((choice) => {
            const id = choice.strategy.id;
            const cells =
              choice.menuBlock || choice.situationBlock
                ? []
                : this.strategies.playerTargets(unit, id);
            return { ...choice, cells, pick: this.strategies.pickMode(id) };
          }),
          items: this.strategies.items.choices().map((id) => ({
            id,
            count: this.strategies.items.count(id),
            cells: this.strategies.items.commandTargets(unit, id),
          })),
        }),
      },
    };
  }

  execute(command: Exclude<BattleTurnCommand, { kind: 'end-phase' }>): boolean {
    if (this.pendingCheckpoint) return false;
    if (this.strategy) return this.answerStrategy(command);
    if (command.kind === 'select') return this.select(command.slot);
    const selection = this.selection;
    if (!selection || !commandable(selection.unit)) return false;
    const { unit, origin, facing, mode } = selection;
    const { memory } = this.game;
    switch (command.kind) {
      case 'move':
        return this.move(selection, command.cell);
      case 'strategy':
        return (
          mode === 'action' &&
          this.startStrategy(unit, command.id, command.cell)
        );
      case 'item':
        if (
          mode !== 'action' ||
          !this.strategies.items.useCommand(unit, command.id, command.cell)
        )
          return false;
        unit.flags |= ACTION_FLAGS;
        this.completeCommand(unit);
        return true;
      case 'cancel':
      case 'undo':
        if (mode === 'extra-move') {
          this.finishExtraMove(unit);
        } else {
          if (!sameCell(unit.position, origin)) unit.position = origin;
          unit.facing = facing;
          unit.moved = false;
          refreshBattleVisibility(this.game, this.movement);
          memory.w8(LAST_ACTION, 0xff);
          memory.w8(WALKED, 0);
          this.selection = undefined;
          this.pendingCheckpoint = unit.onMap;
        }
        return true;
      case 'wait':
        if (mode === 'extra-move') {
          this.finishExtraMove(unit);
        } else {
          unit.flags |= ACTION_FLAGS;
          memory.w8(LAST_ACTION, 4);
          this.completeCommand(unit);
        }
        return true;
      case 'attack': {
        if (mode !== 'action' || !this.movement.map.inBounds(command.cell))
          return false;
        const target = this.actions.attackTargetAt(unit, command.cell);
        if (!target) return false;
        this.actions.attackCommand(unit, target, false);
        this.completeCommand(unit);
        return true;
      }
    }
  }

  private startStrategy(
    unit: UnitView,
    id: number,
    cell?: UnitPosition,
  ): boolean {
    const choice = this.strategies
      .selection(unit)
      .find(({ strategy }) => strategy.id === id);
    if (!choice || choice.menuBlock || choice.situationBlock) return false;
    const pick = this.strategies.pickMode(id);
    if (
      pick !== 'none' &&
      (!cell || !this.strategies.playerTargetLegal(unit, id, cell))
    )
      return false;
    this.game.memory.w8(LAST_ACTION, 2);
    const cast = this.strategies.castForPlayer(
      unit,
      id,
      pick === 'none' ? undefined : cell,
    );
    this.advanceStrategy(cast, unit);
    return true;
  }

  private advanceStrategy(
    cast: StrategyCastStep,
    caster: UnitView,
    reply?: UnitPosition | boolean,
  ): void {
    let step = cast.next(reply);
    if (
      step.done === false &&
      step.value.kind === 'attack' &&
      !this.legalAttacks(step.value.unit).length
    )
      step = cast.next();
    if (step.done) {
      this.strategy = undefined;
      if (step.value.performed) this.completeCommand(caster);
      return;
    }
    this.strategy = { cast, request: step.value };
    if (step.value.kind === 'move') this.setMoveSelection(step.value.unit);
  }

  private answerStrategy(command: BattleTurnCommand): boolean {
    const { cast, request } = this.strategy!;
    const caster = this.selection!.unit;
    const { unit } = request;
    if (command.kind === 'cancel' || command.kind === 'undo') {
      this.advanceStrategy(cast, caster);
      return true;
    }
    if (request.kind === 'move') {
      if (!commandable(unit)) return false;
      if (
        command.kind === 'wait' ||
        (command.kind === 'move' && sameCell(unit.position, command.cell))
      ) {
        this.advanceStrategy(cast, caster, true);
        return true;
      }
      if (command.kind !== 'move') return false;
      const { cell } = command;
      if (request.points === 0xff) {
        if (
          !this.strategyMoveCells(unit, request.points).some(
            ({ cell: destination, legal }) =>
              legal && sameCell(destination, cell),
          )
        )
          return false;
        unit.position = cell;
        unit.moved = true;
        this.movement.map.rebuildOccupancy();
        refreshBattleVisibility(this.game, this.movement);
      } else {
        // A strategy opens a fresh movement selection even after the normal move.
        const moved = unit.moved;
        unit.moved = false;
        if (this.movementActions.walk(unit, cell) === 'illegal') {
          unit.moved = moved;
          return false;
        }
      }
      this.advanceStrategy(cast, caster, true);
      return true;
    }
    if (
      command.kind !== 'attack' ||
      !this.actions.attackTargetAt(unit, command.cell)
    )
      return false;
    this.advanceStrategy(cast, caster, command.cell);
    return true;
  }

  private strategyMoveCells(
    unit: UnitView,
    points: number,
  ): readonly BattleMoveCell[] {
    return commandable(unit)
      ? this.movement.moveRange(unit, points ? { points } : undefined).cells
      : [];
  }

  private legalAttacks(unit: UnitView): UnitPosition[] {
    if (!unit.active || !this.actions.attackCandidates(unit).length) return [];
    return this.movement
      .attackRange(unit)
      .filter((cell) => this.actions.attackTargetAt(unit, cell));
  }

  close(): void {
    this.strategy?.cast.return({ performed: false, mpCost: 0, targets: [] });
    this.strategy = undefined;
  }

  private select(slot: number): boolean {
    if (
      this.selection ||
      !Number.isInteger(slot) ||
      slot < 0 ||
      slot >= UNIT_COUNT
    )
      return false;
    const unit = this.game.unit(slot);
    if (!commandable(unit)) return false;
    this.game.memory.w8(LAST_ACTION, 0xff);
    this.openSelection(unit, 'action');
    return true;
  }

  private setMoveSelection(unit: UnitView): void {
    const { memory } = this.game;
    unit.setByte(KILL_ACTION, unit.byte(KILL_ACTION) & 0x7f);
    memory.w16(CURRENT_PERSON, unit.personId);
    memory.w8(CURRENT_UNIT, unit.slot);
    if (memory.r8(FREE_ACTION + unit.slot) !== 0xff)
      memory.w8(
        FREE_ACTION + unit.slot,
        Number(!this.movement.effects.query(unit, 0x38, 0x5a, 1, 1)),
      );
  }

  private openSelection(unit: UnitView, mode: Selection['mode']): void {
    this.setMoveSelection(unit);
    this.selection = {
      unit,
      origin: unit.position,
      facing: unit.facing,
      mode,
    };
  }

  private move({ unit, mode }: Selection, cell: UnitPosition): boolean {
    const movement = this.movementActions.walk(unit, cell);
    if (movement === 'illegal') return false;
    if (movement === 'interrupted') {
      if (mode === 'extra-move') this.finishExtraMove(unit);
      else this.completeCommand(unit);
    } else if (mode === 'extra-move') {
      this.finishExtraMove(unit);
    }
    return true;
  }

  private completeCommand(unit: UnitView): void {
    this.game.memory.w16(CURRENT_PERSON, unit.personId);
    this.game.memory.w8(CURRENT_UNIT, unit.slot);
    this.game.memory.w8(WALKED, 0);
    this.selection = undefined;
    this.aftermath = unit;
    this.pendingCheckpoint = true;
    if (!unit.onMap) this.finishCheckpoint();
  }

  /** Advance from the acting-unit checkpoint into action cleanup. */
  finishCheckpoint(): void {
    if (!this.pendingCheckpoint) return;
    this.pendingCheckpoint = false;
    const unit = this.aftermath;
    this.aftermath = undefined;
    if (!unit || this.ended) return;
    this.actions.postAction();
    if (
      unit.active &&
      !unit.statusTurns(2) &&
      this.movement.effects.query(unit, 90, 0x5f, 1, 1)
    ) {
      unit.flags &= ~ACTION_FLAGS;
      this.openSelection(unit, 'extra-move');
      if (commandable(unit)) return;
      this.finishExtraMove(unit);
      return;
    }
    this.finishExtraMove(unit);
  }

  private finishExtraMove(unit: UnitView): void {
    unit.flags |= ACTION_FLAGS;
    this.game.memory.w8(WALKED, 0);
    this.actions.postAction();
    this.restoreAction(unit);
    this.pendingCheckpoint = true;
  }

  private restoreAction(unit: UnitView): void {
    this.selection = undefined;
    const count = unit.byte(KILL_ACTION);
    if (count & 0x80) {
      unit.setByte(KILL_ACTION, (count & 0x7f) + Number(unit.onMap));
      if (unit.onMap) unit.flags &= ~ACTION_FLAGS;
    } else if (
      unit.active &&
      this.game.memory.r8(FREE_ACTION + unit.slot) === 0 &&
      this.movement.effects.query(unit, 0x38, 0x5a, 1, 1)
    ) {
      unit.flags &= ~ACTION_FLAGS;
      this.game.memory.w8(FREE_ACTION + unit.slot, 0xff);
    }
  }
}

type MemoryDiff = ReturnType<XingaiMemory['journalStopDiff']>;

/** A Godot battle checkpoint performs up to one poll per event section. */
export class BattleEventCheckpoint {
  private remaining: number;
  private previous?: MemoryDiff;
  private journaling = false;

  constructor(
    private readonly memory: XingaiMemory,
    sections: number,
  ) {
    this.remaining = Math.max(1, sections);
  }

  startPoll(): void {
    if (this.journaling) return;
    this.memory.journalStart();
    this.journaling = true;
  }

  finishPoll(pure: boolean): boolean {
    const diff = this.memory.journalStopDiff();
    this.journaling = false;
    --this.remaining;
    if (pure && diff.size === 0) return false;
    if (pure && this.previous && undoes(diff, this.previous))
      this.remaining %= 2;
    this.previous = pure ? diff : undefined;
    return this.remaining > 0;
  }

  cancel(): void {
    if (this.journaling) this.memory.journalStopDiff();
    this.journaling = false;
  }
}

function undoes(diff: MemoryDiff, previous: MemoryDiff): boolean {
  if (diff.size !== previous.size) return false;
  for (const [address, [before, after]] of diff) {
    const entry = previous.get(address);
    if (entry?.[0] !== after || entry[1] !== before) return false;
  }
  return true;
}
