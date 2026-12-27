import type { EexClass, EexItem } from '../../eex/handlers/party';
import type { CampaignState } from '../../state/records/campaign';
import {
  addDeploymentGrowth,
  type ClassGrowth,
} from '../../state/records/growth';
import {
  CURRENT_PERSON,
  EV,
  GS,
  NO_ITEM,
  NO_PERSON,
  SORTIE_LIST,
  UNIT_COUNT,
} from '../../state/records/layout';
import type { PersonView } from '../../state/records/person';
import {
  UNIT_ON_MAP,
  type UnitPosition,
  type UnitView,
} from '../../state/records/unit';
import { equipmentStat, specialValue } from '../rules/equipment';
import type { BattleSkill } from '../rules/skills';
import { BattleMap, EMPTY_MAP_CELL } from './map';
import { BattleMovement } from './movement';
import { battleFamily, type BattleFamily } from './terrain';

export type { BattleFamily } from './terrain';

export const DEPLOYMENT_COUNT = 250;
export const BATTLE_STATE = 0x4b3d08;
const DEFAULT_ITEMS = 0x482427;
const DIRECTIONS = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

export interface DeploymentRules {
  readonly classes: ReadonlyMap<
    number,
    EexClass & { readonly growth?: ClassGrowth }
  >;
  readonly items: ReadonlyMap<number, EexItem>;
  readonly families: ReadonlyMap<number, BattleFamily>;
  readonly skills?: readonly BattleSkill[];
  readonly texts?: readonly (string | null)[];
}

export function deploymentEntry(slot: number): number {
  return 0x494fd4 + 16 * slot;
}

export function directionBits(direction: number): number {
  return [0x20, 8, 0x40, 0x10][direction & 0xff] ?? 0x40;
}

export function setDeploymentPosition(
  game: CampaignState,
  slot: number,
  x: number,
  y: number,
  direction: number,
  hidden: number,
  story: boolean,
): void {
  const { memory } = game;
  const hide = hidden === 0xffff ? 0 : hidden;
  const mode = story ? memory.r16(EV + 4 * 4057) : game.variables.ev(4057);
  if (mode !== 0xffff) {
    const address = 0x507680 + 3 * slot;
    const coordinates = (x & 0xff) | ((y & 0xff) << 8);
    if (story)
      memory.w32(address, coordinates | ((hide & 0xff) << 16) | 0xff000000);
    else memory.write(address, Uint8Array.of(x, y, hide));
    return;
  }
  if (slot < 0 || slot >= DEPLOYMENT_COUNT) return;
  const address = deploymentEntry(slot);
  if (memory.r32(address) === NO_PERSON || (memory.r32(address + 8) & 3) !== 0)
    return;
  memory.w8(address + 4, x);
  memory.w8(address + 5, y);
  memory.w32(address + 8, (hide !== 0 ? 4 : 0) | directionBits(direction));
}

export function deploymentBaseLevel(game: CampaignState): number {
  const levels: number[] = [];
  for (let slot = 0; slot < 20; ++slot) {
    const person = game.memory.r16(SORTIE_LIST + 2 * slot);
    if (person === NO_PERSON) break;
    levels.push(game.person(person).level);
  }
  const highest = levels.sort((a, b) => b - a).slice(0, 4);
  const average = highest.length
    ? Math.floor(
        highest.reduce((sum, level) => sum + level, 0) / highest.length,
      )
    : 0;
  return Math.max(1, average + game.memory.r8s(0x501bf4));
}

export function autoLevel(level: number, treasure: boolean): number {
  return treasure
    ? Math.min(Math.floor(level / 6) + 1, 9)
    : level < 60
      ? Math.floor((level % 20) / 4) + 1
      : 5;
}

function equipExp(level: number, maximum: number): number {
  if (level < maximum) return level === 9 ? 0xff : 0;
  return level === 9 ? 0xfe : 0xff;
}

