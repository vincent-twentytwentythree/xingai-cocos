import { battleSpeakerUnit } from '../../battle/map/deployment';
import type { CampaignState } from '../../state/records/campaign';
import { EV } from '../../state/records/layout';
import type { UnitPosition } from '../../state/records/unit';
import type { CommonInput } from './protocol';
import { eexSpeaker, expandEexText } from './text';

export function dialog3Header(game: CampaignState, segment: string) {
  const newline = segment.indexOf('\n');
  const header = game.codec.encode(
    newline < 0 ? segment : segment.slice(0, newline),
  );
  const fields = [0, 0, -1, -1, -1];
  let offset = 0;
  for (
    let i = 0;
    i < fields.length && offset < header.length && header[offset] !== 0x26;
    i++
  ) {
    let value: number;
    if (header[offset] <= 0x39) {
      let neg = false;
      let variable = false;
      while (header[offset] === 0x2d || header[offset] === 0x2a) {
        neg ||= header[offset] === 0x2d;
        variable ||= header[offset] === 0x2a;
        offset++;
      }
      let number = 0;
      while (header[offset] >= 0x30 && header[offset] <= 0x39)
        number = number * 10 + header[offset++] - 0x30;
      value = variable ? game.memory.r32s(EV + 4 * number) : number;
      if (neg) value = -value;
    } else {
      const start = offset;
      while (
        offset < header.length &&
        header[offset] !== 0x2c &&
        offset - start < 16
      )
        offset++;
      value =
        eexSpeaker(game, game.codec.decode(header.subarray(start, offset))) ??
        -1;
    }
    fields[i] = i >= 2 && (value < 0 || value >= 1024) ? -1 : value;
    if (header[offset] === 0x2c) offset++;
  }
  return {
    mask: fields[0],
    unitMode: fields[1] & 0xff,
    persons: [fields[2], fields[3], fields[4]] as const,
    text: expandEexText(game, newline < 0 ? '' : segment.slice(newline + 1)),
  };
}

type Dialog3 = Extract<CommonInput, { kind: 'dialogue-three' }>;

export function dialog3Battle(
  game: CampaignState,
  persons: Dialog3['persons'],
  mask: number,
): { persons: Dialog3['persons']; focus?: UnitPosition } | undefined {
  let focus: UnitPosition | undefined;
  function resolve(value: number): number {
    if (value < 0) return -1;
    const unit = battleSpeakerUnit(game, value);
    if (unit?.onMap) focus ??= unit.position;
    return unit?.personId ?? value;
  }
  const [left, middle, right] = persons;
  const resolved = [resolve(left), resolve(middle), resolve(right)] as const;
  if (focus) return { persons: resolved, focus };
  if (left >= 0 && left === middle && middle === right)
    return {
      persons: [
        mask & 4 ? resolved[0] : -1,
        mask & 2 ? resolved[1] : -1,
        mask & 1 ? resolved[2] : -1,
      ],
    };
  return undefined;
}
