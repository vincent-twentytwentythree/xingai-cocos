import type { EexItem } from '../../eex/handlers/party';
import type { CampaignState } from '../../state/records/campaign';
import { canEquip } from '../../state/records/equipment';
import { UNIT_COUNT } from '../../state/records/layout';
import type { PersonView } from '../../state/records/person';
import type { UnitPosition, UnitView } from '../../state/records/unit';
import { maximumResource, type DeploymentRules } from '../map/deployment';
import { EMPTY_MAP_CELL } from '../map/map';
import { BattleMovement } from '../map/movement';
import { areaCells, rangeCells } from '../map/range';
import { battleFamily } from '../map/terrain';
import type { ObserveBattleMotion } from '../turns/motion';
import {
  snapshotBattleResultPanel,
  type ObserveBattleResult,
} from '../results';
import { CombatRolls, hitCurve } from './combat-rolls';
import { BattleItems, itemValue, type BattleItemController } from './items';
import { BattleProgression } from './progression';
import { ATTACK_MODE, spendBattleSkill } from './skills';
import type { BattleStrategies } from './strategies';
import { BattleStats, percent } from './stats';

const COMBAT = 0x4927f0;
const TARGET_LIST = COMBAT + 0x10;
const STRIKES = COMBAT + 0x608;
const COUNTER_DEPTH = 0x492e04;
const COUNTER_FLAG = 0x501bfa;
const EXCHANGE_LOCK = 0x501a84;
const STRATEGY_ITEM = 0x500ad7;
const SIEGE_PREEMPT = ATTACK_MODE - 1;
const SIEGE_COUNT = ATTACK_MODE + 2;
const SIEGE_LIST = ATTACK_MODE + 3;
const SIEGE_NEIGHBORS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
] as const;
const ITEM_MODE = 0x500c44;
const WALKED = 0x500c48;
const HITS = 0x508a00;
const PRIMARY_DAMAGE = 0x48e8bd;
const STATUS_COUNTERS = 0x4240ce;
const DOOM_CURSOR = 0x501bf5;
const NO_CRIT_LINE = 0x501a76;
const CRITICAL_LINE_TEXT = 700;
const RETREAT_LINE_TEXT = 0x99a;
const PERSONAL_CRITICAL_LINES = [
  0, 1, 2, 3, 6, 7, 9, 13, 15, 16, 17, 33, 34, 36, 57, 84, 95, 108, 109, 119,
  32,
];
const DEBUFF_EFFECTS = [0x34, 0x24, 0x54, 0x2d, 0x2c, 0x5f];
const STATUS_EFFECTS = [0x2d, 0x26, 0x2b, 0x2c];
const RANDOM_STATUS = [
  [5, 15, 4],
  [4, 8, 0x10],
  [3, 3, 2],
  [2, 0, 8],
];

export interface PhysicalDamage {
  readonly damage: number;
  readonly rawDamage: number;
  readonly hit: boolean;
}

export interface PhysicalStrike extends PhysicalDamage {
  readonly mpDamage: number;
  readonly critical: boolean;
  readonly spGain: number;
}

export type PhysicalStrikeMode = 0 | 1 | 2;
export interface PhysicalExchangeStrike extends PhysicalStrike {
  readonly attacker: number;
  readonly target: number;
  readonly mode: PhysicalStrikeMode;
}

interface PendingStrike extends PhysicalDamage {
  damage: number;
  readonly target: UnitView;
  readonly mpDamage: number;
  readonly critical: boolean;
  armourExp?: number;
}

interface Exchange {
  readonly attacker: UnitView;
  targets: UnitView[];
  lastStrike: PendingStrike[];
  critical: boolean;
  exp: number;
  weaponExp: number;
}

const NO_DAMAGE: PhysicalDamage = { damage: 0, rawDamage: 0, hit: false };

function criticalCurve(d: number, a: number): number {
  if (a >= 3 * d) return 100;
  if (a > 2 * d) return 20 + Math.trunc(((a - 2 * d) * 80) / d);
  return a >= d ? 2 + Math.trunc(((a - d) * 18) / d) : 1;
}

