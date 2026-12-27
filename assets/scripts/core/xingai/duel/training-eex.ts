import type { DeploymentRules } from '../battle/map/deployment';
import { readEexInteger } from '../eex/handlers/operands';
import {
  complete,
  inputWait,
  type CommonEexProtocol,
} from '../eex/handlers/protocol';
import type { EexHandler, EexReply } from '../eex/machine/host';
import { PERSON_COUNT } from '../state/memory/layout';
import type { CampaignState } from '../state/records/campaign';
import { TrainingFight, type TrainingStep } from './training';

type Handler = EexHandler<CampaignState, CommonEexProtocol>;

export function trainingPrompt(step: TrainingStep) {
  return inputWait(
    Object.freeze({
      kind: 'training-command',
      state: step.state,
      commands: step.commands,
    }),
    undefined,
    step.effects,
  );
}

export function advanceTraining(
  fight: TrainingFight,
  reply: EexReply<CommonEexProtocol>,
): TrainingStep | null {
  return reply.kind === 'input' && reply.payload?.kind === 'training-command'
    ? fight.advance(fight.step.revision, reply.payload.command)
    : null;
}

/** Route 0x68 to the arena when its mode byte is set, or to the classic duel. */
export function createTrainingEex(rules: DeploymentRules, classic: Handler) {
  const active = new WeakMap<
    CampaignState,
    { readonly fight: TrainingFight; readonly previousScreen: number }
  >();
  const handler: Handler = {
    execute(game, invocation) {
      const mode = game.variables.ev(4087) & 0xff;
      if (!mode) return classic.execute(game, invocation);
      const operand = (index: number) =>
        readEexInteger(
          game.variables,
          invocation.instruction.args[index],
          'u16',
        );
      const player = operand(0);
      const opponent = operand(1);
      if (
        player >= PERSON_COUNT ||
        opponent >= PERSON_COUNT ||
        player === opponent
      )
        return complete;
      const previousScreen = game.memory.r8(game.person(1023).address + 0x1a);
      const fight = new TrainingFight(game, rules, {
        entry: 'script',
        mode,
        player,
        opponent,
        landscape: operand(2),
      });
      active.set(game, { fight, previousScreen });
      return trainingPrompt(fight.step);
    },
    resume(game, invocation, pending, reply) {
      const current = active.get(game);
      if (!current)
        return classic.resume?.(game, invocation, pending, reply) ?? complete;
      const step = advanceTraining(current.fight, reply);
      if (!step)
        return {
          kind: 'reject',
          reason: 'Expected an available training command',
        };
      if (!step.closed) return trainingPrompt(step);
      active.delete(game);
      return { kind: 'complete', changed: true, effects: step.effects };
    },
  };
  return {
    handler,
    cancel(game: CampaignState) {
      const current = active.get(game);
      if (!current) return;
      active.delete(game);
      // The field was already restored when the last command returned.
      game.memory.w8(game.person(1023).address + 0x1a, current.previousScreen);
    },
  };
}
