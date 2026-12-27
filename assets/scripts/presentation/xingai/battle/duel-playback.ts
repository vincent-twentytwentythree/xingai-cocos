import type { ScriptedDuelEffect } from '../../../core/xingai/duel/scripted';
import { battleUnitSheet } from '../../../application/xingai/session/battle-board';

type Side = ScriptedDuelEffect['front'];
type Fighter = ScriptedDuelEffect['fighters'][number];
export type DuelSheet = 'mov' | 'atk' | 'spc';

interface Pose {
  sheet: DuelSheet;
  index: number;
  mirror: boolean;
  x: number;
}

interface PaintedFighter {
  data: Fighter;
  pose: Pose;
  ghosts: Pose[];
  offset: number;
  hidden: boolean;
  flash: number;
  red: boolean;
  portrait: boolean;
  bigName: boolean;
  bubble: readonly string[];
  page: number;
}

export function duelSheet(
  fighter: Pick<Fighter, 'classId' | 'variant' | 'colour'>,
  sheet: DuelSheet,
): string {
  return battleUnitSheet(
    fighter.classId,
    fighter.variant,
    fighter.colour,
  ).replace('/mov/', `/${sheet}/`);
}

const opposite = (side: Side): Side => (side === 0 ? 1 : 0);
const forward = (fighter: Fighter) => (fighter.facing === 1 ? 1 : -1);
const tick = 50;

// DuelLayer._skippable uses tenths of a second, independently of the 50 ms typing tick.
export function duelPageHoldMs(speed: number): number {
  return ([5, 12, 20][speed] ?? 0) * 100;
}

// DuelLayer.say2 uses the text speed byte only for the pause after
// typing. The ordinary dialogue click mode does not gate duel pages.
export async function holdDuelPage(
  speed: number,
  signal: AbortSignal,
  wait: (milliseconds: number, signal: AbortSignal) => Promise<void>,
  canAdvance: () => boolean,
  advance: () => void,
) {
  const delay = duelPageHoldMs(speed);
  if (delay && !signal.aborted) await wait(delay, signal);
  while (!signal.aborted && !canAdvance()) await wait(tick, signal);
  if (!signal.aborted) advance();
}

function fighterFrame(data: Fighter): PaintedFighter {
  return {
    data,
    pose: { sheet: 'mov', index: 8, mirror: data.facing === 1, x: data.x },
    ghosts: [],
    offset: 0,
    hidden: !data.shown || data.hidden,
    flash: 0,
    red: false,
    portrait: false,
    bigName: false,
    bubble: [],
    page: 0,
  };
}

export interface DuelFrame {
  backdrop: number;
  fighting: boolean;
  front: Side;
  banner: string;
  fighters: [PaintedFighter, PaintedFighter];
}

interface DuelTimeline {
  draw(frame: DuelFrame): void;
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
  sound(id: number, signal: AbortSignal): void;
  /** The signal ends when the player reveals a line or skips the close hold. */
  skippable(
    signal: AbortSignal,
    run: (signal: AbortSignal) => Promise<void>,
  ): Promise<void>;
}

export class DuelPlayback {
  private frame?: DuelFrame;
  constructor(private readonly timeline: DuelTimeline) {}

