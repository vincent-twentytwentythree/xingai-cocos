import { cellKey } from '../model/catalog';
import type {
  BattleMap,
  BattleStatus,
  BattleUnit,
  Catalog,
  Cell,
  GameState,
  Skill,
  Stats,
} from '../model/types';
import { byId } from '../model/validation';
import { distance, routesFrom } from '../movement/grid';

export function hostile(a: BattleUnit, b: BattleUnit): boolean {
  return (a.faction === 'enemy') !== (b.faction === 'enemy');
}

export function statsFor(
  catalog: Catalog,
  game: GameState,
  unit: Pick<BattleUnit, 'faction' | 'characterId'>,
): Stats {
  const character = byId(
    catalog.characters,
    unit.characterId,
    'unit.character',
  );
  const base = byId(catalog.classes, character.classId, 'unit.class').stats;
  const member =
    unit.faction === 'player'
      ? game.party.members.find((entry) => entry.characterId === character.id)
      : undefined;
  if (!member) return base;
  let attack = base.attack + member.level - 1;
  let defense = base.defense;
  for (const key of Object.values(member.equipment)) {
    if (!key) continue;
    const equipment = byId(catalog.equipment, key, 'unit.equipment');
    attack += equipment.attack;
    defense += equipment.defense;
  }
  return {
    ...base,
    hp: Math.min(9999, base.hp + (member.level - 1) * 2),
    attack,
    defense,
  };
}

export function walkOptions(
  catalog: Catalog,
  game: GameState,
  map: BattleMap,
  unit: BattleUnit,
) {
  if (unit.moved || unit.acted) return [];
  const occupied = new Set(
    game.battle?.units
      .filter((other) => other.hp > 0 && other.id !== unit.id)
      .map((other) => cellKey(other.cell)),
  );
  return routesFrom(
    map,
    catalog.terrains,
    unit.cell,
    statsFor(catalog, game, unit).move,
    occupied,
  );
}

export function allowedTarget(
  actor: BattleUnit,
  target: BattleUnit,
  range: number,
  friendly: boolean,
): boolean {
  return (
    target.hp > 0 &&
    hostile(actor, target) !== friendly &&
    distance(actor.cell, target.cell) <= range
  );
}

export function skillFor(
  catalog: Catalog,
  actor: BattleUnit,
  id: string,
): Skill | undefined {
  const character = byId(
    catalog.characters,
    actor.characterId,
    'unit.character',
  );
  return character.skillIds.includes(id)
    ? catalog.skills.find((skill) => skill.id === id)
    : undefined;
}

export function skillTargetsAllies(skill: Skill): boolean {
  return skill.effect === 'heal' || skill.effect === 'guard';
}

export function attackPower(
  catalog: Catalog,
  game: GameState,
  map: BattleMap,
  actor: BattleUnit,
  target: BattleUnit,
  bonus = 0,
): number {
  const terrain = byId(
    catalog.terrains,
    map.tiles[target.cell.y][target.cell.x],
    'target.terrain',
  );
  const guard =
    target.statuses.find((status) => status.kind === 'guard')?.power ?? 0;
  return Math.max(
    1,
    statsFor(catalog, game, actor).attack +
      bonus -
      statsFor(catalog, game, target).defense -
      terrain.defense -
      guard,
  );
}

export function replaceStatus(
  unit: BattleUnit,
  status: BattleStatus,
): BattleUnit {
  return {
    ...unit,
    statuses: [
      ...unit.statuses.filter((current) => current.kind !== status.kind),
      status,
    ],
  };
}

export function sameCell(a: Cell, b: Cell): boolean {
  return a.x === b.x && a.y === b.y;
}
