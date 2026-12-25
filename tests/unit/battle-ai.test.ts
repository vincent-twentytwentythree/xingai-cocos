import { describe, expect, it } from 'vitest';
import { chooseBattleAction } from '../../assets/scripts/core/ai/tactics';
import {
  applyBattleCommand,
  legalActions,
  startBattle,
} from '../../assets/scripts/core/battle/engine';
import { validateCatalog } from '../../assets/scripts/core/model/catalog';
import type {
  BattleUnit,
  GameState,
} from '../../assets/scripts/core/model/types';
import { createGameState } from '../../assets/scripts/core/state/game';
import { catalogData } from '../fixtures/catalog';

const catalog = validateCatalog(catalogData());
function start(seed = 42) {
  return startBattle(
    catalog,
    createGameState(catalog, { scene: 'bridge', party: ['mara'] }, seed).state,
    'bridge',
  ).state;
}

function changeUnits(
  game: GameState,
  update: (unit: BattleUnit) => BattleUnit,
): GameState {
  if (!game.battle) throw new Error('Missing active encounter');
  return {
    ...game,
    battle: { ...game.battle, units: game.battle.units.map(update) },
  };
}

function decide(game: GameState) {
  const action = chooseBattleAction(catalog, game);
  if (!action) throw new Error('Expected a battle action');
  expect(legalActions(catalog, game)).toContainEqual(action);
  const commit = applyBattleCommand(catalog, game, action);
  if (!commit.ok) throw new Error(commit.reason);
  return { action, ...commit };
}

describe('AI-01 tactical decisions', () => {
  it('selects legal movement and a ranged skill against a viable hostile target', () => {
    const first = decide(start());
    expect(first.action).toEqual({
      type: 'move',
      unit: 'mara',
      to: { x: 1, y: 1 },
    });
    expect(decide(first.state).action).toEqual({
      type: 'skill',
      unit: 'mara',
      skill: 'spark',
      target: 'scout',
    });
  });

  it('protects a threatened unit, then ends when no unit can act', () => {
    const threat = changeUnits(start(), (unit) =>
      unit.id === 'mara'
        ? { ...unit, cell: { x: 2, y: 1 }, hp: 3, energy: 1, moved: true }
        : unit,
    );
    const response = decide(threat);
    expect(response.action).toEqual({
      type: 'skill',
      unit: 'mara',
      skill: 'brace',
      target: 'mara',
    });
    expect(decide(response.state).action).toEqual({ type: 'end-turn' });
  });

  it('ends the turn when a unit can neither move nor reach a target', () => {
    const stranded = changeUnits(start(), (unit) =>
      unit.id === 'mara' ? { ...unit, energy: 0, moved: true } : unit,
    );
    expect(decide(stranded).action).toEqual({ type: 'end-turn' });
  });
});

describe('AI-02 deterministic complete battles', () => {
  function replay(seed: number) {
    let game = start(seed);
    const trace = [];
    for (let step = 0; step < 100 && !game.battle?.outcome; step++) {
      const result = decide(game);
      trace.push({ action: result.action, events: result.events });
      game = result.state;
    }
    expect(game.battle?.outcome).toBe('victory');
    expect(chooseBattleAction(catalog, game)).toBeNull();
    return { trace, game };
  }

  it('replays the same legal actions, events and outcome from the same seed', () => {
    expect(replay(42)).toEqual(replay(42));
  });
});