export function equipCode(
  game: CampaignState,
  person: PersonView,
  slot: number,
  code: number,
  level: number,
  rules: DeploymentRules,
): void {
  if (code > 0x95) return;
  if (code === 0) {
    if (slot === 2) return;
    const start = slot === 0 ? 0 : 20;
    const end = slot === 0 ? 20 : 26;
    const type =
      rules.classes
        .get(person.classId)
        ?.equip_raw.findIndex(
          (allowed, index) => index >= start && index < end && allowed !== 0,
        ) ?? -1;
    const itemLevel = autoLevel(person.level, false);
    const id =
      type < 0
        ? NO_ITEM
        : (game.memory.r8(DEFAULT_ITEMS + (type >> 1)) +
            Math.min(Math.floor(person.level / 20), 2)) &
          0xff;
    game.memory.write(
      person.address + 0x2e + 3 * slot,
      Uint8Array.of(id, itemLevel, equipExp(itemLevel, 5)),
    );
    return;
  }
  if (code === 1) {
    const item = person.rawEquipment(slot);
    if (level === 1 && person.army === 0 && item)
      game.inventory.put(item.id, item.level, item.exp);
    game.memory.fill(
      person.address + 0x2e + 3 * slot,
      slot === 2 ? 1 : 3,
      NO_ITEM,
    );
    return;
  }
  const id = (level === 0xfe ? code : code - 2 + [0, 0x46, 0x6d][slot]) & 0xff;
  const item = rules.items.get(id);
  if (!item || item.category_code !== slot) return;
  const maximum = item.treasure ? 10 : 5;
  const itemLevel =
    level === 0 || level === 0xfe
      ? autoLevel(person.level, item.treasure)
      : level === NO_ITEM
        ? level
        : Math.min(level, maximum);
  person.setEquipment(slot, {
    id,
    level: itemLevel,
    exp: equipExp(itemLevel, maximum),
  });
}

function upgradeEquipment(
  game: CampaignState,
  person: PersonView,
  rules: DeploymentRules,
): void {
  if ((game.variables.ev(4039) & 0xff) === 0) return;
  const average = game.partyAverageLevel();
  for (let slot = 0; slot < 2; ++slot) {
    const equip = person.rawEquipment(slot);
    const item = equip && rules.items.get(equip.id);
    if (!equip || !item) continue;
    const maximum = item.treasure ? 10 : 5;
    let level = autoLevel(average, item.treasure);
    if (!item.treasure) {
      const first =
        game.memory.r8(DEFAULT_ITEMS + ((item.type ?? 0) >> 1)) +
        Math.floor(average / 20);
      if (equip.id > first) continue;
      if (equip.id !== first) level = maximum;
    }
    if (equip.level < level)
      person.setEquipment(slot, {
        id: equip.id,
        level,
        exp: equipExp(level, maximum),
      });
  }
}

export function maximumResource(
  game: CampaignState,
  person: PersonView,
  rules: DeploymentRules,
  stat: 5 | 6,
): number {
  const base = stat === 5 ? person.hpBase : person.mpBase;
  const cap = stat === 5 ? 0xffff : 9999;
  const scale = (value: number) =>
    game.memory.r8(0x4cb6c0 + stat) === 2
      ? Math.trunc((base * value) / 100)
      : value;
  let total = base;
  if ((game.variables.ev(4046) & 0xff) !== 0)
    total += Math.floor((base * Math.floor(person.kills / 15)) / 100);
  for (let slot = 0; slot < 3; ++slot) {
    const equip = person.rawEquipment(slot);
    const item = equip && rules.items.get(equip.id);
    if (!equip || !item) continue;
    if (equipmentStat(game.memory, item.type ?? 0xff) === stat) {
      const value = item.value ?? 0;
      total +=
        slot === 2
          ? scale(value)
          : value + (item.growth ?? 0) * ((equip.level - 1) & 0xff);
    }
    if (
      slot < 2 &&
      item.treasure &&
      item.special != null &&
      equipmentStat(game.memory, item.special) === stat
    )
      total += scale(specialValue(game.memory, item, equip.level));
  }
  return Math.min(total, cap);
}