  async apply(effect: ScriptedDuelEffect, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    if (effect.cue === 'setup') {
      const frame: DuelFrame = {
        backdrop: effect.backdrop,
        fighting: false,
        front: effect.front,
        banner: '',
        fighters: [
          fighterFrame(effect.fighters[0]),
          fighterFrame(effect.fighters[1]),
        ],
      };
      this.frame = frame;
      await this.drawFor(10, signal);
      frame.fighters[0].portrait = frame.fighters[0].bigName = true;
      await this.drawFor(20, signal);
      frame.banner = '单挑';
      await this.drawFor(20, signal);
      frame.fighters[1].portrait = frame.fighters[1].bigName = true;
      await this.drawFor(43, signal);
      frame.banner = '';
      frame.fighting = true;
      frame.fighters.forEach((fighter) => {
        fighter.bigName = false;
      });
      this.draw(signal);
      return;
    }
    if (effect.cue === 'closed') {
      this.frame = undefined;
      return;
    }
    const frame = this.frame;
    if (!frame) return;
    switch (effect.cue) {
      case 'appear': {
        const actor = frame.fighters[effect.side];
        this.pose(actor, 'mov', 8);
        for (let level = 10; level > 0 && !signal.aborted; --level) {
          actor.flash = level / 10;
          await this.drawFor(1, signal);
        }
        await this.drawFor(5, signal);
        break;
      }
      case 'open':
        await this.drawFor(20, signal);
        frame.fighters.forEach((fighter) => {
          fighter.bubble = [];
        });
        frame.banner = '胜 负';
        await this.drawFor(20, signal);
        frame.banner = '';
        await this.drawFor(10, signal);
        break;
      case 'action':
        await this.action(effect, frame, signal);
        break;
      case 'exchange':
      case 'special':
        await this.combat(effect, frame, signal);
        break;
      case 'speech':
        await this.speech(effect, frame.fighters[effect.side], signal);
        break;
      case 'result':
        await this.drawFor(20, signal);
        frame.fighters[opposite(effect.winner)].data =
          effect.fighters[opposite(effect.winner)];
        await this.drawFor(20, signal);
        break;
      case 'close':
        await this.timeline.skippable(signal, (hold) =>
          this.timeline.wait(effect.skippableMilliseconds, hold),
        );
        break;
    }
    if (signal.aborted) return;
    frame.fighters.forEach((fighter, side) => {
      const data = effect.fighters[side];
      fighter.data = data;
      fighter.pose.x = data.x;
      fighter.hidden = data.hidden || !data.shown;
      fighter.offset = 0;
      fighter.bubble = data.bubble;
    });
    frame.front = effect.front;
    this.draw(signal);
  }

  private draw(signal: AbortSignal): void {
    if (!signal.aborted && this.frame) this.timeline.draw(this.frame);
  }

  private async drawFor(ticks: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    this.draw(signal);
    await this.timeline.wait(ticks * tick, signal);
  }

  private pose(
    fighter: PaintedFighter,
    sheet: DuelSheet,
    index: number,
    mirror = fighter.data.facing === 1,
  ): void {
    fighter.pose = { sheet, index, mirror, x: fighter.pose.x };
    fighter.offset = 0;
    fighter.hidden = false;
  }

  private async action(
    effect: Extract<ScriptedDuelEffect, { cue: 'action' }>,
    frame: DuelFrame,
    signal: AbortSignal,
  ): Promise<void> {
    const { side, action } = effect;
    const fighter = frame.fighters[side];
    const direction = forward(fighter.data);
    const step = fighter.data.stepSound;
    frame.front = side;
    fighter.hidden = false;
    fighter.ghosts = [];
    fighter.flash = 0;
    fighter.data = effect.fighters[side];
    const se = (id: number) => {
      if (!signal.aborted) this.timeline.sound(id, signal);
    };
    if (action >= 2 && action <= 4) {
      if (action === 3 && step !== null) se(step);
      if (action === 4) se(6);
      const distance = action === 2 ? 24 : action === 3 ? 8 : -8;
      for (let i = 0; i < 4 && !signal.aborted; ++i) {
        if (action === 2 && step !== null) se(step);
        fighter.pose.x += distance * direction;
        this.pose(fighter, 'mov', i < 2 ? 4 : 5);
        await this.drawFor(1, signal);
      }
      return;
    }
    if (action === 9 || action === 10) {
      for (let rep = 0; rep < action - 8 && !signal.aborted; ++rep) {
        se(7);
        for (let i = 8; i < 12 && !signal.aborted; ++i) {
          this.pose(fighter, 'atk', i);
          await this.drawFor(action - 8, signal);
        }
      }
      return;
    }
    if (action === 12) {
      se(8);
      for (let i = 0; i < 6 && !signal.aborted; ++i) {
        this.pose(fighter, 'mov', 9 + (i % 2), false);
        await this.drawFor(8, signal);
      }
      return;
    }
    if (action === 14) {
      await this.warDance(fighter, signal);
      return;
    }
    if (action === 15) {
      await this.lookAround(fighter, signal);
      return;
    }
    const poses = {
      0: ['mov', 8],
      1: ['mov', 8],
      5: ['spc', 4, false],
      6: ['spc', 2],
      7: ['spc', 3, false],
      8: ['atk', 8],
      11: ['mov', 9, false],
      13: ['mov', 8],
    } as const;
    const pose = poses[action as keyof typeof poses];
    if (pose) this.pose(fighter, pose[0], pose[1], pose[2]);
    if (action !== 13) se(action === 1 ? 6 : 8);
  }

