import type { BattleMap, Catalog, Cell, Spawn } from './types';
import { factions, slots } from './types';
import {
  byId,
  choice,
  DataError,
  id,
  integer,
  list,
  object,
  parseJson,
  text,
  unique,
} from './validation';

export interface ContentSource {
  read(id: string): Promise<unknown>;
}

export async function loadCatalog(
  source: ContentSource,
  key: string,
): Promise<Catalog> {
  const data = await source.read(key);
  return validateCatalog(typeof data === 'string' ? parseJson(data) : data);
}

export function parseCell(value: unknown, path: string): Cell {
  const row = object(value, path);
  return {
    x: integer(row.x, path + '.x', 0, 63),
    y: integer(row.y, path + '.y', 0, 63),
  };
}

export function cellKey(cell: Cell): string {
  return cell.x + ',' + cell.y;
}

export function parseSpawn(value: unknown, path: string): Spawn {
  const row = object(value, path);
  return {
    id: id(row.id, path + '.id'),
    characterId: id(row.characterId, path + '.characterId'),
    faction: choice(row.faction, path + '.faction', factions),
    cell: parseCell(row.cell, path + '.cell'),
  };
}

function definitions<T extends { id: string }>(
  value: unknown,
  path: string,
  parse: (
    row: Record<string, unknown>,
    path: string,
    label: { id: string; name: string },
  ) => T,
): T[] {
  const entries = list(value, path, (entry, at) => {
    const row = object(entry, at);
    return parse(row, at, {
      id: id(row.id, at + '.id'),
      name: text(row.name, at + '.name'),
    });
  });
  unique(entries, path, (entry) => entry.id);
  return entries;
}

export function validateCatalog(value: unknown): Catalog {
  const data = object(value, '$');
  const classes = definitions(data.classes, 'classes', (row, at, label) => {
    const stats = object(row.stats, at + '.stats');
    return {
      ...label,
      stats: {
        hp: integer(stats.hp, at + '.stats.hp', 1, 9999),
        energy: integer(stats.energy, at + '.stats.energy', 0, 9999),
        attack: integer(stats.attack, at + '.stats.attack', 1, 9999),
        defense: integer(stats.defense, at + '.stats.defense', 0, 9999),
        move: integer(stats.move, at + '.stats.move', 0, 64),
        range: integer(stats.range, at + '.stats.range', 1, 64),
      },
    };
  });

  const skills = definitions(data.skills, 'skills', (row, at, label) => {
    const effect = choice(row.effect, at + '.effect', [
      'damage',
      'heal',
      'guard',
      'poison',
    ]);
    return {
      ...label,
      effect,
      range: integer(
        row.range,
        at + '.range',
        effect === 'guard' || effect === 'heal' ? 0 : 1,
        64,
      ),
      cost: integer(row.cost, at + '.cost', 0, 9999),
      power: integer(row.power, at + '.power', 1, 9999),
      turns: integer(
        row.turns,
        at + '.turns',
        effect === 'poison' || effect === 'guard' ? 1 : 0,
        99,
      ),
    };
  });
  const characters = definitions(
    data.characters,
    'characters',
    (row, at, label) => {
      const classId = id(row.classId, at + '.classId');
      byId(classes, classId, at + '.classId');
      const skillIds = list(row.skillIds, at + '.skillIds', id);
      unique(skillIds, at + '.skillIds', (key) => key);
      skillIds.forEach((key) => byId(skills, key, at + '.skillIds'));
      return { ...label, classId, skillIds };
    },
  );
  const items = definitions(data.items, 'items', (_row, _at, label) => label);
  const equipment = definitions(
    data.equipment,
    'equipment',
    (row, at, label) => ({
      ...label,
      slot: choice(row.slot, at + '.slot', slots),
      attack: integer(row.attack, at + '.attack', 0, 9999),
      defense: integer(row.defense, at + '.defense', 0, 9999),
    }),
  );
  unique([...equipment, ...items], 'items/equipment', (entry) => entry.id);
  const terrains = definitions(data.terrains, 'terrains', (row, at, label) => {
    const color = text(row.color, at + '.color');
    if (!/^#[\da-f]{6}$/i.test(color))
      throw new DataError(at + '.color', 'expected an RGB hex color');
    return {
      ...label,
      color,
      cost: row.cost === null ? null : integer(row.cost, at + '.cost', 1, 64),
      defense: integer(row.defense, at + '.defense', 0, 9999),
    };
  });
  const maps = definitions<BattleMap>(data.maps, 'maps', (row, at, label) => {
    const tiles = list(
      row.tiles,
      at + '.tiles',
      (line, path) =>
        list(
          line,
          path,
          (entry, path) => {
            const key = id(entry, path);
            byId(terrains, key, path);
            return key;
          },
          1,
          64,
        ),
      1,
      64,
    );
    if (tiles.some((line) => line.length !== tiles[0].length)) {
      throw new DataError(at + '.tiles', 'expected a rectangular grid');
    }
    const spawns = list(row.spawns, at + '.spawns', parseSpawn, 2, 128);
    unique(spawns, at + '.spawns', (spawn) => spawn.id);
    unique(spawns, at + '.spawns.cell', (spawn) => cellKey(spawn.cell));
    for (const spawn of spawns) {
      const path = at + '.spawns.' + spawn.id;
      byId(characters, spawn.characterId, path + '.characterId');
      const key = tiles[spawn.cell.y]?.[spawn.cell.x];
      if (!key || byId(terrains, key, path + '.cell').cost === null) {
        throw new DataError(
          path + '.cell',
          'spawn must be on a passable map tile',
        );
      }
    }
    if (
      !spawns.some((spawn) => spawn.faction === 'player') ||
      !spawns.some((spawn) => spawn.faction === 'enemy')
    ) {
      throw new DataError(
        at + '.spawns',
        'player and enemy spawns are required',
      );
    }
    return {
      ...label,
      tiles,
      spawns,
      roundLimit: integer(row.roundLimit, at + '.roundLimit', 1, 999),
    };
  });
  return {
    id: id(data.id, 'id'),
    version: integer(data.version, 'version', 1),
    characters,
    classes,
    items,
    equipment,
    skills,
    terrains,
    maps,
  };
}