function refill(
  game: CampaignState,
  unit: UnitView,
  person: PersonView,
  rules: DeploymentRules,
): void {
  unit.hp = maximumResource(game, person, rules, 5);
  unit.mp = maximumResource(game, person, rules, 6);
}

function setupPosition(
  game: CampaignState,
  map: BattleMap,
  origin: UnitPosition,
  unit: UnitView,
  rules: DeploymentRules,
): UnitPosition {
  const movement = new BattleMovement(game, rules);
  function free(cell: UnitPosition) {
    if (map.slotAt(cell) !== EMPTY_MAP_CELL) return false;
    const terrain = movement.terrainAt(cell);
    return (
      terrain !== EMPTY_MAP_CELL &&
      movement.terrainProfile(unit, terrain).cost < 0xfe
    );
  }
  const add = (cell: UnitPosition, step: UnitPosition) => ({
    x: cell.x + step.x,
    y: cell.y + step.y,
  });
  // Each step probes the cell and its neighbors before the row-ordered fallback.
  let cell = origin;
  for (const step of DIRECTIONS) {
    if (map.inBounds(cell)) {
      if (free(cell)) return cell;
      for (const direction of DIRECTIONS) {
        const neighbor = add(cell, direction);
        if (free(neighbor)) return neighbor;
      }
    }
    cell = add(cell, step);
  }
  let closest = origin;
  let distance = Infinity;
  for (let y = 0; y < map.height; ++y) {
    for (let x = 0; x < map.width; ++x) {
      const candidate = Math.abs(x - origin.x) + Math.abs(y - origin.y);
      if (candidate < distance && free({ x, y })) {
        closest = { x, y };
        distance = candidate;
      }
    }
  }
  return closest;
}

export function placeDeploymentUnit(
  game: CampaignState,
  map: BattleMap,
  unit: UnitView,
  entry: number,
  rules: DeploymentRules,
  origin = { x: game.memory.r8(entry + 4), y: game.memory.r8(entry + 5) },
): void {
  unit.position = { x: NO_ITEM, y: NO_ITEM };
  unit.state = UNIT_ON_MAP;
  unit.position = setupPosition(game, map, origin, unit, rules);
}

export function initializeUnit(
  game: CampaignState,
  map: BattleMap,
  rules: DeploymentRules,
  unit: UnitView,
  entry: number,
  origin?: UnitPosition,
): void {
  const flags = game.memory.r8(entry + 8);
  unit.state = 1;
  unit.personId = game.memory.r16(entry);
  unit.kind = (flags & 1) === 0 ? (flags & 2) >> 1 : 2 + ((flags & 2) >> 1);
  unit.facing = flags & 8 ? 1 : flags & 0x10 ? 3 : flags & 0x20 ? 0 : 2;
  refill(game, unit, game.person(unit.personId), rules);
  for (let buff = 0; buff < 6; ++buff) unit.setBuff(buff, 3);
  unit.status = 0;
  if (!(flags & 4)) placeDeploymentUnit(game, map, unit, entry, rules, origin);
}

function countDeployment(game: CampaignState, person: PersonView): void {
  if (game.isMember(person.id))
    person.battles = Math.min(person.battles + 1, 0xff);
  else game.memory.fill(person.address + 0x27, 3, 0);
}

