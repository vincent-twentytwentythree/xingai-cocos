import { legalActions } from '../battle/engine';
import type { BattleCommand } from '../battle/engine';
import { attackPower, hostile, statsFor } from '../battle/rules';
import type {
  BattleMap,
  BattleUnit,
  Catalog,
  Cell,
  GameState,
} from '../model/types';
import { byId } from '../model/validation';
import { distance } from '../movement/grid';

function closest(cell: Cell, enemies: readonly BattleUnit[]): number {
  return Math.min(...enemies.map((enemy) => distance(cell, enemy.cell)));
}

function moveScore(
  catalog: Catalog,
  game: GameState,
  map: BattleMap,
  actor: BattleUnit,
  to: Cell,
  enemies: readonly BattleUnit[],
): number {
  if (enemies.length === 0) return 0;
  const terrain = byId(
    catalog.terrains,
    map.tiles[to.y][to.x],
    'ai.move.terrain',
  );
  const reach = statsFor(catalog, game, actor).range;
  const remaining = closest(to, enemies);
  const approach = closest(actor.cell, enemies) - remaining;
  if (approach <= 0) return 0;
  return 8 + approach * 2 + terrain.defense + (remaining <= reach ? 10 : 0);
}

function guardScore(
  catalog: Catalog,
  game: GameState,
  actor: BattleUnit,
  enemies: readonly BattleUnit[],
): number {
  const threatened = enemies.some(
    (enemy) =>
      distance(actor.cell, enemy.cell) <=
      statsFor(catalog, game, enemy).range + 1,
  );
  if (!threatened) return 0;
  const fragile = actor.hp * 3 <= statsFor(catalog, game, actor).hp;
  return fragile ? 30 : 7;
}

function hitScore(damage: number, hp: number): number {
  return 35 + Math.min(damage, hp) + (damage >= hp ? 30 : 0);
}

function score(
  catalog: Catalog,
  game: GameState,
  map: BattleMap,
  command: BattleCommand,
): number {
  const units = game.battle?.units ?? [];
  if (command.type === 'end-turn') return 1;
  const actor = byId(units, command.unit, 'ai.unit');
  const enemies = units.filter((unit) => unit.hp > 0 && hostile(actor, unit));
  if (command.type === 'move')
    return moveScore(catalog, game, map, actor, command.to, enemies);
  if (command.type === 'guard')
    return guardScore(catalog, game, actor, enemies);

  const target = byId(units, command.target, 'ai.target');
  if (command.type === 'attack')
    return hitScore(attackPower(catalog, game, map, actor, target), target.hp);
  const skill = byId(catalog.skills, command.skill, 'ai.skill');
  switch (skill.effect) {
    case 'damage':
      return (
        hitScore(
          attackPower(catalog, game, map, actor, target, skill.power),
          target.hp,
        ) -
        skill.cost / 2
      );
    case 'poison':
      return target.statuses.some((status) => status.kind === 'poison')
        ? 0
        : hitScore(skill.power * skill.turns, target.hp) - 8;
    case 'heal': {
      const benefit = Math.min(
        skill.power,
        statsFor(catalog, game, target).hp - target.hp,
      );
      return benefit > 0
        ? 20 +
            benefit *
              (target.hp * 3 <= statsFor(catalog, game, target).hp ? 6 : 2)
        : 0;
    }
    case 'guard':
      return skill.power > 2
        ? guardScore(catalog, game, target, enemies) + skill.power - 2
        : 0;
  }
}

/** Score only actions currently accepted by the same battle engine used for players. */
export function chooseBattleAction(
  catalog: Catalog,
  game: GameState,
): BattleCommand | null {
  if (!game.battle || game.battle.outcome) return null;
  const map = byId(catalog.maps, game.battle.mapId, 'ai.map');
  let best: BattleCommand = { type: 'end-turn' };
  let highest = 1;
  for (const command of legalActions(catalog, game)) {
    const value = score(catalog, game, map, command);
    if (value > highest) {
      best = command;
      highest = value;
    }
  }
  return best;
}
