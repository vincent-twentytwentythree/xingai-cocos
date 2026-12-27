import {
  learnStrategy,
  replaceTimedSkill,
} from '../../eex/handlers/extensions';
import type { EexItem } from '../../eex/handlers/party';
import type { CampaignState } from '../../state/records/campaign';
import type { UnitPosition, UnitView } from '../../state/records/unit';
import { maximumResource, type DeploymentRules } from '../map/deployment';
import { EMPTY_MAP_CELL } from '../map/map';
import { areaCells, rangeCells } from '../map/range';
import { battleFamily } from '../map/terrain';
import type { BattleMovement } from '../map/movement';
import type { ObserveBattleMotion } from '../turns/motion';
import type { BattleActions } from './actions';
import type { BattleProgression } from './progression';
import { percent } from './stats';

const BAG_COUNT = 0x493a50;
const ITEM_CONTEXT = 0x497750;
const FREE_CAST = 0x500fcc;
const CURES = [8, 0x10, 2, 4, 0x1e];

export interface BattleItemController {
  canTargetEmpty?(user: UnitView, id: number, cell: UnitPosition): boolean;
  castItem?(
    user: UnitView,
    strategy: number,
    target: UnitPosition,
    value: number,
  ): boolean;
  itemDuel?(user: UnitView, target: UnitView): void;
}

export function itemValue(item: EexItem): number {
  return (item.value ?? 0) | ((item.special_value ?? 0) << 8);
}

