import { grantTimedSkill } from '../../eex/handlers/extensions';
import type { CampaignState } from '../../state/records/campaign';
import { NO_PERSON, SORTIE_LIST, UNIT_COUNT } from '../../state/records/layout';
import type { UnitPosition, UnitView } from '../../state/records/unit';
import {
  deploySummonedUnit,
  deploymentBaseLevel,
  deploymentEntry,
  maximumResource,
  type DeploymentRules,
} from '../map/deployment';
import { EMPTY_MAP_CELL } from '../map/map';
import { BattleMovement } from '../map/movement';
import { areaCells, rangeCells } from '../map/range';
import { battleFamily, FORCED_MOVE } from '../map/terrain';
import type { ObserveBattleMotion } from '../turns/motion';
import type { ObserveBattleResult } from '../results';
import { BattleActions } from './actions';
import { CombatRolls, hitCurve } from './combat-rolls';
import type { BattleItemController } from './items';
import { findEffectEntry } from './effects';
import { BattleStats, percent } from './stats';
import { battleSkillType, familyBattleSkill, spendBattleSkill } from './skills';

export const STRATEGY_COUNT = 144;
const EXTENSIONS = 0x4d14e0;
const PERSONAL_LEARN = 0x507800;
const ELEMENT_MASKS = [1, 2, 8, 4];
const NO_PICK = [1, 22, 23, 24, 25, 28, 29, 31, 34, 35, 36, 40];
const ALLY_PICK = [13, 14, 15, 16, 17, 18, 19, 20, 21, 33, 37, 38, 39];

const CONTEXT = 0x497af8;
const TOTAL = 0x500c42;
const REPEAT = 0x500c46;
const RESULT_CODES = [
  0x40, 0x40, 0x42, 0x41, 0x46, 0x47, 0x44, 0x45, 0x4a, 0x49, 0x4b, 0x4c, 0xff,
  0x50, 0x51, 0x5a, 0x56, 0x54, 0x55, 0x52, 0x53, 0x59, 0x70, 0x52, 0x51, 0x57,
  0x40, 0, 0xff, 0x5a, 0x48, 0, 0x43, 0x58, 0, 0, 0, 0, 0, 0x5b, 0x5b, 0x40,
  0x40, 0x40, 0x40, 0x40,
];
const BUFF_CODES = [0x1b, 0x1d, 0x17, 0x19, 0x1f, 0x35, 0x37, 0x31, 0x33, 0x30];
const RANDOM_CODES = [0x40, 0x49, 0x4a, 0x4b, 0x4c, 0x48, 0x57, 0x50];

export interface StrategyTargetResult {
  readonly slot: number;
  readonly code: number;
  readonly value: number;
}

export interface StrategyCast {
  readonly performed: boolean;
  readonly block?:
    | StrategyBlock
    | 'inactive'
    | 'missing-target'
    | 'unsupported-handler'
    | 'preempted';
  readonly mpCost: number;
  readonly targets: readonly StrategyTargetResult[];
}

export type StrategySelection =
  | {
      readonly kind: 'move';
      readonly unit: UnitView;
      readonly codes: readonly number[];
      readonly points: number;
    }
  | {
      readonly kind: 'attack';
      readonly unit: UnitView;
      readonly codes: readonly number[];
    };

export type StrategyCastStep = Generator<
  StrategySelection,
  StrategyCast,
  UnitPosition | boolean | undefined
>;

export interface StrategyController extends Pick<
  BattleItemController,
  'itemDuel'
> {
  readonly autoplay?: boolean;
  pickAttack?(
    unit: UnitView,
    codes: readonly number[],
  ): UnitPosition | undefined;
  /** Resolve a move, a choice to stay, or a cancellation. */
  moveSelect?(
    unit: UnitView,
    codes: readonly number[],
    points: number,
  ): boolean;
  scriptedMove?(unit: UnitView, goal: UnitPosition, facing: number): void;
}

export interface StrategyRecord {
  readonly id: number;
  readonly name: string;
  readonly effect: number;
  readonly effect_name: string;
  readonly target: number;
  readonly range: number;
  readonly area: number;
  readonly mp: number;
  readonly anim: number;
  readonly learn_level_by_class: Readonly<Record<string, number>>;
  readonly description: string;
  readonly mimic_pierce: number;
  readonly effect_index: number;
  readonly ai_use_battle: number;
  readonly ai_use_training: number;
  readonly hit_cap: number;
  readonly learn_group: number;
  readonly damage_coef: number;
  readonly damage_kind: number;
  readonly meff: number;
  readonly mcall: number;
}

const EXTENSION_FIELDS = [
  'mimic_pierce',
  'effect_index',
  'ai_use_battle',
  'ai_use_training',
  'hit_cap',
  'learn_group',
  'damage_coef',
  'damage_kind',
  'meff',
  'mcall',
] as const;

export type StrategyPick = 'none' | 'enemy' | 'ally' | 'cell';
export type StrategyBlock =
  | 'unknown-strategy'
  | 'sealed'
  | 'mp'
  | 'map-object-limit'
  | 'gold'
  | 'weather'
  | 'hp'
  | 'required-item'
  | 'no-units-in-range'
  | 'out-of-range'
  | 'occupied'
  | 'empty'
  | 'wrong-side'
  | 'terrain'
  | 'self-target'
  | 'wasted'
  | 'command-target';

export interface StrategyChoice {
  readonly strategy: StrategyRecord;
  readonly mpCost: number;
  readonly menuBlock: StrategyBlock | undefined;
  readonly situationBlock: StrategyBlock | undefined;
}

export interface StrategyPreview extends StrategyChoice {
  readonly pick: StrategyPick;
  readonly range: number;
  readonly area: number;
  readonly cells: readonly UnitPosition[];
  readonly pickerBlock: StrategyBlock | undefined;
  readonly targetBlock: StrategyBlock | undefined;
  readonly targets: readonly {
    readonly slot: number;
    readonly hitRate: number;
  }[];
}

export interface StrategyDamageCache {
  readonly base: Map<number, number>;
  readonly criticalRate: Map<number, number>;
  readonly spiritDifference: Map<number, number>;
}

