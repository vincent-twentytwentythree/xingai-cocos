import { describe, expect, it } from 'vitest';
import type { BattleTurnSelection } from '../../../assets/scripts/application/xingai/session/session';
import {
  battleCellCommand,
  battleHudMode,
  battleTargetCells,
} from '../../../assets/scripts/presentation/xingai/battle/commands';

const origin = { x: 3, y: 3 };
const destination = { x: 4, y: 3 };
const enemy = { x: 5, y: 3 };
const blocked = { x: 4, y: 4 };
const selected = {
  slot: 0,
  mode: 'action',
  moveCells: [
    { cell: origin, legal: true, cost: 0 },
    { cell: destination, legal: true, cost: 1 },
    { cell: blocked, legal: false, cost: 1 },
  ],
  attackCells: [enemy],
  items: [{ id: 15, count: 2, cells: [origin] }],
  exchange: [{ id: 0, cells: [blocked] }],
  siegeCells: [enemy],
  skills: {
    family: false,
    sealed: false,
    choices: [
      { id: 0, name: '重擊', cost: 100, affordable: true, cells: [enemy] },
    ],
  },
  strategies: [
    {
      strategy: {
        id: 12,
        name: '火陣',
        effect: 0,
        effect_name: '',
        target: 0,
        range: 0,
        area: 0,
        mp: 6,
        anim: 0,
        learn_level_by_class: {},
        description: '',
        mimic_pierce: 0,
        effect_index: 0,
        ai_use_battle: 0,
        ai_use_training: 0,
        hit_cap: 0,
        learn_group: 0,
        damage_coef: 0,
        damage_kind: 0,
        meff: 0,
        mcall: 0,
      },
      pick: 'cell',
      cells: [enemy, blocked],
      mpCost: 6,
      menuBlock: undefined,
      situationBlock: undefined,
    },
  ],
} as const satisfies NonNullable<BattleTurnSelection['selection']>;
const turn: BattleTurnSelection = {
  generation: 3,
  selectable: [],
  selection: selected,
};
const actionTurn: BattleTurnSelection = {
  ...turn,
  selection: { ...selected, destinationChosen: true },
};

describe('battle board commands', () => {
  it('selects only units listed by the current player turn', () => {
    const turn = { generation: 3, selectable: [0] };
    expect(battleCellCommand(turn, origin, [], 0)).toEqual({
      kind: 'select',
      slot: 0,
    });
    expect(battleCellCommand(turn, enemy, [], 60)).toBeUndefined();
  });

  it('uses the same legal move cells for the highlight and board click', () => {
    const cells = battleTargetCells(turn);
    expect(battleHudMode(turn)).toBe('move');
    expect(cells).toEqual([origin, destination]);
    expect(battleCellCommand(turn, origin, cells)).toEqual({
      kind: 'move',
      cell: origin,
    });
    expect(battleCellCommand(turn, destination, cells)).toEqual({
      kind: 'move',
      cell: destination,
    });
    expect(battleCellCommand(turn, blocked, cells)).toBeUndefined();
    expect(battleCellCommand(turn, enemy, cells)).toBeUndefined();
  });

  it('switches to the action menu after the destination is confirmed', () => {
    const cells = battleTargetCells(actionTurn);
    expect(battleHudMode(actionTurn)).toBe('action');
    expect(cells).toEqual([]);
    expect(battleCellCommand(actionTurn, origin, cells)).toBeUndefined();
  });

  it('routes every target picker through its own legal cells', () => {
    const attack = { kind: 'attack' } as const;
    const strategy = { kind: 'strategy', id: 12 } as const;
    const item = { kind: 'item', id: 15 } as const;
    expect(
      battleCellCommand(
        actionTurn,
        enemy,
        battleTargetCells(actionTurn, attack),
        60,
        attack,
      ),
    ).toEqual({ kind: 'attack', cell: enemy });
    expect(
      battleCellCommand(
        actionTurn,
        blocked,
        battleTargetCells(actionTurn, strategy),
        undefined,
        strategy,
      ),
    ).toEqual({ kind: 'strategy', id: 12, cell: blocked });
    expect(
      battleCellCommand(
        actionTurn,
        origin,
        battleTargetCells(actionTurn, item),
        0,
        item,
      ),
    ).toEqual({ kind: 'item', id: 15, cell: origin });
    expect(battleTargetCells(actionTurn, { kind: 'item', id: 1 })).toEqual([]);
  });

  it.each(['extra-move', 'strategy-move', 'strategy-attack'] as const)(
    'routes %s through the pending follow-up',
    (mode) => {
      const followup = { ...turn, selection: { ...selected, mode } };
      const attack = mode === 'strategy-attack';
      const cell = attack ? enemy : destination;
      const cells = battleTargetCells(followup);
      expect(battleHudMode(followup)).toBe(mode);
      expect(cells).toEqual(attack ? [cell] : [origin, cell]);
      expect(battleCellCommand(followup, cell, cells)).toEqual({
        kind: attack ? 'attack' : 'move',
        cell,
      });
    },
  );

  it.each([
    [{ kind: 'exchange', id: 0 }, blocked],
    [{ kind: 'siege' }, enemy],
    [{ kind: 'skill', id: 0 }, enemy],
  ] as const)('routes %o only to cells for that action', (target, cell) => {
    const cells = battleTargetCells(actionTurn, target);
    expect(cells).toEqual([cell]);
    expect(
      battleCellCommand(actionTurn, cell, cells, undefined, target),
    ).toEqual({
      ...target,
      cell,
    });
    expect(
      battleCellCommand(actionTurn, origin, cells, 0, target),
    ).toBeUndefined();
  });
});
