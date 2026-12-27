import type {
  BattleTurnCommand,
  BattleTurnSelection,
} from '../../../application/xingai/session/session';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';

export type BattleTarget =
  | { readonly kind: 'attack' | 'siege' }
  | {
      readonly kind: 'strategy' | 'item' | 'exchange' | 'skill';
      readonly id: number;
    };

export function battleHudMode(turn: BattleTurnSelection) {
  const selection = turn.selection;
  if (selection?.mode === 'action' && !selection.destinationChosen)
    return 'move';
  return selection?.mode ?? 'select';
}

export function battleTargetCells(
  turn: BattleTurnSelection,
  target?: BattleTarget,
): readonly UnitPosition[] {
  const selection = turn.selection;
  if (!selection) return [];
  if (target?.kind === 'strategy')
    return (
      selection.strategies?.find(({ strategy }) => strategy.id === target.id)
        ?.cells ?? []
    );
  if (target?.kind === 'item')
    return selection.items?.find(({ id }) => id === target.id)?.cells ?? [];
  if (target?.kind === 'exchange')
    return selection.exchange?.find(({ id }) => id === target.id)?.cells ?? [];
  if (target?.kind === 'skill')
    return (
      selection.skills?.choices.find(({ id }) => id === target.id)?.cells ?? []
    );
  if (target?.kind === 'siege') return selection.siegeCells ?? [];
  if (target?.kind === 'attack' || selection.mode === 'strategy-attack')
    return selection.attackCells;
  if (selection.mode === 'action' && selection.destinationChosen) return [];
  return selection.moveCells
    .filter(({ legal }) => legal)
    .map(({ cell }) => cell);
}

export function battleCellCommand(
  turn: BattleTurnSelection,
  cell: UnitPosition,
  cells: readonly UnitPosition[],
  slot?: number,
  target?: BattleTarget,
): BattleTurnCommand | undefined {
  if (!turn.selection) {
    if (slot !== undefined && turn.selectable.includes(slot))
      return { kind: 'select', slot };
    return;
  }
  if (!cells.some(({ x, y }) => x === cell.x && y === cell.y)) return;
  if (target && 'id' in target)
    return { kind: target.kind, id: target.id, cell };
  if (target) return { kind: target.kind, cell };
  return {
    kind: turn.selection.mode === 'strategy-attack' ? 'attack' : 'move',
    cell,
  };
}
