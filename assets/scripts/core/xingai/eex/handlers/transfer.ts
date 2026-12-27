import type { CampaignState } from '../../state/records/campaign';
import { PERSON_PTR, PERSON_SIZE } from '../../state/memory/layout';
import {
  FACE_TABLE,
  R_SPRITES,
  S_SPRITES,
  UNITS,
  UNIT_SIZE,
} from '../../state/records/layout';
import type { EexInvocation } from '../machine/host';
import { readEexInteger } from './operands';
import { complete, type CommonResult } from './protocol';

type Field = readonly [offset: number, width: 1 | 2 | 4];
const personFields: readonly (Field | null)[] = [
  null,
  [4, 2],
  [0x11, 2],
  [0x13, 2],
  [0x15, 2],
  [0x17, 2],
  [0x19, 2],
  [0x1b, 2],
  [0x1f, 2],
  [0x21, 1],
  [0x22, 1],
  [0x23, 1],
  [0x24, 1],
  [0x25, 1],
  [0x27, 1],
  [0x29, 1],
  [0x2a, 1],
  [0x2b, 1],
  [0x2c, 1],
  [0x2d, 1],
  [0x2e, 1],
  [0x2f, 1],
  [0x30, 1],
  [0x31, 1],
  [0x32, 1],
  [0x33, 1],
  [0x34, 1],
  null,
  null,
  null,
  null,
  [0x35, 2],
];
const unitFields: Readonly<Partial<Record<number, Field>>> = {
  28: [4, 1],
  29: [6, 1],
  30: [7, 1],
  32: [0xe, 1],
  33: [0x10, 4],
  34: [0x14, 4],
};

function location(
  game: CampaignState,
  id: number,
  field: number,
): Field | undefined {
  const entry = personFields[field];
  if (entry)
    return [
      game.memory.r32(PERSON_PTR) + id * PERSON_SIZE + entry[0],
      entry[1],
    ];
  if (field === 0 || field === 27)
    return [(field === 0 ? R_SPRITES : S_SPRITES) + id * 2, 2];
  const slot = game.unitSlotOfPerson(id);
  if (slot < 0) return undefined;
  const unit = unitFields[field] ?? ([field - 0xb, 1] as const);
  return [UNITS + UNIT_SIZE * slot + unit[0], unit[1]];
}

export interface TransferRules {
  readonly onFieldWritten?: (state: CampaignState) => void;
  readonly levelUp?: (
    state: CampaignState,
    person: number,
    levels: number,
  ) => void;
  readonly growthSum?: (
    state: CampaignState,
    person: number,
    stat: number,
  ) => number;
}

export function setPersonMerit(
  game: CampaignState,
  person: number,
  stat: number,
  value: number,
  growthSum: TransferRules['growthSum'],
): boolean {
  const { memory } = game;
  const record = game.person(person);
  const merit = 0x508400 + 14 * person + 2 * stat;
  const base =
    stat < 5
      ? (growthSum?.(game, person, stat) ?? 0) + record.ability(stat)
      : memory.r16(record.address + (stat === 5 ? 0x1b : 0x1f)) -
        memory.r16s(merit);
  const bonus = ((value & 0xffff) - base) & 0xffff;
  const changed = memory.r16(merit) !== bonus;
  memory.w16(merit, bonus);
  return changed;
}

export function transfer(
  game: CampaignState,
  { instruction }: EexInvocation,
  rules: TransferRules,
): CommonResult {
  const { memory, variables } = game;
  const [variable, direction, person, selector] = instruction.args;
  const index = readEexInteger(variables, variable, 'u32');
  const oldEv = variables.ev(index);
  const dir = readEexInteger(variables, direction, 'u16');
  const id = readEexInteger(variables, person, 'u16');
  const field = readEexInteger(variables, selector, 'u16');
  const loc = location(game, id, field);
  if (!loc) return complete;
  const [address, width] = loc;
  const before =
    width === 1
      ? memory.r8(address)
      : width === 2
        ? memory.r16(address)
        : memory.r32(address);
  if (dir === 0) {
    variables.setEv(index, before);
    return { kind: 'complete', changed: oldEv !== before };
  }
  if (field === 18 && (oldEv & 0xff) > before) {
    if (!rules.levelUp)
      return {
        kind: 'fault',
        reason:
          'Person growth rules are required for a transfer that raises level',
      };
    rules.levelUp(game, id, (oldEv & 0xff) - before);
    rules.onFieldWritten?.(game);
    return { kind: 'complete', changed: true };
  }
  const value =
    width === 1 ? oldEv & 0xff : width === 2 ? oldEv & 0xffff : oldEv;
  let changed = before !== value;
  if (field >= 2 && field <= 8 && id < 102 && game.person(id).army !== 0xff) {
    const stat = field - 2;
    if (stat < 5 && !rules.growthSum)
      return {
        kind: 'fault',
        reason: 'Person growth rules are required to calculate transfer merit',
      };
    changed = setPersonMerit(game, id, stat, value, rules.growthSum) || changed;
  }
  if (width === 1) memory.w8(address, value);
  else if (width === 2) memory.w16(address, value);
  else memory.w32(address, value);
  if (field === 1) {
    const face = FACE_TABLE + id * 2;
    changed ||= memory.r16(face) !== value;
    memory.w16(face, value);
  }
  rules.onFieldWritten?.(game);
  return { kind: 'complete', changed };
}
