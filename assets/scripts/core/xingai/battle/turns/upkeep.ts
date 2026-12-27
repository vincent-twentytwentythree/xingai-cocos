import { TIMED_GRANTS } from '../../eex/handlers/extensions';
import type { CampaignState } from '../../state/records/campaign';
import { UNIT_COUNT } from '../../state/records/layout';
import type { UnitView } from '../../state/records/unit';
import { maximumResource, type DeploymentRules } from '../map/deployment';
import type { BattleMovement } from '../map/movement';
import { shapeCells } from '../map/range';
import type { BattleActions } from '../rules/actions';
import { CombatRolls } from '../rules/combat-rolls';
import type { BattleStrategies } from '../rules/strategies';

export function terrainRecovery(terrain: number): number {
  if (terrain === 18) return 25;
  if (terrain === 21) return 15;
  return terrain === 19 || terrain === 20 || terrain === 22 ? 20 : 0;
}

export function refreshBattleVisibility(
  game: CampaignState,
  movement: BattleMovement,
): void {
  if (game.memory.r8(0x501bd2) < 2) return;
  game.memory.write(0x4934b0, battleVisibility(game, movement));
}

export function battleVisibility(
  game: CampaignState,
  movement: BattleMovement,
): Uint8Array {
  const { memory } = game;
  const { map, effects } = movement;
  const visibility = memory
    .slice(0x4934b0, map.width * map.height)
    .map((value) => value & 0xc);
  for (let slot = 0; slot < UNIT_COUNT; ++slot) {
    const unit = game.unit(slot);
    if (!unit.onMap || unit.personId < 0) continue;
    const [effect] = effects.querySources(unit.personId, 65, 0, 1, 0);
    const sight = effect & 0xff;
    const entry = memory.r32(0x4d1400 + 4 * (sight >= 12 ? sight - 2 : 6));
    const group = slot < 60 || unit.kind === 5 ? 1 : 2;
    for (const cell of [
      unit.position,
      ...shapeCells(memory, map, entry, unit.position),
    ]) {
      if (!map.inBounds(cell)) continue;
      visibility[cell.x + cell.y * map.width] |= group;
    }
  }
  return visibility;
}