export class BattleActions {
  private readonly stats: BattleStats;
  private readonly rolls: CombatRolls;
  readonly progression: BattleProgression;
  readonly items: BattleItems;

  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
    private readonly movement = new BattleMovement(game, rules),
    itemController: BattleItemController = {},
    private readonly strategies?: Pick<
      BattleStrategies,
      'canCast' | 'rangeCode' | 'castAt'
    > &
      Partial<Pick<BattleStrategies, 'records'>>,
    readonly observeMotion?: ObserveBattleMotion,
    private readonly observeResult?: ObserveBattleResult,
  ) {
    this.stats = new BattleStats(game, rules, movement);
    this.rolls = new CombatRolls(game);
    this.progression = new BattleProgression(
      game,
      rules,
      movement.effects,
      observeMotion,
      strategies?.records,
    );
    this.items = new BattleItems(
      game,
      rules,
      movement,
      this.progression,
      (unit, item, cell) => this.#throwItem(unit, item, cell),
      () => this.postAction(),
      itemController,
      observeResult ? this.reportResult.bind(this) : undefined,
      observeMotion,
    );
  }

  reportResult(
    slot: number,
    effectKind: number,
    hpLoss: number,
    mpLoss = 0,
    expGain = 0,
    weaponExp = 0,
    armourExp = 0,
    longWait = true,
    focus = false,
  ): void {
    if (!this.observeResult) return;
    const result = {
      kind: 'result-panel',
      slot,
      effectKind,
      hpLoss: hpLoss || 0,
      mpLoss: mpLoss || 0,
      expGain,
      weaponExp,
      armourExp,
      longWait,
    } as const;
    const panel = snapshotBattleResultPanel(
      this.game,
      this.rules,
      result,
      focus,
    );
    this.observeResult(Object.freeze({ ...result, ...(panel && { panel }) }));
  }

  focusAttribute(cell: UnitPosition): void {
    if ((this.game.variables.ev(4087) & 0xff) === 0)
      this.observeMotion?.({ kind: 'camera', mode: 'attribute', cell });
  }

  physicalHitRate(a: UnitView, d: UnitView): number {
    if (this.#attackMode() === 2) return 100;
    if (this.#ranged(a) && this.#query(d, 0x2f, 0x4e, 1, 1)) return 0;
    if (d.statusTurns(0)) return 100;
    const [attack, defense] = this.stats.pair(a, 3, d, 3);
    if (this.#query(a, 0x1e, 0x24, 1, 1)) return 100;
    let rate = Math.min(
      hitCurve(attack, defense) + this.#query(a, 0x1f, 0x7e),
      100,
    );
    rate = Math.max(rate - this.#query(d, 0x20, 0x29), 0);
    rate = Math.min(this.stats.directionBonus(a, d, rate), 100);
    return Math.max(rate - this.#query(d, 0x21, 0x22), 1);
  }

  physicalCriticalRate(a: UnitView, d: UnitView): number {
    const [attack, defense] = this.stats.pair(a, 4, d, 4);
    return (
      criticalCurve(defense, attack) + (this.#query(a, 0x33, 0x31, 3) & 1) * 100
    );
  }

  /** Calculate the base damage without advancing RNG or modifying state. */
  previewPhysical(
    a: UnitView,
    d: UnitView,
    mode: PhysicalStrikeMode = 0,
  ): PhysicalDamage {
    return this.#physicalDamage(a, d, mode, true);
  }

  /** The training dialog applies damage without the battlefield's on-hit,
   * retreat, counter, or equipment progression routines.
   */
  trainingExchange(
    a: UnitView,
    d: UnitView,
    onStrike: (strike: PhysicalExchangeStrike) => void,
  ): void {
    const { memory } = this.game;
    memory.w8(COMBAT, a.slot);
    memory.w8(COMBAT + 1, d.slot);
    this.movement.face(a, d.position);
    for (const mode of [0, 2] as const) {
      if (d.hp > 0) {
        const result = this.#physicalDamage(a, d, mode, false);
        const rate = this.#criticalRate(a, d);
        let damage = result.damage;
        if (rate) {
          damage =
            this.#query(d, 0x30, 0x41, 1, 1) &&
            !this.#query(a, 0x70, 0x34, 1, 1)
              ? 0
              : damage + percent(rate >> 1, damage);
        }
        if (mode === 2 && this.#query(d, 0x31, 0x41, 1, 1)) damage = 0;
        damage = Math.min(damage, d.hp);
        d.hp -= damage;
        onStrike({
          ...result,
          damage,
          critical: rate !== 0,
          attacker: a.slot,
          target: d.slot,
          mode,
          mpDamage: 0,
          spGain: 0,
        });
      }
      // Godot performs the double roll after the second strike as well.
      const again =
        (mode === 0 && this.#query(a, 0x35, 0x42)) || this.#rollDouble(a, d);
      if (!again || a.statusTurns(2)) break;
    }
  }

  /** Resolve and apply one primary strike. */
  strike(
    a: UnitView,
    d: UnitView,
    mode: PhysicalStrikeMode = 0,
  ): PhysicalStrike {
    if (!a.active || !d.active)
      throw new RangeError('A physical strike needs two active units');
    const { memory } = this.game;
    memory.w8(COMBAT, a.slot);
    memory.w8(COMBAT + 1, d.slot);
    const pending = this.#computeStrike(a, d, mode, true);
    this.#attackReward(a, pending, pending.critical);
    this.#strikeMerit(a, mode, pending.critical);
    const result = this.#applyStrike(a, pending, true);
    this.#finishTarget(d);
    return result;
  }

  /** Resolve a physical exchange and any counters it triggers. */
  exchange(a: UnitView, d: UnitView): readonly PhysicalExchangeStrike[] {
    this.#requireActive(a, d);
    const strikes: PhysicalExchangeStrike[] = [];
    this.#exchange(a, d, strikes);
    return strikes;
  }

  /** Resolve preemption, the initial exchange, and physical follow-ups. */
  attack(
    a: UnitView,
    d: UnitView,
    checkPreempt = true,
  ): readonly PhysicalExchangeStrike[] {
    this.#requireActive(a, d);
    const strikes: PhysicalExchangeStrike[] = [];
    this.#openingExchange(a, d, checkPreempt, strikes);
    const last = this.#followUp(a, d, strikes);
    this.#support(last, a, 0, strikes);
    this.#support(a, last, 1, strikes);
    return strikes;
  }

  attackCommand(
    a: UnitView,
    d: UnitView,
    cleanup = true,
    checkPreempt = true,
  ): void {
    this.game.memory.w8(0x501bf9, 1);
    this.attack(a, d, checkPreempt);
    a.flags |= 6;
    if (cleanup) this.postAction();
  }

  siegeHelpers(a: UnitView, d: UnitView): UnitView[] {
    return this.#findSiegeHelpers(a, d, false);
  }

  #findSiegeHelpers(a: UnitView, d: UnitView, player: boolean): UnitView[] {
    const { memory, variables } = this.game;
    const { map } = this.movement;
    const { x, y } = d.position;
    const minimumSp = variables.ev(4061) & 0xff;
    const helpers: UnitView[] = [];
    for (const [index, [dx, dy]] of SIEGE_NEIGHBORS.entries()) {
      const slot = map.slotAt({ x: x + dx, y: y + dy });
      if (slot === EMPTY_MAP_CELL || slot === a.slot) continue;
      const helper = this.game.unit(slot);
      if (helper.side !== a.side || helper.acted || helper.statusTurns(2))
        continue;
      const person = this.game.person(helper.personId);
      if (
        memory.r8(0x4d20c0 + 7 * 40 + battleFamily(person.classId)) !== 0 ||
        (helper.ai !== 7 && person.sp >= minimumSp)
      )
        continue;
      if (player) {
        if (
          this.movement
            .attackRange(helper)
            .some((cell) => cell.x === x && cell.y === y)
        )
          helpers.push(helper);
        continue;
      }
      let shape = 0xff;
      for (const code of this.movement.attackCodes(helper)) {
        if (code > 32) continue;
        const value = memory.r8(0x43784a + code);
        if (value === 2) {
          shape = value;
          break;
        }
        shape &= value;
      }
      if (shape === 2 || shape === index >> 2) helpers.push(helper);
    }
    return helpers;
  }

  siegeTargets(a: UnitView): UnitView[] {
    return this.attackCandidates(a).filter(
      (target) => this.#findSiegeHelpers(a, target, true).length > 0,
    );
  }

  playerSiege(a: UnitView, cell: UnitPosition): boolean {
    const target = this.attackCandidates(a).find(
      ({ position }) => position.x === cell.x && position.y === cell.y,
    );
    if (!target) return false;
    const helpers = this.#findSiegeHelpers(a, target, true);
    if (!helpers.length) return false;
    this.game.memory.w8(0x501bf9, 6);
    this.#siege(a, target, helpers);
    return true;
  }

  aiSiege(
    a: UnitView,
    d: UnitView,
  ): readonly PhysicalExchangeStrike[] | undefined {
    const from = a.position;
    const to = d.position;
    if (
      Math.abs(from.x - to.x) > 1 ||
      Math.abs(from.y - to.y) > 1 ||
      [2, 3, 4].includes(this.movement.attackCodes(a)[0])
    )
      return;
    const helpers = this.siegeHelpers(a, d);
    if (!helpers.length) return;
    return this.#siege(a, d, helpers);
  }

  #siege(
    a: UnitView,
    d: UnitView,
    helpers: readonly UnitView[],
  ): readonly PhysicalExchangeStrike[] {
    const { memory } = this.game;
    const strikes: PhysicalExchangeStrike[] = [];
    memory.fill(SIEGE_LIST, 8, 0xff);
    helpers.forEach((helper, index) =>
      memory.w8(SIEGE_LIST + index, helper.slot),
    );
    let count = 0;
    let last = a;
    let victim = d;
    try {
      memory.w16(ATTACK_MODE, 1);
      for (const striker of [a, ...helpers]) {
        if (!d.hp) break;
        last = striker;
        if (striker.slot !== a.slot) ++count;
        this.#siegeStrike(striker, d, strikes);
        striker.flags |= 6;
      }
      memory.w16(ATTACK_MODE, 0);
      memory.w8(COMBAT, a.slot);
      if (!d.hp) {
        memory.w8(SIEGE_LIST + count, 0xff);
        victim = this.#followUp(last, d, strikes, true);
      } else if (!memory.r8(SIEGE_PREEMPT)) {
        this.#counter({ attacker: a, targets: [d] }, strikes);
      }
      memory.w8(SIEGE_COUNT, count);
      memory.w8(0x501bf9, 6);
      this.#support(victim, a, 0, strikes);
      this.#support(a, victim, 1, strikes);
    } finally {
      memory.w16(ATTACK_MODE, 0);
    }
    return strikes;
  }

  #siegeStrike(
    a: UnitView,
    d: UnitView,
    strikes: PhysicalExchangeStrike[],
  ): void {
    if (!a.hp || a.statusTurns(2)) return;
    const preemption = this.#preemption(d, a);
    if (preemption === 'interrupted') return;
    this.game.memory.w8(SIEGE_PREEMPT, Number(preemption === 'physical'));
    if (preemption === 'physical') {
      this.#exchange(d, a, strikes);
      if (!a.hp) this.retreat(a, false);
      if (!a.hp || a.statusTurns(2)) return;
    }
    this.#exchange(a, d, strikes);
  }

  aiSpecialAttack(
    a: UnitView,
    d: UnitView,
    strategies: BattleStrategies,
  ): readonly PhysicalExchangeStrike[] {
    this.#requireActive(a, d);
    const { memory } = this.game;
    const skill = memory.r8(ATTACK_MODE + 1);
    this.movement.face(a, d.position);
    this.#prepareSkill(a, skill, strategies);
    const strikes: PhysicalExchangeStrike[] = [];
    this.#exchange(a, d, strikes);
    const last = this.#followUp(a, d, strikes);
    spendBattleSkill(this.game, a, this.rules.skills?.[skill]);
    memory.w16(ATTACK_MODE, 0);
    this.#support(last, a, 0, strikes);
    this.#support(a, last, 1, strikes);
    a.flags |= 6;
    memory.w8(0x501bf9, 5);
    return strikes;
  }

  playerSpecialAttack(
    a: UnitView,
    d: UnitView,
    strategies: BattleStrategies,
  ): void {
    const skill = this.#skill();
    this.game.memory.w8(0x501bf9, 5);
    this.#prepareSkill(a, skill, strategies);
    this.attack(a, d, false);
    spendBattleSkill(this.game, a, this.rules.skills?.[skill]);
    a.flags |= 6;
  }

  #prepareSkill(
    a: UnitView,
    skill: number,
    strategies: BattleStrategies,
  ): void {
    const text = this.rules.skills?.[skill]?.name;
    if (text)
      this.observeMotion?.({
        kind: 'skill-message',
        slot: a.slot,
        message: { text, style: 2 },
      });
    if (skill >= 1 && skill <= 6) {
      const stat = skill - 1;
      a.setBuff(stat, a.buff(stat) < 3 ? 3 : 6);
    } else if (skill === 7) strategies.applySpecialBuff(a);
  }

  canExchange(unit: UnitView): boolean {
    const { memory, variables } = this.game;
    const code = variables.ev(4052) & 0xff;
    if ((code === 0 && unit.kind !== 0) || memory.r8(EXCHANGE_LOCK + unit.slot))
      return false;
    const { x, y } = unit.position;
    let count = 0;
    for (let dy = -1; dy <= 1; ++dy) {
      for (let dx = -1; dx <= 1; ++dx) {
        const slot = this.movement.map.slotAt({ x: x + dx, y: y + dy });
        if (slot === EMPTY_MAP_CELL) continue;
        const other = this.game.unit(slot);
        if (!other.onMap) continue;
        let kind = other.kind > 6 ? 0 : other.kind;
        if (kind === 2 && slot < 60) kind = Number(slot >= 20);
        const matches =
          code < 4
            ? kind === code
            : code === 4
              ? kind < 2
              : code === 5
                ? kind === 2 || kind === 3
                : code === 6;
        if (matches && ++count >= 2) return true;
      }
    }
    return false;
  }

  exchangeTargets(unit: UnitView, equipment: number): UnitPosition[] {
    if (!this.canExchange(unit)) return [];
    return rangeCells(
      this.game.memory,
      this.movement.map,
      [1],
      unit.position,
    ).filter((cell) => this.#exchangeTarget(unit, equipment, cell));
  }

  exchangeEquipment(
    unit: UnitView,
    equipment: number,
    cell: UnitPosition,
  ): boolean {
    if (
      !this.exchangeTargets(unit, equipment).some(
        ({ x, y }) => x === cell.x && y === cell.y,
      )
    )
      return false;
    const { memory } = this.game;
    const target = this.game.unit(this.movement.map.slotAt(cell));
    const own = this.game.person(unit.personId).address + 0x2e + 3 * equipment;
    const other =
      this.game.person(target.personId).address + 0x2e + 3 * equipment;
    memory.w8(STRATEGY_ITEM, 3);
    try {
      const length = equipment === 2 ? 1 : 3;
      const before = memory.slice(own, length);
      memory.write(own, memory.slice(other, length));
      memory.write(other, before);
      if (memory.r8(own) === 0xff && equipment < 2) memory.w16(own + 1, 0xffff);
      unit.flags |= 6;
      memory.w8(0x501bf9, 7);
    } finally {
      memory.w8(STRATEGY_ITEM, 0);
    }
    return true;
  }

  #exchangeTarget(unit: UnitView, slot: number, cell: UnitPosition): boolean {
    if (!Number.isInteger(slot) || slot < 0 || slot >= 3) return false;
    const { memory, variables } = this.game;
    const targetSlot = this.movement.map.slotAt(cell);
    if (
      targetSlot === EMPTY_MAP_CELL ||
      targetSlot === unit.slot ||
      memory.r8(EXCHANGE_LOCK + targetSlot)
    )
      return false;
    const target = this.game.unit(targetSlot);
    if (
      !target.onMap ||
      target.side !== unit.side ||
      ((variables.ev(4052) & 0xff) !== 4 && target.kind !== 0)
    )
      return false;
    const own = this.game.person(unit.personId);
    const other = this.game.person(target.personId);
    const item = own.rawEquipment(slot);
    const theirs = other.rawEquipment(slot);
    return (
      !!item &&
      this.#canEquip(other, item.id) &&
      (!theirs || this.#canEquip(own, theirs.id))
    );
  }

  #canEquip(person: PersonView, id: number): boolean {
    const item = this.rules.items.get(id);
    return (
      !!item &&
      canEquip(
        item,
        person.classId,
        this.rules.classes.get(person.classId)?.equip_raw,
      )
    );
  }

  /** Resolve retreat and ailment recovery before the next battle action. */
  postAction(): void {
    const units = Array.from({ length: UNIT_COUNT }, (_, slot) =>
      this.game.unit(slot),
    );
    for (const unit of units) {
      if (!unit.onMap || unit.hp) continue;
      this.retreat(unit, false);
    }
    for (const unit of units) {
      if (!unit.active || !this.#query(unit, 0x12, 0x2a, 1, 1)) continue;
      unit.status = 0;
      for (let stat = 0; stat < 6; ++stat)
        if (unit.buff(stat) < 3) unit.setBuff(stat, 3);
    }
  }

  retreat(unit: UnitView, silent: boolean, animated = false): void {
    if (!unit.onMap) return;
    const speaker = unit.personId;
    if (
      !silent &&
      unit.kind === 0 &&
      unit.byte(0x1f) &&
      speaker >= 0 &&
      speaker < 49
    ) {
      const text = this.rules.texts?.[RETREAT_LINE_TEXT + speaker];
      if (text)
        this.observeMotion?.({
          kind: 'retreat-dialogue',
          slot: unit.slot,
          speaker,
          cell: unit.position,
          text,
          focus: (this.game.variables.ev(4087) & 0xff) === 0,
        });
    }
    this.observeMotion?.({
      kind: 'retreat',
      unit: { slot: unit.slot, cell: unit.position, facing: unit.facing },
      silent,
      ...(!silent && (animated || speaker === 0) && { focus: true }),
    });
    unit.state = 3;
    unit.status = 0;
    if (!silent && unit.personId >= 0 && this.game.isMember(unit.personId)) {
      const address = this.game.person(unit.personId).address + 0x29;
      const count = this.game.memory.r8(address);
      if (count < 0xff) this.game.memory.w8(address, count + 1);
    }
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const other = this.game.unit(slot);
      if (other.target !== unit.slot || (other.ai !== 0 && other.ai !== 4))
        continue;
      other.target = 0xff;
      other.ai = 1;
    }
    this.observeResult?.(
      Object.freeze({ kind: 'remove-unit', slot: unit.slot, silent }),
    );
  }

  attackCandidates(attacker: UnitView, origin = attacker.position): UnitView[] {
    return this.#unitsOnCells(
      attacker,
      this.movement.attackRange(attacker, origin),
    );
  }

  attackTargetAt(
    attacker: UnitView,
    cell: UnitPosition,
    origin = attacker.position,
  ): UnitView | undefined {
    if (
      !this.movement
        .attackRange(attacker, origin)
        .some(({ x, y }) => x === cell.x && y === cell.y)
    )
      return;
    const slot = this.movement.map.slotAt(cell);
    if (slot !== EMPTY_MAP_CELL) {
      const unit = this.game.unit(slot);
      return unit.active && unit.side !== attacker.side ? unit : undefined;
    }
    return this.#unitsOnCells(
      attacker,
      this.#attackArea(attacker, cell, origin),
    )[0];
  }

  #requireActive(a: UnitView, d: UnitView): void {
    if (!a.active || !d.active)
      throw new RangeError('A physical action needs two active units');
  }

  #computeStrike(
    a: UnitView,
    d: UnitView,
    mode: PhysicalStrikeMode,
    primary: boolean,
  ): PendingStrike {
    const result = this.#physicalDamage(a, d, mode, false);
    let damage = result.damage;
    let mpDamage = 0;
    const rate = primary && d.hp > 0 ? this.#criticalRate(a, d) : 0;
    if (rate) {
      if (
        this.#attackMode() !== 2 &&
        this.#query(d, 0x30, 0x41, 1, 1) &&
        !this.#query(a, 0x70, 0x34, 1, 1)
      )
        damage = 0;
      else damage += percent(rate >> 1, damage);
    }
    if (mode === 2 && this.#query(d, 0x31, 0x41, 1, 1)) damage = 0;
    if (damage)
      [damage, mpDamage] = this.#mitigate(d, damage, result.rawDamage);
    const { memory } = this.game;
    const hits = memory.r8(HITS + d.slot);
    if (hits < 0xff) memory.w8(HITS + d.slot, hits + 1);
    return { ...result, target: d, damage, mpDamage, critical: rate !== 0 };
  }

  #applyStrike(
    a: UnitView,
    {
      target: d,
      damage,
      rawDamage,
      hit,
      mpDamage,
      critical,
      armourExp,
    }: PendingStrike,
    primary: boolean,
  ): PhysicalStrike {
    const { memory } = this.game;
    let attributeFocus: UnitPosition | undefined;
    if (memory.r8(ITEM_MODE) === 0) {
      if (damage || mpDamage) {
        const victim =
          !this.#skill() && this.#query(d, 0x12, 0x2a, 1, 1) ? a : d;
        if (this.#attackStatuses(a, victim)) attributeFocus = victim.position;
      } else {
        const smash = this.#query(a, 0x72, 0x4a);
        if (smash) this.#smash(d, a, 8, smash);
        const shield = d.hp > 0 ? this.#query(d, 0x73, 0x4a) : 0;
        if (shield) this.#smash(a, d, 2, shield);
      }
    }
    const spGain = this.gainSp(d, damage);
    if (primary)
      memory.w32(PRIMARY_DAMAGE, memory.r32(PRIMARY_DAMAGE) + damage);
    if (this.observeMotion && !memory.r8(0x501a75)) {
      const family = battleFamily(this.game.person(a.personId).classId);
      this.observeMotion({
        kind: 'strike',
        attacker: { slot: a.slot, cell: a.position, facing: a.facing },
        target: { slot: d.slot, cell: d.position, facing: d.facing },
        primary,
        damage,
        mpDamage,
        critical,
        defeated: d.hp <= damage,
        soundKind: family < 40 ? memory.r8(0x4d2110 + family) : 0,
        bow: family < 40 && memory.r8(0x4d2160 + family) !== 0,
      });
    }
    if (attributeFocus) this.focusAttribute(attributeFocus);
    this.reportResult(
      d.slot,
      spGain,
      damage,
      mpDamage,
      0,
      0,
      memory.r8(ITEM_MODE) === 0 ? (armourExp ?? 0) : 0,
    );
    d.hp -= damage;
    d.mp = (d.mp & 0xffff) - mpDamage;
    this.progression.gainEquipmentExp(d, 1, armourExp ?? 0);
    if (damage > 0 && d.hp) this.items.react(d);
    return { damage, rawDamage, hit, mpDamage, critical, spGain };
  }

  #castableSpell(
    unit: UnitView,
    skill: number,
    effect: number,
  ): number | undefined {
    const id = (this.#query(unit, skill, effect) & 0xff) - 1;
    if (id >= 0 && this.strategies?.canCast(unit, id)) return id;
  }

  #spellInRange(caster: UnitView, target: UnitView, id: number): boolean {
    if (!this.strategies) return false;
    const cells = rangeCells(
      this.game.memory,
      this.movement.map,
      [this.strategies.rangeCode(caster, id)],
      caster.position,
    );
    return this.#unitsOnCells(caster, cells).some(
      ({ slot }) => slot === target.slot,
    );
  }

  #preemption(d: UnitView, a: UnitView): 'none' | 'physical' | 'interrupted' {
    if (!d.active || d.statusTurns(2)) return 'none';
    const spell = this.#castableSpell(d, 0x5e, 0x78);
    if (
      spell !== undefined &&
      this.#spellInRange(d, a, spell) &&
      this.strategies?.castAt(d, a, spell).performed &&
      (!a.active || a.statusTurns(2))
    )
      return 'interrupted';
    if (
      this.#query(d, 0x1a, 0x29, 1, 1) &&
      this.#targetsInRange(d).some(({ slot }) => slot === a.slot)
    ) {
      this.movement.face(d, a.position);
      return 'physical';
    }
    return 'none';
  }

  #openingExchange(
    a: UnitView,
    d: UnitView,
    checkPreempt: boolean,
    strikes: PhysicalExchangeStrike[],
  ): void {
    this.movement.face(a, d.position);
    const preemption = checkPreempt ? this.#preemption(d, a) : 'none';
    if (preemption === 'physical') this.#exchange(d, a, strikes);
    if (preemption === 'none') this.#exchange(a, d, strikes);
  }

  #exchange(a: UnitView, d: UnitView, strikes: PhysicalExchangeStrike[]): void {
    const { memory } = this.game;
    if (this.#attackMode() === 1) this.movement.face(a, d.position);
    const combat: Exchange = {
      attacker: a,
      targets: this.#attackTargets(a, d),
      lastStrike: [],
      critical: false,
      exp: 0,
      weaponExp: 0,
    };
    this.#syncCombat(combat);
    memory.w8(STRIKES, 0);
    while (memory.r8(STRIKES) <= 1) {
      this.#exchangeStrike(combat, strikes);
      this.#pursuit(combat, d, strikes);
      if (!this.#again(combat)) break;
      memory.w8(STRIKES, memory.r8(STRIKES) + 1);
      if (a.statusTurns(2)) break;
    }
    this.#postExchange(combat);
    this.progression.convertMerit(a, [0, 3, 4]);
    if (this.#attackMode() === 0) this.#counter(combat, strikes);
  }

  #pursuit(
    combat: Exchange,
    target: UnitView,
    strikes: PhysicalExchangeStrike[],
  ): void {
    const { attacker } = combat;
    // Pursuit runs before defeated units are removed, even after a lethal hit.
    const spell = (this.#query(attacker, 0x5d, 0x77) & 0xff) - 1;
    if (spell < 0) return;
    if (
      this.strategies?.canCast(attacker, spell) &&
      this.strategies.castAt(attacker, target, spell).performed
    )
      return;
    this.#exchangeStrike(combat, strikes);
  }

  #syncCombat({ attacker, targets }: Exchange): void {
    const { memory } = this.game;
    memory.w8(COMBAT, attacker.slot);
    memory.w8(COMBAT + 1, targets[0].slot);
    targets.forEach(({ slot }, index) => memory.w8(TARGET_LIST + index, slot));
    memory.w8(TARGET_LIST + targets.length, 0xff);
  }

  #exchangeStrike(combat: Exchange, strikes: PhysicalExchangeStrike[]): void {
    const { memory } = this.game;
    const { attacker, targets } = combat;
    const mode = memory.r8(STRIKES) ? 2 : memory.r32(COUNTER_DEPTH) ? 1 : 0;
    const pending = targets.map((target, index) => {
      memory.w8(COMBAT + 1, target.slot);
      const strike = this.#computeStrike(attacker, target, mode, index === 0);
      if (strike.critical) combat.critical = true;
      const [exp, weapon] = this.#attackReward(
        attacker,
        strike,
        combat.critical,
      );
      combat.exp = Math.max(combat.exp, exp);
      combat.weaponExp += weapon;
      return strike;
    });
    this.#strikeMerit(attacker, mode, combat.critical);
    if (!this.#query(attacker, 0x6e, 0x7d))
      this.#transferDamage(combat, pending);
    memory.w8(COMBAT + 1, targets[0].slot);
    if ((this.game.variables.ev(4087) & 0xff) === 0)
      this.observeMotion?.({
        kind: 'camera',
        cell: attacker.position,
        mode: 'ensure-visible',
      });
    if (
      combat.critical &&
      memory.r8(NO_CRIT_LINE) === 0 &&
      this.rolls.chance(25, 'physical-critical-line')
    )
      this.#criticalDialogue(attacker);
    let pushedPrimary = false;
    for (const [index, strike] of pending.entries()) {
      const { target } = strike;
      memory.w8(COMBAT + 1, target.slot);
      const result = this.#applyStrike(attacker, strike, index === 0);
      strikes.push({
        ...result,
        attacker: attacker.slot,
        target: target.slot,
        mode,
      });
      if (result.damage && target.hp > 0 && memory.r8(ITEM_MODE) === 0) {
        const pushed = this.#knockBack(attacker, target);
        if (index === 0) pushedPrimary = pushed;
        if (pushedPrimary && index !== 0 && index === pending.length - 1) {
          if (
            this.#targetsInRange(attacker).some(
              (unit) => unit.slot === targets[0].slot,
            )
          ) {
            combat.targets = this.#attackTargets(attacker, targets[0]);
            this.#syncCombat(combat);
          } else memory.w8(STRIKES, 1);
        }
      }
      this.#finishTarget(target);
    }
    if (combat.targets.length > targets.length) {
      combat.targets = combat.targets.slice(0, targets.length);
      this.#syncCombat(combat);
    }
    combat.lastStrike = combat.targets.map(
      (target, index) =>
        pending[index] ?? {
          ...NO_DAMAGE,
          target,
          mpDamage: 0,
          critical: false,
        },
    );
  }

  #criticalDialogue(attacker: UnitView): void {
    const speaker = attacker.personId;
    const personal = PERSONAL_CRITICAL_LINES.indexOf(speaker);
    const index =
      personal >= 0
        ? personal
        : PERSONAL_CRITICAL_LINES.length +
          this.game.person(speaker).voice * 3 +
          this.game.random.draw(3, 'physical-critical-line-variant');
    const text = this.rules.texts?.[CRITICAL_LINE_TEXT + index];
    if (!text || !attacker.onMap) return;
    this.observeMotion?.({
      kind: 'critical-dialogue',
      slot: attacker.slot,
      speaker,
      cell: attacker.position,
      text,
      focus: (this.game.variables.ev(4087) & 0xff) === 0,
    });
  }

  #again(combat: Exchange): boolean {
    const { memory } = this.game;
    const {
      attacker: a,
      targets: [d],
    } = combat;
    memory.w8(COMBAT + 1, d.slot);
    combat.critical = false;
    const strikes = memory.r8(STRIKES);
    if (this.#query(a, 0x35, 0x42) && strikes === 0) return true;
    if (memory.r32(COUNTER_DEPTH) || strikes >= 2) return false;
    return this.#rollDouble(a, d);
  }

  #rollDouble(a: UnitView, d: UnitView): boolean {
    const [attack, defense] = this.stats.pair(a, 3, d, 3);
    const rate = this.#query(a, 0x34, 0x42, 1, 1)
      ? 100
      : criticalCurve(defense, attack);
    return this.rolls.roll(rate, a.slot, 0, 'physical-double');
  }

  #counter(
    combat: Pick<Exchange, 'attacker' | 'targets'>,
    strikes: PhysicalExchangeStrike[],
  ): void {
    const { memory } = this.game;
    const {
      attacker: a,
      targets: [d],
    } = combat;
    const depth = memory.r32(COUNTER_DEPTH);
    memory.w8(COMBAT + 1, d.slot);
    if (
      depth < 2 &&
      (depth === 0 || this.#query(d, 0x25, 0x30, 1, 1)) &&
      a.active &&
      d.active &&
      !d.statusTurns(2) &&
      !this.#query(a, 0x26, 0x34, 1, 1)
    ) {
      const spell = this.#castableSpell(d, 0x5f, 0x79);
      const inRange =
        spell === undefined
          ? this.#targetsInRange(d).some(({ slot }) => slot === a.slot)
          : this.#spellInRange(d, a, spell);
      if (inRange) {
        memory.w32(COUNTER_DEPTH, depth + 1);
        memory.w8(COUNTER_FLAG, depth + 1);
        this.movement.face(d, a.position);
        if (
          spell === undefined ||
          !this.strategies?.castAt(d, a, spell).performed
        )
          this.#exchange(d, a, strikes);
      }
    }
    memory.w32(COUNTER_DEPTH, 0);
  }

  #attackReward(
    attacker: UnitView,
    strike: PendingStrike,
    critical: boolean,
  ): [number, number] {
    const { target, damage, mpDamage } = strike;
    const hit = Boolean(damage || mpDamage);
    const exp = this.progression.physicalExp(attacker, target, damage);
    const weapon = this.progression.physicalWeapon(
      attacker,
      target,
      hit,
      critical,
    );
    this.progression.addMerit(attacker, 0);
    strike.armourExp = this.progression.physicalArmour(attacker, target, hit);
    this.progression.addMerit(target, 1);
    if (!hit) this.progression.addMerit(target, 3);
    return [exp, weapon];
  }

  #strikeMerit(
    attacker: UnitView,
    mode: PhysicalStrikeMode,
    critical: boolean,
  ): void {
    if (mode === 2) this.progression.addMerit(attacker, 3);
    if (critical) this.progression.addMerit(attacker, 4);
  }

  #finishTarget(target: UnitView): void {
    target.flags &= ~0x20;
    this.progression.convertMerit(target, [1, 3]);
  }

  #throwItem(user: UnitView, item: EexItem, cell: UnitPosition): boolean {
    const { memory } = this.game;
    const cells = [
      cell,
      ...areaCells(
        memory,
        this.movement.map,
        item.growth ?? 0,
        cell,
        user.position,
      ),
    ];
    const slots = new Set(
      cells.map((position) => this.movement.map.slotAt(position)),
    );
    slots.delete(EMPTY_MAP_CELL);
    const targets = Array.from(slots)
      .map((slot) => this.game.unit(slot))
      .filter((unit) => unit.active);
    if (!targets.length) return false;
    memory.w8(0x500ad7, 1);
    memory.w8(ITEM_MODE, 2);
    try {
      this.movement.face(user, cell);
      const combat: Exchange = {
        attacker: user,
        targets,
        lastStrike: [],
        exp: 0,
        weaponExp: 0,
        critical: false,
      };
      this.#syncCombat(combat);
      const power = itemValue(item);
      combat.lastStrike = targets.map((target) => {
        const distance =
          Math.abs(target.position.x - cell.x) +
          Math.abs(target.position.y - cell.y);
        const raw = distance
          ? Math.max(1, percent(Math.max(50, 100 - 10 * distance), power))
          : power;
        if (target.hp < raw && target.kind > 1) combat.exp += 24;
        const damage = Math.min(target.hp, raw);
        return {
          target,
          damage,
          rawDamage: damage,
          hit: damage !== 0,
          mpDamage: 0,
          critical: false,
        };
      });
      for (const strike of combat.lastStrike)
        combat.exp = Math.max(
          combat.exp,
          this.progression.physicalExp(user, strike.target, strike.damage),
        );
      for (const [index, strike] of combat.lastStrike.entries()) {
        memory.w8(COMBAT + 1, strike.target.slot);
        this.#applyStrike(user, strike, index === 0);
        this.#finishTarget(strike.target);
      }
      this.#postExchange(combat);
      return true;
    } finally {
      memory.w8(ITEM_MODE, 0);
      memory.w8(0x500ad7, 0);
    }
  }

  #postExchange({
    attacker: a,
    targets,
    lastStrike,
    exp,
    weaponExp,
  }: Exchange): void {
    const { memory } = this.game;
    const primaryDamage = memory.r32(PRIMARY_DAMAGE);
    const thrown = memory.r8(ITEM_MODE) === 2;
    let hp = a.hp;
    if (!thrown) {
      const reflected = lastStrike.reduce(
        (total, strike, index) =>
          total +
          (strike.damage
            ? percent(this.#query(targets[index], 0x13, 0x42), strike.damage)
            : 0),
        0,
      );
      const hpAfterReflection =
        a.hp - Math.min(Math.max(a.hp - 1, 0), reflected);
      const drain = this.#forced(0x14) || this.#query(a, 0x14, 0x65);
      hp = drain
        ? Math.min(
            this.#maximum(a, 5),
            hpAfterReflection +
              percent(Math.min(drain & 0xff, 100), primaryDamage),
          )
        : hpAfterReflection;
    }
    this.reportResult(
      a.slot,
      0x100,
      a.hp - hp,
      0,
      a.slot < 16 ? exp : 0,
      weaponExp,
    );
    if (!thrown) {
      a.hp = hp;
      if (this.#query(a, 0x15, 0x5b, 1, 1))
        this.game.gold =
          targets[0].kind < 2
            ? Math.max(0, this.game.gold - primaryDamage)
            : Math.min(999999, this.game.gold + primaryDamage);
    }
    this.progression.gainExp(a, exp);
    this.progression.gainEquipmentExp(a, 0, weaponExp);
    memory.w32(PRIMARY_DAMAGE, 0);
    memory.w8(WALKED, 0);
  }

  #targetsInRange(a: UnitView, anySide = false): UnitView[] {
    return this.#unitsOnCells(a, this.movement.attackRange(a), anySide);
  }

  #unitsOnCells(
    a: UnitView,
    cells: readonly UnitPosition[],
    anySide = false,
  ): UnitView[] {
    const slots = new Set<number>();
    const units: UnitView[] = [];
    for (const cell of cells) {
      const slot = this.movement.map.slotAt(cell);
      if (slot === EMPTY_MAP_CELL || slots.has(slot)) continue;
      slots.add(slot);
      const unit = this.game.unit(slot);
      if (unit.active && (anySide || unit.side !== a.side)) units.push(unit);
    }
    return units;
  }

  physicalAreaCode(a: UnitView): number {
    const { memory, variables } = this.game;
    const person = this.game.person(a.personId);
    let area =
      this.#attackMode() === 2
        ? (this.rules.skills?.[this.#skill()]?.pierce_shape ?? 0)
        : 0;
    area ||= this.movement.effects.itemValue(person, 0x33, 5);
    area ||= memory.r8(0x407881 + person.classId);
    if (variables.ev(4087) === 0 && this.#query(a, 0xa7, 0x57, 3) & 1)
      area = memory.r8(0x45d343 + area);
    return area;
  }

  #attackArea(
    a: UnitView,
    cell: UnitPosition,
    origin = a.position,
  ): UnitPosition[] {
    return areaCells(
      this.game.memory,
      this.movement.map,
      this.physicalAreaCode(a),
      cell,
      origin,
    );
  }

  #attackTargets(a: UnitView, d: UnitView): UnitView[] {
    return [
      d,
      ...this.#unitsOnCells(a, this.#attackArea(a, d.position)).filter(
        (unit) => unit.slot !== d.slot,
      ),
    ];
  }

  #transferDamage(combat: Exchange, pending: PendingStrike[]): void {
    const originalCount = pending.length;
    const targets = combat.targets.slice();
    for (const strike of pending.slice(0, originalCount)) {
      const { target } = strike;
      const rate = this.#query(target, 0x57, 0x73);
      if (!rate || strike.damage < rate) continue;
      let best: UnitView | undefined;
      for (const unit of this.#targetsInRange(target))
        if (unit.slot !== combat.attacker.slot && (!best || unit.hp < best.hp))
          best = unit;
      if (!best) continue;
      const moved = percent(rate, strike.damage);
      strike.damage -= moved;
      const existing = pending.find(
        ({ target: unit }) => unit.slot === best.slot,
      );
      if (existing)
        existing.damage = Math.min(best.hp, existing.damage + moved);
      else {
        const damage = Math.min(best.hp, moved);
        targets.push(best);
        pending.push({
          target: best,
          damage,
          rawDamage: damage,
          hit: false,
          mpDamage: 0,
          critical: false,
        });
      }
    }
    if (targets.length > originalCount) {
      combat.targets = targets;
      this.#syncCombat(combat);
    }
  }

  #followUp(
    a: UnitView,
    d: UnitView,
    strikes: PhysicalExchangeStrike[],
    leadOnly = false,
  ): UnitView {
    const fervent =
      !leadOnly &&
      a.hp > 0 &&
      !a.statusTurns(2) &&
      (this.#forced(0x17) || this.#query(a, 0x17, 0x36) & 0xff);
    const lead = !fervent && d.hp === 0 && this.#query(a, 0x18, 0x36, 1, 1);
    if (!fervent && !lead) return d;
    const kills: UnitView[] = [];
    const survivors: UnitView[] = [];
    for (const unit of this.#targetsInRange(a))
      (unit.hp <= this.previewPhysical(a, unit).damage
        ? kills
        : survivors
      ).push(unit);
    let last = d;
    let count = 0;
    for (const target of [...kills, ...survivors]) {
      if (fervent && target.slot === d.slot) continue;
      this.movement.face(a, target.position);
      this.#exchange(a, target, strikes);
      last = target;
      ++count;
      if (fervent) {
        if ((count >= 2 && this.#skill() !== 0x17) || !a.hp || a.statusTurns(2))
          break;
      } else if (count >= 2 || target.hp > 0) break;
    }
    return fervent ? d : last;
  }

  #support(
    victim: UnitView,
    ally: UnitView,
    kind: 0 | 1,
    strikes: PhysicalExchangeStrike[],
  ): void {
    if (!victim.hp || this.game.variables.ev(4087) & 0xff) return;
    const joiners: UnitView[] = [];
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const unit = this.game.unit(slot);
      if (
        slot === ally.slot ||
        !unit.active ||
        unit.side !== ally.side ||
        unit.statusTurns(2)
      )
        continue;
      const limit =
        (kind ? this.#query(unit, 0x71, 0x58) : this.#query(unit, 0x3b, 0x1f)) &
        0xff;
      if (
        unit.byte(0x23) < limit &&
        this.#targetsInRange(unit, true).some(
          (target) => target.slot === victim.slot,
        )
      )
        joiners.push(unit);
    }
    if (!joiners.length) return;
    this.game.memory.w16(ATTACK_MODE, 0);
    for (const unit of joiners) {
      unit.setByte(0x23, unit.byte(0x23) + 1);
      this.#openingExchange(unit, victim, true, strikes);
      if (!victim.hp) break;
    }
  }

  #knockBack(a: UnitView, d: UnitView): boolean {
    if (!this.#forced(0x16) && !this.#query(a, 0x61, 0x35, 1, 1)) return false;
    const cell = this.#pushCell(d, a.position);
    if (!cell) return false;
    const from = d.position;
    d.position = cell;
    this.movement.face(d, a.position);
    this.observeMotion?.({
      kind: 'walk',
      slot: d.slot,
      from,
      path: [{ cell, facing: d.facing }],
    });
    return true;
  }

  #pushCell(d: UnitView, from: UnitPosition): UnitPosition | undefined {
    const target = d.position;
    const cell = {
      x: target.x + Math.sign(target.x - from.x),
      y: target.y + Math.sign(target.y - from.y),
    };
    if (
      this.#attackMode() === 1 ||
      !d.hp ||
      d.statusTurns(2) ||
      !this.movement.map.inBounds(cell) ||
      this.movement.map.slotAt(cell) !== EMPTY_MAP_CELL ||
      this.movement.terrainProfile(d, this.movement.terrainAt(cell)).cost >=
        0xfe
    )
      return;
    return cell;
  }

  /** Restore HP or MP. The item table uses 0xff for a full refill. */
  heal(unit: UnitView, resource: 'hp' | 'mp', amount: number): number {
    const current = resource === 'hp' ? unit.hp : unit.mp & 0xffff;
    const missing = this.#maximum(unit, resource === 'hp' ? 5 : 6) - current;
    const restored = Math.max(
      0,
      amount === 0xff ? missing : Math.min(amount, missing),
    );
    if (restored) unit[resource] = current + restored;
    return restored;
  }

  inflict(unit: UnitView, mask: number): void {
    for (let status = 0; status < 4; ++status)
      if (mask & (2 << status))
        unit.status |= this.game.memory.r8(STATUS_COUNTERS + status);
  }

  cure(unit: UnitView, mask: number): void {
    for (let status = 0; status < 4; ++status)
      if (mask & (2 << status)) unit.setStatusTurns(status, 0);
  }

  #physicalDamage(
    a: UnitView,
    d: UnitView,
    mode: PhysicalStrikeMode,
    preview: boolean,
  ): PhysicalDamage {
    if (a.personId < 0 || d.personId < 0 || d.byte(4) === 0xff)
      return NO_DAMAGE;
    const execute = this.#query(a, 0x6e, 0x7d);
    let damage: number;
    if (execute && d.hp <= percent(execute, this.#maximum(d, 5))) {
      damage = d.hp;
    } else {
      const forced = this.#forced(0x15);
      const fixed = this.#query(a, 0x16, 0x1f);
      if (forced) damage = percent(forced, this.#maximum(d, 5));
      else if (fixed)
        damage =
          this.game.memory.r8(0x4cb6bf) === 1
            ? fixed
            : percent(fixed, this.#maximum(d, 5));
      else {
        const [attack, defense] = this.stats.pair(a, 0, d, 1);
        if (!preview && !this.rolls.hit(this.physicalHitRate(a, d), d.slot))
          return NO_DAMAGE;
        damage = this.#baseDamage(a, d, attack - defense, mode);
        if (!preview) {
          damage = this.spreadDamage(a, d, damage, 'physical-spread');
          damage = this.doomDamage(a, d, damage, 1);
        }
      }
      const cap = this.#query(d, 0x56, 0x72);
      if (cap) damage = Math.min(cap, damage);
    }
    if (preview && this.#attackMode() === 2) damage += percent(50, damage);
    return { damage: Math.min(damage, d.hp), rawDamage: damage, hit: true };
  }

  #baseDamage(
    a: UnitView,
    d: UnitView,
    difference: number,
    mode: PhysicalStrikeMode,
  ): number {
    const { memory } = this.game;
    const person = this.game.person(a.personId);
    let damage = person.level + memory.r8(0x43bd36);
    const divisor = memory.r8(difference >= 0 ? 0x43bd48 : 0x43bd5c);
    damage = Math.max(damage + Math.trunc(difference / divisor), 1);
    const gallop = this.#query(a, 0x75, 0x4c);
    if (gallop) {
      const move = this.movement.movePoints(d);
      if (((move - gallop) & 0xff) >= 0x80)
        damage += percent((gallop - move) * 5, damage);
    }
    const matchup = Math.max(
      memory.r8(0x4d1a80 + this.#family(a) * 40 + this.#family(d)) +
        this.#query(a, 0x76, 0x4e) -
        this.#query(d, 0x76, 0x4e),
      0,
    );
    if (matchup !== 100) damage = Math.max(percent(matchup, damage), 1);
    if (this.#ranged(a))
      damage = Math.max(
        damage - percent(this.#query(d, 0x22, 0x45), damage),
        1,
      );
    if (this.#forced(0x16) || this.#query(a, 0x61, 0x35, 1, 1)) {
      if (!this.#pushCell(d, this.stats.tile(a, true)))
        damage += percent(memory.r8(0x4110c1), damage);
    } else damage += percent(this.#query(a, 0x62, 0x35, 0), damage);
    damage += percent(this.#query(a, 0x19, 0x5f) * memory.r8(WALKED), damage);
    damage = Math.max(damage - percent(this.#query(d, 0x23, 0x3d), damage), 1);
    if (mode === 0)
      damage += percent(
        this.#query(a, 0x2c, 0x4a) * memory.r8(HITS + a.slot),
        damage,
      );
    else if (!this.#query(a, 0x48, 0x6a, 1, 1))
      damage = Math.max((damage * 3) >> 2, 1);
    return this.stats.directionBonus(a, d, damage);
  }

  #criticalRate(a: UnitView, d: UnitView): number {
    if (this.#attackMode() === 2) return 100;
    const rate = this.physicalCriticalRate(a, d);
    if (rate > 100) return rate;
    return this.rolls.roll(rate, a.slot, 2, 'physical-critical')
      ? rate + 100
      : 0;
  }

  #mitigate(target: UnitView, damage: number, raw: number): [number, number] {
    let mp = target.mp & 0xffff;
    let loss = 0;
    for (let row = 0; row < 5; ++row) {
      if (!this.#query(target, 0xa2 + row, 0x7e, 3)) continue;
      if (mp > percent(50, this.#maximum(target, 6))) {
        --mp;
        ++loss;
      }
      break;
    }
    if (mp && this.#query(target, 0x32, 0x44, 1, 1)) {
      const absorbed =
        damage > mp ? mp : damage < target.hp ? damage : Math.min(raw, mp);
      return [0, loss + Math.min(absorbed, target.hp)];
    }
    if (damage > 1 && this.#query(target, 0x6b, 0x5b, 1, 1)) {
      if (target.ai !== 7) return [1, loss];
      const price = (damage - 1) * 10;
      if (this.game.gold >= price) {
        this.game.gold -= price;
        return [1, loss];
      }
    }
    return [Math.min(damage, target.hp), loss];
  }

  #attackStatuses(a: UnitView, victim: UnitView): boolean {
    // The attribute animation focuses the unit even when its buff stays at zero.
    let loweredBuff = false;
    const lower = (stat: number) => {
      loweredBuff = true;
      victim.setBuff(stat, victim.buff(stat) < 4 ? 0 : 3);
    };
    for (const [stat, effect] of DEBUFF_EFFECTS.entries())
      if (this.#forced(8 + stat) || this.#query(a, 6 + stat, effect, 1, 1))
        lower(stat);
    const count = Math.min(
      (this.#forced(0xe) || this.#query(a, 0xc, 0x5e)) & 0xff,
      6,
    );
    const lowered = new Set<number>();
    while (lowered.size < count) {
      const stat = this.game.random.draw(6, 'physical-random-break');
      if (lowered.has(stat)) continue;
      lowered.add(stat);
      lower(stat);
    }
    for (const [status, effect] of STATUS_EFFECTS.entries()) {
      const guaranteed = this.#forced(15 + status);
      const chance = guaranteed
        ? 0
        : this.#query(a, 0xd + status, effect, 1, status === 2 ? 0 : 1);
      if (
        guaranteed ||
        (chance && this.rolls.chance2(chance & 0xff, 'physical-status'))
      )
        this.inflict(victim, 2 << status);
    }
    if (this.#forced(0x13) || this.#query(a, 0x11, 0x1d, 1, 1)) {
      const level = this.game.memory.r8(
        this.game.person(a.personId).address + 0x2f,
      );
      for (const [scale, base, mask] of RANDOM_STATUS)
        if (this.rolls.chance(level * scale + base, 'physical-random-status'))
          this.inflict(victim, mask);
    }
    return loweredBuff;
  }

  #smash(
    victim: UnitView,
    source: UnitView,
    mask: number,
    value: number,
  ): void {
    if (this.#query(victim, 0x12, 0x2a, 1, 1)) {
      this.inflict(source, mask);
      mask = 0;
    }
    if (victim.hp > 0) {
      this.inflict(victim, mask);
      const damage = percent(Math.min(value & 0xff, 100), victim.hp);
      this.reportResult(victim.slot, 0, damage);
      victim.hp -= damage;
    }
  }

  gainSp(unit: UnitView, damage: number): number {
    const { variables } = this.game;
    if (
      variables.ev(4087) & 0xff ||
      (variables.ev(4059) & 0xff) === 1 ||
      unit.personId > variables.ev(4030) ||
      !damage
    )
      return 0;
    const multiplier = this.#query(unit, 0x24, 0x41) ? 2 : 1;
    const person = this.game.person(unit.personId);
    const gain = Math.min(
      255 - person.sp,
      Math.max(1, Math.trunc((damage * multiplier) / (unit.kind >= 2 ? 2 : 4))),
    );
    person.sp += gain;
    return gain;
  }

  spreadDamage(
    a: UnitView,
    d: UnitView,
    damage: number,
    purpose: string,
  ): number {
    damage = this.#fog(a, d, damage);
    const spread = this.game.random.draw(7, purpose);
    return spread > 2 ? damage + spread - 2 : Math.max(damage - spread, 1);
  }

  doomDamage(a: UnitView, d: UnitView, damage: number, kind: 1 | 2): number {
    if (!(this.#query(a, 0x6f, 0x48, 3) & kind)) return damage;
    const deck = this.rolls.deck(DOOM_CURSOR, 0);
    const { memory } = this.game;
    const rate = Math.trunc(deck / memory.r8(0x424262)) + memory.r8(0x42426a);
    return damage + percent(rate, this.#maximum(d, 5));
  }

  strategyCriticalRate(a: UnitView, d: UnitView): number {
    const [attack, defense] = this.stats.pair(a, 4, d, 4);
    return (
      criticalCurve(defense, attack) +
      (this.#query(a, 0x33, 0x31, 3) & 2 ? 100 : 0)
    );
  }

  #fog(a: UnitView, d: UnitView, damage: number): number {
    const { memory, variables } = this.game;
    if (variables.ev(4087) || memory.r8(0x501bd2) < 2) return damage;
    const playerGroup = (unit: UnitView) => unit.slot < 60 || unit.kind === 5;
    if (playerGroup(a) === playerGroup(d)) return damage;
    const mask = playerGroup(d) ? 0x0e : 0x0d;
    const { x, y } = d.position;
    return memory.r8(0x4934b0 + x + y * this.movement.map.width) & mask
      ? damage
      : percent(80, damage);
  }

  #maximum(unit: UnitView, stat: 5 | 6): number {
    return maximumResource(
      this.game,
      this.game.person(unit.personId),
      this.rules,
      stat,
    );
  }

  #query(
    unit: UnitView,
    skill: number,
    effect: number,
    mode = 1,
    itemAs100 = 0,
  ): number {
    return this.movement.effects.query(unit, skill, effect, mode, itemAs100);
  }

  #attackMode(): number {
    return this.game.memory.r8(ATTACK_MODE);
  }

  #skill(): number {
    return this.game.memory.r8(ATTACK_MODE + 1);
  }

  #forced(skill: number): number {
    return this.#skill() === skill
      ? (this.rules.skills?.[skill]?.value ?? 0)
      : 0;
  }

  #family(unit: UnitView): number {
    return battleFamily(this.game.person(unit.personId).classId);
  }

  #ranged(unit: UnitView): boolean {
    return this.game.memory.r8(0x4d20c0 + 3 * 40 + this.#family(unit)) !== 0;
  }
}
