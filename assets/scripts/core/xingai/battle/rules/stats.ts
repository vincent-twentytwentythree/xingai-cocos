import type { CampaignState } from '../../state/records/campaign';
import { currentPersonGrowth, meritBonus } from '../../state/records/growth';
import { UNIT_COUNT } from '../../state/records/layout';
import type { UnitPosition, UnitView } from '../../state/records/unit';
import {
  BATTLE_STATE,
  maximumResource,
  type DeploymentRules,
} from '../map/deployment';
import { EMPTY_MAP_CELL } from '../map/map';
import type { BattleMovement } from '../map/movement';
import { equipmentStat, specialValue } from './equipment';

const VIRTUAL_TILE = 0x48e8c2;
const BUFF_TABLE = 0x43f617;
const DIRECTIONS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
] as const;

export function percent(rate: number, value: number): number {
  return Math.trunc((rate * value) / 100);
}

export function isBattleWounded(
  unit: UnitView,
  classId: number,
  family: number,
  maxHp: number,
): boolean {
  return (
    unit.hp > 0 &&
    (unit.byte(1) < 4
      ? unit.hp * 5 <= maxHp * 2
      : classId !== 0x31 && family !== 0x32 && unit.hp * 5 <= maxHp)
  );
}

export class BattleStats {
  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
    private readonly movement: BattleMovement,
  ) {}

  tile(unit: UnitView, candidate: boolean): UnitPosition {
    const virtual = this.game.memory.r16(VIRTUAL_TILE);
    return candidate && unit.ai !== 7 && virtual !== 0xffff
      ? { x: virtual & 0xff, y: virtual >> 8 }
      : unit.position;
  }

  directionBonus(a: UnitView, d: UnitView, value: number): number {
    if (this.game.variables.ev(4066) !== 0) {
      const from = this.tile(a, true);
      const to = d.position;
      const facing = d.facing;
      const axis = facing % 2 === 0 ? to.y - from.y : to.x - from.x;
      const rear = facing === 1 || facing === 2 ? axis > 0 : axis < 0;
      value += percent(axis === 0 ? 5 : rear ? 10 : 0, value);
    }
    if (d.side !== 1 && this.game.memory.r8(0x500e9a) === 1)
      value += percent(5, value);
    return value;
  }

  pair(
    a: UnitView,
    ka: number,
    d: UnitView,
    kd: number,
    terrain = true,
  ): [number, number] {
    const attack = this.#opposed(a, ka, d, 0x6a, 0x6a);
    const defense = this.#opposed(d, kd, a, 0x54, 0x70);
    if (!terrain) return [attack, defense];
    const attackTile = this.tile(a, this.game.variables.ev(4065) !== 0);
    return [
      this.#terrain(a, attackTile, attack),
      this.#terrain(d, d.position, defense),
    ];
  }

  unitStat(unit: UnitView, stat: number, terrain = false): number {
    const value = this.#stat(unit, stat, 0);
    return terrain
      ? this.#terrain(
          unit,
          this.tile(unit, this.game.variables.ev(4065) !== 0),
          value,
        )
      : value;
  }

  #query(
    unit: UnitView,
    skill: number,
    effect: number,
    mode = 1,
    itemAs100 = 0,
  ) {
    return this.movement.effects.query(unit, skill, effect, mode, itemAs100);
  }

  #terrain(unit: UnitView, tile: UnitPosition, value: number): number {
    const terrain = this.movement.terrainAt(tile);
    return percent(this.movement.terrainProfile(unit, terrain).effect, value);
  }

  #unitAt(position: UnitPosition): UnitView | undefined {
    const slot = this.movement.map.slotAt(position);
    return slot === EMPTY_MAP_CELL ? undefined : this.game.unit(slot);
  }

  #nearby(position: UnitPosition): UnitView[] {
    return DIRECTIONS.flatMap(([dx, dy]) => {
      const unit = this.#unitAt({ x: position.x + dx, y: position.y + dy });
      return unit ? [unit] : [];
    });
  }

  #buffed(unit: UnitView, stat: number): number {
    const { memory, variables } = this.game;
    const person = this.game.person(unit.personId);
    const raw = person.ability(stat);
    const word = person.stat(stat);
    let value = word;
    if ((variables.ev(4046) & 0xff) !== 0)
      value += percent(Math.trunc(person.kills / 30), value);
    if ((variables.ev(4073) & 0xff) !== 0 && raw > 100)
      value += percent(raw - 100, value);
    value = Math.min(value, 9999);

    const [effect, itemPart] = this.movement.effects.queryUnit(
      unit,
      61,
      0x5c,
      0,
      0,
    );
    let grade = effect & 0xff;
    let scaleBase = word;
    if (grade || itemPart) {
      if (grade === 0xff && !itemPart) grade = 0;
      grade ||= currentPersonGrowth(
        this.game,
        person,
        stat,
        (classId) => this.rules.classes.get(classId)?.growth,
      );
      scaleBase = grade * person.level + raw;
      value += Math.max(
        scaleBase + meritBonus(this.game, person, stat) - word,
        0,
      );
    }

    const scale = (amount: number) =>
      memory.r8(0x4cb6c0 + stat) === 2 ? percent(amount, scaleBase) : amount;
    for (let slot = 0; slot < 3; ++slot) {
      const equipped = person.rawEquipment(slot);
      const item = equipped && this.rules.items.get(equipped.id);
      if (!equipped || !item) continue;
      const type = equipmentStat(memory, item.type ?? 0xff);
      if (slot === 2) {
        if (type === stat) value += scale(item.value ?? 0);
        continue;
      }
      if (type === stat || (type === 10 && (stat === 0 || stat === 2))) {
        value += item.value ?? 0;
        if ((item.category_code ?? 3) <= 1)
          value += (item.growth ?? 0) * ((equipped.level - 1) & 0xff);
      }
      if (
        item.treasure &&
        item.special != null &&
        equipmentStat(memory, item.special) === stat
      )
        value += scale(specialValue(memory, item, equipped.level));
    }
    value = Math.min(value, 9999);
    const level = unit.buff(stat);
    if (level === 3) return value;
    const code = memory.r8(BUFF_TABLE + 0x2c * stat);
    let up = code >> 4;
    let down = code & 15;
    for (const other of [unit, ...this.#nearby(unit.position)]) {
      if (other.side !== unit.side) continue;
      const modifier = this.#query(other, 0x74, 0x4c);
      if (!modifier) continue;
      up += Math.trunc(modifier / 10);
      down -= Math.min(modifier % 10, down);
      break;
    }
    return Math.min(
      Math.trunc((value * (level >= 4 ? 10 + up : 10 - down)) / 10),
      9999,
    );
  }

  #stat(unit: UnitView, stat: number, replacement: number): number {
    const own = this.#query(unit, 0x39, 0x61, 1, 1);
    let value: number;
    if ((!own && replacement > 5) || (own && !replacement)) {
      const values = [0, 1, 2, 3, 4].map((index) => this.#buffed(unit, index));
      value = own ? Math.max(...values) : Math.min(...values);
    } else {
      if (replacement && !own) stat = replacement - 1;
      value = this.#buffed(unit, stat);
    }
    for (let i = 0; i < 5; ++i) {
      const hp = (this.#query(unit, 0x9d + i, 0x7d, 3) >> stat) & 1;
      const mp = (this.#query(unit, 0xa2 + i, 0x7e, 3) >> stat) & 1;
      if (!hp && !mp) continue;
      value += hp * Math.trunc(unit.hp / 5) + mp * (unit.mp & 0xffff);
      break;
    }

    const ai = unit.ai !== 7 && this.game.memory.r8(BATTLE_STATE + 0x10) !== 0;
    const center = this.tile(unit, ai);
    let solo = this.#query(unit, 0x47, 0x69, 0);
    const outnumbered = this.#query(unit, 0x55, 0x71);
    if (solo || outnumbered) {
      const occupants = [this.#unitAt(center), ...this.#nearby(center)].filter(
        (other): other is UnitView => other?.onMap === true,
      );
      const kinds = (other: UnitView) =>
        other.kind > 6
          ? 0
          : other.kind === 2 && other.slot < 60
            ? Number(other.slot >= 20)
            : other.kind;
      const allied = (other: UnitView) =>
        unit.side === 1
          ? kinds(other) < 2
          : kinds(other) === 2 || kinds(other) === 3;
      if (occupants.some((other) => other.slot !== unit.slot && allied(other)))
        solo >>= 1;
      value += percent(solo, value);
      const enemyCount = occupants.filter((other) =>
        unit.side === 1
          ? kinds(other) === 2 || kinds(other) === 3
          : kinds(other) < 2,
      ).length;
      value += percent((enemyCount + 1) * outnumbered, value);
    }
    let morale = 0;
    // Walking through an occupied cell can clear its entry while the unit stays on the board.
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const other = this.game.unit(slot);
      if (
        !other.onMap ||
        other.slot === unit.slot ||
        this.game.memory.r16(other.address) >= 0x400
      )
        continue;
      const position = other.position;
      const dx = Math.abs(position.x - center.x);
      const dy = Math.abs(position.y - center.y);
      if (dx > 1 || dy > 1 || (dx === 0 && dy === 0)) continue;
      if (
        !ai &&
        (!unit.hp ||
          (((other.slot < 60 ? unit.side : unit.side ^ 1) & 1) === 1) !==
            (unit.side === other.side))
      )
        continue;
      const bonus = this.#query(other, 0x3c, 0x1c);
      if (!(bonus & 0xff)) continue;
      const allies = this.#nearby(other.position).filter(
        (neighbour) => neighbour.hp > 0 && neighbour.side === other.side,
      );
      const count =
        allies.length +
        Number(ai && !allies.some((neighbour) => neighbour.slot === unit.slot));
      morale += (other.side === unit.side ? 1 : -1) * bonus * count;
    }
    value +=
      morale >= 0
        ? percent(morale, value)
        : -Math.min(percent(-morale, value), value - 1);
    const bravery = this.#query(unit, 0x51, 0x6d, 0);
    if (bravery) {
      const max = maximumResource(
        this.game,
        this.game.person(unit.personId),
        this.rules,
        5,
      );
      if (max > 0) {
        const lost = Math.trunc(((max - unit.hp) * 100) / max) >> 1;
        value += percent(Math.min(lost, bravery), value);
      }
    }
    value = Math.max(value, 1);
    const difficulty =
      unit.kind > 1
        ? this.game.variables.ev(4033)
        : unit.kind === 1
          ? this.game.variables.ev(4034)
          : 0;
    return difficulty ? percent(difficulty, value) : value;
  }

  #opposed(
    unit: UnitView,
    stat: number,
    opponent: UnitView,
    skill: number,
    effect: number,
  ): number {
    let value = this.#stat(unit, stat, this.#query(opponent, skill, effect));
    const assisted = new Set<number>();
    for (let row = 0; row < 10; ++row) {
      const code = this.#query(unit, 0x80 + row, row < 5 ? 0x7c : 0x7b, 2);
      if (!(code & (1 << stat)) || assisted.has(code)) continue;
      const source = this.#stat(unit, (code >> 5) & 7, 0);
      if (row < 5) {
        if (stat === 4 || source >= value) value = source;
      } else {
        value += percent(20, source);
        assisted.add(code);
      }
    }
    for (let row = 0; row < 6; ++row)
      if (this.#query(opponent, 0x8a + row, 0x7a, 3) & (1 << stat))
        return value - percent(20, value);
    return value;
  }
}
