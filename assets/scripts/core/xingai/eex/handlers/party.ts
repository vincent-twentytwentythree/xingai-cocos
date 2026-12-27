import { PERSON_PTR, PERSON_SIZE } from '../../state/memory/layout';
import type { UnitView } from '../../state/records/unit';
import type { CampaignState } from '../../state/records/campaign';
import { canEquip } from '../../state/records/equipment';
import {
  BAG,
  CONSUMABLES,
  CONSUMABLE_START,
  CURRENT_PERSON,
  FACE_TABLE,
  NO_ITEM,
} from '../../state/records/layout';
import type { EexHandler, EexInvocation } from '../machine/host';
import { readEexInteger } from './operands';
import {
  complete,
  effectWait,
  inputWait,
  type CommonEffect,
  type CommonEexProtocol,
  type CommonResult,
} from './protocol';
import { setPersonMerit, type TransferRules } from './transfer';

export interface EexItem {
  readonly id: number;
  readonly name: string;
  readonly icon?: number;
  readonly category_code: number;
  readonly type?: number;
  readonly growth?: number;
  readonly value?: number;
  readonly special?: number | null;
  readonly special_value?: number;
  readonly price?: number;
  readonly treasure: boolean;
  readonly unk_13?: number;
  readonly unk_18: number;
}

export interface EexClass {
  readonly id: number;
  readonly name?: string;
  readonly family: number;
  readonly move?: number;
  readonly attack_range?: number;
  readonly equip_raw: readonly number[];
}

export interface PartyRules {
  readonly classes?: ReadonlyMap<number, EexClass>;
  readonly levelUp?: (
    state: CampaignState,
    person: number,
    levels: number,
  ) => void;
}

export function compareAttribute(
  actual: number,
  expected: number,
  mode: number,
): boolean {
  if (mode === 0) return actual >= expected;
  if (mode === 1) return actual < expected;
  return actual === expected;
}

export function testPersonAttribute(
  game: CampaignState,
  person: number,
  attribute: number,
  target: number,
  mode: number,
  unit?: UnitView,
): boolean {
  if (attribute === 7 || attribute === 8) {
    if (!unit) return false;
    return compareAttribute(
      attribute === 7 ? unit.hp : unit.mp & 0xffff,
      target,
      mode,
    );
  }
  const { memory } = game;
  const address = memory.r32(PERSON_PTR) + person * PERSON_SIZE;
  if (attribute === 15) {
    for (let slot = 0; slot < 3; ++slot) {
      if (memory.r8(address + 0x2e + 3 * slot) === target) {
        game.variables.setEv(4068, person);
        return true;
      }
    }
    return false;
  }
  return compareAttribute(
    personAttribute(game, address, attribute),
    target,
    mode,
  );
}

function personAttribute(game: CampaignState, address: number, attr: number) {
  const { memory } = game;
  if (attr < 5) return memory.r16(address + 0x11 + 2 * attr);
  if (attr === 5) return memory.r32(address + 0x1b);
  if (attr === 6) return memory.r16(address + 0x1f);
  if (attr === 9) return memory.r8(address + 0x2c);
  if (attr > 9 && attr !== 15) return memory.r8(address + 0x17 + attr);
  return 0;
}

