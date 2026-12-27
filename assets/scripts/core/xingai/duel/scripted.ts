import { battleFamily } from '../battle/map/terrain';
import type { BattleLevelUp } from '../battle/turns/motion';
import { readEexInteger } from '../eex/handlers/operands';
import {
  complete,
  effects,
  effectWait,
  inputWait,
  type CommonEffect,
  type CommonEexProtocol,
  type CommonResult,
} from '../eex/handlers/protocol';
import { expandEexText } from '../eex/handlers/text';
import type { EexHandler, EexInvocation } from '../eex/machine/host';
import { PERSON_COUNT } from '../state/memory/layout';
import type { CampaignState } from '../state/records/campaign';
import { GS, S_SPRITES, UNIT_COUNT } from '../state/records/layout';

type Side = 0 | 1;
type Facing = 1 | 3;
type Handler = EexHandler<CampaignState, CommonEexProtocol>;

interface Fighter {
  readonly person: number;
  readonly slot: number;
  readonly name: string;
  readonly face: number;
  readonly classId: number;
  readonly variant: number;
  readonly colour: number;
  readonly archer: boolean;
  readonly stepSound: number | null;
  x: number;
  facing: Facing;
  shown: boolean;
  hidden: boolean;
  grey: boolean;
  bubble: readonly string[];
}

interface Duel {
  phase: 'introduced' | 'fighting' | 'result' | 'closing';
  readonly backdrop: number;
  readonly previousTrack: number;
  track: number;
  readonly fighters: [Fighter, Fighter];
  readonly borrowed?: readonly { address: number; bytes: Uint8Array }[];
  front: Side;
  experience: number;
}

type Cue =
  | { readonly cue: 'setup' | 'open' | 'closed' }
  | { readonly cue: 'appear'; readonly side: Side }
  | { readonly cue: 'action'; readonly side: Side; readonly action: number }
  | {
      readonly cue: 'exchange' | 'special';
      readonly side: Side;
      readonly move: number;
      readonly argument: number;
    }
  | {
      readonly cue: 'speech';
      readonly side: Side;
      readonly page: number;
      readonly mode: number;
    }
  | { readonly cue: 'result'; readonly winner: Side }
  | { readonly cue: 'close'; readonly skippableMilliseconds: 3000 }
  | {
      readonly cue: 'experience';
      readonly person: number;
      readonly slot: number;
      readonly amount: number;
      readonly previousLevel: number;
      readonly level: number;
    };

/** Each cue follows the preceding one and contains the resulting duel state.
 * Animation can start from the preceding cue's snapshot.
 */
export type ScriptedDuelEffect = Readonly<{
  kind: 'scripted-duel';
  phase: Duel['phase'] | 'closed';
  backdrop: number;
  front: Side;
  fighters: readonly [Readonly<Fighter>, Readonly<Fighter>];
}> &
  Cue;

const DUEL_OVERLAY = 0x500ef9;
const BOSS = 0x496c96;
const MAIN_BGM = 10;
const emptyBubble: readonly string[] = Object.freeze([]);
const sideOf = (value: number): Side => (value === 0 ? 0 : 1);
const other = (side: Side): Side => (side === 0 ? 1 : 0);

function cue(duel: Duel, event: Cue): ScriptedDuelEffect {
  const [left, right] = duel.fighters;
  return Object.freeze({
    kind: 'scripted-duel',
    phase:
      event.cue === 'closed' || event.cue === 'experience'
        ? 'closed'
        : duel.phase,
    backdrop: duel.backdrop,
    front: duel.front,
    fighters: Object.freeze([
      Object.freeze({ ...left }),
      Object.freeze({ ...right }),
    ] as const),
    ...event,
  });
}

function findSlot(game: CampaignState, person: number): number {
  for (let slot = 0; slot < UNIT_COUNT; ++slot) {
    const unit = game.unit(slot);
    if (unit.state !== 0 && unit.personId === person) return slot;
  }
  return -1;
}

function stepSound(game: CampaignState, family: number): number | null {
  if (game.memory.r8(0x4d20c0 + family) === 3 || [25, 31, 35].includes(family))
    return null;
  if ([0, 3, 4, 11, 13, 15, 18, 23, 32, 34].includes(family)) return 24;
  return [5, 28, 30, 33].includes(family) ? 25 : 23;
}

