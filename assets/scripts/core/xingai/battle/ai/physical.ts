import { canEquip } from '../../state/records/equipment';
import { UNIT_COUNT } from '../../state/records/layout';
import type { UnitPosition, UnitView } from '../../state/records/unit';
import { maximumResource } from '../map/deployment';
import { EMPTY_MAP_CELL } from '../map/map';
import { BattleMovement, type BattleMoveRange } from '../map/movement';
import { areaCells, rangeCells } from '../map/range';
import { battleFamily } from '../map/terrain';
import { BattleActions } from '../rules/actions';
import { battleSkillType } from '../rules/skills';
import { isBattleWounded } from '../rules/stats';
import { sameCell } from '../turns/movement';
import type {
  BattleAiDecision,
  BattleAiDecisionContext,
  BattleAiDecisionPort,
  BattleAiTurn,
} from '../turns/phases';
import { terrainRecovery } from '../turns/upkeep';
import { AiStrategyScorer, type StrategyScore } from './strategy';

const VIRTUAL_TILE = 0x48e8c2;
const WALKED = 0x500c48;
const ATTACK_MODE = 0x500e9a;
const READER_TARGET = 0x492f90 + 0x3d06;
const DIRECTIONS = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

export class PhysicalBattleAi implements BattleAiDecisionPort {
  decide(
    turn: BattleAiTurn,
    context: BattleAiDecisionContext,
  ): BattleAiDecision {
    return new PhysicalTurn(turn, context).choose();
  }
}

class PhysicalTurn {
  private readonly movement: BattleMovement;
  private readonly actions: BattleActions;
  private readonly unit: UnitView;
  private readonly points: number;
  private readonly maxHp: number;
  private readonly retreat: boolean;
  private readonly terrainBonus: number;
  private readonly enemies: UnitView[] = [];
  private readonly targets: Uint8Array;
  private readonly scores: Uint8Array;
  private readonly family: number;
  private readonly ranged: boolean;
  private readonly caster: boolean;
  private destination: UnitPosition;
  private target?: UnitView;
  private spell?: StrategyScore;
  private spells?: AiStrategyScorer;
  private forbidden?: UnitPosition;
  private best = 0;

  constructor(
    private readonly turn: BattleAiTurn,
    private readonly context: BattleAiDecisionContext,
  ) {
    const { state, rules } = context;
    this.movement = new BattleMovement(state, rules);
    this.actions = new BattleActions(state, rules, this.movement);
    this.unit = state.unit(turn.slot);
    this.destination = turn.position;
    this.points = this.movement.movePoints(this.unit);
    const person = state.person(this.unit.personId);
    this.maxHp = maximumResource(state, person, rules, 5);
    this.family = battleFamily(person.classId);
    this.ranged = state.memory.r8(0x4d20c0 + 40 * 3 + this.family) !== 0;
    const casterType = state.memory.r8(0x4d20c0 + 40 * 5 + this.family);
    this.caster = this.family < 40 && (casterType === 1 || casterType === 3);
    this.retreat =
      this.unit.ai !== 2 &&
      this.unit.ai !== 4 &&
      isBattleWounded(this.unit, person.classId, this.family, this.maxHp);
    const { map } = this.movement;
    this.terrainBonus = this.movement.terrainProfile(
      this.unit,
      this.movement.terrainAt(turn.position),
    ).effect;
    this.scores = new Uint8Array(map.width * map.height);
    this.targets = new Uint8Array(this.scores.length).fill(EMPTY_MAP_CELL);
  }

  choose(): BattleAiDecision {
    return this.movement.effects.withQueryCache(() => this.evaluateTurn());
  }