export class BattlePhaseUpkeep {
  private readonly rolls: CombatRolls;

  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
    private readonly movement: BattleMovement,
    private readonly actions: BattleActions,
    private readonly strategies: BattleStrategies,
  ) {
    this.rolls = new CombatRolls(game);
  }

  side(side: 0 | 1): void {
    const { memory, variables } = this.game;
    if ((variables.ev(4077) & 0xff) !== 2) variables.setEv(4077, side);
    this.tickGrantedEffects(side);
    const start = side === 0 ? 0 : 60;
    const end = side === 0 ? 60 : UNIT_COUNT;
    const units: UnitView[] = [];
    for (let slot = start; slot < end; ++slot) {
      const unit = this.game.unit(slot);
      if (!unit.onMap || unit.personId < 0) continue;
      units.push(unit);
      this.recoverStatus(unit);
      this.decayBuffs(unit);
    }
    if (side === 0) memory.fill(0x508a00 + 60, UNIT_COUNT - 60, 0);
    else memory.fill(0x508a00, 60, 0);
    for (const unit of units)
      if (unit.statusTurns(3)) this.poison(unit, 20, true);
    for (const unit of units) this.regenerate(unit);
  }

  playerRound(): void {
    this.rolls.refillDecks();
    const { memory } = this.game;
    for (let index = 0; index < 10; ++index) {
      const address = 0x501ae2 + 3 * index;
      const timer = memory.r8(address + 2);
      if (timer === 0xff) continue;
      if (timer === 0) {
        const x = memory.r8(address);
        const y = memory.r8(address + 1);
        this.movement.map.revertObstacle({ x, y });
        memory.w8(0x501ae1, memory.r8(0x501ae1) - 1);
        memory.w16(address, 0xffff);
      }
      memory.w8(address + 2, timer - 1);
    }
  }

  private recovery(unit: UnitView, fade: boolean): number {
    const raw = this.game.person(unit.personId).ability(4);
    const half = Math.trunc(raw / 2);
    if (fade) return raw > 100 ? 10 : Math.max(60 - half, 0);
    return this.movement.effects.query(unit, 2, 0x1c, 1, 1) ? 100 : half;
  }

  private tickGrantedEffects(side: number): void {
    const { memory } = this.game;
    let address = TIMED_GRANTS;
    for (let count = 0; count < 0x400; ++count, address += 4) {
      if (memory.r8(address) === 0xff) {
        if (memory.r8(address + 1) === 0xff) break;
        address += 2;
      }
      const turns = memory.r8(address + 1);
      if (turns === 0 || turns >= 100) continue;
      const slot = this.game.unitSlotOfPerson(memory.r16(address + 2));
      if (slot >= 0) {
        const unit = this.game.unit(slot);
        if ((unit.side & 1) === side) continue;
        if (
          turns === 1 &&
          !this.rolls.chance2(
            this.recovery(unit, true),
            'phase-grant-fade',
            true,
          )
        )
          continue;
      }
      memory.w8(address + 1, turns - 1);
    }
  }

  private recoverStatus(unit: UnitView): void {
    if (!unit.status) return;
    const { effects } = this.movement;
    if (
      effects
        .neighbours(unit, true)
        .some(
          (other) =>
            other.onMap &&
            other.side === unit.side &&
            effects.query(other, 0x64, 0x7b, 1, 1),
        )
    ) {
      unit.status = 0;
      return;
    }
    const recovery = this.recovery(unit, false);
    const mode = this.game.variables.ev(4023) & 0xff;
    for (let index = 0; index < 4; ++index) {
      const turns = unit.statusTurns(index);
      if (!turns) continue;
      if (recovery >= 100) unit.setStatusTurns(index, 0);
      else if (turns > 1) unit.setStatusTurns(index, turns - 1);
      else if (
        mode === 0
          ? this.rolls.chance2(recovery, 'phase-status')
          : mode === 1
            ? recovery >= this.rolls.deck(0x501bf6, 1)
            : true
      )
        unit.setStatusTurns(index, 0);
    }
  }

  private decayBuffs(unit: UnitView): void {
    const { memory } = this.game;
    const fade = this.recovery(unit, true);
    const recover = this.recovery(unit, false);
    for (let stat = 0; stat < 6; ++stat) {
      const level = unit.buff(stat);
      if (level >= 5) unit.setBuff(stat, level - 1);
      else if (level === 4 && this.rolls.chance2(fade, 'phase-buff-fade', true))
        unit.setBuff(stat, 3);
      else if (level < 3) {
        if (recover === 100) unit.setBuff(stat, 3);
        else if (level < 2 || this.rolls.chance2(recover, 'phase-debuff'))
          unit.setBuff(stat, level + 1);
      }
    }
    const timer = (address: number, expire: () => boolean) => {
      const turns = memory.r8(address);
      if (turns > 1) memory.w8(address, turns - 1);
      else if (turns === 1 && expire()) memory.w8(address, 0);
    };
    if (unit.kind === 0)
      timer(0x501b00 + unit.slot, () =>
        this.rolls.chance2(fade, 'phase-diligence', true),
      );
    if (unit.slot >= 60)
      timer(0x501ad8 + unit.slot, () => {
        if (!this.rolls.chance2(100, 'phase-control')) return false;
        unit.kind -= 3;
        unit.ai = 1;
        return true;
      });
  }

  private maximum(unit: UnitView, stat: 5 | 6): number {
    return maximumResource(
      this.game,
      this.game.person(unit.personId),
      this.rules,
      stat,
    );
  }

  private poison(unit: UnitView, percent: number, showResult = false): void {
    const damage = Math.max(
      Math.trunc((this.maximum(unit, 5) * percent) / 100),
      1,
    );
    const remaining = Math.max(unit.hp - damage, 1);
    if (showResult)
      this.actions.reportResult(
        unit.slot,
        0,
        unit.hp - remaining,
        0,
        0,
        0,
        0,
        true,
        true,
      );
    unit.hp = remaining;
  }

  private regenerate(unit: UnitView): void {
    const { effects } = this.movement;
    this.strategies.turnAuras(unit);
    for (let index = 0; index < 7; ++index) {
      const stats = effects.query(unit, 0x90 + index, 0x66, 3, 0) & 0xff;
      if (stats === 0x3f) {
        if ([0, 1, 2, 3, 4, 5].some((stat) => unit.buff(stat) < 4))
          for (let stat = 0; stat < 6; ++stat) unit.setBuff(stat, 6);
        break;
      }
      for (let stat = 0; stat < 6; ++stat) {
        const level = unit.buff(stat);
        if (stats & (1 << stat) && level < 4) {
          this.actions.focusAttribute(unit.position);
          unit.setBuff(stat, level < 3 ? 3 : 6);
        }
      }
    }
    const maxHp = this.maximum(unit, 5);
    const terrain = terrainRecovery(this.movement.terrainAt(unit.position));
    let hp =
      Math.trunc((maxHp * terrain) / 100) +
      Math.trunc((maxHp * effects.query(unit, 0, 0x25, 0, 0)) / 100);
    let mp =
      terrain +
      effects.query(unit, 1, 0x1b, 0, 0) +
      effects.query(unit, 0x32, 0x44, 0, 0);
    if (unit.statusTurns(3)) {
      hp >>= 1;
      mp >>= 1;
    }
    if (hp > 0) hp = Math.min(hp, maxHp - unit.hp);
    if (mp > 0) mp = Math.min(mp, this.maximum(unit, 6) - unit.mp);
    const person = this.game.person(unit.personId);
    const sp = effects.query(unit, 0x69, 0, 0, 0);
    const spGain = Math.min(255 - person.sp, sp);
    if (sp) person.sp += spGain;
    const { progression } = this.actions;
    const bonus =
      unit.kind === 0 ? 100 + progression.equipmentExpBonus(person) : 0;
    const [exp, weapon, armour] =
      unit.kind === 0
        ? [0x1d, 0x73, 0x73].map((effect, index) =>
            Math.trunc(
              (effects.query(unit, 3 + index, effect, 0, 0) * bonus) / 100,
            ),
          )
        : [0, 0, 0];
    if (Math.max(hp, mp, spGain, exp, weapon, armour) > 0)
      this.actions.reportResult(
        unit.slot,
        spGain || 0x100,
        -hp,
        -mp,
        exp,
        weapon,
        armour,
        true,
        true,
      );
    unit.hp += hp;
    unit.mp += mp;
    if (unit.kind !== 0) return;
    progression.gainExp(unit, exp);
    progression.gainEquipmentExp(unit, 0, weapon);
    progression.gainEquipmentExp(unit, 1, armour);
  }
}