/** Returns undefined when the script operands are ignored by the source. */
export function writePersonAttribute(
  game: CampaignState,
  person: number,
  attr: number,
  mode: number,
  value: number,
  growthSum?: TransferRules['growthSum'],
  unitResource?: (attr: 7 | 8, value: number, mode: 1 | 2) => boolean,
): boolean | undefined {
  if (person > 0x400 || attr > 15 || mode > 2) return undefined;
  const { memory } = game;
  const address = memory.r32(PERSON_PTR) + person * PERSON_SIZE;
  const current = personAttribute(game, address, attr);
  const slot =
    attr === 7 || attr === 8 || attr === 15
      ? game.unitSlotOfPerson(person)
      : -1;
  const unit = slot >= 0 ? game.unit(slot) : undefined;
  if (attr === 7 || attr === 8) {
    const resource = attr === 7 ? (unit?.hp ?? 0) : (unit?.mp ?? 0) & 0xffff;
    const next = mode === 2 ? Math.max(0, resource - (value >>> 0)) : value;
    return unitResource?.(attr, next, mode === 1 ? 1 : 2) ?? false;
  }
  if (attr === 9) return false;
  let changed = false;
  if (attr < 7 && person < 102 && memory.r8(address + 0x2a) !== 0xff) {
    if (mode === 0) {
      changed = setPersonMerit(game, person, attr, value, growthSum);
    } else {
      const merit = 0x508400 + 14 * person + 2 * attr;
      const bonus = memory.r8(address + 0x2a) === 0 ? memory.r16s(merit) : 0;
      const next =
        (bonus + (mode === 1 ? value : -Math.min(value, current))) & 0xffff;
      changed = memory.r16(merit) !== next;
      memory.w16(merit, next);
    }
  }
  const amount = mode === 2 ? Math.max(0, current - (value >>> 0)) : value;
  if (attr < 7) {
    const offset = attr === 6 ? 0x1f : 0x11 + 2 * attr;
    if (attr === 5) {
      const next =
        mode === 1
          ? Math.min(current + value, 9999)
          : Math.min(amount >>> 0, 0xffff);
      memory.w32(address + offset, next);
      return changed || current !== next >>> 0;
    }
    const next =
      mode === 1
        ? Math.min(current + value, 9999) & 0xffff
        : Math.min(amount & 0xffff, 9999);
    memory.w16(address + offset, next);
    return changed || current !== next;
  }
  if (attr < 15) {
    const next =
      Math.min(mode === 1 ? current + value : amount >>> 0, 100) & 0xff;
    memory.w8(address + 0x17 + attr, next);
    return current !== next;
  }
  if (mode === 1) {
    if (!unit) return false;
    const index = 0x501a84 + slot;
    const next = value & 0xff;
    changed = memory.r8(index) !== next;
    memory.w8(index, next);
    return changed;
  }
  const next = amount & 0xffff;
  const face = FACE_TABLE + 2 * person;
  changed = memory.r16(address + 4) !== next || memory.r16(face) !== next;
  memory.w16(address + 4, next);
  memory.w16(face, next);
  return changed;
}

export function raisePartyToAverage(
  game: CampaignState,
  levelUp: NonNullable<PartyRules['levelUp']>,
): boolean {
  const members = game.partyIds().filter((person) => person < 127);
  let anyChanged = false;
  for (let pass = 0; pass < 300; pass++) {
    const average = game.partyAverageLevel();
    let changed = false;
    for (const id of members) {
      const person = game.person(id);
      const before = person.level;
      if (before >= average) continue;
      levelUp(game, id, average - before);
      changed ||= person.level !== before;
    }
    if (!changed) break;
    anyChanged = true;
  }
  return anyChanged;
}

function defaultEquipment(
  game: CampaignState,
  person: number,
  cls: EexClass | undefined,
  slots: readonly number[] = [0, 1],
): void {
  const record = game.person(person);
  const level = record.level;
  let tier = Math.min(Math.floor(level / 20), 2);
  let itemLevel = (level >= 60 ? 5 : Math.floor((level % 20) / 4) + 1) - 1;
  if (itemLevel < 1) {
    itemLevel = tier === 0 ? 1 : 5;
    tier = Math.max(0, tier - 1);
  }
  for (const slot of slots) {
    const first = slot === 0 ? 0 : 20;
    const end = slot === 0 ? 20 : 26;
    const type =
      cls?.equip_raw.findIndex(
        (usable, id) => usable !== 0 && id >= first && id < end,
      ) ?? -1;
    const id =
      type < 0
        ? NO_ITEM
        : (game.memory.r8(0x482427 + (type >> 1)) + tier) & 0xff;
    const address = record.address + 0x2e + 3 * slot;
    game.memory.write(
      address,
      Uint8Array.of(id, itemLevel, itemLevel < 5 ? 0 : 0xff),
    );
  }
}