export class BattleStrategies {
  private readonly stats: BattleStats;
  private readonly rolls: CombatRolls;
  private readonly actions: BattleActions;
  #aiTarget = EMPTY_MAP_CELL;
  #itemValue = 0;

  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
    readonly records: readonly StrategyRecord[],
    private readonly movement = new BattleMovement(game, rules),
    private readonly controller: StrategyController = {},
    private readonly observeMotion?: ObserveBattleMotion,
    observeResult?: ObserveBattleResult,
  ) {
    this.stats = new BattleStats(game, rules, movement);
    this.rolls = new CombatRolls(game);
    this.actions = new BattleActions(
      game,
      rules,
      movement,
      {
        itemDuel: controller.itemDuel,
        canTargetEmpty: (user, id, cell) =>
          this.targetsFor(user, id, cell).length > 0,
        castItem: (user, strategy, target, value) => {
          const previous = this.#itemValue;
          this.#itemValue = value;
          try {
            return this.#resolve(this.#cast(user, strategy, target)).performed;
          } finally {
            this.#itemValue = previous;
          }
        },
      },
      this,
      observeMotion,
      observeResult,
    );
  }

  get items() {
    return this.actions.items;
  }

  record(id: number): StrategyRecord | undefined {
    return this.records[id];
  }

  /** The dispatcher reads these values from memory, including script overrides. */
  extension(id: number, field: (typeof EXTENSION_FIELDS)[number]): number {
    return this.game.memory.r8(
      EXTENSIONS + STRATEGY_COUNT * EXTENSION_FIELDS.indexOf(field) + id,
    );
  }

  selection(
    caster: UnitView,
    mode: 'player' | 'ai' = 'player',
  ): StrategyChoice[] {
    if (caster.personId < 0) return [];
    const known = new Set(this.#learned(caster, false));
    if (mode === 'player' && this.#query(caster, 0x2d, 0x3b, 1, 1)) {
      for (const other of this.movement.effects.neighbours(caster)) {
        for (const id of this.#learned(other, true)) known.add(id);
      }
    }
    return this.records.flatMap((record) =>
      known.has(record.id) && (mode === 'player' || caster.mp >= record.mp)
        ? [this.#choice(caster, record)]
        : [],
    );
  }

  /** Normal MP charge after the caster's MP-saving effect. */
  mpCost(caster: UnitView, id: number): number {
    const cost = this.record(id)?.mp ?? 0;
    const saving = this.#query(caster, 0x2e, 0x39);
    return percent((100 - saving) & 0xff, cost);
  }

  canCast(caster: UnitView, id: number): boolean {
    return !!this.record(id) && this.#menuBlock(caster, id) === undefined;
  }

  situation(caster: UnitView, id: number): StrategyBlock | undefined {
    const strategy = this.record(id);
    if (!strategy) return 'unknown-strategy';
    const { memory, variables } = this.game;
    const { effect } = strategy;
    if ((effect === 34 || effect === 35) && memory.r8(0x501ae1) >= 10)
      return 'map-object-limit';
    if (effect === 35) return this.game.gold < 1000 ? 'gold' : undefined;

    const weather = this.movement.map.weather;
    const ignoreWeather = this.#query(caster, 0x2a, 0x3a, 1, 1) !== 0;
    if (
      (effect === 0 || effect === 34) &&
      weather >= 2 &&
      !ignoreWeather &&
      !(variables.ev(4087) !== 0 && memory.r8(0x500af1) === 0)
    )
      return 'weather';
    const dispatch = this.extension(id, 'effect_index');
    if (effect === 20 && dispatch === 24 && caster.hp < 3) return 'hp';
    if (effect === 25 && caster.personId >= 0) {
      const person = this.game.person(caster.personId);
      const [learn] = this.movement.effects.querySources(
        person.id,
        0x50,
        0x6c,
        3,
        0,
      );
      if ((learn & 0xff) >= 0x80) return;
      if (!this.movement.effects.hasItemEffect(person, 0x3a))
        return 'required-item';
      if (
        !ignoreWeather &&
        ((dispatch === 26 && weather < 2) ||
          (dispatch === 0 && weather !== 0) ||
          (dispatch === 28 && weather !== 1))
      )
        return 'weather';
    }
  }

  pickMode(id: number): StrategyPick {
    const dispatch = this.extension(id, 'effect_index');
    if (NO_PICK.includes(dispatch)) return 'none';
    if (dispatch === 27) return 'cell';
    return ALLY_PICK.includes(dispatch) ? 'ally' : 'enemy';
  }

  rangeCode(caster: UnitView, id: number): number {
    const range = this.record(id)?.range ?? 0xff;
    return (this.#query(caster, 0x5c, 0x76, 3) & 2) !== 0
      ? this.game.memory.r8(0x41ceab + range)
      : range;
  }

  areaCode(caster: UnitView, id: number): number {
    const area = this.record(id)?.area ?? 0;
    const { memory, variables } = this.game;
    if (
      caster.personId < 0 ||
      variables.ev(4087) !== 0 ||
      (this.extension(id, 'mimic_pierce') & 2) === 0
    )
      return area;
    const [pierce] = this.movement.effects.querySources(
      caster.personId,
      0xa8,
      0x57,
      3,
      0,
    );
    return (pierce & 2) !== 0 ? memory.r8(0x45d343 + area) : area;
  }

  aiTargetBlock(
    caster: UnitView,
    target: UnitView,
    id: number,
  ): StrategyBlock | undefined {
    const record = this.record(id);
    if (!record) return 'unknown-strategy';
    const blocked =
      this.situation(caster, id) ?? this.targetBlock(caster, target, id);
    if (blocked) return blocked;
    if (
      record.target < 2 &&
      (target.side === caster.side) !== (record.target === 1)
    )
      return 'wrong-side';
  }

  aiRangeCodes(caster: UnitView, id: number): readonly number[] {
    return id === 0x21
      ? this.movement.attackCodes(caster)
      : [this.rangeCode(caster, id)];
  }

  aiCastLegal(
    caster: UnitView,
    id: number,
    center?: UnitPosition,
    origin = caster.position,
  ): boolean {
    if (
      !this.canCast(caster, id) ||
      this.situation(caster, id) ||
      !this.#supports(id)
    )
      return false;
    const pick = this.pickMode(id);
    if (pick === 'none') return true;
    if (!center) return false;
    if (
      !rangeCells(
        this.game.memory,
        this.movement.map,
        this.aiRangeCodes(caster, id),
        origin,
        pick !== 'enemy',
      ).some(({ x, y }) => x === center.x && y === center.y)
    )
      return false;
    // A hypothetical move claims its destination. At the caster's current
    // position the grid can already belong to another unit.
    const target =
      center.x === origin.x &&
      center.y === origin.y &&
      (origin.x !== caster.position.x || origin.y !== caster.position.y)
        ? caster
        : this.#unitAt(center);
    if (pick === 'cell') return !target;
    return !!target?.active && !this.aiTargetBlock(caster, target, id);
  }

  /** AI damage scoring uses the battle's rolls and the existing strategy context. */
  scoreDamage(
    caster: UnitView,
    target: UnitView,
    id: number,
    hitRate: number,
    cache: StrategyDamageCache,
  ): number {
    const strategy = this.record(id);
    if (!strategy || this.game.memory.r8(0x500ad7) === 1) return -1;
    return this.#damage(caster, target, strategy, false, hitRate, cache);
  }

  targetBlock(
    caster: UnitView,
    target: UnitView,
    id: number,
  ): StrategyBlock | undefined {
    const record = this.record(id);
    if (!record) return 'unknown-strategy';
    const { effect } = record;
    if (!this.#terrainKeeps(caster, target, effect)) return 'terrain';
    if (effect >= 25) return;
    const ai = caster.ai !== 7;
    if (effect === 22) {
      if (target.slot === caster.slot) return 'self-target';
      if (ai && ((target.flags & 6) === 0 || target.kind === 0))
        return 'wasted';
    }
    if (!ai) return;
    switch (effect) {
      case 15:
        if (target.statusTurns(2)) return 'wasted';
        break;
      // The original poison check uses mask 32, outside the four status fields.
      case 17:
        if (target.statusTurns(0)) return 'wasted';
        break;
      case 18:
        if (target.statusTurns(1)) return 'wasted';
        break;
      case 5:
        if (caster.hp === this.#maximum(caster, 5)) return 'wasted';
        break;
      case 6:
        if (caster.mp === this.#maximum(caster, 6)) return 'wasted';
        break;
      case 19:
        if (target.hp === this.#maximum(target, 5)) return 'wasted';
        break;
      case 20:
        if (target.mp === this.#maximum(target, 6)) return 'wasted';
        break;
      case 21:
        if (target.status === 0) return 'wasted';
        break;
    }
  }

  /** Ordered footprint for an already-chosen center, with terrain filtering. */
  targetsFor(
    caster: UnitView,
    id: number,
    center: UnitPosition,
    origin = caster.position,
    primary?: UnitView,
  ): UnitView[] {
    const strategy = this.record(id);
    if (!strategy) return [];
    const dispatch = this.extension(id, 'effect_index');
    if ([22, 31, 34, 35, 36].includes(dispatch)) return [];
    if ([23, 24, 25, 40].includes(dispatch)) return [caster];
    const targets: UnitView[] = [];
    if ([1, 28, 29].includes(dispatch)) {
      for (let slot = dispatch === 28 ? 60 : 0; slot < UNIT_COUNT; ++slot) {
        const target = this.game.unit(slot);
        if (
          target.state === 2 &&
          (dispatch === 28 ||
            (target.side === caster.side) === (dispatch === 29))
        )
          targets.push(target);
      }
    } else {
      primary ??= this.#unitAt(center);
      if (primary) targets.push(primary);
      const area = [26, 27, 37, 38].includes(dispatch)
        ? 0
        : this.areaCode(caster, id);
      if (primary || this.#query(caster, 68, 0x6e, 1, 1)) {
        const allies = this.pickMode(id) === 'ally';
        const mine = this.game.memory.r8(0x500c44) === 1;
        for (const cell of areaCells(
          this.game.memory,
          this.movement.map,
          area,
          center,
          origin,
        )) {
          const target = this.#unitAt(cell);
          if (
            target &&
            target.slot !== primary?.slot &&
            ((!allies && mine) || (target.side === caster.side) === allies)
          )
            targets.push(target);
        }
      }
    }
    return targets.filter((target) =>
      this.#terrainKeeps(caster, target, strategy.effect),
    );
  }

  playerTargets(caster: UnitView, id: number): UnitPosition[] {
    const preview = this.preview(caster, id);
    if (!preview || preview.pickerBlock) return [];
    // Godot's highlight dictionary keeps the first occurrence of each cell.
    const seen = new Set<string>();
    return preview.cells.filter((cell) => {
      const key = `${cell.x},${cell.y}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return this.#playerTargetAllowed(caster, id, cell, preview.pick);
    });
  }

  playerTargetLegal(caster: UnitView, id: number, cell: UnitPosition): boolean {
    return this.playerTargets(caster, id).some(
      ({ x, y }) => cell.x === x && cell.y === y,
    );
  }

  #playerTargetAllowed(
    caster: UnitView,
    id: number,
    cell: UnitPosition,
    pick: StrategyPick,
  ): boolean {
    const unit = this.#unitAt(cell);
    if (pick === 'cell') return !unit;
    if (!unit)
      return (
        this.areaCode(caster, id) !== 0 &&
        this.targetsFor(caster, id, cell).length > 0
      );
    return (
      unit.active &&
      (unit.side === caster.side) === (pick === 'ally') &&
      !this.targetBlock(caster, unit, id) &&
      (this.extension(id, 'effect_index') !== 38 ||
        (unit.ai === 7 && !unit.acted))
    );
  }

  /** Inspect a normal cast without consuming MP, changing context or drawing RNG. */
  preview(
    caster: UnitView,
    id: number,
    center?: UnitPosition,
    origin = caster.position,
  ): StrategyPreview | undefined {
    const record = this.record(id);
    if (!record) return;
    const choice = this.#choice(caster, record);
    const pick = this.pickMode(id);
    const range = this.rangeCode(caster, id);
    const area = this.areaCode(caster, id);
    const cells =
      pick === 'none'
        ? []
        : rangeCells(
            this.game.memory,
            this.movement.map,
            [range],
            origin,
            pick !== 'enemy',
          );
    const pickerBlock =
      pick !== 'none' &&
      !cells.some((cell) => {
        const target = this.#unitAt(cell);
        return (
          target &&
          target.hp > 0 &&
          (target.side === caster.side) === (pick !== 'enemy')
        );
      })
        ? 'no-units-in-range'
        : undefined;
    let targets: UnitView[] = [];
    let targetBlock: StrategyBlock | undefined;
    if (pick === 'none') targets = this.targetsFor(caster, id, origin, origin);
    else if (center) {
      if (!cells.some((cell) => cell.x === center.x && cell.y === center.y))
        targetBlock = 'out-of-range';
      else {
        const primary = this.#unitAt(center);
        if (pick === 'cell') targetBlock = primary ? 'occupied' : undefined;
        else if (
          primary &&
          (primary.side === caster.side) !== (pick === 'ally')
        )
          targetBlock = 'wrong-side';
        else {
          targets = this.targetsFor(caster, id, center, origin);
          const first = primary ?? targets[0];
          targetBlock = first ? this.targetBlock(caster, first, id) : 'empty';
          if (
            !targetBlock &&
            first &&
            this.extension(id, 'effect_index') === 38 &&
            (first.ai !== 7 || first.acted)
          )
            targetBlock = 'command-target';
        }
      }
    }
    return {
      ...choice,
      pick,
      range,
      area,
      cells,
      pickerBlock,
      targetBlock,
      targets: targetBlock
        ? []
        : targets.map((target) => ({
            slot: target.slot,
            hitRate: this.hitRate(caster, target, id),
          })),
    };
  }

  /** Raw strategy hit rating used by handlers that perform a chance roll. */
  hitRate(caster: UnitView, target: UnitView, id: number): number {
    const strategy = this.record(id);
    if (!strategy) return 0;
    const { memory } = this.game;
    if (strategy.effect === 33 && memory.r32(target.address) < 210) return 0;
    if (this.targetBlock(caster, target, id)) return 0;
    if (target.statusTurns(0) && ![10, 31, 53].includes(id)) return 100;
    if (this.#query(caster, 0x1b, 0x1b, 1, 1)) return 100;
    if (strategy.target === 0 && this.#query(target, 0x63, 0x4f, 1, 1))
      return 0;

    const [aSpirit, dSpirit] = this.stats.pair(caster, 2, target, 2);
    const [aMorale, dMorale] = this.stats.pair(caster, 4, target, 4);
    let rate = hitCurve(aSpirit + aMorale, dSpirit + dMorale);
    rate = Math.max(rate - this.#query(target, 0x1d, 0x29), 0);
    rate = Math.min(this.stats.directionBonus(caster, target, rate), 100);
    rate = Math.max(rate - this.#query(target, 0x21, 0x22), 1);

    const cap = this.extension(id, 'hit_cap');
    if (cap === 100 || cap === 1) rate = 100;
    else if (cap >= 5 || cap === 0) rate = percent(cap || 90, rate);
    else if (cap === 3 || cap === 4) {
      const boss = memory.r16(0x492f90 + 0x3d06);
      if (target.slot === 0) rate = 0;
      else if (target.personId === boss) rate = (rate & ~0xff) | (boss & 0xff);
      else rate = percent(cap === 3 ? 34 : 50, rate);
    }
    if (
      strategy.effect === 5 &&
      battleFamily(this.game.person(caster.personId).classId) === 12
    )
      rate = percent(150, rate);
    rate = Math.min(rate + this.#query(caster, 0x1c, 0x26), 100);
    if (this.#query(caster, 0x27, 0x20)) rate = Math.min(rate + 10, 100);
    return Math.min(rate & 0xff, 100);
  }

  rollHit(caster: UnitView, target: UnitView, id: number): boolean {
    return (
      !!this.record(id) &&
      this.rolls.hit(this.hitRate(caster, target, id), target.slot, 3)
    );
  }

  /** IDs with no implemented battle action in the current dispatch table. */
  unsupportedIds(): number[] {
    return this.records
      .filter(({ id }) => !this.#supports(id))
      .map(({ id }) => id);
  }

  #supports(id: number): boolean {
    const handler = this.extension(id, 'effect_index');
    return handler !== 32 || !!this.controller.scriptedMove;
  }

  /** Resolve a strategy selected by the battle controller. */
  cast(caster: UnitView, id: number, center?: UnitPosition): StrategyCast {
    if (caster.ai !== 7)
      this.#aiTarget = center
        ? this.movement.map.slotAt(center)
        : EMPTY_MAP_CELL;
    return this.#resolve(this.#cast(caster, id, center));
  }

  /** Resolve a preset strategy against a unit without spending its normal action. */
  castAt(caster: UnitView, target: UnitView, id: number): StrategyCast {
    return this.#resolve(this.#cast(caster, id, target.position, target));
  }

  castForPlayer(
    caster: UnitView,
    id: number,
    center?: UnitPosition,
  ): StrategyCastStep {
    return this.#cast(caster, id, center, undefined, true);
  }

  #resolve(cast: StrategyCastStep): StrategyCast {
    let step = cast.next();
    while (!step.done) {
      const { unit, codes } = step.value;
      step = cast.next(
        step.value.kind === 'move'
          ? this.controller.moveSelect?.(unit, codes, step.value.points)
          : this.controller.pickAttack?.(unit, codes),
      );
    }
    return step.value;
  }

  *#cast(
    caster: UnitView,
    id: number,
    center?: UnitPosition,
    preset?: UnitView,
    interactive = false,
  ): StrategyCastStep {
    const fail = (block?: StrategyCast['block']): StrategyCast => ({
      performed: false,
      block,
      mpCost: 0,
      targets: [],
    });
    if (!caster.active) return fail('inactive');
    const strategy = this.record(id);
    if (!strategy) return fail('unknown-strategy');
    if (!this.#supports(id)) return fail('unsupported-handler');
    this.#initializeContext(caster, id);
    const menu = this.game.memory.r8(0x500fcc)
      ? undefined
      : this.#menuBlock(caster, id);
    const situation = this.situation(caster, id);
    const handler = this.extension(id, 'effect_index');
    const { memory, variables } = this.game;
    if (handler >= RESULT_CODES.length) {
      this.#prepareCast(strategy, handler, preset?.slot ?? 0xff);
      this.#resetCastTotals();
      return fail(menu ?? situation);
    }
    if (menu || situation) return fail(menu ?? situation);
    this.#prepareCast(strategy, handler, preset?.slot ?? 0xff);
    const pick = this.pickMode(id);
    let primary: UnitView | undefined;
    let targets: UnitView[];
    if (pick === 'none') {
      targets = this.targetsFor(caster, id, caster.position);
    } else if (pick === 'cell') {
      if (!center) return fail('missing-target');
      if (!this.movement.map.inBounds(center)) return fail('out-of-range');
      if (this.#unitAt(center)) return fail('occupied');
      targets = [];
    } else {
      if (!center) return fail('missing-target');
      if ((variables.ev(4087) & 0xff) !== 0 && handler !== 12) {
        primary = this.game.unit(
          pick === 'enemy'
            ? caster.slot === 60
              ? 0
              : 60
            : caster.slot === 60
              ? 60
              : 0,
        );
        center = primary.position;
      } else if (preset) {
        primary = preset;
        if (!primary.onMap) return fail('empty');
      } else {
        primary = this.#unitAt(center);
        if (caster.ai !== 7 && id === 0x21) {
          if (!this.aiCastLegal(caster, id, center))
            return fail('out-of-range');
        } else {
          const block = this.preview(caster, id, center)?.targetBlock;
          if (block === 'out-of-range' || block === 'wrong-side') {
            this.#resetCastTotals();
            return fail(block);
          }
        }
      }
      targets = this.targetsFor(caster, id, center, caster.position, primary);
      const checked = primary ?? targets[0];
      if (!checked) {
        this.#resetCastTotals();
        return fail('empty');
      }
      // AI scoring uses this slot even when target validation rejects the cast.
      memory.w8(CONTEXT + 0xc, checked.slot);
      const invalid = this.targetBlock(caster, checked, id);
      if (invalid) {
        this.#resetCastTotals();
        return fail(invalid);
      }
      if (
        !preset &&
        primary &&
        handler !== 12 &&
        strategy.target === 0 &&
        (variables.ev(4087) & 0xff) !== 1 &&
        primary.hp &&
        !primary.statusTurns(2)
      ) {
        const early = this.#query(primary, 0x5e, 0x78, 1, 0);
        const earlyId = (early - 1) & 0xff;
        const resolved = this.record(earlyId);
        if (
          early &&
          resolved &&
          rangeCells(
            memory,
            this.movement.map,
            [this.rangeCode(primary, earlyId)],
            primary.position,
            false,
          ).some(
            (cell) =>
              cell.x === caster.position.x && cell.y === caster.position.y,
          ) &&
          this.canCast(primary, earlyId)
        ) {
          const reaction = this.castAt(primary, caster, earlyId);
          if (
            reaction.performed &&
            (!caster.hp || caster.statusTurns(2) || !this.canCast(caster, id))
          ) {
            caster.flags |= 6;
            // The interrupted dispatcher finishes the reaction's shared context again.
            this.#finishCast(primary, resolved, 0, this.#contextResults());
            memory.w8(0x501bf9, 2);
            return {
              performed: true,
              block: 'preempted',
              mpCost: 0,
              targets: reaction.targets,
            };
          }
        }
        targets = this.targetsFor(caster, id, center);
      }
    }
    if ([23, 24, 25, 40].includes(handler)) {
      const invalid = this.targetBlock(caster, caster, id);
      if (invalid) return fail(invalid);
    }
    // The native picker resets its context after checking a chosen unit.
    // Command restores the preset byte it saved before opening the picker.
    const pickedUnit =
      primary &&
      handler !== 12 &&
      handler !== 38 &&
      (variables.ev(4087) & 0xff) !== 1;
    this.#initializeContext(caster, id);
    this.#prepareCast(
      strategy,
      handler,
      preset?.slot ?? (pickedUnit ? 0 : 0xff),
    );
    if (
      handler === 1 &&
      !targets.length &&
      !Array.from({ length: UNIT_COUNT }, (_, slot) =>
        this.game.unit(slot),
      ).some((unit) => unit.state === 2 && unit.side !== caster.side)
    ) {
      this.#strategyIntro(caster, strategy.name, caster.position);
      return fail();
    }
    if (handler === 24)
      memory.w32(CONTEXT + 0x10c, Math.min(caster.hp - 1, 50));
    const passes: StrategyTargetResult[] = [];
    let total = 0;
    let latest: StrategyTargetResult[] = [];
    let finishingCaster = caster;
    let finishingStrategy: StrategyRecord | undefined = strategy;
    if ([31, 34, 35, 36, 38].includes(handler)) {
      const performed =
        handler === 36
          ? this.#summon(caster, strategy)
          : yield* this.#controllerCast(
              caster,
              strategy,
              handler,
              interactive,
              primary ?? targets[0],
            );
      if (!performed) {
        this.#resetCastTotals();
        return fail(handler === 38 ? 'command-target' : undefined);
      }
      const current = memory.r8(CONTEXT + 0xc);
      if (handler === 34) {
        // Combo attacks can leave a nested strategy in the shared context.
        finishingCaster = this.game.unit(memory.r8(CONTEXT + 1));
        finishingStrategy = this.record(memory.r8(CONTEXT));
        latest = this.#contextResults();
      } else {
        this.#castReward(
          caster,
          strategy,
          current === EMPTY_MAP_CELL ? undefined : this.game.unit(current),
          0,
          handler === 38 ? 0 : undefined,
        );
        const slot = memory.r8(CONTEXT + 0xd);
        if (slot !== EMPTY_MAP_CELL)
          latest = [
            {
              slot,
              code: memory.r8(CONTEXT + 0x401),
              value: memory.r32(CONTEXT + 0x108) | 0,
            },
          ];
      }
    } else if (handler === 27 && center) {
      this.movement.face(caster, center);
      this.#strategyName(caster, strategy.name);
      this.#placeObject(caster, strategy, center);
      memory.w8(CONTEXT + 0xc, caster.slot);
      memory.w8(CONTEXT + 0xd, caster.slot);
      this.#castReward(caster, strategy, caster, 0);
    } else if (handler === 22) {
      if (memory.r8(0x501a75) === 0) {
        if (memory.r8(0x500e9b) !== 1)
          this.#strategyIntro(caster, strategy.name);
        this.#writeAnimationContext(caster.position);
      }
      this.#changeWeather(id);
      this.#castReward(
        caster,
        strategy,
        undefined,
        memory.r32(CONTEXT + 0x108),
      );
    } else if (handler === 37) {
      const target = targets[0];
      this.movement.face(caster, target.position);
      this.#strategyIntro(caster, strategy.name, target.position);
      const position = caster.position;
      caster.position = target.position;
      target.position = position;
      this.movement.map.rebuildOccupancy();
      latest = [{ slot: target.slot, code: 0, value: 0 }];
      passes.push(...latest);
      this.#writeResults(latest);
      memory.w8(CONTEXT + 0xc, target.slot);
      this.#castReward(caster, strategy, target, 0, 0);
    } else if (handler === 26 && center) {
      latest = this.#orbs(caster, strategy, center, passes);
      if (!passes.length) return fail();
    } else {
      const generic = this.#genericHandler(handler);
      const selfBuff = [23, 25, 40].includes(handler);
      for (let pass = 0; pass < 2; ++pass) {
        memory.w8(CONTEXT + 0xd, targets[0]?.slot ?? 0xff);
        latest = targets.map((target, index) => {
          memory.w8(CONTEXT + 0xc, target.slot);
          const result = this.#targetResult(
            caster,
            target,
            strategy,
            handler,
            index,
          );
          memory.w8(CONTEXT + 0x401 + index, result.code);
          if (!selfBuff)
            this.#castReward(
              caster,
              strategy,
              target,
              result.value,
              handler === 24 ? undefined : index,
            );
          return result;
        });
        const armour = new Map(
          latest.map(({ slot }, index) => [
            slot,
            memory.r8(CONTEXT + 0x50a + (index < 0x42 ? index : 0)),
          ]),
        );
        if (handler !== 29)
          latest = [
            ...latest.slice(0, 1),
            ...latest.slice(1).sort((a, b) => {
              const ap = this.game.unit(a.slot).position;
              const bp = this.game.unit(b.slot).position;
              return ap.y - bp.y || ap.x - bp.x;
            }),
          ];
        if (!selfBuff && handler !== 24)
          latest
            .slice(0, 0x42)
            .forEach(({ slot }, index) =>
              memory.w8(CONTEXT + 0x50a + index, armour.get(slot) ?? 0),
            );
        this.#applyResults(caster, strategy, handler, latest);
        if (selfBuff)
          this.#castReward(caster, strategy, caster, latest[0]?.value ?? 0);
        targets = latest.map(({ slot }) => this.game.unit(slot));
        passes.push(...latest);
        if (!generic) break;
        total += latest.reduce((sum, result) => sum + result.value, 0);
        if (memory.r8(REPEAT) || !this.#query(caster, 0x3a, 0x3b, 1, 1)) break;
        memory.w8(REPEAT, 1);
      }
    }
    if ([22, 27, 31, 34, 35, 36, 37, 38].includes(handler))
      this.presentCast(caster, strategy, handler, latest, center);
    let cost = 0;
    if (finishingCaster.onMap && finishingStrategy)
      cost = this.#finishCast(
        finishingCaster,
        finishingStrategy,
        total,
        latest,
      );
    else {
      memory.w32(CONTEXT + 0x550, 1);
      this.#resetCastTotals();
    }
    if (!preset) {
      memory.w8(0x501bf9, 2);
      caster.flags |= 6;
    }
    return { performed: true, mpCost: cost, targets: passes };
  }

  #contextResults(): StrategyTargetResult[] {
    const { memory } = this.game;
    const results: StrategyTargetResult[] = [];
    for (let index = 0; index < 0xfb; ++index) {
      const slot = memory.r8(CONTEXT + 0xd + index);
      if (slot === EMPTY_MAP_CELL) break;
      results.push({
        slot,
        value: memory.r32(CONTEXT + 0x108 + index * 4) | 0,
        code: memory.r8(CONTEXT + 0x401 + index),
      });
    }
    return results;
  }

  *#controllerCast(
    caster: UnitView,
    strategy: StrategyRecord,
    handler: number,
    interactive: boolean,
    target?: UnitView,
  ): Generator<StrategySelection, boolean, UnitPosition | boolean | undefined> {
    const { memory } = this.game;
    if (handler === 38) {
      if (!target) return false;
      memory.w8(CONTEXT + 0xc, target.slot);
      if (target.ai !== 7 || target.acted) return false;
      const saved = memory.slice(CONTEXT, 16);
      memory.w8(CONTEXT + 0xd, target.slot);
      this.movement.face(caster, target.position);
      this.#strategyIntro(caster, strategy.name, target.position);
      yield* this.#moveSelect(target, [], 0);
      target.flags &= ~4;
      yield* this.#attackStep(target, interactive);
      memory.write(CONTEXT, saved);
      memory.w8(CONTEXT + 0x54c, 1);
      return true;
    }
    if (handler === 34) {
      this.#strategyName(caster, strategy.name);
      const steps = this.game.random.draw(3, 'strategy-combo-count') + 2;
      const saved = this.#aiTarget;
      let performed = false;
      for (let step = 0; step < steps; ++step) {
        const attacked = yield* this.#attackStep(caster, interactive);
        this.#aiTarget = saved;
        if (!attacked) break;
        performed = true;
        if (!caster.hp || caster.statusTurns(2)) {
          if (!caster.hp) this.actions.postAction();
          break;
        }
      }
      if (!performed) return false;
    } else {
      const teleport = handler === 35;
      if (teleport) memory.w8(FORCED_MOVE, 1);
      try {
        if (
          !(yield* this.#moveSelect(
            caster,
            [0x0b, 0xff, 0xff, 0xff],
            teleport ? 0xff : 0,
          ))
        )
          return false;
      } finally {
        memory.w8(FORCED_MOVE, 0);
      }
    }
    const contextCaster = memory.r8(CONTEXT + 1);
    memory.w8(CONTEXT + 0xc, contextCaster);
    memory.w8(CONTEXT + 0xd, contextCaster);
    return true;
  }

  #summon(caster: UnitView, strategy: StrategyRecord): boolean {
    const { memory, variables } = this.game;
    for (let slot = 0; slot < 20; ++slot)
      memory.w16(SORTIE_LIST + 2 * slot, memory.r16(deploymentEntry(slot)));
    const level = deploymentBaseLevel(this.game);
    const person = 0x300 | this.extension(strategy.id, 'damage_coef');
    const kind = caster.kind || 1;
    const first = kind === 1 ? 20 : 60;
    const end = kind === 1 ? 60 : UNIT_COUNT;
    const ai = kind === 1 ? strategy.target * 6 + 1 : 1;
    const allowReuse = (variables.ev(4080) & 0xff) === 0;
    let made = 0;
    let run = 1;
    while (made < strategy.area) {
      let slot = first;
      for (; slot < end; ++slot) {
        const id = memory.r16(deploymentEntry(slot));
        if (id === person) {
          if (allowReuse && !this.game.unit(slot).onMap) break;
          if (strategy.range * strategy.area <= run) {
            slot = end;
            break;
          }
          ++run;
        } else {
          run = 1;
          if (id === NO_PERSON) break;
        }
      }
      if (slot === end) break;
      if (!made) this.#strategyName(caster, strategy.name);
      const entry = deploymentEntry(slot);
      memory.w32(entry, person);
      memory.w8(entry + 2, 2);
      memory.w16(entry + 3, level);
      memory.w8(entry + 5, 0);
      memory.w32(entry + 8, memory.r8(0x4736e8 + kind));
      memory.w32(entry + 0xc, ai);
      deploySummonedUnit(
        this.game,
        this.rules,
        this.movement,
        slot,
        caster.position,
      );
      ++made;
    }
    if (!made) return false;
    memory.w8(CONTEXT + 0xc, caster.slot);
    memory.w8(CONTEXT + 0xd, caster.slot);
    return true;
  }

  *#moveSelect(
    unit: UnitView,
    codes: readonly number[],
    points: number,
  ): Generator<StrategySelection, boolean, UnitPosition | boolean | undefined> {
    if (unit.ai !== 7 || this.controller.autoplay) return false;
    return (yield { kind: 'move', unit, codes, points }) === true;
  }

  *#attackStep(
    attacker: UnitView,
    interactive: boolean,
  ): Generator<StrategySelection, boolean, UnitPosition | boolean | undefined> {
    if (!attacker.active) return false;
    let target: UnitView | undefined;
    if (
      attacker.ai === 7 &&
      !this.controller.autoplay &&
      (interactive || this.controller.pickAttack)
    ) {
      const cell = yield {
        kind: 'attack',
        unit: attacker,
        codes: this.movement.attackCodes(attacker),
      };
      if (typeof cell === 'object')
        target = this.actions.attackTargetAt(attacker, cell);
    } else {
      const candidates = this.actions.attackCandidates(attacker);
      target =
        candidates.find(({ slot }) => slot === this.#aiTarget) ??
        candidates.at(-1);
    }
    if (!target) return false;
    this.actions.attackCommand(attacker, target);
    return true;
  }

  #prepareCast(
    strategy: StrategyRecord,
    handler: number,
    preset: number,
  ): void {
    const { memory } = this.game;
    memory.w8(CONTEXT + 2, preset);
    if (![27, 31, 34, 35, 36, 37, 38].includes(handler))
      memory.w8(CONTEXT + 0x400, RESULT_CODES[handler] ?? 0);
    const mcall = this.extension(strategy.id, 'mcall');
    memory.w32(
      CONTEXT + 0x554,
      Number(strategy.effect !== 43 && mcall >= 100 && mcall !== 0xff),
    );
  }

  #initializeContext(caster: UnitView, id: number): void {
    const { memory } = this.game;
    memory.w8(CONTEXT, id);
    memory.w32(CONTEXT + 1, caster.slot);
    memory.w32(CONTEXT + 4, Math.max(0, caster.personId));
    memory.w32(CONTEXT + 8, caster.slot);
    memory.w8(CONTEXT + 0xc, 0xff);
    memory.fill(CONTEXT + 0xd, 0xfb, 0xff);
    memory.w8(CONTEXT + 0x4fb, this.rangeCode(caster, id));
    memory.w8(CONTEXT + 0x4fc, this.areaCode(caster, id));
    memory.w32(CONTEXT + 0x502, 0);
    memory.w32(CONTEXT + 0x506, 0);
    memory.w32(CONTEXT + 0x54c, Number(caster.kind === 0 || caster.ai === 7));
    memory.w32(CONTEXT + 0x550, 0);
  }

  canUseFamilySpecial(unit: UnitView): boolean {
    return (
      unit.active &&
      (this.game.variables.ev(4087) & 0xff) === 0 &&
      battleSkillType(this.game, unit, this.rules.skills) === 2
    );
  }

  familySpecial(unit: UnitView): boolean {
    if (!this.canUseFamilySpecial(unit)) return false;
    const { memory, random } = this.game;
    const familySkill = familyBattleSkill(this.game, unit);
    const index =
      familySkill <= 9 ? familySkill - 1 : random.draw(8, 'family-special');
    const heal = this.record(0x3b);
    this.#initializeContext(unit, 0x3b);
    memory.w8(0x500c41, index);
    unit.facing = 2;
    this.#strategyName(
      unit,
      this.rules.skills?.[0x50 + index]?.name ?? '',
      true,
    );
    const friendly = index !== 2 && index !== 5;
    let caster = unit;
    let targets: UnitView[];
    let motionTargets: StrategyTargetResult[];
    if (index === 3) {
      caster = this.game.unit(60);
      this.#initializeContext(caster, 0);
      targets = this.#familyPoisonTargets(unit);
      motionTargets = targets.map(({ slot }) => ({
        slot,
        code: 0x40,
        value: 0,
      }));
    } else if (index === 7) {
      motionTargets = this.#familyXuanwu(unit);
      targets = motionTargets.map(({ slot }) => this.game.unit(slot));
    } else {
      const global = unit.kind >= 2;
      targets = this.#familyRange(unit, global ? 10 : 12, friendly);
      if (global && friendly) targets.shift();
      if (index === 8)
        targets = targets.filter((target) => target.slot !== unit.slot);
      const healing = index === 0 || index === 6;
      const values = healing
        ? targets.map((target, k) => {
            memory.w8(CONTEXT + 0xc, target.slot);
            const value = heal
              ? -this.#heal(
                  unit,
                  target,
                  heal,
                  this.extension(0x3b, 'effect_index'),
                )
              : 0;
            memory.w32(CONTEXT + 0x108 + 4 * k, value);
            return value;
          })
        : [];
      const code = friendly ? 0x50 : 0x40;
      memory.w8(CONTEXT + 0x400, code);
      for (const [k, target] of targets.entries()) {
        if (healing) {
          memory.w8(CONTEXT + 0xc, target.slot);
          target.hp -= values[k];
          target.status = 0;
          if (index === 6) {
            target.setBuff(5, 6);
            const maximum = this.#maximum(target, 6);
            target.mp = Math.min(maximum, target.mp + percent(50, maximum));
          }
        } else if (index === 1 || index === 2) {
          memory.w8(CONTEXT + 0xc, target.slot);
          for (let stat = 0; stat < 5; ++stat)
            target.setBuff(stat, index === 1 ? 6 : 0);
        } else if (index === 4 || index === 5)
          this.#buffs(target, index === 4 ? 5 : 0, 1);
        else target.flags &= ~6;
        memory.w8(CONTEXT + 0xd + k, target.slot);
        memory.w8(CONTEXT + 0x401 + k, code);
      }
      motionTargets = targets.map(({ slot }, k) => ({
        slot,
        code,
        value: values[k] ?? 0,
      }));
    }
    if (unit.ai === 7) this.#presentFamilySpecial(unit, index, motionTargets);
    const playerTargets =
      index === 3 ? unit.side !== 1 : index !== 7 && friendly === unit.kind < 2;
    unit.flags |= 6;
    this.#familyReward(caster, targets, playerTargets);
    memory.w8(0x501bf9, 5);
    spendBattleSkill(this.game, unit, this.rules.skills?.[0x4f + familySkill]);
    return true;
  }

  #presentFamilySpecial(
    unit: UnitView,
    index: number,
    results: readonly StrategyTargetResult[],
  ): void {
    const { memory, variables } = this.game;
    if (!this.observeMotion || memory.r8(0x501a75)) return;
    const effects = [10, 0x11, 0x12, 0x31, 0x11, 0x12, 10, 0xff, 0x1d];
    const followup = [0xff, 0x26, 0x27, 0xff, 0x26, 0x27, 0xff, 0xff, 0x2c];
    const mcall = index === 7 ? this.extension(0x33, 'mcall') : 0xff;
    const meff =
      index === 7 && mcall !== 0xff
        ? this.extension(0x33, 'meff')
        : index === 3 && (variables.ev(4043) || !results.length)
          ? 0xff
          : effects[index];
    this.observeMotion({
      kind: 'strategy',
      caster: { slot: unit.slot, cell: unit.position, facing: unit.facing },
      cell: unit.position,
      meff,
      followupMeff: followup[index],
      mcall: mcall >= 100 && mcall !== 0xff ? mcall % 100 : 0xff,
      targets: results.map(({ slot, value, code }) => ({
        slot,
        cell: this.game.unit(slot).position,
        value,
        code,
        mp: false,
      })),
    });
  }

  applySpecialBuff(unit: UnitView): void {
    this.#initializeContext(unit, 0x57);
    const { memory } = this.game;
    const strategy = this.record(0x57);
    const value = memory.r32(CONTEXT + 0x108) | 0;
    if (strategy)
      this.#applyResults(unit, strategy, this.extension(0x57, 'effect_index'), [
        { slot: unit.slot, code: 0x57, value },
      ]);
    else this.#buffs(unit, 5, 4);
  }

  turnAuras(unit: UnitView): void {
    const { memory } = this.game;
    const { effects } = this.movement;
    let buffs = 0;
    for (let stat = 0; stat < 6; ++stat)
      buffs |= effects.query(unit, 0x97 + stat, 0x7f, 3, 0);
    // The aura dispatcher initializes the shared strategy context for all six
    // buff slots when any buff aura is active, including empty trailing slots.
    if (buffs) {
      for (let stat = 0; stat < 6; ++stat) {
        this.#initializeContext(unit, 0x43);
        if (!(buffs & (1 << stat))) continue;
        memory.w8(CONTEXT + 0x400, 0x50);
        const targets = this.#familyRange(unit, 1, true).filter(
          (target) => target.slot !== unit.slot,
        );
        for (const [index, target] of targets.entries()) {
          memory.w8(CONTEXT + 0xc, target.slot);
          memory.w8(CONTEXT + 0xd + index, target.slot);
          memory.w8(CONTEXT + 0x401 + index, 0x50);
          target.setBuff(stat, 6);
        }
      }
    }
    const auraEffects = [0x52, 0x53, 0, 0];
    for (const [kind, effect] of auraEffects.entries()) {
      const power = effects.query(unit, 0x65 + kind, effect, 0, 0) & 0xff;
      if (!power) continue;
      this.#initializeContext(unit, 0x43);
      const code = [0x50, 0x51, 0x52, 0x40][kind];
      memory.w8(CONTEXT + 0x400, code);
      const targets = this.#familyRange(unit, 1, kind !== 3).filter(
        (target) => target.slot !== unit.slot,
      );
      this.#writeResults(
        targets.map((target) => {
          let value: number;
          if (kind === 0) {
            const max = this.#maximum(target, 5);
            value = -Math.min(max - target.hp, percent(power, max));
            memory.w8(CONTEXT + 0xc, target.slot);
            target.hp -= value;
          } else if (kind === 1) {
            const max = this.#maximum(target, 6);
            const gain =
              power > 100
                ? Math.trunc((this.game.person(unit.personId).level + 10) / 10)
                : percent(power, max);
            value = -Math.min(max - target.mp, gain);
            target.mp -= value;
          } else if (kind === 2) {
            const person = this.game.person(target.personId);
            value = -Math.min(power, 255 - person.sp);
            person.sp -= value;
          } else {
            value = Math.min(
              target.hp - 1,
              Math.max(1, percent(power, this.#maximum(target, 5))),
            );
            target.hp -= value;
          }
          return { slot: target.slot, code, value };
        }),
      );
    }
  }

  #familyRange(unit: UnitView, code: number, friendly: boolean): UnitView[] {
    const { map } = this.movement;
    const cells = rangeCells(
      this.game.memory,
      map,
      [code],
      unit.position,
      friendly,
    );
    const slots = new Set(cells.map((cell) => map.slotAt(cell)));
    slots.delete(EMPTY_MAP_CELL);
    return Array.from(slots)
      .map((slot) => this.game.unit(slot))
      .filter(
        (target) => target.hp && (target.side === unit.side) === friendly,
      );
  }

  #familyPoisonTargets(unit: UnitView): UnitView[] {
    const { map } = this.movement;
    const { memory, variables } = this.game;
    const targets: UnitView[] = [];
    for (let y = 0; y <= map.width; ++y)
      for (let x = 0; x <= map.height; ++x) {
        const target = this.#unitAt({ x, y });
        if (!target?.onMap) continue;
        let kind = target.slot < 20 ? 0 : target.slot < 60 ? 1 : target.kind;
        const converted = memory.r8(0x501ad8 + target.slot) !== 0;
        if (target.slot >= 60) {
          if (kind === 5 && !converted) kind = 2;
          else if (kind === 3 || (kind === 6 && !converted))
            kind = 3 + Number((variables.ev(4053) & 0xff) !== 0);
        }
        if (kind > 3) --kind;
        if (unit.side === 1 ? kind !== 2 && kind !== 3 : kind >= 2) continue;
        memory.w8(CONTEXT + 0xd + targets.length, target.slot);
        targets.push(target);
        this.actions.inflict(target, 0x16);
      }
    return targets;
  }

  #familyXuanwu(caster: UnitView): StrategyTargetResult[] {
    const strategy = this.record(0x33);
    if (!strategy) return [];
    const { memory, random } = this.game;
    memory.w8(CONTEXT, strategy.id);
    memory.w8(CONTEXT + 0x400, 0xff);
    const results: StrategyTargetResult[] = [];
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const target = this.game.unit(slot);
      if (!target.onMap || !this.#terrainKeeps(caster, target, strategy.effect))
        continue;
      memory.w8(CONTEXT + 0xc, slot);
      const ally = caster.side === target.side;
      if (ally) target.status = 0;
      const code = ally
        ? 0x57
        : RANDOM_CODES[1 + random.draw(5, 'strategy-xuanwu')];
      const k = results.length;
      const value = memory.r32(CONTEXT + 0x108 + k * 4) | 0;
      this.#castReward(caster, strategy, target, value, k);
      results.push({ slot, code, value });
    }
    const first = results[0] ? this.game.unit(results[0].slot) : caster;
    if (!memory.r8(0x501a75)) this.#writeAnimationContext(first.position);
    const sorted = [
      ...results.slice(0, 1),
      ...results.slice(1).sort((a, b) => {
        const ap = this.game.unit(a.slot).position;
        const bp = this.game.unit(b.slot).position;
        return ap.y - bp.y || ap.x - bp.x;
      }),
    ];
    this.#writeResults(sorted);
    for (const { slot, code } of sorted) {
      const target = this.game.unit(slot);
      if (code === 0x57) this.#buffs(target, 5, 5);
      else if (code === 0x48) this.#buffs(target, 0, 4);
      else this.actions.inflict(target, [8, 0x10, 2, 4][code - 0x49]);
    }
    return sorted;
  }

  #familyReward(
    caster: UnitView,
    targets: readonly UnitView[],
    playerTargets: boolean,
  ): void {
    const { memory } = this.game;
    const progression = this.actions.progression;
    const strategy = this.record(memory.r8(CONTEXT));
    if (!strategy || caster.personId < 0) return;
    const earns = memory.r32(CONTEXT + 0x54c) !== 0;
    for (const [index, target] of targets.entries()) {
      if (
        playerTargets
          ? target.kind >= 2
          : target.kind < 2 || target.kind >= 0x80
      )
        continue;
      memory.w8(CONTEXT + 0xc, target.slot);
      const value = memory.r32(CONTEXT + 0x108 + 4 * index) | 0;
      const exp = progression.strategyExp(
        caster,
        target,
        strategy.target,
        this.extension(strategy.id, 'damage_kind'),
        value,
        earns,
      );
      const weapon = progression.strategyWeapon(
        caster,
        target,
        strategy.target,
        earns,
      );
      memory.w32(CONTEXT + 0x502, Math.max(exp, memory.r32(CONTEXT + 0x502)));
      memory.w32(
        CONTEXT + 0x506,
        Math.max(weapon, memory.r32(CONTEXT + 0x506)),
      );
    }
    progression.gainExp(caster, memory.r32(CONTEXT + 0x502));
    progression.gainEquipmentExp(caster, 0, memory.r32(CONTEXT + 0x506));
  }

  scriptedCast(id: number, power: number, targets: readonly UnitView[]): void {
    const { memory } = this.game;
    this.#initializeContext(this.game.unit(60), id);
    const kind = power < 0 ? 0x40 : 0x50;
    if (power) memory.w8(CONTEXT + 0x400, kind);
    targets.forEach((target, index) => {
      memory.w8(CONTEXT + 0xd + index, target.slot);
      if (!power) return;
      const before = target.hp;
      const max = this.#maximum(target, 5);
      target.hp = Math.max(1, Math.min(max, before + power));
      memory.w32(CONTEXT + 0x108 + 4 * index, before - target.hp);
      memory.w8(CONTEXT + 0x401 + index, kind);
    });
  }

  #genericHandler(handler: number): boolean {
    return (
      handler === 0 ||
      handler === 3 ||
      handler === 15 ||
      (handler >= 8 && handler <= 11) ||
      handler >= 41
    );
  }

  #targetResult(
    caster: UnitView,
    target: UnitView,
    strategy: StrategyRecord,
    handler: number,
    index: number,
  ): StrategyTargetResult {
    const { id } = strategy;
    let code = RESULT_CODES[handler];
    let value = 0;
    if (handler === 12) {
      const roll = this.game.random.draw(8, 'strategy-eight-formations');
      code = RANDOM_CODES[roll];
      if (roll < 2) {
        const damage = this.record(roll === 0 ? 54 : 46);
        if (damage) value = this.#damage(caster, target, damage, false);
      } else if (roll === 7)
        value = -this.#heal(caster, target, strategy, handler);
      else value = this.game.memory.r32(CONTEXT + 0x108 + index * 4) | 0;
    } else if (handler === 28) {
      if (caster.side === target.side) {
        target.status = 0;
        code = 0x57;
      } else
        code = RANDOM_CODES[1 + this.game.random.draw(5, 'strategy-xuanwu')];
      value = this.game.memory.r32(CONTEXT + 0x108 + index * 4) | 0;
    } else if (handler === 13 || handler === 14 || handler === 29) {
      value = -this.#heal(caster, target, strategy, handler);
      if (handler === 29)
        code = this.rollHit(caster, target, id)
          ? this.game.memory.r8(CONTEXT + 0x400 + index)
          : 0;
    } else if (handler === 24) {
      value = -Math.min(
        Math.trunc(Math.min(caster.hp - 1, 50) / 2),
        this.#maximum(caster, 6) - (caster.mp & 0xffff),
      );
    } else if (
      handler === 1 ||
      handler === 0 ||
      handler === 3 ||
      handler >= 41
    ) {
      value = this.#damage(caster, target, strategy, false);
      if (!value) code = 0;
    } else if (![23, 25, 40].includes(handler)) {
      const hit = this.rollHit(caster, target, id);
      if (
        !hit ||
        (this.#genericHandler(handler) && this.game.variables.ev(4087) !== 0)
      )
        code = 0;
      if (this.#genericHandler(handler))
        value = this.#damage(
          caster,
          target,
          strategy,
          hit && caster.side === 1,
        );
      else
        // Buff and debuff handlers write the result code, leaving the shared value intact.
        value = this.game.memory.r32(CONTEXT + 0x108 + index * 4) | 0;
    }
    return { slot: target.slot, code, value };
  }

  #damage(
    caster: UnitView,
    target: UnitView,
    strategy: StrategyRecord,
    hitAlready: boolean,
    aiHitRate?: number,
    cache?: StrategyDamageCache,
  ): number {
    const { id, effect } = strategy;
    const { memory } = this.game;
    if (memory.r8(0x500ad7) === 1)
      return Math.min(this.#itemValue, effect === 6 ? target.mp : target.hp);
    if (this.extension(id, 'damage_kind') >= 4 && effect !== 30 && effect !== 6)
      return 0;
    if (
      !hitAlready &&
      !(aiHitRate === undefined
        ? this.rollHit(caster, target, id)
        : this.rolls.hit(aiHitRate, memory.r8(CONTEXT + 0xc), 3))
    )
      return 0;
    if (this.targetBlock(caster, target, id)) return 0;
    if (effect === 30) return target.hp - caster.hp;
    const coefficient = this.extension(id, 'damage_coef');
    if (coefficient === 255) return target.hp;
    const key = target.slot * 256 + id;
    let damage = cache?.base.get(key);
    if (damage === undefined) {
      damage = this.#baseDamage(
        caster,
        target,
        effect,
        coefficient,
        cache?.spiritDifference,
      );
      cache?.base.set(key, damage);
    }
    if (!hitAlready) {
      damage = this.actions.spreadDamage(
        caster,
        target,
        damage,
        'strategy-spread',
      );
      damage = this.actions.doomDamage(caster, target, damage, 2);
      if (target.slot === memory.r8(CONTEXT + 0xd)) {
        let rate = cache?.criticalRate.get(target.slot);
        if (rate === undefined) {
          rate = this.actions.strategyCriticalRate(caster, target);
          cache?.criticalRate.set(target.slot, rate);
        }
        if (
          rate > 100 ||
          this.rolls.roll(
            rate,
            aiHitRate === undefined ? caster.slot : memory.r8(CONTEXT + 1),
            2,
            'strategy-critical',
          )
        ) {
          damage += percent((rate + (rate <= 100 ? 100 : 0)) >> 2, damage);
          memory.w8(CONTEXT + 3, 1);
        }
      }
    }
    return Math.min(damage, effect === 6 ? target.mp : target.hp);
  }

  #baseDamage(
    caster: UnitView,
    target: UnitView,
    effect: number,
    coefficient: number,
    spiritDifference?: Map<number, number>,
  ): number {
    const { memory } = this.game;
    let difference = spiritDifference?.get(target.slot);
    if (difference === undefined) {
      const [spirit, opposingSpirit] = this.stats.pair(
        caster,
        2,
        target,
        2,
        false,
      );
      difference = spirit - opposingSpirit;
      spiritDifference?.set(target.slot, difference);
    }
    const divisor = memory.r8(difference >= 0 ? 0x43c126 : 0x43c139);
    const base = this.game.person(caster.personId).level + 25;
    let damage = percent(
      coefficient,
      Math.max(0, base + Math.trunc(difference / divisor)),
    );
    const family = battleFamily(this.game.person(target.personId).classId);
    const casterFamily = battleFamily(
      this.game.person(caster.personId).classId,
    );
    if (family < 40)
      damage = percent(memory.r8(0x4d20c0 + 6 * 40 + family), damage);
    if (
      (effect === 0 &&
        [2, 23].includes(this.movement.terrainAt(target.position))) ||
      ([1, 3, 38].includes(effect) && this.movement.map.weather >= 2) ||
      (effect === 2 && casterFamily === 7)
    )
      damage += percent(25, damage);
    if (effect === 5 && casterFamily === 12) damage *= 2;
    const boost =
      effect >= 4
        ? this.#query(caster, 0x27, 0x20)
        : this.#query(caster, 0x28, 0x38);
    damage += percent(boost, damage);
    damage = Math.max(
      damage - percent(this.#query(target, 0x29, 0x43), damage),
      0,
    );
    return this.stats.directionBonus(caster, target, damage);
  }

  #heal(
    caster: UnitView,
    target: UnitView,
    strategy: StrategyRecord,
    handler: number,
  ): number {
    const resource = handler === 14 ? 'mp' : 'hp';
    const missing =
      this.#maximum(target, resource === 'hp' ? 5 : 6) - target[resource];
    let heal = missing;
    if (handler === 14) heal = strategy.mp;
    if (handler === 13 || handler === 29) {
      const spirit = this.stats.unitStat(caster, 2, true);
      heal =
        this.extension(strategy.id, 'damage_coef') === 0
          ? Math.trunc(spirit / 10) + 40
          : Math.trunc(spirit / 2) + 70;
      if (
        this.game.random.draw(200, 'strategy-heal-chance') <
        this.stats.unitStat(target, 4)
      )
        heal += this.game.random.draw(11, 'strategy-heal-spread');
    }
    if (target.statusTurns(3)) heal >>= 1;
    return Math.min(heal, missing);
  }

  #orbs(
    caster: UnitView,
    strategy: StrategyRecord,
    center: UnitPosition,
    passes: StrategyTargetResult[],
  ): StrategyTargetResult[] {
    const { memory, random } = this.game;
    const randomTargets = strategy.effect === 25;
    const candidates = rangeCells(
      memory,
      this.movement.map,
      [this.rangeCode(caster, strategy.id)],
      caster.position,
      false,
    ).flatMap((cell) => {
      const unit = this.#unitAt(cell);
      return unit?.hp &&
        unit.side !== caster.side &&
        (randomTargets || this.#terrainKeeps(caster, unit, strategy.effect))
        ? [unit]
        : [];
    });
    const centerIndex = candidates.findIndex(
      ({ position }) => position.x === center.x && position.y === center.y,
    );
    if (!randomTargets && centerIndex > 0)
      [candidates[0], candidates[centerIndex]] = [
        candidates[centerIndex],
        candidates[0],
      ];
    if (randomTargets && candidates.length)
      this.#strategyIntro(caster, strategy.name, caster.position);
    let latest: StrategyTargetResult[] = [];
    for (
      let hits = 0;
      candidates.length && hits < (randomTargets ? 5 : strategy.area);
    ) {
      const index = randomTargets
        ? random.draw(candidates.length, 'strategy-orb-target')
        : 0;
      const target = candidates[index];
      if (!target.hp) {
        candidates[index] = candidates[candidates.length - 1];
        candidates.pop();
        continue;
      }
      ++hits;
      memory.w8(CONTEXT + 0xc, target.slot);
      memory.w8(CONTEXT + 0xd, target.slot);
      const value = this.#damage(caster, target, strategy, false);
      latest = [{ slot: target.slot, value, code: value ? 0x40 : 0 }];
      this.#castReward(caster, strategy, target, value, 0);
      this.#applyResults(caster, strategy, 26, latest);
      passes.push(...latest);
    }
    return latest;
  }

  #writeResults(results: readonly StrategyTargetResult[]): void {
    const { memory } = this.game;
    for (const [index, { slot, value, code }] of results.entries()) {
      memory.w8(CONTEXT + 0xd + index, slot);
      memory.w32(CONTEXT + 0x108 + index * 4, value);
      memory.w8(CONTEXT + 0x401 + index, code);
    }
  }

  private presentCast(
    caster: UnitView,
    strategy: StrategyRecord,
    handler: number,
    results: readonly StrategyTargetResult[],
    center?: UnitPosition,
  ): void {
    if (!this.observeMotion || this.game.memory.r8(0x501a75) !== 0) return;
    const mcall = this.extension(strategy.id, 'mcall');
    const targets = results.map(({ slot, value, code }) => ({
      slot,
      cell: this.game.unit(slot).position,
      value,
      code,
      mp: [3, 14, 24].includes(handler),
    }));
    this.observeMotion({
      kind: 'strategy',
      caster: {
        slot: caster.slot,
        cell: caster.position,
        facing: caster.facing,
      },
      cell: center ?? targets[0]?.cell ?? caster.position,
      meff: mcall === 0xff ? 0xff : this.extension(strategy.id, 'meff'),
      mcall: mcall >= 100 && mcall !== 0xff ? mcall % 100 : 0xff,
      targets,
    });
  }

  #strategyName(caster: UnitView, text: string, family?: true): void {
    if (!text) return;
    this.observeMotion?.({
      kind: 'strategy-popup',
      caster: {
        slot: caster.slot,
        cell: caster.position,
        facing: family ? 2 : caster.facing,
      },
      text,
      family,
    });
  }

  #strategyIntro(caster: UnitView, text: string, first?: UnitPosition): void {
    if (!this.observeMotion) return;
    const { memory, variables } = this.game;
    const actor = {
      slot: caster.slot,
      cell: caster.position,
      facing: caster.facing,
    };
    const intro = {
      focus: memory.r8(CONTEXT + 0x400) & 0x70 ? first : undefined,
      critical: memory.r8(CONTEXT + 3) === 1,
    };
    this.observeMotion(
      text && (variables.ev(4087) & 0xff) === 0
        ? { kind: 'strategy-popup', caster: actor, text, intro }
        : { kind: 'strategy-intro', caster: actor, ...intro },
    );
  }

  #writeAnimationContext({ x, y }: UnitPosition): void {
    const { memory } = this.game;
    memory.w8(CONTEXT + 0x4fd, x);
    memory.w8(CONTEXT + 0x4fe, y);
    if (memory.r32(CONTEXT + 0x554)) memory.w32(CONTEXT + 0x554, 0);
  }

  #applyResults(
    caster: UnitView,
    strategy: StrategyRecord,
    handler: number,
    results: readonly StrategyTargetResult[],
  ): void {
    const { memory, variables } = this.game;
    if (memory.r8(0x501a75) === 0) {
      const first = results[0] && this.game.unit(results[0].slot).position;
      if (variables.ev(4087) === 0 && memory.r8(CONTEXT + 3) === 1)
        this.rolls.chance(25, 'strategy-critical-line');
      // Facing from the cast intro affects subsequent strategy and physical damage.
      if (
        memory.r8(0x500e9b) !== 1 &&
        (handler !== 26 || strategy.effect !== 25)
      ) {
        if (handler === 28 || handler === 29) caster.facing = 2;
        else if (first) this.movement.face(caster, first);
        this.#strategyIntro(caster, strategy.name, first);
      }
      this.presentCast(caster, strategy, handler, results);
      this.#writeAnimationContext(first ?? caster.position);
      // The hit frame consumes the critical marker before a repeated pass.
      if (
        memory.r8(CONTEXT + 3) &&
        this.extension(strategy.id, 'mcall') !== 0xff &&
        this.extension(strategy.id, 'meff') !== 0xff &&
        results.some(
          ({ code, value }) =>
            value > 0 &&
            code !== 0x41 &&
            (code === 0 ||
              (code === memory.r8(CONTEXT + 0x400) &&
                [0x40, 0x50].includes(code & 0x70))),
        )
      )
        memory.w8(CONTEXT + 3, 0);
    }
    this.#writeResults(results);
    for (const [index, { slot, value, code }] of results.entries()) {
      const target = this.game.unit(slot);
      memory.w8(CONTEXT + 0xc, slot);
      if (handler === 28) {
        if (code === 0x57) this.#buffs(target, 5, 5);
        else if (code === 0x48) this.#buffs(target, 0, 4);
        else this.actions.inflict(target, [8, 0x10, 2, 4][code - 0x49]);
        continue;
      }
      if (handler === 29 && !code) continue;
      this.#resultCode(caster, target, strategy, code, value);
      const armour = index < 0x42 ? memory.r8(CONTEXT + 0x50a + index) : 0;
      const longWait = memory.r8(CONTEXT + 0x4fc) === 0;
      if (handler === 3 || handler === 14 || handler === 24) {
        const paid = handler === 24 && value ? Math.min(caster.hp - 1, 50) : 0;
        const spGain = paid ? this.actions.gainSp(target, paid) : 0;
        if (value)
          this.actions.reportResult(
            slot,
            spGain,
            paid,
            value,
            0,
            0,
            armour,
            longWait,
          );
        target.mp = (target.mp & 0xffff) - value;
        if (handler === 24 && value) {
          target.hp -= paid;
          if (paid > 0 && target.hp) this.items.react(target);
        }
      } else if (value && handler !== 32) {
        // The dispatcher caps the remaining HP using an unsigned 32-bit comparison.
        const hp = target.hp;
        const remaining = (hp - value) >>> 0;
        const damage = hp - Math.min(remaining, this.#maximum(target, 5));
        const spGain =
          damage > 0 && handler !== 29
            ? this.actions.gainSp(target, damage)
            : 0;
        this.actions.reportResult(
          slot,
          spGain,
          damage,
          0,
          0,
          0,
          armour,
          longWait,
        );
        target.hp -= damage;
        if (damage > 0 && target.hp) this.items.react(target);
      }
      if (handler !== 29) {
        const armour = memory.r8(CONTEXT + 0x50a + (index < 0x42 ? index : 0));
        this.actions.progression.gainEquipmentExp(target, 1, armour);
        this.actions.progression.addMerit(target, !code && !value ? 4 : 2);
        this.actions.progression.convertMerit(target, [2, 4]);
      }
    }
  }

  #resultCode(
    caster: UnitView,
    target: UnitView,
    strategy: StrategyRecord,
    code: number,
    value: number,
  ): void {
    const { memory, variables } = this.game;
    if (code >= 0x49 && code <= 0x4c) {
      if (value < target.hp)
        this.actions.inflict(target, [0x10, 8, 2, 4][code - 0x49]);
    } else if (code === 0x43)
      this.controller.scriptedMove?.(target, caster.position, 4);
    else if (code >= 0x44 && code <= 0x47) this.#buffs(target, code - 0x44, 1);
    else if (code === 0x48) this.#buffs(target, 0, 4);
    else if (code >= 0x52 && code <= 0x55)
      this.#buffs(target, 5 + code - 0x52, 1);
    else if (code === 0x56) this.#buffs(target, 9, 1);
    else if (code === 0x57) this.#buffs(target, 5, 4);
    else if (code === 0x58 && target.slot < 20)
      memory.w8(0x501b00 + target.slot, 3);
    else if (code === 0x59) target.flags &= ~6;
    else if (code === 0x5a) this.actions.cure(target, 0x1e);
    else if (code === 0x5b)
      grantTimedSkill(
        memory,
        this.extension(strategy.id, 'mcall'),
        target.personId,
        this.extension(strategy.id, 'damage_coef'),
        this.extension(strategy.id, 'damage_kind'),
      );
    else if (code === 0x42) {
      memory.w8(0x501ad8 + target.slot, 2);
      const mode = variables.ev(4078) & 0xff;
      if (mode < 2) target.kind += 3;
      if (mode !== 1) target.ai = 7;
    }
  }

  #buffs(target: UnitView, start: number, count: number): void {
    for (const code of BUFF_CODES.slice(start, start + count)) {
      const kind = (code - 0x17) >> 1;
      const up = kind > 4;
      const stat = [3, 4, 0, 1, 5, 3, 4, 0, 1][up ? kind - 8 : kind];
      const family = battleFamily(this.game.person(target.personId).classId);
      const type = this.game.memory.r8(0x4d20c0 + 5 * 40 + family);
      const stats =
        stat !== 0 ? [stat] : type === 2 ? [0] : type === 1 ? [2] : [0, 2];
      for (const index of stats) {
        const old = target.buff(index);
        const signed = (old << 24) >> 24;
        target.setBuff(
          index,
          up ? 3 + Number(signed >= 3) * 3 : Number(signed > 3) * 3,
        );
      }
    }
  }

  #placeObject(
    caster: UnitView,
    strategy: StrategyRecord,
    cell: UnitPosition,
  ): void {
    const { memory, variables } = this.game;
    const map = this.movement.map;
    const construction = strategy.effect === 35;
    const kind = construction ? (strategy.effect + 0xa9) & 0xff : 0;
    const terrain =
      kind === 0 && (variables.ev(4036) & 0xff) === 0 ? 0x1a : 0x14;
    this.movement.face(caster, cell);
    if (construction) this.game.gold -= 1000;
    map.placeObstacle(cell, terrain, kind);
    memory.w8(0x501ae1, memory.r8(0x501ae1) + 1);
    for (let index = 0; index < 10; ++index) {
      const address = 0x501ae2 + index * 3;
      if (memory.r16(address) !== 0xffff) continue;
      memory.write(address, Uint8Array.of(cell.x, cell.y, 2));
      break;
    }
  }

  #changeWeather(id: number): void {
    const { memory, random } = this.game;
    const map = this.movement.map;
    const coefficient = this.extension(id, 'damage_coef');
    const wanted = memory.r8(0x40dbab + coefficient);
    const phases = Array.from({ length: 6 }, (_, level) =>
      map.weatherAtLevel(level),
    );
    const clearOrCloudy = wanted < 2 || (wanted & 0x80) !== 0;
    const match = clearOrCloudy
      ? phases.indexOf(wanted)
      : Math.max(
          ...phases.map((weather, level) =>
            weather >= 2 && weather <= 4 ? level : -1,
          ),
        );
    const level = match >= 0 ? match : clearOrCloudy ? 6 : 0;
    const code = (coefficient - 0x40) & 0xff;
    memory.w8(CONTEXT + 0x401, code);
    memory.w32(CONTEXT + 0x108, level);
    if (!code || level === map.weatherLevel) return;
    if (level < 6) map.weatherLevel = level;
    else {
      const roll = random.draw(8, 'strategy-weather-step');
      let next = map.weatherLevel + 1;
      next += next > roll ? -1 : Number(next !== roll);
      map.weatherLevel = next === 0 ? 5 : next === 7 ? 0 : next - 1;
    }
  }

  #castReward(
    caster: UnitView,
    strategy: StrategyRecord,
    target: UnitView | undefined,
    value: number,
    index?: number,
  ): void {
    const { memory } = this.game;
    const progression = this.actions.progression;
    const earns = !!memory.r32(CONTEXT + 0x54c);
    const exp = progression.strategyExp(
      caster,
      target,
      strategy.target,
      this.extension(strategy.id, 'damage_kind'),
      value,
      earns,
    );
    const weapon = progression.strategyWeapon(
      caster,
      target,
      strategy.target,
      earns,
    );
    const expAddress = CONTEXT + 0x502;
    const weaponAddress = CONTEXT + 0x506;
    memory.w32(
      expAddress,
      index === undefined ? exp : Math.max(exp, memory.r32(expAddress)),
    );
    memory.w32(
      weaponAddress,
      index === undefined
        ? weapon
        : Math.max(weapon, memory.r32(weaponAddress)),
    );
    if (target && index !== undefined && index < 0x42)
      memory.w8(
        CONTEXT + 0x50a + index,
        progression.strategyArmour(caster, target, strategy.target, value),
      );
  }

  #finishCast(
    caster: UnitView,
    strategy: StrategyRecord,
    total: number,
    latest: readonly StrategyTargetResult[],
  ): number {
    const { memory } = this.game;
    memory.w32(CONTEXT + 0x550, 1);
    this.#resetCastTotals();
    const mp = caster.mp & 0xffff;
    const cost = memory.r8(0x500fcc)
      ? 0
      : Math.min(mp, this.mpCost(caster, strategy.id));
    const cap = (amount: number, limit: number) =>
      Math.min(amount >>> 0, limit >>> 0);
    total ||= latest.reduce(
      (sum, target) => sum + Math.max(0, target.value),
      0,
    );
    const reflected = latest.reduce(
      (sum, { slot, value }) =>
        sum +
        (value > 0
          ? percent(this.#query(this.game.unit(slot), 0x42, 0x55), value)
          : 0),
      0,
    );
    const missing = this.#maximum(caster, 5) - caster.hp;
    let hpGain = [5, 30].includes(strategy.effect) ? cap(total, missing) : 0;
    const drain = this.#query(caster, 0x43, 0x56);
    if (drain) hpGain = cap(percent(drain, total >>> 0) + hpGain, missing);
    hpGain = Math.max(hpGain - reflected, 1 - caster.hp);
    const mpGain =
      strategy.effect === 6
        ? cap(total, this.#maximum(caster, 6) - (mp - cost))
        : 0;
    if (cost > mpGain) this.actions.gainSp(caster, (cost - mpGain) * 2);
    const exp = memory.r32(CONTEXT + 0x502);
    const weaponExp = memory.r32(CONTEXT + 0x506);
    this.actions.reportResult(
      caster.slot,
      0x100,
      -hpGain,
      cost - mpGain,
      exp,
      weaponExp,
    );
    caster.hp += hpGain;
    caster.mp = mp - cost + mpGain;
    const progression = this.actions.progression;
    progression.gainExp(caster, exp);
    progression.gainEquipmentExp(caster, 0, weaponExp);
    progression.addMerit(caster, 2);
    progression.convertMerit(caster, [2]);
    return cost;
  }

  #resetCastTotals(): void {
    this.game.memory.w32(TOTAL, 0);
    this.game.memory.w8(REPEAT, 0);
  }

  #learned(unit: UnitView, imitable: boolean): number[] {
    if (unit.personId < 0) return [];
    const person = this.game.person(unit.personId);
    const { memory } = this.game;
    const masks = Array.from(
      { length: 8 },
      (_, index) =>
        this.movement.effects.querySources(
          person.id,
          0x49 + index,
          0x6c,
          3,
          0,
        )[0],
    );
    const ids: number[] = [];
    for (const strategy of this.records) {
      const { id } = strategy;
      if (imitable && (this.extension(id, 'mimic_pierce') & 1) === 0) continue;
      const level = strategy.learn_level_by_class[person.classId];
      const group = this.extension(id, 'learn_group');
      if (
        masks.some((mask) => (mask & group) !== 0) ||
        (level && person.level >= level)
      ) {
        ids.push(id);
        continue;
      }
      const entry = findEffectEntry(memory, PERSONAL_LEARN, id, person.id, 0);
      if (entry >= 0 && memory.r8(entry) <= person.level) ids.push(id);
    }
    return ids;
  }

  #choice(caster: UnitView, strategy: StrategyRecord): StrategyChoice {
    const mpCost = this.mpCost(caster, strategy.id);
    return {
      strategy,
      mpCost,
      menuBlock: this.#menuBlock(caster, strategy.id, mpCost),
      situationBlock: this.situation(caster, strategy.id),
    };
  }

  #menuBlock(
    caster: UnitView,
    id: number,
    cost = this.mpCost(caster, id),
  ): StrategyBlock | undefined {
    if (caster.statusTurns(1)) return 'sealed';
    if (caster.mp < cost) return 'mp';
  }

  #terrainKeeps(caster: UnitView, target: UnitView, effect: number): boolean {
    return (
      effect >= 4 ||
      this.game.variables.ev(4087) !== 0 ||
      this.#query(caster, 0x2b, 0x38, 1, 1) !== 0 ||
      (this.game.memory.r8(
        0x420acc + this.movement.terrainAt(target.position),
      ) &
        ELEMENT_MASKS[effect]) !==
        0
    );
  }

  #unitAt(position: UnitPosition): UnitView | undefined {
    const slot = this.movement.map.slotAt(position);
    return slot === EMPTY_MAP_CELL ? undefined : this.game.unit(slot);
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
}
