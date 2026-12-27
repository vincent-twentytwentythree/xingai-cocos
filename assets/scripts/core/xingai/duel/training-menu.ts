import type { DeploymentRules } from '../battle/map/deployment';
import {
  inputWait,
  type CommonEffect,
  type CommonEexProtocol,
  type CommonInput,
  type CommonResult,
} from '../eex/handlers/protocol';
import type { EexReply } from '../eex/machine/host';
import { PERSON_COUNT } from '../state/memory/layout';
import type { CampaignState } from '../state/records/campaign';
import { levelUpPerson } from '../state/records/growth';
import { GS, NO_ITEM } from '../state/records/layout';
import { DUEL_INITIALIZED, SCREEN_MODE, TrainingFight } from './training';
import { advanceTraining, trainingPrompt } from './training-eex';

type Reply = EexReply<CommonEexProtocol>;
type MenuStep = Extract<CommonResult, { kind: 'wait' | 'complete' }>;
type Wait = Extract<MenuStep, { kind: 'wait' }>;
const averagePartyLimit = 127;
const noTrainingNeeded = '目前无需练武了';

/** The story function menu's training option. Each reply is validated against
 * the current prompt before payment, progression, or random draws. */
export class TrainingMenu {
  readonly initial: Wait;
  readonly #screen: number;
  readonly #mode: number;
  #closed = false;
  #resume!: (reply: Reply) => MenuStep | null;

  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
  ) {
    this.#screen = game.memory.r8(SCREEN_MODE);
    this.#mode = game.variables.ev(4087);
    this.initial = this.#choose(
      ['普通模式', '单挑模式', '自动提升', '取消'],
      { portrait: 1022, modal: true, layout: 'training-mode' },
      (selected) => {
        if (selected === 0 || selected === 1)
          game.variables.setEv(4087, (this.#mode & ~0xff) | (selected + 1));
        switch (selected) {
          case 0:
            return this.#normal();
          case 1: {
            const [first] = this.#members();
            return first === undefined
              ? this.#finish()
              : this.#offerFight(2, first, 0);
          }
          case 2:
            return this.#promote();
          default:
            return this.#finish();
        }
      },
    );
  }

  reply(reply: Reply): MenuStep | null {
    return this.#closed ? null : this.#resume(reply);
  }

  /** Discard the open dialog and restore its mode bytes on stage release.
   * Completed payments and combat progression belong to the campaign. */
  cancel(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.game.memory.w8(SCREEN_MODE, this.#screen);
    this.game.variables.setEv(4087, this.#mode);
  }

  #members(limit = PERSON_COUNT): number[] {
    const result: number[] = [];
    for (let id = 0; id < limit; ++id)
      if (this.game.person(id).army !== NO_ITEM) result.push(id);
    return result;
  }

  #average(members = this.#members(averagePartyLimit)): number {
    const total = members.reduce(
      (sum, id) => sum + this.game.person(id).level,
      0,
    );
    return Math.max(1, Math.floor(total / (members.length || 1)));
  }

  #belowAverage(average: number): number[] {
    return this.#members().filter((id) => this.game.person(id).level < average);
  }

  #normal(): MenuStep {
    const average = this.#average();
    const people = this.#belowAverage(average);
    if (!people.length) return this.#message(noTrainingNeeded);
    return this.#choose(
      people.map((id) => {
        const person = this.game.person(id);
        return `${person.name || id}  Lv${person.level}`;
      }),
      { portrait: null, modal: false, layout: 'training-person' },
      (index) =>
        index < 0
          ? this.#finish()
          : this.#offerFight(1, people[index], average),
    );
  }

  #promote(): MenuStep {
    const average = this.#average();
    if (!this.#belowAverage(average).length)
      return this.#message(noTrainingNeeded);
    return this.#pay(average * 1000, () => {
      const members = this.#members(averagePartyLimit);
      let target = average;
      while (true) {
        for (const id of members) {
          const difference = target - this.game.person(id).level;
          if (difference > 0)
            levelUpPerson(
              this.game,
              id,
              difference,
              (id) => this.rules.classes.get(id)?.growth,
            );
        }
        const next = this.#average(members);
        if (next === target) break;
        target = next;
      }
      return this.#message('全队等级提升');
    });
  }

  #offerFight(mode: 1 | 2, player: number, level: number): MenuStep {
    let cost = this.game.person(player).level * 10;
    if (mode === 2) {
      const { memory } = this.game;
      const record = this.game.person(1023).address;
      const initialized = memory.r8(DUEL_INITIALIZED) !== 0;
      if (initialized && memory.r8(record + 0x19) >= 5)
        return this.#message(noTrainingNeeded);
      cost = (initialized ? memory.r8(record + 0x17) : 1) * 20;
    }
    return this.#pay(cost, () => {
      const fight = new TrainingFight(this.game, this.rules, {
        entry: 'menu',
        mode,
        player,
        opponentLevel: level,
        landscape: 1,
      });
      const next = (step: TrainingFight['step']): MenuStep => {
        if (step.closed) {
          const after = mode === 1 ? this.#normal() : this.#finish();
          return { ...after, effects: step.effects };
        }
        this.#resume = (reply) => {
          const advanced = advanceTraining(fight, reply);
          return advanced ? next(advanced) : null;
        };
        return trainingPrompt(step);
      };
      return next(fight.step);
    });
  }

  #pay(cost: number, accept: () => MenuStep): MenuStep {
    if (this.game.gold < cost) return this.#message('资金不足');
    return this.#prompt(
      { kind: 'yes-no', text: `支付${cost}金？` },
      (reply) => {
        if (
          reply.kind !== 'input' ||
          reply.payload?.kind !== 'yes-no' ||
          typeof reply.payload.yes !== 'boolean'
        )
          return null;
        if (!reply.payload.yes) return this.#finish();
        if (this.game.gold < cost) return this.#message('资金不足');
        this.game.memory.w32(GS + 0xc, this.game.gold - cost);
        this.game.memory.w8(SCREEN_MODE, 3);
        const next = accept();
        const payment: CommonEffect = { kind: 'audio', channel: 'se', id: 10 };
        return { ...next, effects: [payment, ...(next.effects ?? [])] };
      },
    );
  }

  #choose(
    options: string[],
    display: Pick<
      Extract<CommonInput, { kind: 'choice' }>,
      'portrait' | 'modal' | 'layout'
    >,
    accept: (index: number) => MenuStep,
  ): Wait {
    return this.#prompt(
      {
        kind: 'choice',
        options: Object.freeze(options),
        ...display,
        maximum: 1,
      },
      (reply) => {
        if (reply.kind !== 'input' || reply.payload?.kind !== 'choice')
          return null;
        const { selected } = reply.payload;
        if (!Array.isArray(selected) || selected.length > 1) return null;
        if (selected.length === 0) return display.modal ? null : accept(-1);
        const index = selected[0];
        return Number.isInteger(index) && index >= 0 && index < options.length
          ? accept(index)
          : null;
      },
    );
  }

  #message(text: string): Wait {
    return this.#prompt({ kind: 'message', text, style: 2 }, (reply) =>
      reply.kind === 'input' && reply.payload?.kind === 'ack'
        ? this.#finish()
        : null,
    );
  }

  #prompt(
    request: CommonInput,
    resume: (reply: Reply) => MenuStep | null,
  ): Wait {
    this.#resume = resume;
    return inputWait(Object.freeze(request));
  }

  #finish(): MenuStep {
    this.#closed = true;
    this.game.memory.w8(SCREEN_MODE, 2);
    this.game.variables.setEv(4087, 0);
    return { kind: 'complete' };
  }
}
