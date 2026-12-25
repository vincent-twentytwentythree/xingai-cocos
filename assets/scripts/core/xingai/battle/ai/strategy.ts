import { maximumResource } from '../map/deployment';
import { EMPTY_MAP_CELL } from '../map/map';
import type { BattleMovement } from '../map/movement';
import { areaCells, rangeCells } from '../map/range';
import { battleFamily } from '../map/terrain';
import { isBattleWounded } from '../rules/stats';
import {
  BattleStrategies,
  type StrategyDamageCache,
} from '../rules/strategies';
import { sameCell } from '../turns/movement';
import type { BattleAiDecisionContext } from '../turns/phases';
import type { UnitPosition, UnitView } from '../../state/records/unit';

interface StrategyCandidate {
  id: number;
  category: number;
  codes: readonly number[];
  area: number;
  allies: boolean;
}

export interface StrategyScore {
  id: number;
  value: number;
  cell?: UnitPosition;
}

export class AiStrategyScorer {
  private readonly strategies: BattleStrategies;
  private readonly candidates: StrategyCandidate[];
  private readonly usability = new Map<number, boolean>();
  private readonly damageCache: StrategyDamageCache = {
    base: new Map(),
    criticalRate: new Map(),
    spiritDifference: new Map(),
  };
  // The actor stays in place during scoring. Reuse target lists and keep every damage roll.
  private readonly areaTargets = new Map<number, UnitView[]>();
  private globalEnemies?: UnitView[];
  private readonly hitRates = new Map<number, number>();
  private readonly maxHp = new Map<number, number>();
  private readonly maxMp = new Map<number, number>();

  constructor(
    private readonly context: BattleAiDecisionContext,
    private readonly movement: BattleMovement,
    private readonly caster: UnitView,
  ) {
    const { state, rules, strategies } = context;
    this.strategies = new BattleStrategies(state, rules, strategies, movement);
    const aiField = state.variables.ev(4087)
      ? 'ai_use_training'
      : 'ai_use_battle';
    this.candidates = caster.statusTurns(1)
      ? []
      : this.strategies
          .selection(caster, 'ai')
          .flatMap(({ strategy, menuBlock, situationBlock }) => {
            if (
              menuBlock ||
              situationBlock ||
              this.strategies.pickMode(strategy.id) === 'cell'
            )
              return [];
            return [
              {
                id: strategy.id,
                category: this.strategies.extension(strategy.id, aiField),
                codes: this.strategies.aiRangeCodes(caster, strategy.id),
                area: this.strategies.areaCode(caster, strategy.id),
                allies: strategy.target !== 0,
              },
            ];
          });
  }

  best(
    origin: UnitPosition,
    physical: () => { value: number; target?: UnitView },
  ): StrategyScore | undefined {
    const { state } = this.context;
    const { map } = this.movement;
    const groups = new Map<string, UnitView[]>();
    let best: StrategyScore | undefined;
    for (const candidate of this.candidates) {
      const { id, codes, allies, area } = candidate;
      const selfArea = codes[0] === 0xff;
      const key = selfArea ? `area:${area}:${allies}` : `${codes}:${allies}`;
      const global = codes[0] === 10 && !allies;
      let targets = global ? this.globalEnemies : groups.get(key);
      if (!targets) {
        const cells = selfArea
          ? areaCells(state.memory, map, area, origin, this.caster.position)
          : rangeCells(state.memory, map, codes, origin, allies);
        targets = this.collect(cells, allies);
        if (global) this.globalEnemies = targets;
        else groups.set(key, targets);
      }
      if (selfArea) {
        let total = 0;
        for (const target of targets) {
          total += this.score(target, candidate, physical);
          if (total > 0) total += this.targetBonus(target);
        }
        if (
          total > (best?.value ?? 0) &&
          this.strategies.aiCastLegal(this.caster, id, undefined, origin)
        )
          best = { id, value: total };
        continue;
      }
      for (const target of targets) {
        let value = this.score(target, candidate, physical);
        if (value <= 0) continue;
        value += this.targetBonus(target);
        if (value <= (best?.value ?? 0)) continue;
        const chosen = id === 0x48 ? physical().target : target;
        const cell =
          chosen?.slot === this.caster.slot ? origin : chosen?.position;
        if (this.strategies.aiCastLegal(this.caster, id, cell, origin))
          best = { id, value, cell };
      }
    }
    return best;
  }

