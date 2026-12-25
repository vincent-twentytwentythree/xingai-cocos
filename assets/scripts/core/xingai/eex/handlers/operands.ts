import type { ScriptVariables } from '../../state/records/variables';
import type { EexArgument } from '../decode/decode';

export type EexIntegerWidth =
  'raw' | 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32';

/** Match ScriptHost.arg and its signed and unsigned views. */
export function readEexInteger(
  variables: ScriptVariables,
  operand: EexArgument | undefined,
  width: EexIntegerWidth = 'raw',
): number {
  let value = 0;
  if (typeof operand === 'number') {
    value = operand;
  } else if (typeof operand === 'object') {
    if (!('var' in operand))
      throw new TypeError('Expected a scalar EEX operand');
    value = variables.ev(operand.var);
    if (operand.neg) value = -value;
  }

  switch (width) {
    case 'u8':
      return value & 0xff;
    case 'i8':
      return (value << 24) >> 24;
    case 'u16':
      return value & 0xffff;
    case 'i16':
      return (value << 16) >> 16;
    case 'u32':
      return value >>> 0;
    case 'i32':
      return value | 0;
    case 'raw':
      return value;
  }
}
