import type { GbkCodec } from '../../state/memory/gbk';
import { EV_COUNT } from '../../state/records/layout';

export interface EexVariable {
  readonly var: number;
  readonly neg?: true;
}

export type EexNumber = number | EexVariable;

export interface EexExtension {
  readonly sub: number;
  readonly fn: string;
  readonly nums: readonly EexNumber[] | null;
  readonly text: string;
}

interface ExtensionSpec {
  readonly name: string;
  readonly fixed?: number;
  readonly list?: number;
  readonly opaque?: true;
}

export const EXT_COMMANDS: readonly ExtensionSpec[] = [
  { name: 'rename_person' },
  { name: 'cast_on_persons', fixed: 3, list: Infinity },
  { name: 'cast_on_points', fixed: 4, list: Infinity },
  { name: 'cast_on_rect', fixed: 8 },
  { name: 'learn_strategy', fixed: 3 },
  { name: 'learn_skill', fixed: 4 },
  { name: 'learn_special', fixed: 4 },
  { name: 'set_shop', fixed: 2 },
  { name: 'map_extend', fixed: 1 },
  { name: 'ending_cast', list: Infinity },
  { name: 'equip_skill', fixed: 1 },
  { name: 'limit_ai_area_units', fixed: 5, list: Infinity },
  { name: 's_picture', list: 10 },
  { name: 'call_function', opaque: true },
  { name: 'battle_tint', fixed: 3 },
  { name: 'change_anim', opaque: true },
  { name: 'clear_left_person', fixed: 1 },
  { name: 'limit_ai_area_rect', fixed: 8 },
  { name: 'party_to_average_level' },
  { name: 'clear_pt_patch', fixed: 1 },
  { name: 'preload_files', fixed: 2 },
  { name: 'unit_acted_flag', fixed: 3 },
  { name: 'set_ending', fixed: 2 },
  { name: 'set_biography', list: Infinity },
  { name: 'click_voice', list: 3 },
  { name: 'r_number', list: 7 },
  { name: 'random_number', fixed: 1 },
  { name: 'clear_merit', list: Infinity },
  { name: 'r_picture', list: 6 },
  { name: 'call_pl_function', opaque: true },
  { name: 'r_text', opaque: true },
  { name: 'battle_viewport', opaque: true },
  { name: 'control_anim', opaque: true },
  { name: 'black_rect', opaque: true },
  { name: 'choice_menu', fixed: 2 },
  { name: 'grant_skill_timed', fixed: 4 },
  { name: 'growth_grade_mod', fixed: 3 },
];

export const EXT_TESTS: readonly ExtensionSpec[] = [
  { name: 'picture_done', fixed: 1 },
  { name: 'value_at_most', fixed: 2 },
  { name: 'membership_is', fixed: 2 },
  { name: 'terrain_under_unit', fixed: 3 },
  { name: 'phase_is', fixed: 1 },
  { name: 'unit_status_bit', fixed: 4 },
];

export const SPECIAL_FUNCTION_COUNT = 6;

export function parseExtension(
  op: number,
  sub: number,
  raw: string,
  gbk: GbkCodec,
  fail: (reason: string) => never,
): EexExtension {
  const spec = (op === 0x72 ? EXT_COMMANDS : EXT_TESTS)[sub];
  if (!spec) fail(`unknown extension subcommand ${sub}`);
  if (spec.opaque) return { sub, fn: spec.name, nums: null, text: raw };

  // The converter skips one GBK byte per separator, including empty fields.
  const bytes = gbk.encode(raw);
  const nums: EexNumber[] = [];
  let offset = 0;
  function read(required: boolean): boolean {
    const start = offset;
    let indirect = false;
    let neg = false;
    while (bytes[offset] === 0x2a || bytes[offset] === 0x2d) {
      indirect ||= bytes[offset] === 0x2a;
      neg ||= bytes[offset] === 0x2d;
      offset++;
    }
    const digits = offset;
    let value = 0;
    while (bytes[offset] >= 0x30 && bytes[offset] <= 0x39) {
      value = value * 10 + bytes[offset++] - 0x30;
    }
    if (offset === start && !required) return false;
    if (offset === digits) {
      nums.push(0);
    } else if (indirect) {
      if (value >= EV_COUNT)
        fail(`extension EV index ${value} exceeds ${EV_COUNT - 1}`);
      nums.push(neg ? { var: value, neg: true } : { var: value });
    } else {
      if (value > (neg ? 0x80000000 : 0x7fffffff)) {
        fail('extension number exceeds signed 32-bit width');
      }
      nums.push(neg && value !== 0 ? -value : value);
    }
    offset++;
    return true;
  }

  for (let i = 0; i < (spec.fixed ?? 0); i++) read(true);
  if (op === 0x72 && sub === 10 && (nums[0] === 0 || nums[0] === 1)) {
    const fields = 5 + nums[0];
    for (let i = 0; i < fields; i++) read(true);
  }
  while (nums.length < (spec.list ?? 0) && read(false)) {
    // Read the remaining list fields.
  }
  return {
    sub,
    fn: spec.name,
    nums,
    text: offset === 0 ? raw : gbk.decode(bytes.subarray(offset)),
  };
}
