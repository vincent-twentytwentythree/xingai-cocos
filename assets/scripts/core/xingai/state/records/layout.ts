export const GS = 0x4b0770;
export const FLAGS = 0x492fc8;
export const FLAG_COUNT = 0x2000 * 8;
export const EV = 0x502000;
export const EV_COUNT = 4096;
export const PT = 0x506000;
export const PT_COUNT = 481;
export const FACE_TABLE = 0x50f000;
export const S_SPRITES = 0x501000;
export const R_SPRITES = 0x50f800;
export const SP = 0x501c00;
export const UNITS = 0x4a7b20;
export const UNIT_SIZE = 0x30;
export const UNIT_COUNT = 250;
export const MAP_DIMENSIONS = 0x4b422c;
export const MAP_OCCUPANCY_OFFSET = 0xc80;
export const BAG = GS + 0x13;
export const BAG_SLOTS = 200;
export const CONSUMABLES = 0x493af0;
export const CONSUMABLE_START = 0xa0;
export const CONSUMABLE_COUNT = 352;
export const PARTY_HISTORY = 0x501800;
export const PARTY_HISTORY_LIMIT = 0x67;
export const STAGE_COUNTER = 0x5083fc;
export const SORTIE_MAX = GS + 0x26b;
export const SORTIE_FORCED = GS + 0x26c;
export const SORTIE_EXCLUDED = GS + 0x294;
export const SORTIE_RING = 0x4b0a2c;
export const SORTIE_LIST = 0x48b350;
export const SORTIE_PENDING = 0x4ae4c0;
export const CURRENT_PERSON = 0x4b5df0;
export const RNG_SEED = 0x48ecd4;
export const NO_ITEM = 0xff;
export const NO_PERSON = 0xffff;

export function indexIn(index: number, count: number, label: string): number {
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new RangeError(`${label} index ${index} is outside 0..${count - 1}`);
  }
  return index;
}