function removeEquipment(
  game: CampaignState,
  id: number,
  slot: number,
  toBag: boolean,
): void {
  const person = game.person(id);
  const item = person.rawEquipment(slot);
  if (item && toBag && game.isMember(id))
    game.inventory.put(item.id, item.level, item.exp);
  person.clearEquipment(slot);
}

export function join(
  game: CampaignState,
  { instruction, site }: EexInvocation,
  rules: PartyRules,
): CommonResult {
  const [person, type, arg] = instruction.args.map((operand) =>
    readEexInteger(game.variables, operand, 'u16'),
  );
  if (person >= 1024) return complete;
  if (site.scenarioKind === 'battle')
    return {
      kind: 'fault',
      reason: 'Battle party changes require unit-side rules',
    };
  const mode = type & 0xff;
  const level = arg === 0xffff ? 0 : arg;
  const member = game.isMember(person);
  if (mode === 0xff) {
    if (level === 0) {
      if (!member) return complete;
      for (let slot = 0; slot < 3; slot++)
        removeEquipment(game, person, slot, true);
    }
    return { kind: 'complete', changed: game.leaveParty(person) };
  }
  if (type === 0 && member) return complete;
  if (type === 1 && level === 101) {
    return { kind: 'complete', changed: game.joinParty(person) };
  }
  const record = game.person(person);
  const average = game.partyAverageLevel() & 0xff;
  const target =
    level < 101
      ? Math.min(100, average + (level & 0xff))
      : Math.max(1, average - ((level + 0x9c) & 0xff));
  const sourceClass =
    type === 1 ? record.classId : game.initialPersonClass(person);
  const current =
    sourceClass === undefined ? undefined : rules.classes?.get(sourceClass);
  if (!current || !rules.levelUp)
    return {
      kind: 'fault',
      reason: 'Party join requires class records and level-up rules',
    };
  const base = current.family < 20 ? 3 * current.family : current.family + 40;
  const classId =
    base < 59 ? base + (target >= 30 ? 2 : target >= 15 ? 1 : 0) : base;
  const changeClass = type !== 1 || record.level < target;
  const defaultClass = rules.classes?.get(changeClass ? classId : current.id);
  if (!defaultClass)
    return { kind: 'fault', reason: 'Missing party join class' };
  if (type !== 1) {
    game.resetPerson(person);
    record.level = 0;
  }
  if (changeClass) {
    record.classId = classId;
    rules.levelUp(game, person, target - record.level);
  }
  defaultEquipment(game, person, defaultClass);
  game.joinParty(person);
  return { kind: 'complete', changed: true };
}

export function changeClass(
  game: CampaignState,
  { instruction, site }: EexInvocation,
  items: ReadonlyMap<number, EexItem>,
  classes: ReadonlyMap<number, EexClass> | undefined,
  recompute: ((game: CampaignState, person: number) => void) | undefined,
): CommonResult {
  const [selector, next] = instruction.args.map((arg) =>
    readEexInteger(game.variables, arg, 'u16'),
  );
  const battle = site.scenarioKind === 'battle';
  const person =
    battle && selector >= 0x400 && selector < 0x403
      ? game.memory.r16(CURRENT_PERSON)
      : selector;
  if (person >= 1024) return complete;
  const recalculate = (game.variables.ev(4081) & 0xff) !== 0;
  if (recalculate && !recompute)
    return {
      kind: 'fault',
      reason: 'Class change requires ability recomputation',
    };
  const record = game.person(person);
  const classId = next & 0xff;
  const cls = classes?.get(classId);
  const changed = record.classId !== classId;
  record.classId = classId;
  let equipped = false;
  // Replace unusable weapons and armour with defaults.
  for (let slot = 0; slot < 2; ++slot) {
    const id = game.memory.r8(record.address + 0x2e + 3 * slot);
    const item = items.get(id);
    if (id === NO_ITEM || !item) continue;
    if (canEquip(item, classId, cls?.equip_raw)) continue;
    defaultEquipment(game, person, cls, [slot]);
    equipped = true;
  }
  if (recalculate) recompute?.(game, person);
  return {
    kind: 'complete',
    changed: changed || equipped || recalculate,
    ...(battle ? { effects: [{ kind: 'battle-refresh' }] } : {}),
  };
}