function fighter(game: CampaignState, slot: number, side: Side): Fighter {
  const unit = game.unit(slot);
  const person = game.person(unit.personId);
  const classId = person.classId;
  const family = battleFamily(classId);
  return {
    person: person.id,
    slot,
    name: person.name,
    face: person.resolvedFace,
    classId,
    variant: game.memory.r16(S_SPRITES + 2 * person.id),
    colour: Math.min(unit.kind, 2),
    archer: family < 40 && game.memory.r8(0x4d2160 + family) !== 0,
    stepSound: stepSound(game, family),
    x: side === 0 ? 168 : 360,
    facing: side === 0 ? 1 : 3,
    shown: false,
    hidden: false,
    grey: false,
    bubble: emptyBubble,
  };
}

function setTrack(game: CampaignState, track: number): CommonEffect[] {
  if (track >= 0xff) return [];
  game.memory.w8(GS + 4, track);
  return [{ kind: 'audio', channel: 'bgm', id: track }];
}

function action(
  game: CampaignState,
  duel: Duel,
  side: Side,
  value: number,
): CommonEffect[] {
  if (value > 16) return [];
  const act = value === 16 ? 12 : value;
  const actor = duel.fighters[side];
  const forward = actor.facing === 1 ? 1 : -1;
  actor.shown = true;
  actor.hidden = act === 13;
  duel.front = side;
  if (act === 1) actor.facing = actor.facing === 1 ? 3 : 1;
  if (act === 2) actor.x += 96 * forward;
  if (act === 3) actor.x += 32 * forward;
  if (act === 4) actor.x -= 32 * forward;
  if (act === 14) actor.x += 96;
  if (act === 14 || act === 15) duel.track = act === 14 ? 21 : 20;
  return [
    ...(act === 14 || act === 15 ? setTrack(game, duel.track) : []),
    cue(duel, { cue: 'action', side, action: act }),
  ];
}

function strike(
  duel: Duel,
  side: Side,
  move: number,
  argument: number,
  special: boolean,
): CommonResult {
  if (move > (special ? 2 : 4)) return complete;
  const actor = duel.fighters[side];
  const defender = duel.fighters[other(side)];
  const forward = actor.facing === 1 ? 1 : -1;
  actor.shown = defender.shown = true;
  actor.hidden = false;
  duel.front = side;
  if (special) {
    if (move === 0) {
      actor.x += 32 * forward;
      defender.x += 32 * forward;
    } else if (move === 1) {
      actor.x += 192 * forward;
    } else {
      actor.x += 288 * forward;
      defender.x -= 288 * forward;
    }
  } else {
    if (move === 2 || move === 3) defender.x += 96 * forward;
    if (move === 4) {
      defender.facing = actor.facing;
      defender.x -= 192 * forward;
      duel.front = other(side);
    }
  }
  defender.hidden = false;
  return effects(
    cue(duel, { cue: special ? 'special' : 'exchange', side, move, argument }),
  );
}

function speechPage(
  duel: Duel,
  side: Side,
  pages: readonly (readonly string[])[],
  page: number,
  mode: number,
  before: readonly CommonEffect[] = [],
): CommonResult {
  const actor = duel.fighters[side];
  actor.bubble = pages[page];
  return inputWait(
    {
      kind: 'dialogue',
      speaker: actor.person,
      text: actor.bubble.join('\n'),
      style: 0,
      layout: 'scripted-duel',
    },
    { kind: 'scripted-duel-speech', side, pages, page, mode },
    [...before, cue(duel, { cue: 'speech', side, page, mode })],
  );
}