export class BattleItems {
  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
    private readonly movement: BattleMovement,
    private readonly progression: BattleProgression,
    private readonly thrownAttack: (
      user: UnitView,
      item: EexItem,
      cell: UnitPosition,
    ) => boolean,
    private readonly postAction: () => void,
    private readonly controller: BattleItemController = {},
    private readonly reportResult?: BattleActions['reportResult'],
    private readonly observeMotion?: ObserveBattleMotion,
  ) {}

  count(id: number): number {
    return id >= 0 && id <= 0xff ? this.game.memory.r8(BAG_COUNT + id) : 0;
  }

  choices(): number[] {
    const arena = this.game.variables.ev(4087) & 0xff;
    return Array.from({ length: 0x60 }, (_, index) => index + 0xa0).filter(
      (id) => {
        const item = this.rules.items.get(id);
        if (!item || !this.count(id)) return false;
        const type = item.type ?? 0;
        if (type >= 0x3a && type <= 0x3d) return false;
        return !arena || (type !== 0x31 && (type < 0x3e || type > 0x42));
      },
    );
  }

  commandTargets(user: UnitView, id: number): UnitPosition[] {
    const item = this.rules.items.get(id);
    const handler = this.handler(id);
    if (!item || handler < 0 || !this.choices().includes(id)) return [];
    const { memory, variables } = this.game;
    const { map } = this.movement;
    const origin = user.position;
    const type = item.type ?? 0;
    const unitAt = (cell: UnitPosition) => {
      const slot = map.slotAt(cell);
      return slot === EMPTY_MAP_CELL ? undefined : this.game.unit(slot);
    };
    const hostileAt = (cell: UnitPosition) => {
      const unit = unitAt(cell);
      return !!unit?.active && unit.side !== user.side;
    };
    if (handler === 10) {
      if (type === 0x42) return [origin];
      if (type === 0x41) {
        const cells = rangeCells(memory, map, [item.unk_13 ?? 0], origin);
        if (!cells.some(hostileAt)) return [];
        return cells.filter(
          (cell) =>
            hostileAt(cell) ||
            // BattleInput._empty_cell_ok asks the strategy selector using
            // the item ID. The blast area alone does not enable empty tiles.
            (!unitAt(cell) &&
              !!item.growth &&
              this.controller.canTargetEmpty?.(user, id, cell)),
        );
      }
      if ((variables.ev(4093) & 0xff) !== 1) return [];
      return rangeCells(memory, map, [type === 0x3f ? 0xd : 1], origin).filter(
        (cell) => {
          if (unitAt(cell)) return false;
          const mine = this.#mineAt(cell);
          if (type === 0x3e) return !!mine;
          if (type === 0x3f) return mine?.unk_13 === 2;
          const terrain = map.rawTerrainAt(cell);
          return type === 0x40 && !mine && (terrain < 5 || terrain === 7);
        },
      );
    }
    if (handler === 8 && !this.controller.itemDuel) return [];
    return rangeCells(memory, map, [1], origin, handler !== 8).filter(
      (cell) => {
        const target = unitAt(cell);
        return (
          !!target?.active &&
          (target.side !== user.side) === (handler === 8) &&
          this.usable(id, target) &&
          (handler !== 7 ||
            this.progression.meritStore(this.game.person(target.personId)) !==
              undefined)
        );
      },
    );
  }

  useCommand(user: UnitView, id: number, cell?: UnitPosition): boolean {
    const target =
      cell ??
      (this.rules.items.get(id)?.type === 0x42 ? user.position : undefined);
    if (
      !target ||
      !this.commandTargets(user, id).some(
        ({ x, y }) => x === target.x && y === target.y,
      )
    )
      return false;
    const handler = this.handler(id);
    const context = this.game.memory.r8(0x501bf9);
    this.game.memory.w8(0x501bf9, 3);
    const used =
      handler === 10
        ? this.useAt(user, id, target)
        : this.use(user, id, this.game.unit(this.movement.map.slotAt(target)));
    this.game.memory.w8(0x501bf9, used ? 3 : context);
    return used;
  }

  handler(id: number): number {
    const type = this.rules.items.get(id)?.type ?? 0;
    if (type < 0x1a || type > 0x42) return -1;
    const handler = this.game.memory.r8(0x44f366 + type);
    return handler < 14 ? handler : -1;
  }

  usable(id: number, target: UnitView, checkStatus = true): boolean {
    if (target.personId < 0) return false;
    const type = this.rules.items.get(id)?.type ?? 0;
    const person = this.game.person(target.personId);
    if (type === 0x26) return person.level < 100;
    if (type === 0x27) return this.progression.canPromote(person);
    if (!checkStatus) return true;
    if (type === 0x20) return target.status !== 0;
    const masks = [2, 3, 0, 1];
    if (type >= 0x1c && type < 0x20)
      return target.statusTurns(masks[type - 0x1c]) !== 0;
    return true;
  }

  #maximum(unit: UnitView, stat: 5 | 6): number {
    return maximumResource(
      this.game,
      this.game.person(unit.personId),
      this.rules,
      stat,
    );
  }

  #take(id: number, item: EexItem): void {
    const count = this.count(id);
    if (count && !(item.unk_18 & 2))
      this.game.memory.w8(BAG_COUNT + id, count - 1);
  }

  use(user: UnitView, id: number, target: UnitView, consume = true): boolean {
    const item = this.rules.items.get(id);
    const handler = this.handler(id);
    if (!item || handler < 0 || target.personId < 0) return false;
    const { memory, variables } = this.game;
    memory.w16(ITEM_CONTEXT, id);
    memory.w8(ITEM_CONTEXT + 2, user.slot);
    memory.w8(ITEM_CONTEXT + 3, target.slot);
    if (!this.usable(id, target, false)) return false;
    const type = item.type ?? 0;
    const value = itemValue(item);
    const person = this.game.person(target.personId);
    const restore = (missing: number) =>
      item.value === 0xff ? missing : Math.min(value, missing);
    const refill = () => {
      target.hp = this.#maximum(target, 5);
      target.mp = this.#maximum(target, 6);
    };
    switch (handler) {
      case 0: {
        const gain = restore(this.#maximum(target, 5) - target.hp);
        this.reportResult?.(target.slot, 0, -gain);
        target.hp += gain;
        break;
      }
      case 1: {
        const mp = target.mp & 0xffff;
        const gain = restore(this.#maximum(target, 6) - mp) & 0xffff;
        this.reportResult?.(target.slot, 0, 0, -gain);
        target.mp = mp + gain;
        break;
      }
      case 2: {
        const mask = CURES[type - 0x1c];
        for (let index = 0; index < 4; ++index)
          if (mask & (2 << index)) target.setStatusTurns(index, 0);
        break;
      }
      case 3: {
        const stat = type - 0x21;
        if (stat < 0 || stat > 4) return false;
        const increase = variables.ev(4074) & 0xff ? 0 : value;
        person.setStat(stat, Math.min(person.stat(stat) + increase, 9999));
        const raw = person.ability(stat);
        if (raw < 110) person.setAbility(stat, Math.min(raw + increase, 110));
        target.setBuff(stat, (target.buff(stat) << 24) >> 24 >= 3 ? 6 : 3);
        if (variables.ev(4094) & 0xff)
          this.progression.recalculate(person, stat);
        break;
      }
      case 4:
        this.progression.gainExp(target, value);
        refill();
        break;
      case 5:
        this.progression.promote(person);
        refill();
        break;
      case 6: {
        const gain = restore(0xff - person.sp);
        person.sp += gain;
        this.reportResult?.(target.slot, gain, 0);
        break;
      }
      case 7: {
        const store = this.progression.meritStore(person);
        if (store === undefined) return false;
        if (type === 0x29) memory.w16(store, memory.r16(store) + value);
        else {
          const resource = type - 0x2a;
          const base = person.address + 0x1b + 4 * resource;
          const bonus = 0x508400 + 14 * person.id + 2 * (5 + resource);
          memory.w16(base, Math.min(memory.r16(base) + value, 0xffff));
          memory.w16(bonus, memory.r16(bonus) + value);
        }
        break;
      }
      case 8: {
        if (!this.controller.itemDuel || target.side === user.side)
          return false;
        const flag = item.value ? 4083 : 4087;
        variables.setEv(flag, (variables.ev(flag) & ~0xff) | (item.value || 1));
        this.controller.itemDuel(user, target);
        break;
      }
      case 9: {
        const strategy = (item.value ?? 0) - 1;
        if (type === 0x32) learnStrategy(memory, strategy, person.id, 1);
        else {
          memory.w8(FREE_CAST, memory.r8(FREE_CAST) + 1);
          try {
            if (
              !this.controller.castItem?.(
                user,
                strategy,
                target.position,
                value,
              )
            )
              return false;
          } finally {
            memory.w8(FREE_CAST, 0);
          }
        }
        break;
      }
      case 10:
        if (type !== 0x41 || !this.thrownAttack(user, item, target.position))
          return false;
        break;
      case 13:
        replaceTimedSkill(
          memory,
          item.value ?? 0,
          person.id,
          item.special_value ?? 0,
          item.growth ?? 0,
        );
        break;
      default:
        return false;
    }
    if (consume) this.#take(id, item);
    return true;
  }

  useAt(user: UnitView, id: number, cell: UnitPosition): boolean {
    const item = this.rules.items.get(id);
    const type = item?.type ?? 0;
    try {
      if (!item || type < 0x3e || type > 0x42) return false;
      const used =
        type === 0x41
          ? this.thrownAttack(user, item, cell)
          : this.#mineItem(user, item, cell);
      if (used) this.#take(id, item);
      return used;
    } finally {
      this.game.memory.w8(0x500ad7, 0);
    }
  }

  stepOnMine(unit: UnitView, cell: UnitPosition): boolean {
    if (!this.beginMineStep(unit, cell)) return false;
    this.#explodeMines(cell);
    return true;
  }

  mineTriggers(unit: UnitView, cell: UnitPosition, entering = false): boolean {
    if (
      !unit.active ||
      battleFamily(this.game.person(unit.personId).classId) === 0x19
    )
      return false;
    const mine = this.#mineAt(cell);
    if (!mine || (mine.unk_13 ?? 0) !== 0) return false;
    const { memory } = this.game;
    const map = this.movement.map;
    const occupant = map.slotAt(cell);
    if (!entering && occupant !== EMPTY_MAP_CELL && occupant !== unit.slot)
      return false;
    const owner = memory.r8(map.mineAddress(cell) + 1);
    return owner === 0
      ? unit.kind !== 1
      : owner === 1
        ? unit.kind === 0
        : unit.kind < 2;
  }

  beginMineStep(unit: UnitView, cell: UnitPosition): boolean {
    if (!this.mineTriggers(unit, cell)) return false;
    const { memory } = this.game;
    memory.w8(0x500e7c, 2);
    memory.w16(0x500e49, cell.x | (cell.y << 8));
    return true;
  }

  #mineAt(cell: UnitPosition): EexItem | undefined {
    const map = this.movement.map;
    if (!map.inBounds(cell)) return;
    const id = this.game.memory.r8(map.mineAddress(cell));
    return id ? this.rules.items.get(id) : undefined;
  }

  #removeMine(cell: UnitPosition, item: EexItem): number | undefined {
    const { memory } = this.game;
    const map = this.movement.map;
    const mine = map.mineAddress(cell);
    const kind =
      memory.r8(mine + 1) === 2 ? 0xcd : ((item.unk_13 ?? 0) - 0x37) & 0xff;
    const obstacle = map.revertObstacle(cell, kind);
    memory.w16(mine, 0);
    return obstacle;
  }

  openMineBlast(cell: UnitPosition) {
    const item = this.#mineAt(cell);
    if (item)
      return { itemId: item.id, removedType: this.#removeMine(cell, item) };
  }

  resolveMineBlast(center: UnitPosition, itemId: number): UnitPosition[] {
    const item = this.rules.items.get(itemId);
    if (!item) return [];
    const { memory } = this.game;
    const map = this.movement.map;
    const cells = [
      center,
      ...areaCells(memory, map, item.growth ?? 0, center, center).filter(
        ({ x, y }) => x !== center.x || y !== center.y,
      ),
    ];
    const power = itemValue(item);
    for (const cell of cells) {
      const slot = map.slotAt(cell);
      if (slot === EMPTY_MAP_CELL) continue;
      const unit = this.game.unit(slot);
      if (!unit.active) continue;
      const distance =
        Math.abs(center.x - cell.x) + Math.abs(center.y - cell.y);
      const damage = distance
        ? Math.max(1, percent(Math.max(50, 100 - 10 * distance), power))
        : power;
      const loss = Math.min(unit.hp, damage);
      this.reportResult?.(unit.slot, 0, loss, 0, 0, 0, 0, false);
      unit.hp -= loss;
    }
    return cells.filter((cell) => this.#mineAt(cell));
  }

  finishMineBlast(): void {
    this.postAction();
  }

  #explodeMines(first: UnitPosition): void {
    const queue = [first];
    for (const center of queue) {
      const blast = this.openMineBlast(center);
      if (!blast) continue;
      if ((this.game.variables.ev(4087) & 0xff) === 0)
        this.observeMotion?.({ kind: 'camera', cell: center, mode: 'center' });
      const neighbors = this.resolveMineBlast(center, blast.itemId);
      for (const neighbor of neighbors) {
        if (!queue.some(({ x, y }) => x === neighbor.x && y === neighbor.y))
          queue.push(neighbor);
      }
    }
    this.finishMineBlast();
  }

  #mineItem(user: UnitView, item: EexItem, cell: UnitPosition): boolean {
    const { memory, variables } = this.game;
    const map = this.movement.map;
    if (item.type === 0x42) {
      const { x, y } = user.position;
      for (let dx = -1; dx <= 1; ++dx)
        for (let dy = -1; dy <= 1; ++dy) {
          if (!dx && !dy) continue;
          const neighbor = { x: x + dx, y: y + dy };
          if (!map.inBounds(neighbor)) continue;
          if (map.markerAt(neighbor) !== 0xcd) continue;
          memory.w8(map.mineAddress(neighbor) + 1, 1);
          map.retypeObstacle(neighbor, 0xcd, 0xc9);
        }
      return true;
    }
    if ((variables.ev(4093) & 0xff) !== 1 || !map.inBounds(cell)) return false;
    const mine = this.#mineAt(cell);
    const terrain = map.rawTerrainAt(cell);
    if (item.type === 0x40) {
      if (mine || (terrain >= 5 && terrain !== 7)) return false;
      map.placeObstacle(cell, terrain, ((item.unk_13 ?? 0) - 0x37) & 0xff);
      memory.w16(map.mineAddress(cell), item.id);
    } else if (mine && item.type === 0x3e) {
      this.#removeMine(cell, mine);
      if (mine.id >= 0xa0)
        memory.w8(BAG_COUNT + mine.id, Math.min(0xff, this.count(mine.id) + 1));
    } else if (mine?.unk_13 === 2 && item.type === 0x3f) {
      this.movement.face(user, cell);
      this.#explodeMines(cell);
      return true;
    } else return false;
    this.movement.face(user, cell);
    return true;
  }

  react(target: UnitView): boolean {
    const id = this.movement.effects.query(target, 0x6c, 0x46, 1, 0) & 0xff;
    const item = this.rules.items.get(id);
    if (!id || !item) return false;
    if (
      target.kind === 0 &&
      this.#maximum(target, 5) < target.hp + itemValue(item)
    )
      return false;
    const consume =
      target.kind === 0 && (this.game.variables.ev(4035) & 0xff) === 0;
    return (
      (!consume || this.count(id) !== 0) &&
      this.use(target, id, target, consume)
    );
  }
}