export function loseItem(
  game: CampaignState,
  { instruction }: EexInvocation,
): CommonResult {
  const item = readEexInteger(game.variables, instruction.args[0], 'u16');
  const { memory, variables } = game;
  let holder = 0x401;
  let address: number | undefined;
  let changed = false;
  if (item < CONSUMABLE_START) {
    const bag = game.inventory.entries().find(({ id }) => id === item);
    if (bag) {
      holder = 0x400;
      address = BAG + 3 * bag.slot;
    } else {
      for (let person = 0; person < 1024 && address === undefined; person++) {
        if (!game.isMember(person)) continue;
        const record = game.person(person).address;
        for (const offset of [0x2e, 0x31, 0x34]) {
          if (memory.r8(record + offset) !== item) continue;
          holder = person;
          address = record + offset;
          break;
        }
      }
    }
    if (address !== undefined) {
      if ((variables.ev(4067) & 0xff) === 0) {
        memory.w8(address, NO_ITEM);
        changed = true;
      }
      const level = memory.r8(address + 1);
      const exp = memory.r8(address + 2);
      changed ||= variables.ev(4069) !== level || variables.ev(4070) !== exp;
      variables.setEv(4069, level);
      variables.setEv(4070, exp);
    }
  } else {
    const consumable = CONSUMABLES + item - CONSUMABLE_START;
    const old = memory.r8(consumable);
    if (old > 0) {
      memory.w8(consumable, old - 1);
      changed = true;
    }
  }
  changed ||= variables.ev(4068) !== holder;
  variables.setEv(4068, holder);
  return { kind: 'complete', test: true, changed };
}

export function recordItem(
  game: CampaignState,
  item: EexItem | undefined,
  raw: number,
): void {
  if (raw < 0xff && ((item?.unk_18 ?? 0) & 1) !== 0)
    game.permanent.write(raw + 0x10, 1);
}

export function setEquipment(
  game: CampaignState,
  { instruction, site }: EexInvocation,
  items: ReadonlyMap<number, EexItem>,
): CommonResult {
  const [person, ...args] = instruction.args.map((arg) =>
    readEexInteger(game.variables, arg, 'u16'),
  );
  if (person >= 1024) return complete;
  if (site.scenarioKind === 'battle')
    return {
      kind: 'fault',
      reason: 'Battle equipment changes require unit refresh rules',
    };
  const codes = args.map((arg) => (arg === 0xffff ? 0 : arg));
  const view = game.person(person);
  let changed = false;
  for (let slot = 0; slot < 3; ++slot) {
    const code = codes[slot * 2];
    if (code === 0) continue;
    if (code === 1) {
      removeEquipment(game, person, slot, codes[1] === 1);
      changed = true;
      continue;
    }
    let level = slot === 2 ? 0xff : codes[slot * 2 + 1] & 0xff;
    const id = level === 0xfe ? code : (code - 2 + [0, 70, 109][slot]) & 0xff;
    if (level === 0xfe) level = 0;
    const item = items.get(id);
    if (!item || item.category_code !== slot) continue;
    const max = item.treasure ? 10 : 5;
    if (level === 0) {
      level = item.treasure
        ? Math.min(Math.floor(view.level / 6) + 1, 9)
        : view.level >= 60
          ? 5
          : Math.floor((view.level % 20) / 4) + 1;
    } else if (level !== 0xff) level = Math.min(level, max);
    const exp = level < max ? 0 : level === 9 ? 0xfe : 0xff;
    const address = view.address + 0x2e + 3 * slot;
    game.memory.w8(address, id);
    if (slot < 2) game.memory.write(address + 1, Uint8Array.of(level, exp));
    if (game.isMember(person)) recordItem(game, item, id);
    changed = true;
  }
  return { kind: 'complete', changed };
}