  private evaluateTurn(): BattleAiDecision {
    const { state, rules } = this.context;
    const unit = this.unit;
    if (
      !unit.active ||
      unit.acted ||
      unit.statusTurns(2) ||
      !this.scores.length
    )
      return { kind: 'pass' };
    const scripted = (unit.flags & 0x80) !== 0;
    if (scripted) return { kind: 'pass' };
    this.prepare();
    if (this.retreat && unit.slot !== 60) {
      const leader = state.unit(unit.side === 1 ? 0 : 60);
      if (leader.onMap) this.goalBonus(leader.position, 10);
      if (!leader.onMap || !this.approach(leader.position, [1, 0]))
        this.active();
    } else if (unit.ai === 0 || unit.ai === 4) {
      this.goTarget();
    } else if (unit.ai === 1) {
      this.active(true);
    } else if (unit.ai === 2) {
      this.evaluate(0);
    } else if (unit.ai === 3) {
      if (this.firstTarget(0xff)) {
        if (
          this.turn.phase === 'enemy' &&
          state.memory.r16(unit.address + 0x20) !== 0xffff
        )
          this.evaluate(this.points, 3);
        if (this.best < 100) this.evaluate(this.points);
      } else this.evaluate(0);
    }
    const move = sameCell(this.destination, this.turn.position)
      ? undefined
      : this.destination;
    const arrival =
      unit.target === EMPTY_MAP_CELL && sameCell(this.destination, unit.point);
    if (
      (unit.ai !== 4 || arrival) &&
      (state.variables.ev(4087) & 0xff) === 0 &&
      battleSkillType(state, unit, rules.skills) === 2
    )
      return { kind: 'family-special', move };
    if (this.spell) {
      const { id, cell } = this.spell;
      return { kind: 'strategy', id, cell, move };
    }
    if ((unit.ai !== 4 || arrival) && state.variables.ev(4087) !== 0) {
      const fighter = state.unit(0);
      if (fighter.active && fighter.slot !== unit.slot)
        return { kind: 'training-attack', move };
      return move ? { kind: 'move', cell: move } : { kind: 'pass' };
    }
    const person = state.person(unit.personId);
    const weaponId = person.equipment(0)?.id;
    const weapon =
      weaponId === undefined ? undefined : rules.items?.get(weaponId);
    if (
      (unit.ai !== 4 || arrival) &&
      (!weapon ||
        canEquip(
          weapon,
          person.classId,
          rules.classes.get(person.classId)?.equip_raw,
        ))
    ) {
      const targets = this.actions.attackCandidates(unit, this.destination);
      const target =
        targets.find((candidate) => candidate.slot === this.target?.slot) ??
        targets.at(-1);
      if (target) return { kind: 'attack', cell: target.position, move };
    }
    return move ? { kind: 'move', cell: move } : { kind: 'pass' };
  }

  private index({ x, y }: UnitPosition): number {
    return x + y * this.movement.map.width;
  }