function say(
  game: CampaignState,
  duel: Duel,
  side: Side,
  value: string,
  operand: number,
  appear: boolean,
): CommonResult {
  const actor = duel.fighters[side];
  const prefix: CommonEffect[] = [];
  if (appear) {
    actor.shown = true;
    actor.hidden = false;
    prefix.push(cue(duel, { cue: 'appear', side }));
    if (operand !== 0) prefix.push(...action(game, duel, side, operand));
  }
  const mode = appear ? 1 : operand;
  const [text] = expandEexText(game, value).split('\n&', 1);
  if (!text) {
    actor.bubble = emptyBubble;
    return effects(
      ...prefix,
      cue(duel, { cue: 'speech', side, page: 0, mode }),
    );
  }
  const lines = text.split('\n');
  const pages: (readonly string[])[] = [];
  for (let index = 0; index < lines.length; index += 3)
    pages.push(Object.freeze(lines.slice(index, index + 3)));
  if (mode !== 0)
    return speechPage(duel, side, Object.freeze(pages), 0, mode, prefix);
  pages.forEach((bubble, page) => {
    actor.bubble = bubble;
    prefix.push(cue(duel, { cue: 'speech', side, page, mode }));
  });
  return effects(...prefix);
}

function decide(game: CampaignState, duel: Duel, winner: Side): CommonResult {
  const loser = duel.fighters[other(winner)];
  loser.grey = true;
  duel.phase = 'result';
  const player = duel.fighters[1];
  if (winner === 1 && game.unit(player.slot).kind === 0) {
    const difference =
      game.person(loser.person).level - game.person(player.person).level;
    const amount =
      difference > 0
        ? Math.min(32 + difference * 8, 200)
        : Math.max(32 + difference * 4, 10);
    duel.experience = amount * (loser.person === game.memory.r16(BOSS) ? 2 : 1);
  }
  return effects(cue(duel, { cue: 'result', winner }));
}

function levelPose(level: BattleLevelUp, action: number): CommonEffect[] {
  return level.animate
    ? [
        {
          kind: 'battle-unit-pose',
          slot: level.slot,
          facing: level.facing,
          action,
          preTicks: 0,
          postTicks: 0,
        },
      ]
    : [];
}

function levelMessage(
  levels: readonly BattleLevelUp[],
  message: number,
  before: readonly CommonEffect[] = [],
): CommonResult {
  const level = levels[0];
  if (!level) return effects(...before, { kind: 'battle-refresh' });
  return inputWait(
    { kind: 'message', ...level.messages[message] },
    { kind: 'scripted-duel-level-up', levels, message },
    message === 0
      ? [
          ...before,
          ...levelPose(level, 11),
          { kind: 'audio', channel: 'se', id: 0xb },
        ]
      : before,
  );
}