  private collect(
    cells: readonly UnitPosition[],
    allies?: boolean,
  ): UnitView[] {
    const slots = new Set<number>();
    for (const cell of cells) slots.add(this.movement.map.slotAt(cell));
    slots.delete(EMPTY_MAP_CELL);
    return [...slots]
      .map((slot) => this.context.state.unit(slot))
      .filter(
        (unit) =>
          unit.active &&
          (allies === undefined || (unit.side === this.caster.side) === allies),
      );
  }

  private targetBonus(target: UnitView): number {
    if (
      target.side !== this.caster.side &&
      (this.movement.effects.query(target, 0x53, 0x6f, 3, 0) & 2) !== 0
    )
      return 101;
    return this.caster.target === target.slot ? 98 : 0;
  }

  private usable(target: UnitView, id: number): boolean {
    const key = target.slot * 256 + id;
    let usable = this.usability.get(key);
    if (usable === undefined) {
      usable =
        this.strategies.aiTargetBlock(this.caster, target, id) === undefined;
      this.usability.set(key, usable);
    }
    return usable;
  }

  private hitRate(target: UnitView, id: number): number {
    const key = target.slot * 256 + id;
    let rate = this.hitRates.get(key);
    if (rate === undefined) {
      rate = this.strategies.hitRate(this.caster, target, id, false);
      this.hitRates.set(key, rate);
    }
    return rate;
  }

  private damage(target: UnitView, id: number): number {
    return this.strategies.scoreDamage(
      this.caster,
      target,
      id,
      this.hitRate(target, id),
      this.damageCache,
    );
  }

  private classId(unit: UnitView): number {
    return this.context.state.person(unit.personId).classId;
  }

  private casterType(family: number): number {
    const attr = this.context.state.memory.r8(0x4d20c0 + 40 * 5 + family);
    return family >= 40 ? family : attr === 1 ? 1 : attr ^ 2;
  }

  private maximum(unit: UnitView, stat: 5 | 6): number {
    const cache = stat === 5 ? this.maxHp : this.maxMp;
    let maximum = cache.get(unit.slot);
    if (maximum === undefined) {
      const { state, rules } = this.context;
      maximum = maximumResource(
        state,
        state.person(unit.personId),
        rules,
        stat,
      );
      cache.set(unit.slot, maximum);
    }
    return maximum;
  }

  private hpPercent(unit: UnitView): number {
    return Math.trunc((unit.hp * 100) / Math.max(this.maximum(unit, 5), 1));
  }

  private wounded(unit: UnitView): boolean {
    const classId = this.classId(unit);
    return isBattleWounded(
      unit,
      classId,
      battleFamily(classId),
      this.maximum(unit, 5),
    );
  }

  private score(
    target: UnitView,
    candidate: StrategyCandidate,
    physical: () => { value: number },
  ): number {
    const { id, category, codes } = candidate;
    if (codes[0] !== 0xff && !this.usable(target, id)) return 0;
    let value: number;
    switch (category) {
      case 0:
      case 1:
      case 5:
        if (!this.usable(target, id)) return 0;
        value = this.offensiveScore(target, id);
        break;
      case 4:
        if (!this.usable(target, id) || this.hitRate(target, id) < 35) return 0;
        value = this.hpPercent(target) >= 80 ? 52 : 26;
        break;
      case 7:
      case 8:
      case 9:
        if (!this.wounded(target)) return 0;
        if (id === 55) return 50;
        if (id === 56) return 55;
        if (id === 59) return 60;
        value = 50;
        break;
      case 11: {
        let max = 0;
        let count = 0;
        for (let index = 0; index < 4; ++index) {
          if (!target.statusTurns(index)) continue;
          max = Math.max(max, this.context.state.memory.r8(0x412793 + index));
          ++count;
        }
        value = (max + count + 5) & 0xff;
        break;
      }
      case 2:
        return (this.hpPercent(this.caster) & 0xff) > 40 &&
          this.casterType(battleFamily(this.classId(this.caster))) === 0
          ? 100 + physical().value
          : 0;
      case 3:
        return this.usable(target, id) &&
          this.caster.mp * 5 <= this.maximum(this.caster, 6) &&
          target.mp >= 30
          ? 20
          : 0;
      case 6:
        if (
          this.casterType(battleFamily(this.classId(target))) !== 0 &&
          this.hitRate(target, id) < 60
        )
          return 0;
        return 25 + ((this.hpPercent(target) & 0xff) >= 80 ? 7 : 0);
      case 10:
        return this.mpSupport(target, id);
      case 12:
        return this.actionSupport(target, id);
      case 14:
      case 15:
        value = this.buffScore(target, id, category === 15);
        if (!value) return 0;
        break;
      default:
        return 0;
    }
    return candidate.area ? this.areaScore(target, candidate, value) : value;
  }