  private async warDance(actor: PaintedFighter, signal: AbortSignal) {
    const spin = async (count: number, step: number) => {
      for (let i = 0; i < count && !signal.aborted; ++i) {
        actor.pose.x += step;
        this.pose(actor, 'spc', [0, 2, 1, 2][i % 4], i % 4 === 3);
        await this.drawFor(4, signal);
      }
      await this.drawFor(4, signal);
    };
    for (const [count, step, hold] of [
      [17, 0, 40],
      [9, -8, 20],
      [9, 8, 40],
    ]) {
      await spin(count, step);
      this.pose(actor, 'spc', 4, false);
      await this.drawFor(hold, signal);
    }
    for (let i = 0; i < 8 && !signal.aborted; ++i) {
      actor.pose.x += 16;
      this.pose(actor, 'mov', 4 + (i % 2), false);
      await this.drawFor(2, signal);
    }
    this.pose(actor, 'mov', 9, false);
    await this.drawFor(40, signal);
    for (let i = 0; i < 4 && !signal.aborted; ++i) {
      actor.pose.x -= 8;
      await this.drawFor(8, signal);
    }
    await this.drawFor(40, signal);
  }

  private async lookAround(actor: PaintedFighter, signal: AbortSignal) {
    await this.drawFor(20, signal);
    for (const [base, mirror] of [
      [0, false],
      [2, false],
      [0, false],
      [2, false],
      [4, false],
      [4, true],
    ] as const) {
      for (const [index, delay] of [4, 8, 8, 4, 4, 4].entries()) {
        if (signal.aborted) return;
        this.pose(actor, 'mov', base + (index % 2), mirror);
        await this.drawFor(delay, signal);
      }
      await this.drawFor(10, signal);
    }
  }

