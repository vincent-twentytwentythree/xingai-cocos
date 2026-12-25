import type { EexItem } from '../../eex/handlers/party';
import type { XingaiMemory } from '../../state/memory/memory';

export function equipmentStat(memory: XingaiMemory, type: number): number {
  if (type < 0x1a) return memory.r8(0x40684f + (type >> 1));
  if (type >= 0x20 && type <= 0x28) return memory.r8(0x4067c5 + type - 0x20);
  if (type === 0x5c) return 9;
  if (type === 0xfe) return 10;
  return -1;
}

export function specialValue(
  memory: XingaiMemory,
  item: EexItem,
  level: number,
): number {
  const value = item.special_value ?? 0;
  const effect = item.special ?? 0xff;
  const index = (effect - 0x1a) & 0xff;
  if (effect !== 0x1f && level < 7) return value;
  // These effects return their fixed level-seven value even above level nine.
  switch (effect) {
    case 0x33:
      return value === 4 ? 7 : value;
    case 0x32:
      return value << 1;
    case 0x36:
    case 0x42:
    case 0x46:
      return value + 1;
  }
  const maximum = memory.r8(0x4cb5ca + index);
  if (level > 9 && maximum !== 0xfe) return maximum;
  if (effect === 0x1f) return value * (level + 1);
  if (effect === 0x72) return (value * 3) >> 2;
  return memory.r8(0x4cb6ba + index) < 7 ? (value * 3) >> 1 : value;
}
