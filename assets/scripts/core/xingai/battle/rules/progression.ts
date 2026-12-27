import type { CampaignState } from '../../state/records/campaign';
import {
  currentPersonGrowth,
  levelUpPerson,
  meritBonus,
  personGrowthSum,
} from '../../state/records/growth';
import type { PersonView } from '../../state/records/person';
import type { UnitView } from '../../state/records/unit';
import type { DeploymentRules } from '../map/deployment';
import type { BattleMessage, ObserveBattleMotion } from '../turns/motion';
import { findEffectEntry, type BattleEffects } from './effects';
import { equipmentStat, specialValue } from './equipment';
import type { StrategyRecord } from './strategies';

const BOSS = 0x492f90 + 0x3d06;
const ATTACK_MODE = 0x500e9a;
const DILIGENCE = 0x501b00;
const MERIT = 0x508000;
const LEVEL_DETAIL = 0x501a71;
const LEVEL_LABELS = [
  '攻击',
  '防御',
  '精神',
  '爆发',
  '士气',
  'HP MAX',
  'MP MAX',
];
const STRATEGY_LEARNERS = 0x507800;
const SKILL_LEARNERS = 0x500c37;

function signedByte(value: number): number {
  return (value << 24) >> 24;
}

export class BattleProgression {
  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
    private readonly effects: BattleEffects,
    private readonly observeMotion?: ObserveBattleMotion,
    private readonly strategies: readonly Pick<
      StrategyRecord,
      'id' | 'name' | 'learn_level_by_class'
    >[] = [],
  ) {}

  #growth = (id: number) => this.rules.classes.get(id)?.growth;

  #ev(id: number): number {
    return this.game.variables.ev(id) & 0xff;
  }

  #unit(person: number): UnitView | undefined {
    const slot = this.game.unitSlotOfPerson(person);
    return slot >= 0 ? this.game.unit(slot) : undefined;
  }

  equipmentExpBonus(person: PersonView): number {
    const { memory } = this.game;
    let bonus = 0;
    for (let slot = 0; slot < 3; ++slot) {
      const equip = person.rawEquipment(slot);
      const item = equip && this.rules.items.get(equip.id);
      if (!equip || !item) continue;
      if (equipmentStat(memory, item.type ?? 0xff) === 8) {
        bonus += item.value ?? 0;
        if (slot < 2 && item.category_code <= 1)
          bonus += (item.growth ?? 0) * ((equip.level - 1) & 0xff);
      }
      if (
        slot < 2 &&
        item.treasure &&
        item.special != null &&
        equipmentStat(memory, item.special) === 8
      )
        bonus += specialValue(memory, item, equip.level);
    }
    return bonus & 0xff;
  }

  #scale(unit: UnitView, amount: number, personal: boolean): number {
    const { memory } = this.game;
    let exp = Math.trunc(
      (amount *
        (100 + this.equipmentExpBonus(this.game.person(unit.personId)))) /
        100,
    );
    if (!personal || this.#ev(4079)) {
      if (unit.kind === 0 && memory.r8(DILIGENCE + unit.slot)) exp *= 2;
      if (memory.r8(ATTACK_MODE) === 1) exp *= 2;
    }
    return exp;
  }

  #equipmentEnabled(): boolean {
    const { memory } = this.game;
    return (
      !this.#ev(4087) || memory.r8(0x4ce24b) === 1 || memory.r8(0x500af1) === 1
    );
  }

  #weaponMatches(unit: UnitView, stat: number, special: number): boolean {
    const weapon = this.game.person(unit.personId).rawEquipment(0);
    const item = weapon && this.rules.items.get(weapon.id);
    if (!item) return false;
    const type = equipmentStat(this.game.memory, item.type ?? 0xff);
    return type === stat || type === 10 || item.special === special;
  }

  #kill(unit: UnitView, earns: boolean): void {
    const { memory } = this.game;
    const extra = this.effects.query(unit, 0x40, 0x54, 1, 0) & 0xff;
    const address = unit.address + 0x24;
    const count = memory.r8(address);
    if (extra && count < extra) memory.w8(address, count | 0x80);
    if (!earns) return;
    const person = this.game.person(unit.personId);
    if (!this.#ev(4087)) person.kills += 1;
    for (let stat = 0; stat < 5; ++stat) this.addMerit(unit, stat);
  }

  physicalExp(attacker: UnitView, target: UnitView, damage: number): number {
    const sourceLevel = this.game.person(attacker.personId).level;
    const targetLevel = this.game.person(target.personId).level;
    const earns = attacker.kind === 0;
    let kill = 0;
    if (target.hp <= damage) {
      if (target.hp) this.#kill(attacker, earns);
      else if (earns)
        for (let stat = 0; stat < 5; ++stat) this.addMerit(attacker, stat);
      kill =
        target.personId === this.game.memory.r16(BOSS)
          ? 48
          : Math.trunc(
              64 / (Math.max(signedByte(sourceLevel - targetLevel), 0) + 2),
            );
    }
    if (!earns) return 0;
    const diff = Math.min(
      Math.max(signedByte(targetLevel - sourceLevel), -1),
      47,
    );
    return this.#scale(attacker, kill + diff * 2 + 6, true);
  }

  physicalWeapon(
    attacker: UnitView,
    target: UnitView,
    hit: boolean,
    critical: boolean,
  ): number {
    if (
      !this.#equipmentEnabled() ||
      attacker.kind !== 0 ||
      !this.#weaponMatches(attacker, 0, 0x18)
    )
      return 0;
    const lower =
      this.game.person(target.personId).level <
      this.game.person(attacker.personId).level;
    return this.#scale(
      attacker,
      hit ? 3 - Number(lower) + Number(critical) : 1,
      false,
    );
  }

  physicalArmour(attacker: UnitView, target: UnitView, hit: boolean): number {
    if (!this.#equipmentEnabled() || target.kind !== 0) return 0;
    const lower =
      this.game.person(attacker.personId).level <
      this.game.person(target.personId).level;
    return this.#scale(target, hit ? 4 - Number(lower) : 1, false);
  }

  strategyExp(
    caster: UnitView,
    target: UnitView | undefined,
    side: number,
    kind: number,
    value: number,
    earns: boolean,
  ): number {
    if (side === 2) return this.#scale(caster, 20, true);
    if (!target || target.personId < 0) return 0;
    const difference =
      this.game.person(caster.personId).level -
      this.game.person(target.personId).level;
    const lethal = side !== 1 && kind < 4 && value >>> 0 >= target.hp;
    if (lethal && target.hp) this.#kill(caster, earns);
    if (!earns) return 0;
    if (lethal && !target.hp)
      for (let stat = 0; stat < 5; ++stat) this.addMerit(caster, stat);
    let amount =
      difference < 0
        ? Math.min(10 - 4 * difference, 100)
        : Math.max(10 - (difference >> 1), 5);
    if (lethal) {
      amount =
        difference < 0
          ? Math.min(32 - 8 * difference, 200)
          : Math.max(32 - 4 * difference, 10);
      if (this.game.memory.r32(target.address) === this.game.memory.r16(BOSS))
        amount *= 2;
    }
    return this.#scale(caster, amount, true);
  }

  strategyWeapon(
    caster: UnitView,
    target: UnitView | undefined,
    side: number,
    earns: boolean,
  ): number {
    if (
      !earns ||
      !this.#equipmentEnabled() ||
      !this.#weaponMatches(caster, 2, 0x19)
    )
      return 0;
    const lower =
      side !== 2 &&
      target &&
      target.personId >= 0 &&
      this.game.person(target.personId).level <
        this.game.person(caster.personId).level;
    return this.#scale(caster, lower ? 2 : 3, false);
  }

  strategyArmour(
    caster: UnitView,
    target: UnitView,
    side: number,
    value: number,
  ): number {
    if (!this.#equipmentEnabled() || target.kind !== 0 || side !== 0 || !value)
      return 0;
    const lower =
      this.game.person(caster.personId).level <
      this.game.person(target.personId).level;
    return this.#scale(target, lower ? 3 : 4, false);
  }

  gainExp(unit: UnitView, add: number): void {
    if (unit.personId < 0) return;
    const person = this.game.person(unit.personId);
    if (add <= 0 || person.level >= 100) return;
    const total = (person.exp === 0xff ? 0 : person.exp) + add;
    const detail =
      !!this.observeMotion && this.game.memory.r8(LEVEL_DETAIL) !== 0;
    const stats = () =>
      LEVEL_LABELS.map((_, index) =>
        index < 5
          ? person.stat(index)
          : index === 5
            ? person.hpBase
            : person.mpBase,
      );
    const levels = Math.min(Math.floor(total / 100), 255 - person.level);
    for (let index = 0; index < levels; ++index) {
      const before = detail ? stats() : undefined;
      levelUpPerson(this.game, person.id, 1, this.#growth);
      if (this.observeMotion) {
        const gains =
          before && stats().map((value, stat) => value - before[stat]);
        this.observeMotion({
          kind: 'level-up',
          slot: unit.slot,
          facing: unit.facing,
          animate: unit.onMap,
          messages: this.#levelMessages(person, gains),
        });
      }
    }
    person.exp = person.level >= 100 ? 0xff : total % 100;
  }

  #levelMessages(
    person: PersonView,
    gains?: readonly number[],
  ): BattleMessage[] {
    const { memory } = this.game;
    const level = person.level;
    const summary = `${person.name}升为${level}级`;
    const messages: BattleMessage[] = gains
      ? [
          {
            style: 0,
            text: [
              summary,
              '',
              ...gains.map(
                (value, stat) =>
                  `${LEVEL_LABELS[stat]}${value < 0 ? '减少了' : '增加了'} ${Math.abs(value)}`,
              ),
            ].join('\n'),
          },
        ]
      : [{ style: 2, text: summary }];
    for (const strategy of this.strategies) {
      if (!strategy || strategy.id >= 0x90) continue;
      const learner = findEffectEntry(
        memory,
        STRATEGY_LEARNERS,
        strategy.id,
        person.id,
        0,
      );
      if (
        strategy.learn_level_by_class[person.classId] === level ||
        (learner >= 0 && memory.r8(learner) === level)
      )
        messages.push({ style: 2, text: `学会了策略「${strategy.name}」！` });
    }
    if (this.#ev(4059) !== 1) {
      const base = memory.r32(SKILL_LEARNERS);
      for (let id = 0; id < 0x1b; ++id) {
        const skill = this.rules.skills?.[id];
        if (!skill) continue;
        for (let slot = 0; slot < 5; ++slot) {
          const entry = base + 16 * id + 3 * slot;
          if (memory.r16(entry) !== person.id || memory.r8(entry + 2) !== level)
            continue;
          messages.push({ style: 2, text: `领悟必杀技「${skill.name}」！` });
          break;
        }
      }
    }
    return messages;
  }

  gainEquipmentExp(unit: UnitView, slot: 0 | 1, add: number): void {
    if (add <= 0 || unit.personId < 0) return;
    const person = this.game.person(unit.personId);
    const equip = person.rawEquipment(slot);
    if (!equip) return;
    const treasure = this.rules.items.get(equip.id)?.treasure;
    const need = treasure ? 200 : 100;
    const max = treasure ? 9 : 5;
    const total = equip.exp + add;
    const level = Math.min(max, equip.level + Math.floor(total / need));
    person.setEquipment(slot, {
      id: equip.id,
      level: Math.max(equip.level, level),
      exp: level >= max ? 0xff : total % need,
    });
    if (!this.observeMotion) return;
    for (let gained = equip.level; gained < level; ++gained) {
      this.observeMotion({
        kind: 'equipment-level-up',
        slot: unit.slot,
        facing: unit.facing,
        animate: unit.onMap,
        equipment: slot === 0 ? 'weapon' : 'armour',
        message: {
          style: 2,
          text: slot === 0 ? '武器等级上升！' : '护具等级上升！',
        },
      });
    }
  }

  meritStore(person: PersonView): number | undefined {
    return person.id < 0x66 && person.army !== 0xff
      ? MERIT + 10 * person.id
      : undefined;
  }

  addMerit(unit: UnitView, stat: number, count = 1): void {
    const { memory } = this.game;
    const person = this.game.person(unit.personId);
    const store = this.meritStore(person);
    if (store === undefined || person.ability(stat) === 0xff) return;
    let amount = count;
    if (memory.r8(ATTACK_MODE) === 1) {
      if (!this.#ev(4087)) amount *= 2;
      else if (this.#ev(4055)) return;
    }
    amount += this.effects.querySources(person.id, 0x45, 0x3a, 1, 0)[0];
    const deployed = this.#unit(person.id);
    if (deployed && memory.r8(DILIGENCE + deployed.slot)) amount += count;
    const address = store + 2 * stat;
    memory.w16(address, memory.r16(address) + amount);
  }

  convertMerit(unit: UnitView, stats: readonly number[]): void {
    if (!this.#ev(4074)) return;
    const { memory } = this.game;
    const person = this.game.person(unit.personId);
    const store = this.meritStore(person);
    if (store === undefined) return;
    for (const stat of stats) {
      if (!(memory.r8(person.address + 2) & (1 << stat))) continue;
      const address = store + 2 * stat;
      do {
        const raw = person.ability(stat);
        const cost = raw < 80 ? 50 : (raw - 79) * 10 + 55;
        if (raw >= 110 || memory.r16(address) < cost) break;
        memory.w16(address, memory.r16(address) - cost);
        person.setAbility(stat, raw + 1);
        this.recalculate(person, stat);
        const deployed = this.#unit(person.id);
        if (!this.#ev(4022) && deployed?.onMap)
          deployed.setBuff(stat, deployed.buff(stat) < 3 ? 3 : 6);
      } while (memory.r8(0x501a74));
    }
  }

  recalculate(person: PersonView, stat: number): void {
    const value =
      personGrowthSum(this.game, person, stat, this.#growth) +
      person.ability(stat) +
      meritBonus(this.game, person, stat);
    if (person.army !== 0 || value > person.stat(stat))
      person.setStat(stat, Math.min(value, 9999));
  }

  canPromote(person: PersonView): boolean {
    const tier = person.classId % 3;
    return person.classId <= 59 && tier < 2 && person.level >= (tier + 1) * 15;
  }

  promote(person: PersonView): void {
    person.classId += 1;
    if (person.army === 0xff || person.classId > 59 || person.classId % 3 === 0)
      return;
    const { memory } = this.game;
    const hp = 2 * currentPersonGrowth(this.game, person, 5, this.#growth);
    const mp = 2 * currentPersonGrowth(this.game, person, 6, this.#growth);
    person.hpBase = Math.min(memory.r32(person.address + 0x1b) + hp, 9999);
    person.mpBase = Math.min(person.mpBase + mp, 9999);
  }
}
