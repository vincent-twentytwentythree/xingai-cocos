import { describe, expect, it } from 'vitest';
import {
  applyBattleCommand,
  legalActions,
  startBattle,
} from '../../assets/scripts/core/battle/engine';
import type { BattleCommand } from '../../assets/scripts/core/battle/engine';
import { validateCatalog } from '../../assets/scripts/core/model/catalog';
import type { GameState } from '../../assets/scripts/core/model/types';
import { routesFrom } from '../../assets/scripts/core/movement/grid';
import {
  createGameState,
  decodeGameState,
  encodeGameState,
} from '../../assets/scripts/core/state/game';
import { catalogData } from '../fixtures/catalog';

const catalog = validateCatalog(catalogData());

function start() {
  return startBattle(
    catalog,
    createGameState(catalog, { scene: 'bridge', party: ['mara'] }, 42).state,
    'bridge',
  ).state;
}

function apply(game: GameState, command: BattleCommand) {
  const result = applyBattleCommand(catalog, game, command);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

function unit(game: GameState, id: string) {
  const result = game.battle?.units.find((unit) => unit.id === id);
  if (!result) throw new Error('Missing fixture unit ' + id);
  return result;
}

const end = { type: 'end-turn' } as const;

describe('BATTLE-01 weighted movement and atomic validation', () => {
  it('finds a cheaper detour and excludes an occupied chokepoint when blocked', () => {
    const map = catalog.maps[0];
    const origin = { x: 0, y: 1 };
    const find = (occupied: ReadonlySet<string>) =>
      routesFrom(map, catalog.terrains, origin, 4, occupied).find(
        (route) => route.to.x === 2 && route.to.y === 1,
      );
    expect(find(new Set())).toMatchObject({
      cost: 4,
      path: [
        origin,
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 2, y: 0 },
        { x: 2, y: 1 },
      ],
    });
    expect(find(new Set(['1,0']))).toBeUndefined();
  });

  it('commits a visible route and rejects illegal commands without consuming RNG', () => {
    const game = start();
    const invalid: BattleCommand[] = [
      { type: 'move', unit: 'mara', to: { x: -1, y: 0 } },
      { type: 'move', unit: 'mara', to: { x: 4, y: 3 } },
      { type: 'move', unit: 'mara', to: { x: 1, y: 0 } },
      { type: 'move', unit: 'scout', to: { x: 3, y: 1 } },
      { type: 'attack', unit: 'mara', target: 'scout' },
    ];
    for (const command of invalid) {
      const result = applyBattleCommand(catalog, game, command);
      expect(result).toMatchObject({ ok: false, events: [] });
      expect(result.state).toBe(game);
    }
    const move = { type: 'move', unit: 'mara', to: { x: 1, y: 1 } } as const;
    expect(legalActions(catalog, game)).toContainEqual(move);
    const result = apply(game, move);
    expect(result.events).toEqual([
      {
        type: 'unit-moved',
        unit: 'mara',
        cost: 4,
        path: [{ x: 0, y: 1 }, move.to],
      },
    ]);
    expect(result.state.rng).toBe(game.rng);
    expect(applyBattleCommand(catalog, result.state, move).ok).toBe(false);
  });
});

describe('BATTLE-02 equipment, skills and status ordering', () => {
  it('applies equipped modifiers, consumes skill energy once and serializes battle state', () => {
    const game = start();
    const equipped = {
      ...game,
      party: {
        members: [
          { ...game.party.members[0], equipment: { weapon: 'pike' } as const },
        ],
      },
    };
    const moved = apply(equipped, {
      type: 'move',
      unit: 'mara',
      to: { x: 1, y: 1 },
    }).state;
    const spark = {
      type: 'skill',
      unit: 'mara',
      skill: 'spark',
      target: 'scout',
    } as const;
    const hit = apply(moved, spark);
    expect(hit.events).toEqual([
      {
        type: 'attack-resolved',
        unit: 'mara',
        target: 'scout',
        skill: 'spark',
      },
      { type: 'hp-changed', unit: 'scout', before: 13, after: 2 },
    ]);
    expect(unit(hit.state, 'mara').energy).toBe(3);
    expect(hit.state.rng).toBe(1083814273);
    expect(decodeGameState(encodeGameState(hit.state), catalog)).toEqual(
      hit.state,
    );
    expect(applyBattleCommand(catalog, hit.state, spark).state).toBe(hit.state);
  });

  it('ticks poison twice on the affected faction and rejects invalid targets and costs', () => {
    const original = start();
    const battle = original.battle;
    if (!battle) throw new Error('Expected battle');
    const place = (energy: number): GameState => ({
      ...original,
      battle: {
        ...battle,
        units: battle.units.map((entry) =>
          entry.id === 'mara'
            ? { ...entry, energy, cell: { x: 2, y: 1 } }
            : entry,
        ),
      },
    });
    const rust = {
      type: 'skill',
      unit: 'mara',
      skill: 'rust',
      target: 'scout',
    } as const;
    const poor = place(1);
    expect(applyBattleCommand(catalog, poor, rust).state).toBe(poor);
    const fresh = place(5);
    expect(
      applyBattleCommand(catalog, fresh, { ...rust, target: 'mara' }).state,
    ).toBe(fresh);
    const hit = apply(fresh, rust);
    expect(hit.state.rng).toBe(fresh.rng);
    expect(unit(hit.state, 'mara').energy).toBe(3);
    const firstTick = apply(apply(hit.state, end).state, end);
    expect(unit(firstTick.state, 'scout').hp).toBe(10);
    const secondTick = apply(
      apply(apply(firstTick.state, end).state, end).state,
      end,
    );
    expect(unit(secondTick.state, 'scout').hp).toBe(7);
    expect(unit(secondTick.state, 'scout').statuses).toEqual([]);
    expect(secondTick.events.map((event) => event.type)).toEqual([
      'turn-started',
      'hp-changed',
      'status-expired',
    ]);
  });
});

describe('BATTLE-03 complete headless encounters', () => {
  it('advances player, ally and enemy turns, then emits victory exactly once', () => {
    let game = apply(start(), {
      type: 'move',
      unit: 'mara',
      to: { x: 1, y: 1 },
    }).state;
    const spark = {
      type: 'skill',
      unit: 'mara',
      skill: 'spark',
      target: 'scout',
    } as const;
    game = apply(game, spark).state;
    for (const faction of ['ally', 'enemy', 'player']) {
      game = apply(game, end).state;
      expect(game.battle?.faction).toBe(faction);
    }
    const completed = apply(game, spark);
    expect(completed.state.battle?.outcome).toBe('victory');
    expect(
      completed.events.filter((event) => event.type === 'battle-ended'),
    ).toEqual([{ type: 'battle-ended', outcome: 'victory' }]);
    expect(applyBattleCommand(catalog, completed.state, end)).toMatchObject({
      ok: false,
      events: [],
    });
  });

  it('terminates an unmet objective at the round limit', () => {
    let game = start();
    for (let turn = 0; turn < 23; turn++) game = apply(game, end).state;
    const result = apply(game, end);
    expect(result.state.battle).toMatchObject({ outcome: 'defeat', round: 8 });
    expect(result.events).toEqual([
      { type: 'battle-ended', outcome: 'defeat' },
    ]);
  });
});