  private async combat(
    effect: Extract<ScriptedDuelEffect, { cue: 'exchange' | 'special' }>,
    frame: DuelFrame,
    signal: AbortSignal,
  ): Promise<void> {
    const { side, move, argument } = effect;
    const actor = frame.fighters[side];
    const target = frame.fighters[opposite(side)];
    const fwd = forward(actor.data);
    const p = 32 * fwd;
    const se = (id: number) => {
      if (!signal.aborted) this.timeline.sound(id, signal);
    };
    const impact = (guard: boolean, flash: number) => {
      this.pose(target, 'spc', guard ? 2 : 3, guard && fwd < 0);
      target.flash = flash;
      target.red = !guard;
    };
    frame.front = side;
    actor.hidden = target.hidden = false;
    actor.flash = target.flash = 0;
    actor.ghosts = [];

    if (effect.cue === 'special' && move === 1) {
      for (let i = 0; i < 8 && !signal.aborted; ++i) {
        this.pose(actor, 'atk', 8 + Math.min(i, 3));
        if (i <= 2) {
          actor.ghosts.push(
            { ...actor.pose },
            { ...actor.pose, x: actor.pose.x + p },
          );
          actor.pose.x += 2 * p;
        } else {
          actor.ghosts = i === 3 ? actor.ghosts.slice(-2) : [];
        }
        if (i === 2) {
          impact(argument !== 0, argument === 0 ? 0.4 : 0);
          se(argument === 0 ? 36 : 31);
        }
        target.offset = i === 2 || i === 3 ? p : 0;
        if (i >= 4) target.flash = 0;
        await this.drawFor(1, signal);
      }
      return;
    }

    if (effect.cue === 'special' && move === 2) {
      for (let i = 0; i < 8 && !signal.aborted; ++i) {
        const step = (i < 4 ? 24 : 48) * fwd;
        actor.pose.x += step;
        target.pose.x -= step;
        const cross = actor.pose.x === target.pose.x;
        this.pose(actor, 'mov', cross ? 5 : 4 + (i % 2));
        this.pose(target, 'mov', cross ? 5 : 4 + (i % 2));
        actor.red = target.red = false;
        actor.flash = target.flash = cross ? 0.4 : 0;
        if (cross) se(31);
        await this.drawFor(1, signal);
      }
      actor.flash = target.flash = 0;
      await this.drawFor(20, signal);
      return;
    }

    await this.windup(actor, effect.cue === 'special' ? 0 : argument, signal);
    for (let i = 0; i < 6 && !signal.aborted; ++i) {
      this.pose(actor, 'atk', i === 0 ? 10 : 11);
      if (effect.cue === 'special') {
        if (i === 0) {
          actor.pose.x += p;
          target.pose.x += p;
        }
        if (i < 2) {
          impact(argument !== 0, 0.4);
          target.offset = p;
          se(argument === 0 ? 36 : 31);
        } else {
          target.flash = target.offset = 0;
        }
      } else if (move <= 2) {
        impact(move !== 0, i < 2 && move !== 1 ? 0.4 : 0);
        if (move === 2) {
          if (i === 1 || i === 2) target.pose.x += p;
          if (i === 3 || i === 4) target.pose.x += p / 2;
        } else {
          target.offset = i < 2 ? p : 0;
        }
        if (i < 2) se(move === 0 ? 36 : 31);
      } else if (move === 3) {
        this.pose(target, 'mov', i <= 2 ? 4 : 5);
        if (i <= 2) target.pose.x += (i < 2 ? 40 : 16) * fwd;
        if (i < 2) {
          target.offset = 16 * fwd;
          se(7);
        }
      } else {
        if (i < 2) se(7);
        target.hidden = i < 5;
        if (i === 5) {
          target.pose.x -= 6 * p;
          target.data = effect.fighters[opposite(side)];
          this.pose(target, 'mov', 8);
          frame.front = opposite(side);
        }
      }
      await this.drawFor(1, signal);
    }
  }

  private async windup(
    actor: PaintedFighter,
    argument: number,
    signal: AbortSignal,
  ) {
    const { archer } = actor.data;
    const glow = async () => {
      if (signal.aborted) return;
      this.timeline.sound(33, signal);
      actor.red = false;
      for (let i = 0; i <= 6 && !signal.aborted; ++i) {
        actor.flash = i / 10;
        await this.drawFor(1, signal);
      }
      actor.flash = 0;
    };
    this.pose(actor, 'atk', 8);
    if (!archer && argument !== 0) {
      await glow();
    } else if (!signal.aborted) {
      this.timeline.sound(archer ? 37 : 32, signal);
      await this.drawFor(archer ? 1 : 2, signal);
    }
    this.pose(actor, 'atk', 9);
    if (archer && argument !== 0) await glow();
    else await this.drawFor(archer ? 8 : 2, signal);
  }

  private async speech(
    effect: Extract<ScriptedDuelEffect, { cue: 'speech' }>,
    actor: PaintedFighter,
    signal: AbortSignal,
  ) {
    const lines = effect.fighters[effect.side].bubble;
    actor.page = effect.page;
    if (!lines.length) return;
    const visible = lines.map(() => '');
    actor.bubble = visible;
    await this.timeline.skippable(signal, async (typing) => {
      for (const [row, line] of lines.entries()) {
        for (const character of line) {
          if (typing.aborted) return;
          visible[row] += character;
          await this.drawFor(1, typing);
        }
      }
    });
  }
}