function loadGeneratedEquipment(
  game: CampaignState,
  rules: DeploymentRules,
  unit: UnitView,
  entry: number,
): void {
  const { memory } = game;
  const person = game.person(unit.personId);
  const promo = memory.r8(entry + 2);
  const level = memory.r8(entry + 3);
  const classId = person.classId;
  const tier =
    classId < 60 && level >= 15
      ? promo === 2 && level >= 30
        ? 2
        : Number(promo === 1 || promo === 2)
      : 0;
  for (let advance = tier; advance > 0; --advance) {
    if (battleFamily(classId + advance) !== battleFamily(classId)) continue;
    person.classId += advance;
    break;
  }
  person.level = level;
  addDeploymentGrowth(game, person, (id) => rules.classes.get(id)?.growth);
  equipCode(game, person, 0, memory.r8(entry + 9), memory.r8(entry + 6), rules);
  equipCode(
    game,
    person,
    1,
    memory.r8(entry + 10),
    memory.r8(entry + 7),
    rules,
  );
  equipCode(game, person, 2, memory.r8(entry + 11), NO_ITEM, rules);
  refill(game, unit, person, rules);
}

export function deploySummonedUnit(
  game: CampaignState,
  rules: DeploymentRules,
  movement: BattleMovement,
  slot: number,
  origin: UnitPosition,
): void {
  const { memory, variables } = game;
  const unit = game.unit(slot);
  const entry = deploymentEntry(slot);
  const id = memory.r16(entry);
  if ((variables.ev(4029) & 0xff) === 0) {
    const equipment = game.initialPersonEquipment(id);
    memory.w8(entry + 9, equipment?.weapon ?? NO_ITEM);
    memory.w8(entry + 10, equipment?.armor ?? NO_ITEM);
    memory.w8(entry + 11, equipment?.accessory ?? NO_ITEM);
    memory.w16(entry + 6, 0xfefe);
  }
  game.resetPerson(id);
  initializeUnit(game, movement.map, rules, unit, entry);
  countDeployment(game, game.person(id));
  loadGeneratedEquipment(game, rules, unit, entry);
  setAi(game, unit, entry, movement.map);
  if (!unit.onMap) {
    if ((variables.ev(4095) & 0xff) === 0) game.person(id).sp = 0;
    if (!unit.hp)
      memory.fill(0x4930c8 + slot * 4, 4, variables.ev(4017) & 0xff);
    if (slot >= 60) memory.w8(0x501b14 + slot - 60, 0);
    memory.w8(entry + 8, (memory.r8(entry + 8) & 0x83) | 0x40);
    initializeUnit(game, movement.map, rules, unit, entry, origin);
  }
  movement.face(unit, origin);
  movement.map.rebuildOccupancy();
}

export function selectUnit(
  game: CampaignState,
  selector: number,
): UnitView | undefined {
  if (
    selector >= 0x404 ||
    ((game.variables.ev(4031) & 0xff) !== 0 && selector < UNIT_COUNT)
  ) {
    const slot = selector >= 0x404 ? (selector - 0x404) & 0xff : selector;
    if (slot >= UNIT_COUNT) return;
    const unit = game.unit(slot);
    return unit.personId >= 0 ? unit : undefined;
  }
  for (let slot = 0; slot < UNIT_COUNT; ++slot) {
    const unit = game.unit(slot);
    if (unit.personId === selector && unit.state !== 0) return unit;
  }
}

export function battleSpeakerUnit(game: CampaignState, person: number) {
  const selected = selectUnit(game, person);
  if (selected || person < 0 || person >= 0x400) return selected;
  const slot = game.unitSlotOfPerson(person);
  return slot < 0 ? undefined : game.unit(slot);
}

function setAi(
  game: CampaignState,
  unit: UnitView,
  address: number,
  map: BattleMap,
): void {
  const { memory } = game;
  setUnitAi(
    game,
    map,
    unit,
    memory.r8(address + 12),
    memory.r16(address + 14),
    {
      x: memory.r8(address + 14),
      y: memory.r8(address + 15),
    },
  );
}

