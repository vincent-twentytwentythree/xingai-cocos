import { PERSON_COUNT } from '../../state/memory/layout';
import type { CampaignState } from '../../state/records/campaign';
import type { UnitView } from '../../state/records/unit';
import { battleFamily } from '../map/terrain';

const LEARNER_ROWS = 0x500c37;
const CURRENT_UNIT = 0x500ac0;
export const ATTACK_MODE = 0x500e9a;

export interface BattleSkill {
  readonly name?: string;
  readonly range_code: number;
  readonly pierce_shape: number;
  readonly sp_cost: number;
  readonly value: number;
}

export function withBattleSkill<T>(
  game: CampaignState,
  id: number,
  action: () => T,
): T {
  const { memory } = game;
  const previous = memory.r16(ATTACK_MODE);
  memory.w16(ATTACK_MODE, 2 | (id << 8));
  try {
    return action();
  } finally {
    memory.w16(ATTACK_MODE, previous);
  }
}

export interface BattleSkillTable {
  readonly bisha: { readonly skills: readonly BattleSkill[] };
}

export function knowsBattleSkill(
  game: CampaignState,
  pid: number,
  skill: number,
): boolean {
  if (pid < 0 || pid >= PERSON_COUNT || skill < 0 || skill >= 80) return false;
  const person = game.person(pid);
  const { memory } = game;
  const row = memory.r32(LEARNER_ROWS) + 16 * skill;
  if (memory.r8(row + 15) === battleFamily(person.classId)) return true;
  for (let slot = 0; slot < 5; ++slot) {
    const entry = row + 3 * slot;
    if (memory.r16(entry) === pid && person.level >= memory.r8(entry + 2))
      return true;
  }
  return false;
}

export function familyBattleSkill(game: CampaignState, unit: UnitView): number {
  const family = battleFamily(game.person(unit.personId).classId);
  return game.memory.r8(0x4d20c0 + 40 * 8 + family);
}

export function battleSkillType(
  game: CampaignState,
  unit: UnitView,
  skills?: readonly BattleSkill[],
): 0 | 1 | 2 {
  if (game.variables.ev(4059) || unit.personId < 0) return 0;
  const familySkill = familyBattleSkill(game, unit);
  if (!familySkill && unit.ai === 7) return 1;
  const cost = familySkill
    ? (skills?.[0x4f + familySkill]?.sp_cost ?? 255)
    : game.variables.ev(4061) & 0xff;
  if (unit.statusTurns(1) || game.person(unit.personId).sp < cost) return 0;
  return familySkill ? 2 : 1;
}

export function spendBattleSkill(
  game: CampaignState,
  unit: UnitView,
  skill: BattleSkill | undefined,
): void {
  const person = game.person(unit.personId);
  person.sp = Math.max(0, person.sp - (skill?.sp_cost ?? 255));
}

export function selectedBattleSkill(
  game: CampaignState,
  unit: UnitView,
  skills?: readonly BattleSkill[],
): BattleSkill | undefined {
  const { memory } = game;
  if (memory.r8(CURRENT_UNIT) !== unit.slot || memory.r8(ATTACK_MODE) !== 2)
    return;
  const id = memory.r8(ATTACK_MODE + 1);
  return id === 0 ? undefined : skills?.[id];
}