  private prepare(): void {
    const { state } = this.context;
    const codes = [...this.movement.attackCodes(this.unit)];
    if (codes[0] === 11) codes[0] = 0;
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const enemy = state.unit(slot);
      if (enemy.onMap && enemy.side !== this.unit.side)
        this.enemies.push(enemy);
    }
    for (const enemy of this.enemies) this.stamp(enemy, codes);
    for (const enemy of this.enemies)
      if (this.movement.effects.query(enemy, 0x60, 0x7a, 1, 1))
        this.stamp(enemy, [0]);
    if (!this.retreat) return;
    const { map } = this.movement;
    for (let y = 0; y < map.height; ++y)
      for (let x = 0; x < map.width; ++x) {
        const cell = { x, y };
        if (terrainRecovery(this.movement.terrainAt(cell)))
          this.scores[this.index(cell)] = 50;
      }
  }

  private stamp(enemy: UnitView, codes: readonly number[]): void {
    for (const cell of rangeCells(
      this.context.state.memory,
      this.movement.map,
      codes,
      enemy.position,
    ))
      this.targets[this.index(cell)] = enemy.slot;
  }

  private firstTarget(points: number): UnitView | undefined {
    let slot = EMPTY_MAP_CELL;
    this.movement.moveRange(this.unit, {
      points,
      restrictActivityArea: true,
      onReach: (cell) => {
        if (this.movement.map.slotAt(cell) === EMPTY_MAP_CELL)
          slot = this.targets[this.index(cell)];
        return this.enemies.some((enemy) => enemy.slot === slot);
      },
    });
    return this.enemies.find((enemy) => enemy.slot === slot);
  }

  private evaluate(points: number, zones: 1 | 3 = 1): void {
    this.best = 0;
    this.destination = this.turn.position;
    this.target = undefined;
    this.spell = undefined;
    const cells = [this.turn.position];
    const range = this.movement.moveRange(this.unit, {
      points,
      zones,
      restrictActivityArea: true,
      onReach: (cell) => {
        cells.push(cell);
      },
    });
    for (const cell of cells) {
      const own = sameCell(cell, this.turn.position);
      if (
        !own &&
        (this.movement.map.slotAt(cell) !== EMPTY_MAP_CELL ||
          !range.pathTo(cell, false).length)
      )
        continue;
      this.evaluateCell(cell, own, range);
    }
  }

  private evaluateCell(
    cell: UnitPosition,
    own: boolean,
    range: BattleMoveRange,
  ): void {
    const i = this.index(cell);
    const code = this.unit.ai;
    const preferLast = code === 0 || code === 4;
    const { memory } = this.context.state;
    let physical: ReturnType<PhysicalTurn['bestPhysical']> | undefined;
    const bestPhysical = () => (physical ??= this.bestPhysical(cell, range));
    const melee =
      code !== 4 && (this.targets[i] !== EMPTY_MAP_CELL || own)
        ? bestPhysical()
        : { value: 0 };
    let spell: StrategyScore | undefined;
    if (
      code !== 4 &&
      !this.unit.statusTurns(1) &&
      this.context.strategies.length
    ) {
      this.spells ??= new AiStrategyScorer(
        this.context,
        this.movement,
        this.unit,
      );
      spell = this.spells.best(cell, bestPhysical);
    }
    const healing = terrainRecovery(this.movement.terrainAt(cell));
    const terrain =
      (healing
        ? memory.r8(0x500af0) !== 2 && this.unit.hp < Math.trunc(this.maxHp / 5)
          ? 8
          : 1
        : 0) +
      (this.terrainBonus > 100 ? ((this.terrainBonus + 0x9c) & 0xff) >> 3 : 0);
    const value = Math.max(melee.value, spell?.value ?? 0);
    const score =
      this.forbidden && sameCell(this.forbidden, cell)
        ? 0
        : Math.min(
            255,
            this.scores[i] + terrain + value + Number(own && melee.value === 0),
          );
    this.scores[i] = score;
    if (score < this.best || (score === this.best && !preferLast)) return;
    this.best = score;
    this.destination = cell;
    this.target = melee.target;
    this.spell = spell && spell.value > melee.value ? spell : undefined;
  }

  private bestPhysical(
    cell: UnitPosition,
    range: BattleMoveRange,
  ): {
    value: number;
    target?: UnitView;
  } {
    const { memory } = this.context.state;
    const virtual = memory.r16(VIRTUAL_TILE);
    const walked = memory.r8(WALKED);
    let value = 0;
    let target: UnitView | undefined;
    try {
      memory.w16(VIRTUAL_TILE, cell.x | (cell.y << 8));
      const candidates = this.actions.attackCandidates(this.unit, cell);
      if (candidates.length) memory.w8(WALKED, range.pathTo(cell).length);
      for (const enemy of candidates) {
        const score = this.physicalScore(enemy, cell);
        if (score >= value) {
          target = enemy;
          value = score;
        }
      }
    } finally {
      memory.w16(VIRTUAL_TILE, virtual);
      memory.w8(WALKED, walked);
    }
    return { value, target };
  }

  private physicalScore(enemy: UnitView, cell: UnitPosition): number {
    const { state } = this.context;
    const { memory, variables } = state;
    const { effects, map } = this.movement;
    let score = this.unit.target === enemy.slot ? 98 : 0;
    if (effects.query(enemy, 0x53, 0x6f, 3, 0) & 1) score = 101;
    const { damage } = this.actions.previewPhysical(this.unit, enemy);
    if (this.ranged && effects.query(enemy, 0x2f, 0x4e, 1, 1)) return 1;
    const person = state.person(this.unit.personId);
    if (
      person.sp < (variables.ev(4061) & 0xff) &&
      !effects.query(this.unit, 0x70, 0x34, 1, 1) &&
      effects.query(this.unit, 0x33, 0x31, 3, 0) & 1 &&
      effects.query(enemy, 0x30, 0x41, 1, 1)
    )
      return 1;
    score += Math.max(Math.trunc((damage * 100) / enemy.hp), 1);
    if (enemy.statusTurns(0)) score += 8;
    score +=
      memory.r32(enemy.address) === memory.r16(READER_TARGET) ||
      enemy.slot === 60
        ? 8
        : 4;
    if (score < 75 && this.caster) return 0;
    const area = this.actions.physicalAreaCode(this.unit);
    if (area !== 0xff && area !== 0) {
      let bonus = 0;
      for (const affected of areaCells(
        memory,
        map,
        area,
        enemy.position,
        this.unit.position,
      )) {
        const slot = map.slotAt(affected);
        if (slot === EMPTY_MAP_CELL) continue;
        const other = state.unit(slot);
        if (other.side === this.unit.side && memory.r8(0x500c44) !== 1)
          continue;
        bonus +=
          this.actions.previewPhysical(this.unit, other).damage >= other.hp
            ? 10
            : 3;
      }
      score = bonus ? score + bonus : score > 4 ? score - 2 : 2;
    }
    if (
      score > 1 &&
      memory.r8(ATTACK_MODE) !== 2 &&
      this.movement.attackRange(enemy).some((other) => sameCell(other, cell))
    )
      --score;
    return score;
  }

  private goalBonus(cell: UnitPosition, bonus: number): void {
    const { map } = this.movement;
    if (bonus < 9 || !map.inBounds(cell)) return;
    const i = this.index(cell);
    if (
      this.terrainBonus !== 0xff &&
      this.scores[i] === 0 &&
      (sameCell(cell, this.turn.position) ||
        map.slotAt(cell) === EMPTY_MAP_CELL)
    )
      this.scores[i] = bonus;
    const classId = this.context.state.person(this.unit.personId).classId;
    if (classId === 15 || classId === 16) return;
    for (const { x, y } of DIRECTIONS)
      this.goalBonus(
        { x: cell.x + x, y: cell.y + y },
        bonus > 10 ? bonus - 10 : bonus - 1,
      );
  }

  private approach(
    origin: UnitPosition,
    zones: readonly (0 | 1 | 2)[],
    goal = origin,
  ): boolean {
    if (sameCell(origin, this.turn.position)) return false;
    for (const zone of zones) {
      const range = this.movement.moveRange(this.unit, {
        points: 0xff,
        origin,
        target: this.turn.position,
        zones: zone,
      });
      if (!range.cells.some(({ cell }) => sameCell(cell, this.turn.position)))
        continue;
      const { cell, bonus } = range.approach(
        this.turn.position,
        this.points,
        goal,
      );
      this.goalBonus(cell, bonus);
      this.evaluate(this.points);
      return true;
    }
    return false;
  }

  private goTarget(): void {
    const target = this.context.state.unit(
      this.unit.target < UNIT_COUNT ? this.unit.target : this.unit.slot,
    );
    const hasTarget = target.slot !== this.unit.slot && target.onMap;
    const goal = hasTarget ? target.position : this.unit.point;
    if (hasTarget && (target.ai === 0 || target.ai === 4))
      this.forbidden = target.point;
    if (hasTarget && this.firstTarget(this.points)?.slot === target.slot) {
      this.goalBonus(goal, 20);
      this.evaluate(this.points);
    } else {
      this.goalBonus(goal, 10);
      if (!this.approach(goal, [1, 0])) this.active();
    }
  }

  private active(holdIfUnmoved = false): void {
    if (this.firstTarget(this.points)) {
      this.context.state.memory.w32(0x4b2c1c, 1);
      this.evaluate(this.points);
      if (
        !sameCell(this.destination, this.turn.position) ||
        (this.turn.pass === 0 && this.unit.ai < 4)
      )
        return;
    }
    const enemy = this.firstTarget(0xff);
    if (!enemy) {
      this.destination = this.turn.position;
      if (holdIfUnmoved) this.evaluate(0);
      return;
    }
    // Allied units can reuse the leader's cost grid while retaining the enemy goal.
    const approached =
      this.approach(enemy.position, [1, 2]) ||
      (this.unit.kind === 1 &&
        this.approach(
          this.context.state.unit(0).position,
          [1],
          enemy.position,
        ));
    if (
      approached &&
      holdIfUnmoved &&
      sameCell(this.destination, this.turn.position)
    )
      this.evaluate(0);
  }
}