function itemParameters(
  game: CampaignState,
  invocation: EexInvocation,
  items: ReadonlyMap<number, EexItem>,
) {
  const { instruction, site } = invocation;
  const [itemArg, levelArg, flags] = instruction.args.map((operand) =>
    readEexInteger(game.variables, operand, 'u16'),
  );
  const id = itemArg === 0xffff ? game.variables.ev(4025) & 0xffff : itemArg;
  let level = levelArg === 0xffff ? 0 : levelArg;
  const item = items.get(id & 0xff);
  if (!item) return undefined;
  if (item.category_code <= 1 && level === 0) {
    const average = game.partyAverageLevel();
    level = item.treasure
      ? Math.min(9, Math.floor(average / 6) + 1)
      : average >= 60
        ? 5
        : Math.floor((average % 20) / 4) + 1;
  }
  return {
    id,
    item,
    level,
    show: site.scenarioKind === 'story' || (flags !== 0xffff && flags !== 0),
  };
}

export function commitItemGrant(
  game: CampaignState,
  item: EexItem,
  id: number,
  level: number,
): void {
  if (item.category_code !== 3) {
    const accessory = item.category_code === 2;
    game.inventory.put(
      item.id,
      accessory ? 0xff : Math.min(level, item.treasure ? 10 : 5),
      accessory ? 0xff : 0,
    );
  }
  recordItem(game, item, id);
}

export function getItemHandler(
  items: ReadonlyMap<number, EexItem>,
  battleLift?: (
    game: CampaignState,
    invocation: EexInvocation,
    item: EexItem,
  ) => Extract<CommonEffect, { kind: 'battle-item-lift' }> | undefined,
): EexHandler<CampaignState, CommonEexProtocol> {
  function grantItem(
    game: CampaignState,
    item: EexItem,
    id: number,
    level: number,
    show: boolean,
    lifted = false,
  ): CommonResult {
    const count = item.category_code === 3 ? level + 1 : 1;
    if (item.category_code === 3)
      game.inventory.changeConsumables(item.id, count);
    if (show)
      return inputWait(
        {
          kind: 'grant',
          item: id,
          level,
          count,
          text: `得到了${item.name}！`,
        },
        { kind: 'grant', rawId: id, item: item.id, level, lifted },
      );
    commitItemGrant(game, item, id, level);
    return { kind: 'complete', changed: true };
  }

  return {
    execute(game, invocation) {
      const grant = itemParameters(game, invocation, items);
      if (!grant) return complete;
      const { item, id, level } = grant;
      const effect = battleLift?.(game, invocation, item);
      if (effect)
        return effectWait(effect, {
          kind: 'grant',
          rawId: id,
          item: item.id,
          level,
          lifted: true,
        });
      return grantItem(
        game,
        item,
        id,
        level,
        Boolean(battleLift) || grant.show,
      );
    },
    resume(game, _invocation, pending, reply) {
      const grant = pending.continuation;
      if (grant?.kind !== 'grant')
        return { kind: 'fault', reason: 'Missing grant continuation' };
      const item = items.get(grant.item);
      if (!item) return { kind: 'fault', reason: 'Missing pending grant item' };
      if (pending.request.kind === 'effect') {
        if (reply.kind !== 'effect' || reply.payload.kind !== 'done')
          return {
            kind: 'reject',
            reason: 'Expected item lift acknowledgement',
          };
        return grantItem(game, item, grant.rawId, grant.level, true, true);
      }
      if (reply.kind !== 'input' || reply.payload?.kind !== 'ack')
        return { kind: 'reject', reason: 'Expected grant acknowledgement' };
      commitItemGrant(game, item, grant.rawId, grant.level);
      return {
        kind: 'complete',
        changed: true,
        ...(grant.lifted && {
          effects: [
            { kind: 'battle-item-lift-end' },
            { kind: 'battle-refresh' },
          ],
        }),
      };
    },
  };
}