  private offensiveScore(target: UnitView, id: number): number {
    const damage = this.damage(target, id);
    if (damage < 0) return 0;
    let value = Math.max(Math.trunc((damage * 100) / target.hp), 1);
    if (value === 100) return value;
    if (id === 43) {
      let bonus = 10;
      for (let index = 0; index < 3; ++index) {
        const buff = target.buff(index);
        if (buff <= 2) continue;
        bonus = (bonus + this.context.state.memory.r8(0x481ded + index)) & 0xff;
        if (buff !== 3) ++bonus;
      }
      value += bonus;
    } else if (id === 30) {
      if (this.caster.hp < this.maximum(this.caster, 5)) value += 5;
      if (this.wounded(this.caster)) value += 10;
    } else if (id === 48 || id === 49) {
      const from = this.caster.position;
      const to = target.position;
      if (
        sameCell(from, to) ||
        Math.abs(from.x - to.x) > 1 ||
        Math.abs(from.y - to.y) > 1
      )
        value += 27;
    } else if (id >= 31 && id <= 47 && this.hpPercent(target) >= 40) {
      value += 8;
    }
    return value;
  }

  private areaScore(
    target: UnitView,
    candidate: StrategyCandidate,
    value: number,
  ): number {
    const { state } = this.context;
    const { map } = this.movement;
    const { id, category, area, allies } = candidate;
    const mine = !allies && state.memory.r8(0x500c44) === 1;
    const key = (target.slot * 256 + area) * 3 + (mine ? 2 : Number(allies));
    let hits = this.areaTargets.get(key);
    if (!hits) {
      const cells = areaCells(
        state.memory,
        map,
        area,
        target.position,
        this.caster.position,
      );
      hits = this.collect(cells, mine ? undefined : allies);
      this.areaTargets.set(key, hits);
    }
    if (hits.length === 0) return value > 4 ? value - 2 : 2;
    for (const hit of hits) {
      if (!this.usable(hit, id)) continue;
      if (category >= 7 && category <= 9)
        value += this.hpPercent(hit) < 60 ? 5 : 0;
      else if (category === 11) value += hit.status ? 3 : 0;
      else {
        if (hit.slot === this.caster.target) value += 3;
        value += this.damage(hit, id) >= hit.hp ? 10 : 3;
      }
    }
    return value;
  }

  private mpSupport(target: UnitView, id: number): number {
    if (
      target.mp * 5 > this.maximum(target, 6) ||
      this.caster.mp < (this.strategies.record(id)?.mp ?? 0) + 6
    )
      return 0;
    const family = battleFamily(this.classId(target));
    if (family === 9) return 1;
    const person = this.context.state.person(target.personId);
    if (
      this.casterType(family) ||
      this.movement.effects.hasItemEffect(person, 0x48)
    )
      return 12;
    return family === 0 ? 6 : 0;
  }

  private actionSupport(target: UnitView, id: number): number {
    if (target.ai === 2 || target.ai === 3) return 0;
    const { state } = this.context;
    const person = state.person(target.personId);
    const level =
      this.strategies.record(id)?.learn_level_by_class[person.classId];
    if (id === 89 && level && person.level >= level) return 0;
    const family = battleFamily(person.classId);
    if (family === 9) return 0;
    if (family === 0 || family === 19) return 15;
    if (family === 8) return 10;
    return 10 + state.random.draw(family === 5 ? 5 : 4, 'ai-strategy-support');
  }

  private buffScore(target: UnitView, id: number, raise: boolean): number {
    const type = this.casterType(battleFamily(this.classId(target)));
    if ((id - (raise ? 65 : 35)) >> 1 !== 0) {
      const defense = target.buff(1);
      return raise ? (defense < 3 ? 11 : 0) : defense >= 3 ? 12 : 0;
    }
    const attack = raise ? target.buff(0) < 3 : target.buff(0) > 3;
    const spirit = raise ? target.buff(2) < 3 : target.buff(2) > 3;
    if (type === 0) return attack ? 10 : 0;
    if (type === 1) return spirit ? 10 : 0;
    return attack || spirit ? 11 : 0;
  }
}
