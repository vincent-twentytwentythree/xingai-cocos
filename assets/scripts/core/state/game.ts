import type { DomainEvent } from '../events/domain';
import { cellKey, parseCell, parseSpawn } from '../model/catalog';
import type {
  BattleState,
  Catalog,
  GameState,
  Inventory,
  PartyMember,
  ScenarioState,
  StoryValue,
} from '../model/types';
import { factions, slots, statusKinds } from '../model/types';
import {
  boolean,
  byId,
  choice,
  DataError,
  id,
  integer,
  list,
  object,
  parseJson,
  unique,
} from '../model/validation';
import { parseSeed } from './random';

export interface GameStart {
  readonly scene: string;
  readonly party: readonly string[];
  readonly inventory?: Inventory;
}

export function createGameState(
  catalog: Catalog,
  start: GameStart,
  seed: number,
): {
  state: GameState;
  events: readonly DomainEvent[];
} {
  const state = validateGameState(
    {
      party: {
        members: start.party.map((characterId) => ({
          characterId,
          xp: 0,
          level: 1,
          equipment: {},
        })),
      },
      inventory: start.inventory ?? { stacks: [] },
      scenario: { scene: start.scene, variables: {}, actors: {}, rewards: [] },
      rng: seed,
      battle: null,
    },
    catalog,
  );
  return {
    state,
    events: [
      {
        type: 'game-started',
        scene: state.scenario.scene,
        characterIds: state.party.members.map((member) => member.characterId),
      },
    ],
  };
}

export function parseStoryValue(value: unknown, path: string): StoryValue {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  return integer(value, path, -1_000_000, 1_000_000);
}

function parseRecord<T>(
  value: unknown,
  at: string,
  parse: (value: unknown, at: string) => T,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(object(value, at)).map(([key, entry]) => [
      id(key, at + '.key'),
      parse(entry, at + '.' + key),
    ]),
  );
}

function parseScenario(value: unknown): ScenarioState {
  const row = object(value, 'scenario');
  const rewards = list(row.rewards, 'scenario.rewards', id);
  unique(rewards, 'scenario.rewards', (key) => key);
  return {
    scene: id(row.scene, 'scenario.scene'),
    variables: parseRecord(
      row.variables,
      'scenario.variables',
      parseStoryValue,
    ),
    actors: parseRecord(row.actors, 'scenario.actors', parseCell),
    rewards,
  };
}

function parseBattle(value: unknown, catalog: Catalog): BattleState | null {
  if (value === null) return null;
  const data = object(value, 'battle');
  const mapId = id(data.mapId, 'battle.mapId');
  const map = byId(catalog.maps, mapId, 'battle.mapId');
  const units = list(
    data.units,
    'battle.units',
    (entry, at) => {
      const row = object(entry, at);
      const unit = parseSpawn(row, at);
      const spawn = byId(map.spawns, unit.id, at + '.id');
      if (
        spawn.characterId !== unit.characterId ||
        spawn.faction !== unit.faction
      ) {
        throw new DataError(at, 'unit identity does not match deployment');
      }
      const tile = map.tiles[unit.cell.y]?.[unit.cell.x];
      if (!tile || byId(catalog.terrains, tile, at + '.cell').cost === null) {
        throw new DataError(
          at + '.cell',
          'unit must be on a passable map tile',
        );
      }
      const statuses = list(row.statuses, at + '.statuses', (entry, path) => {
        const status = object(entry, path);
        return {
          kind: choice(status.kind, path + '.kind', statusKinds),
          turns: integer(status.turns, path + '.turns', 1, 99),
          power: integer(status.power, path + '.power', 1, 9999),
        };
      });
      unique(statuses, at + '.statuses', (status) => status.kind);
      return {
        ...unit,
        statuses,
        hp: integer(row.hp, at + '.hp', 0, 9999),
        energy: integer(row.energy, at + '.energy', 0, 9999),
        moved: boolean(row.moved, at + '.moved'),
        acted: boolean(row.acted, at + '.acted'),
      };
    },
    map.spawns.length,
    map.spawns.length,
  );
  unique(units, 'battle.units', (unit) => unit.id);
  unique(
    units.filter((unit) => unit.hp > 0),
    'battle.units.cell',
    (unit) => cellKey(unit.cell),
  );
  return {
    mapId,
    units,
    round: integer(data.round, 'battle.round', 1, map.roundLimit),
    faction: choice(data.faction, 'battle.faction', factions),
    outcome:
      data.outcome === null
        ? null
        : choice(data.outcome, 'battle.outcome', ['victory', 'defeat']),
  };
}

export function validateGameState(value: unknown, catalog: Catalog): GameState {
  const data = object(value, '$');
  const inventory = object(data.inventory, 'inventory');
  const stacks = list(inventory.stacks, 'inventory.stacks', (value, at) => {
    const stack = object(value, at);
    const key = id(stack.id, at + '.id');
    byId([...catalog.items, ...catalog.equipment], key, at + '.id');
    return { id: key, quantity: integer(stack.quantity, at + '.quantity', 1) };
  });
  unique(stacks, 'inventory.stacks', (stack) => stack.id);

  const party = object(data.party, 'party');
  const members = list<PartyMember>(
    party.members,
    'party.members',
    (value, at) => {
      const row = object(value, at);
      const characterId = id(row.characterId, at + '.characterId');
      byId(catalog.characters, characterId, at + '.characterId');
      const equipment = Object.fromEntries(
        Object.entries(object(row.equipment, at + '.equipment')).map(
          ([key, value]) => {
            const slot = choice(key, at + '.equipment.slot', slots);
            const itemId = id(value, at + '.equipment.' + slot);
            const item = byId(
              catalog.equipment,
              itemId,
              at + '.equipment.' + slot,
            );
            if (item.slot !== slot)
              throw new DataError(
                at + '.equipment.' + slot,
                'equipment is for a different slot',
              );
            return [slot, itemId];
          },
        ),
      );
      return {
        characterId,
        equipment,
        level: integer(row.level, at + '.level', 1, 99),
        xp: integer(row.xp, at + '.xp'),
      };
    },
    1,
    128,
  );
  unique(members, 'party.members', (member) => member.characterId);
  return {
    party: { members },
    inventory: { stacks },
    scenario: parseScenario(data.scenario),
    rng: parseSeed(data.rng),
    battle: parseBattle(data.battle, catalog),
  };
}

export function encodeGameState(state: GameState): string {
  return JSON.stringify(state);
}

export function decodeGameState(raw: string, catalog: Catalog): GameState {
  return validateGameState(parseJson(raw), catalog);
}
