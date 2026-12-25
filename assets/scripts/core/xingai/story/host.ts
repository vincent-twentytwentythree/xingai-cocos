import type { CampaignState } from '../state/records/campaign';
import { GS, R_SPRITES } from '../state/records/layout';
import { readEexInteger, type EexIntegerWidth } from '../eex/handlers/operands';
import {
  complete,
  effects,
  effectWait,
  type CommonEexProtocol,
  type CommonEffect,
  type CommonResult,
} from '../eex/handlers/protocol';
import type { EexHandler, EexHost, EexInvocation } from '../eex/machine/host';
import type { StoryActor, StoryStage } from './stage';

type Handler = EexHandler<CampaignState, CommonEexProtocol>;
type Background = Extract<CommonEffect, { kind: 'background' }>;
type ResolveBackground = (
  mode: number,
  image: number,
  bank: number,
) => Pick<Background, 'entry' | 'resource' | 'gridResource'> | undefined;

export function createStoryHost(
  common: EexHost<CampaignState, CommonEexProtocol>,
  story: StoryStage,
  picture: ResolveBackground,
): EexHost<CampaignState, CommonEexProtocol> {
  function operand(
    state: CampaignState,
    invocation: EexInvocation,
    index: number,
    width: EexIntegerWidth = 'u16',
  ): number {
    return readEexInteger(
      state.variables,
      invocation.instruction.args[index],
      width,
    );
  }
  const actorOperand = (
    game: CampaignState,
    invocation: EexInvocation,
    index: number,
  ) => operand(game, invocation, index) & 0xfff;
  const sprite = (game: CampaignState, person: number) =>
    person < 1024 ? game.memory.r16(R_SPRITES + person * 2) : 0;
  const show = (actor?: StoryActor) =>
    actor ? effects({ kind: 'story-actor', actor }) : complete;
  const sync = (execute: Handler['execute']): Handler => ({ execute });
  const ack: NonNullable<Handler['resume']> = (
    _state,
    _invocation,
    _pending,
    reply,
  ) =>
    reply.kind === 'effect' && reply.payload?.kind === 'done'
      ? complete
      : { kind: 'reject', reason: 'Expected story effect completion' };
  const portrait = (
    game: CampaignState,
    invocation: EexInvocation,
    action: 'show' | 'move' | 'hide',
  ): CommonResult => {
    const person = operand(game, invocation, 0);
    if (person >= 1024) return { kind: 'complete', test: false };
    return effectWait({
      kind: 'story-portrait',
      person,
      face: game.person(person).resolvedFace,
      action,
      position:
        action === 'hide'
          ? undefined
          : {
              x: operand(game, invocation, 1, 'raw'),
              y: operand(game, invocation, 2, 'raw'),
            },
    });
  };
  const movement: Handler = {
    execute(game, invocation) {
      if (invocation.instruction.op === 0x32) {
        story.plan(
          actorOperand(game, invocation, 1),
          operand(game, invocation, 3, 'raw'),
          operand(game, invocation, 4, 'raw'),
          operand(game, invocation, 5),
        );
        if (invocation.nextOp === 0x32) return complete;
      }
      const planned = story.movement();
      if (planned) return effectWait(planned);
      return invocation.instruction.op === 0x1e
        ? effectWait({ kind: 'frame' })
        : complete;
    },
    resume(game, invocation, pending, reply) {
      const result = ack(game, invocation, pending, reply);
      if (result.kind !== 'complete') return result;
      return {
        kind: 'complete',
        changed:
          pending.request.kind === 'effect' &&
          pending.request.payload.kind === 'story-movement',
        effects: story
          .finishMovement()
          .map((actor) => ({ kind: 'story-actor', actor })),
      };
    },
  };
  const handlers: Readonly<Partial<Record<number, Handler>>> = {
    0x1e: movement,
    0x26: sync(() => ({ kind: 'complete', test: false })), // Unused story-area stub in the Godot reference.
    0x28: sync((game, invocation) => {
      const value = operand(game, invocation, 0);
      if (value !== 0) game.memory.w8(0x501fff, 0);
      return effects({ kind: 'menu', buttons: false, visible: false });
    }),
    0x29: { execute: (game, i) => portrait(game, i, 'show'), resume: ack },
    0x2a: { execute: (game, i) => portrait(game, i, 'move'), resume: ack },
    0x2b: { execute: (game, i) => portrait(game, i, 'hide'), resume: ack },
    0x2d: sync((game, invocation) => ({
      kind: 'complete',
      test:
        (game.memory.r8(GS) & 0x20) !== 0 &&
        story.clickedPerson === operand(game, invocation, 0),
    })),
    0x30: sync((game, invocation) => {
      const person = actorOperand(game, invocation, 0);
      return show(
        story.appear(
          person,
          sprite(game, person),
          operand(game, invocation, 1, 'raw'),
          operand(game, invocation, 2, 'raw'),
          operand(game, invocation, 3),
          operand(game, invocation, 4),
        ),
      );
    }),
    0x31: sync((game, invocation) => {
      const person = actorOperand(game, invocation, 1);
      return story.remove(person)
        ? effects({ kind: 'story-actor-remove', person })
        : complete;
    }),
    0x32: movement,
    0x33: sync((game, invocation) =>
      show(
        story.face(
          actorOperand(game, invocation, 0),
          operand(game, invocation, 2),
          operand(game, invocation, 1),
        ),
      ),
    ),
    0x34: sync((game, invocation) => {
      const action = operand(game, invocation, 1);
      return show(
        story.face(
          actorOperand(game, invocation, 0),
          0xffff,
          action > 18 ? 0 : action,
        ),
      );
    }),
  };
  return {
    handler(instruction) {
      const handler = handlers[instruction.op];
      if (handler) return handler;
      const next = common.handler(instruction);
      if (!next) return undefined;
      if (instruction.op === 0x11 || instruction.op === 0x2f)
        return sync((game, invocation) => {
          story.clear();
          return next.execute(game, invocation);
        });
      if (instruction.op === 0x27)
        return {
          execute(game, invocation) {
            const result = next.execute(game, invocation);
            if (
              result.kind !== 'wait' ||
              result.request.kind !== 'effect' ||
              result.request.payload.kind !== 'background'
            )
              return result;
            const payload = result.request.payload;
            return effectWait({
              ...payload,
              ...picture(payload.mode, payload.index, game.variables.ev(4027)),
            });
          },
          resume: next.resume,
        };
      if (instruction.op === 0x35 || instruction.op === 0x78)
        return sync((game, invocation) => {
          const result = next.execute(game, invocation);
          if (result.kind !== 'complete') return result;
          const transfer = instruction.op === 0x78;
          if (
            transfer &&
            (operand(game, invocation, 1) === 0 ||
              operand(game, invocation, 3) !== 0)
          )
            return result;
          const person = operand(game, invocation, transfer ? 2 : 0);
          const actor = story.sprite(person, sprite(game, person));
          return actor
            ? {
                ...result,
                effects: [
                  ...(result.effects ?? []),
                  { kind: 'story-actor', actor },
                ],
              }
            : result;
        });
      return next;
    },
  };
}