export function createScriptedBattleDuel(
  gainExperience: (
    game: CampaignState,
    slot: number,
    amount: number,
  ) => readonly BattleLevelUp[] | void,
  inBattle = true,
) {
  const active = new WeakMap<CampaignState, Duel>();
  const operand = (
    game: CampaignState,
    invocation: EexInvocation,
    index: number,
  ) =>
    readEexInteger(game.variables, invocation.instruction.args[index], 'u16');

  const handler: Handler = {
    execute(game, invocation) {
      const op = invocation.instruction.op;
      const a = operand(game, invocation, 0);
      if (op === 0x68) {
        const b = operand(game, invocation, 1);
        if (a >= PERSON_COUNT || b >= PERSON_COUNT || a === b) return complete;
        const memberA = game.person(a).army !== 0xff;
        const memberB = game.person(b).army !== 0xff;
        const slotA = inBattle ? findSlot(game, a) : -1;
        const slotB = inBattle ? findSlot(game, b) : -1;
        if (inBattle && (slotA < 0 || slotB < 0)) {
          active.delete(game);
          return complete;
        }
        const playerFirst =
          memberA || (!memberB && inBattle && game.unit(slotA).side === 1);
        const left = inBattle ? (playerFirst ? slotB : slotA) : 60;
        const right = inBattle ? (playerFirst ? slotA : slotB) : 11;
        const borrowed = inBattle
          ? undefined
          : (active.get(game)?.borrowed ??
            [left, right].map((slot) => {
              const { address } = game.unit(slot);
              return { address, bytes: game.memory.slice(address, 6) };
            }));
        if (borrowed) {
          game.unit(left).personId = playerFirst ? b : a;
          game.unit(right).personId = playerFirst ? a : b;
          game.memory.w8(game.unit(left).address + 4, left);
          game.memory.w8(game.unit(right).address + 4, right);
          game.memory.w8(game.unit(left).address + 5, 2);
        }
        const duel: Duel = {
          phase: 'introduced',
          backdrop: operand(game, invocation, 2),
          fighters: [fighter(game, left, 0), fighter(game, right, 1)],
          borrowed,
          previousTrack: game.memory.r8(GS + 4),
          track: MAIN_BGM,
          front: 1,
          experience: 0,
        };
        active.set(game, duel);
        return effects(
          ...setTrack(game, MAIN_BGM),
          cue(duel, { cue: 'setup' }),
        );
      }
      const duel = active.get(game);
      if (!duel || duel.phase === 'closing') return complete;
      const side = sideOf(a);
      switch (op) {
        case 0x5f:
          duel.phase = 'closing';
          return effectWait(
            cue(duel, { cue: 'close', skippableMilliseconds: 3000 }),
          );
        case 0x60:
        case 0x63: {
          const text = invocation.instruction.args[1];
          return say(
            game,
            duel,
            side,
            typeof text === 'string' ? text : '',
            operand(game, invocation, 2),
            op === 0x60,
          );
        }
        case 0x61:
          duel.phase = 'fighting';
          for (const actor of duel.fighters) actor.bubble = emptyBubble;
          return effects(cue(duel, { cue: 'open' }));
        case 0x62:
          return decide(game, duel, side);
        case 0x64:
          return effects(
            ...action(game, duel, side, operand(game, invocation, 1)),
          );
        case 0x65:
        case 0x66:
          return strike(
            duel,
            side,
            operand(game, invocation, 1),
            operand(game, invocation, 2),
            op === 0x66,
          );
        default:
          return complete;
      }
    },
    resume(game, _invocation, pending, reply) {
      const duel = active.get(game);
      const speech = pending.continuation;
      if (speech?.kind === 'scripted-duel-level-up') {
        if (reply.kind !== 'input' || reply.payload?.kind !== 'ack')
          return {
            kind: 'reject',
            reason: 'Expected level-up acknowledgement',
          };
        const { levels, message } = speech;
        const [level, ...remaining] = levels;
        return message + 1 < level.messages.length
          ? levelMessage(levels, message + 1)
          : levelMessage(remaining, 0, levelPose(level, 0));
      }
      if (
        duel &&
        speech?.kind === 'scripted-duel-speech' &&
        reply.kind === 'input' &&
        reply.payload?.kind === 'ack'
      ) {
        const next = speech.page + 1;
        return next < speech.pages.length
          ? speechPage(duel, speech.side, speech.pages, next, speech.mode)
          : complete;
      }
      if (
        !duel ||
        duel.phase !== 'closing' ||
        pending.request.kind !== 'effect' ||
        pending.request.payload.kind !== 'scripted-duel' ||
        pending.request.payload.cue !== 'close' ||
        reply.kind !== 'effect' ||
        reply.payload?.kind !== 'done'
      ) {
        return {
          kind: 'reject',
          reason: 'Expected duel dialogue or close completion',
        };
      }
      active.delete(game);
      game.memory.w8(DUEL_OVERLAY, 0);
      const result = [
        cue(duel, { cue: 'closed' }),
        ...setTrack(game, duel.previousTrack),
      ];
      const { person, slot } = duel.fighters[1];
      const { experience } = duel;
      const unit = game.unit(slot);
      if (experience > 0 && unit.kind === 0 && unit.personId === person) {
        const record = game.person(person);
        const previousLevel = record.level;
        if (previousLevel < 100) {
          const levels = gainExperience(game, slot, experience);
          result.push(
            cue(duel, {
              cue: 'experience',
              person,
              slot,
              amount: experience,
              previousLevel,
              level: record.level,
            }),
          );
          if (levels?.length) return levelMessage(levels, 0, result);
        }
      }
      return inBattle
        ? effects(...result, { kind: 'battle-refresh' })
        : effects(...result);
    },
  };
  return {
    handler,
    cancel(game: CampaignState) {
      const duel = active.get(game);
      if (!duel) return;
      active.delete(game);
      for (const { address, bytes } of duel.borrowed ?? [])
        game.memory.write(address, bytes);
      game.memory.w8(DUEL_OVERLAY, 0);
      if (duel.previousTrack < 0xff && game.memory.r8(GS + 4) === duel.track)
        game.memory.w8(GS + 4, duel.previousTrack);
    },
  };
}
