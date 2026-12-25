import type { XingaiMemory } from '../memory/memory';
import type { CampaignState } from './campaign';
import { PERSON_STATS, type PersonView } from './person';

const GROWTH_KEYS = [...PERSON_STATS, 'hp', 'mp'] as const;
const GROWTH_ADJUSTMENTS = 0x507ec0;
const GROWTH_SCAN_BYTES = 0x904;

export type ClassGrowth = Readonly<
  Partial<Record<(typeof GROWTH_KEYS)[number], number>>
>;

function abilityGrade(raw: number): number {
  if (raw >= 99) return 10;
  if (raw >= 90) return 8;
  if (raw >= 70) return 6;
  if (raw >= 50) return 4;
  return 2;
}

function adjustment(
  memory: XingaiMemory,
  stat: number,
  person: number,
): number {
  const bytes = memory.slice(GROWTH_ADJUSTMENTS, GROWTH_SCAN_BYTES);
  let offset = 0;
  for (let n = 0; n < 0x900 && offset + 1 < bytes.length; ++n, ++offset) {
    if (bytes[offset] !== 0xff) continue;
    const key = bytes[++offset];
    if (key === 0xff) break;
    if (key !== stat) continue;
    for (let entry = offset + 1; entry + 2 < bytes.length; entry += 3) {
      const amount = bytes[entry];
      if (amount === 0xff) break;
      const id = bytes[entry + 1] | (bytes[entry + 2] << 8);
      if (id === person) return amount < 0x80 ? amount : amount - 0xff;
    }
    break;
  }
  return 0;
}

type GrowthLookup = (classId: number) => ClassGrowth | undefined;

function statGrowth(
  game: CampaignState,
  person: PersonView,
  stat: number,
  lookup: GrowthLookup,
) {
  const modifier = adjustment(game.memory, stat, person.id);
  return (classId: number) => {
    const base = lookup(classId)?.[GROWTH_KEYS[stat]] ?? 0;
    return stat >= 5
      ? base + modifier
      : Math.max(base + abilityGrade(person.ability(stat)) + 2 * modifier, 0) >>
          1;
  };
}

function totalGrowth(
  person: PersonView,
  growth: (classId: number) => number,
): number {
  let remaining = person.level;
  let classId = person.classId;
  const tier = classId <= 59 ? classId % 3 : 0;
  let sum = 0;
  if (tier === 2 && remaining >= 30) {
    sum += growth(--classId) * 15;
    remaining -= 15;
  }
  if (tier >= 1 && remaining >= 15) {
    sum += growth(classId - 1) * 15;
    remaining -= 15;
  }
  return sum + growth(person.classId) * remaining;
}

export function currentPersonGrowth(
  game: CampaignState,
  person: PersonView,
  stat: number,
  lookup: GrowthLookup,
): number {
  return statGrowth(game, person, stat, lookup)(person.classId);
}

export function personGrowthSum(
  game: CampaignState,
  person: PersonView,
  stat: number,
  lookup: GrowthLookup,
): number {
  return totalGrowth(person, statGrowth(game, person, stat, lookup));
}

export function meritBonus(
  game: CampaignState,
  person: PersonView,
  stat: number,
): number {
  return person.id < 0x66 && person.army === 0
    ? game.memory.r16s(0x508400 + 14 * person.id + 2 * stat)
    : 0;
}

export function addDeploymentGrowth(
  game: CampaignState,
  person: PersonView,
  lookup: GrowthLookup,
): void {
  for (let stat = 0; stat < GROWTH_KEYS.length; ++stat) {
    const gain = personGrowthSum(game, person, stat, lookup);
    if (stat < 5)
      person.setStat(stat, Math.min(person.stat(stat) + gain, 9999));
    else if (stat === 5)
      person.hpBase = Math.min(
        game.memory.r32(person.address + 0x1b) + gain,
        9999,
      );
    else person.mpBase = Math.min(person.mpBase + gain, 9999);
  }
}

export function recomputePersonAbilities(
  game: CampaignState,
  personId: number,
  lookup: GrowthLookup,
  base?: { readonly hp: number; readonly mp: number },
): void {
  const person = game.person(personId);
  for (let stat = 0; stat < GROWTH_KEYS.length; ++stat) {
    const growth = statGrowth(game, person, stat, lookup);
    const value = totalGrowth(person, growth) + meritBonus(game, person, stat);
    if (stat < 5) {
      person.setStat(stat, value + person.ability(stat));
    } else {
      const promotion =
        person.army !== 0xff && person.classId <= 59
          ? 2 * (person.classId % 3) * growth(person.classId)
          : 0;
      const initial = stat === 5 ? base?.hp : base?.mp;
      game.memory.w16(
        person.address + (stat === 5 ? 0x1b : 0x1f),
        value + promotion + (initial ?? 0),
      );
    }
  }
}

/** Silent level-up shared by story joins and EEX data transfers. */
export function levelUpPerson(
  game: CampaignState,
  personId: number,
  levels: number,
  classGrowth: (classId: number) => ClassGrowth | undefined,
): void {
  const person = game.person(personId);
  const count = Math.min(levels, 255 - person.level);
  if (count <= 0) return;
  person.level += count;
  const recalculate = game.variables.ev(4094) !== 0;
  for (let stat = 0; stat < GROWTH_KEYS.length; ++stat) {
    const growth = statGrowth(game, person, stat, classGrowth);
    if (recalculate && stat < 5) {
      const value =
        totalGrowth(person, growth) +
        person.ability(stat) +
        meritBonus(game, person, stat);
      if (person.army !== 0 || value > person.stat(stat)) {
        person.setStat(stat, Math.min(value, 9999));
      }
      continue;
    }
    const gain = growth(person.classId);
    for (let level = 0; level < count; ++level) {
      if (stat < 5)
        person.setStat(stat, Math.min(person.stat(stat) + gain, 9999));
      else if (stat === 5) {
        person.hpBase = Math.min(
          game.memory.r32(person.address + 0x1b) + gain,
          9999,
        );
      } else {
        person.mpBase = Math.min(person.mpBase + gain, 9999);
      }
    }
  }
  if (person.level >= 100) person.exp = 0xff;
}