export function setUnitAi(
  game: CampaignState,
  map: BattleMap,
  unit: UnitView | undefined,
  mode: number,
  selector: number,
  point: UnitPosition,
): boolean {
  if (!unit || unit.personId < 0 || mode >= 8 || game.isMember(unit.personId))
    return false;
  const flags = unit.flags & ~0x80;
  const ai = game.memory.r8(0x48e379 + mode);
  const target =
    mode === 3 || mode === 5
      ? (selectUnit(game, selector)?.slot ?? NO_ITEM)
      : NO_ITEM;
  let changed =
    unit.flags !== flags || unit.ai !== ai || unit.target !== target;
  unit.flags = flags;
  unit.ai = ai;
  unit.target = target;
  if ((mode === 4 || mode === 6) && map.inBounds(point)) {
    const previous = unit.point;
    changed ||= previous.x !== point.x || previous.y !== point.y;
    unit.point = point;
  }
  return changed;
}

export function resetBattlefield(game: CampaignState): void {
  const { memory } = game;
  // Live Godot uses the low 31 bits of the monotonic millisecond clock.
  game.random.seed = Math.trunc(performance.now()) & 0x7fffffff;
  memory.w8(GS + 5, memory.r8(BATTLE_STATE));
  memory.w8(0x4b4234, 0);
  memory.w8(0x500ac0, NO_ITEM);
  memory.w8(BATTLE_STATE + 5, 0);
  memory.w16(BATTLE_STATE + 1, 0);
  memory.fill(BATTLE_STATE + 8, 9, 0);
  memory.fill(BATTLE_STATE + 0x4fc, 8, 0);
  memory.w8(0x501ae1, 0);
  memory.fill(0x501ae2, 0x1e, 0xff);
}

export function resetBattleUnit(game: CampaignState, unit: UnitView): void {
  unit.setByte(4, unit.slot);
  unit.state = 0;
  unit.setByte(0x2f, 0);
  game.memory.w16(unit.address + 0xd, 0);
  unit.personId = -1;
  unit.position = { x: NO_ITEM, y: NO_ITEM };
  unit.target = NO_ITEM;
  game.memory.w32(unit.address + 0x20, NO_PERSON);
  unit.setByte(0x1f, 1);
}

export function deployBattlefield(
  game: CampaignState,
  map: BattleMap,
  rules: DeploymentRules,
): void {
  const { memory } = game;
  map.resetObstacles();
  memory.w32(CURRENT_PERSON, 0);
  memory.w32(CURRENT_PERSON + 4, NO_PERSON);
  const units = Array.from({ length: UNIT_COUNT }, (_, slot) =>
    game.unit(slot),
  );
  for (const unit of units) resetBattleUnit(game, unit);

  const nextSlot = [0, 20, 60];
  for (let index = 0; index < DEPLOYMENT_COUNT; ++index) {
    const entry = deploymentEntry(index);
    const id = memory.r16(entry);
    if (id === NO_PERSON) continue;
    const flags = memory.r8(entry + 8);
    const kind = (flags & 1) === 0 ? (flags & 2) >> 1 : 2 + ((flags & 2) >> 1);
    const slot = nextSlot[Math.min(kind, 2)]++;
    if (slot >= UNIT_COUNT) continue;
    const unit = units[slot];
    const generated = kind >= 2 || (kind === 1 && !game.isMember(id));
    if (generated) game.resetPerson(id);
    const person = game.person(id);
    initializeUnit(game, map, rules, unit, entry);
    countDeployment(game, person);
    if (generated) {
      loadGeneratedEquipment(game, rules, unit, entry);
    } else upgradeEquipment(game, person, rules);
    if (kind !== 0) setAi(game, unit, entry, map);
  }
  for (const unit of units) {
    unit.flags &= ~0x80;
    unit.status = 0;
    if (
      unit.slot < 60 &&
      unit.state !== 0 &&
      (unit.kind === 0 || unit.kind > 6)
    )
      unit.ai = 7;
  }
}
