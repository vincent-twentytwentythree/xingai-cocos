export type Cell = Readonly<{ x: number; y: number }>;
export type StoryValue = string | number | boolean;
export const factions = ['player', 'ally', 'enemy'] as const;
export type Faction = (typeof factions)[number];
export const slots = ['weapon', 'armor'] as const;
export type EquipmentSlot = (typeof slots)[number];
export const statusKinds = ['guard', 'poison'] as const;
export type StatusKind = (typeof statusKinds)[number];

export interface Stats {
  readonly hp: number;
  readonly energy: number;
  readonly attack: number;
  readonly defense: number;
  readonly move: number;
  readonly range: number;
}

export interface UnitClass {
  readonly id: string;
  readonly name: string;
  readonly stats: Stats;
}

export interface CharacterData {
  readonly id: string;
  readonly name: string;
  readonly classId: string;
  readonly skillIds: readonly string[];
}

export interface Equipment {
  readonly id: string;
  readonly name: string;
  readonly slot: EquipmentSlot;
  readonly attack: number;
  readonly defense: number;
}

export interface Item {
  readonly id: string;
  readonly name: string;
}

export interface Skill {
  readonly id: string;
  readonly name: string;
  readonly range: number;
  readonly cost: number;
  readonly power: number;
  readonly effect: 'damage' | 'heal' | StatusKind;
  readonly turns: number;
}

export interface Terrain {
  readonly id: string;
  readonly name: string;
  readonly cost: number | null;
  readonly defense: number;
  readonly color: string;
}

export interface BattleMap {
  readonly id: string;
  readonly name: string;
  readonly tiles: readonly (readonly string[])[];
  readonly spawns: readonly Spawn[];
  readonly roundLimit: number;
}

export interface Spawn {
  readonly id: string;
  readonly characterId: string;
  readonly faction: Faction;
  readonly cell: Cell;
}

export interface Stack {
  readonly id: string;
  readonly quantity: number;
}

export interface Inventory {
  readonly stacks: readonly Stack[];
}

export type Loadout = Readonly<Partial<Record<EquipmentSlot, string>>>;

export interface PartyMember {
  readonly characterId: string;
  readonly xp: number;
  readonly level: number;
  readonly equipment: Loadout;
}

export interface PlayerParty {
  readonly members: readonly PartyMember[];
}

export interface ScenarioState {
  readonly scene: string;
  readonly variables: Readonly<Record<string, StoryValue>>;
  readonly actors: Readonly<Record<string, Cell>>;
  readonly rewards: readonly string[];
}

export interface BattleStatus {
  readonly kind: StatusKind;
  readonly turns: number;
  readonly power: number;
}

export interface BattleUnit extends Spawn {
  readonly hp: number;
  readonly energy: number;
  readonly moved: boolean;
  readonly acted: boolean;
  readonly statuses: readonly BattleStatus[];
}

export interface BattleState {
  readonly mapId: string;
  readonly round: number;
  readonly faction: Faction;
  readonly units: readonly BattleUnit[];
  readonly outcome: 'victory' | 'defeat' | null;
}

export interface GameState {
  readonly party: PlayerParty;
  readonly inventory: Inventory;
  readonly scenario: ScenarioState;
  readonly rng: number;
  readonly battle: BattleState | null;
}

export interface Catalog {
  readonly id: string;
  readonly version: number;
  readonly characters: readonly CharacterData[];
  readonly classes: readonly UnitClass[];
  readonly equipment: readonly Equipment[];
  readonly items: readonly Item[];
  readonly skills: readonly Skill[];
  readonly terrains: readonly Terrain[];
  readonly maps: readonly BattleMap[];
}
