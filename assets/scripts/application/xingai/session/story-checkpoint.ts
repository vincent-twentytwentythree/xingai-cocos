import { verifyStoryInput } from '../../../core/xingai/eex/handlers/common';
import type {
  CommonEffect,
  CommonEexProtocol,
} from '../../../core/xingai/eex/handlers/protocol';
import type {
  EexInvocation,
  EexPending,
} from '../../../core/xingai/eex/machine/host';
import type {
  EexCursor,
  EexMachine,
} from '../../../core/xingai/eex/machine/machine';
import type { CampaignState } from '../../../core/xingai/state/records/campaign';
import { GS } from '../../../core/xingai/state/records/layout';
import {
  storyFoot,
  type StoryDirection,
} from '../../../core/xingai/story/geometry';
import {
  type StoryActor,
  type StoryStage,
} from '../../../core/xingai/story/stage';
import type { SessionUpdate, StageCheckpoint } from './session';
import type { StoryPictures } from './story-grid';

type Menu = Extract<CommonEffect, { kind: 'menu' }>;
type Portrait = Extract<CommonEffect, { kind: 'story-portrait' }>;

interface Background {
  readonly mode: number;
  readonly index: number;
  readonly bank: number;
}

interface Click {
  readonly person: number;
  readonly original: number;
}

function invalid(): never {
  throw new TypeError('Invalid story stage checkpoint');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}

function integer(value: unknown, min: number, max: number): number {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : invalid();
}

function point(value: unknown) {
  const { x, y } = object(value);
  return {
    x: integer(x, -0xffffffff, 0xffffffff),
    y: integer(y, -0xffffffff, 0xffffffff),
  };
}

function actor(value: unknown): StoryActor {
  const data = object(value);
  const { x, y } = point(data);
  const elevation = integer(data.elevation, 0, 0);
  const action = integer(data.action, 0, 18);
  return {
    person: integer(data.person, 0, 0xfff),
    sprite: integer(data.sprite, 0, 0xffff),
    x,
    y,
    elevation,
    direction: integer(data.direction, 0, 3) as StoryDirection,
    action,
    frame: action ? action + 2 : 0,
    foot: storyFoot(x, y, elevation),
  };
}

function portrait(value: unknown): Portrait {
  const data = object(value);
  return {
    kind: 'story-portrait',
    action: 'show',
    person: integer(data.person, 0, 1023),
    face: integer(data.face, 0, 0xffff),
    position: point(data.position),
  };
}

export class StoryCheckpoint implements StageCheckpoint<CommonEexProtocol> {
  private background?: Background;
  private readonly portraits = new Map<number, Portrait>();
  private menu: Menu = { kind: 'menu', visible: false, buttons: false };
  private clicked?: Click;

  constructor(
    private readonly state: CampaignState,
    private readonly story: StoryStage,
    private readonly archive: StoryPictures,
    private readonly machine: EexMachine<CampaignState, CommonEexProtocol>,
  ) {}

  private observeEffect(effect: CommonEffect): void {
    if (effect.kind === 'menu') this.menu = effect;
    if (
      effect.kind === 'background' &&
      effect.resource &&
      effect.entry !== undefined
    )
      this.background = {
        mode: effect.mode,
        index: effect.index,
        bank:
          (effect.entry - effect.index - (effect.mode === 2 ? 40 : 0)) / 256,
      };
    if (effect.kind === 'story-portrait') {
      const current = this.portraits.get(effect.person);
      if (effect.action === 'hide') this.portraits.delete(effect.person);
      else if (effect.position && (current || this.portraits.size < 8))
        this.portraits.set(effect.person, {
          ...effect,
          action: 'show',
          face:
            effect.action === 'move' && current ? current.face : effect.face,
        });
    }
  }

  observe(update: SessionUpdate<CommonEexProtocol>): void {
    for (const effect of update.effects) this.observeEffect(effect);
    if (
      update.phase.kind === 'waiting' &&
      update.phase.pending.request.kind === 'effect'
    )
      this.observeEffect(update.phase.pending.request.payload);
  }

  beginClick(person: number, original = this.state.memory.r8(GS)): () => void {
    this.state.memory.w8(GS, original | 0x20);
    return this.trackClick(person, original);
  }

  private trackClick(person: number, original: number): () => void {
    this.clicked = { person, original };
    this.story.clickedPerson = person;
    return () => {
      this.state.memory.w8(GS, original);
      this.story.clickedPerson = undefined;
      this.clicked = undefined;
    };
  }

  readonly verifyWait = (
    invocation: EexInvocation,
    pending: EexPending<CommonEexProtocol>,
  ): boolean => verifyStoryInput(this.state, invocation, pending);

  capture(cursor: EexCursor<CommonEexProtocol>): unknown {
    if (
      this.state.scenario !== this.machine.document.scenario_index ||
      this.story.movement() ||
      cursor.pending?.request.kind === 'effect'
    )
      return undefined;
    // Unsupported inputs can depend on live duel or training controllers.
    try {
      this.machine.checkpointCursor(cursor, this.verifyWait);
    } catch {
      return undefined;
    }
    return {
      actors: this.story.actors(),
      portraits: Array.from(this.portraits.values()),
      background: this.background,
      menu: this.menu,
      clicked: this.clicked,
    };
  }

  async restore(value: unknown, cursor: EexCursor<CommonEexProtocol>) {
    const data = object(value);
    const menu = object(data.menu);
    if (typeof menu.visible !== 'boolean' || typeof menu.buttons !== 'boolean')
      return invalid();
    if (
      !Array.isArray(data.actors) ||
      data.actors.length > 4096 ||
      !Array.isArray(data.portraits) ||
      data.portraits.length > 8
    )
      return invalid();
    const actors = data.actors.map(actor);
    const portraits = data.portraits.map(portrait);
    if (
      new Set(actors.map(({ person }) => person)).size !== actors.length ||
      new Set(portraits.map(({ person }) => person)).size !== portraits.length
    )
      return invalid();
    let clicked: Click | undefined;
    if (data.clicked !== undefined) {
      if (!cursor.pending || (this.state.memory.r8(GS) & 0x20) === 0)
        return invalid();
      const click = object(data.clicked);
      clicked = {
        person: integer(click.person, 0, 0xfff),
        original: integer(click.original, 0, 0xff),
      };
    }
    const effects: CommonEffect[] = [];
    if (data.background !== undefined) {
      const background = object(data.background);
      const mode = integer(background.mode, 0, 2);
      const index = integer(background.index, 0, 0xff);
      const bank = integer(background.bank, 0, 0xffffffff);
      const picture = this.archive.resolve(mode, index, bank);
      if (!picture) return invalid();
      if (picture.gridResource)
        this.story.setGrid(await this.archive.grid(picture.gridResource));
      this.background = { mode, index, bank };
      effects.push({ kind: 'background', mode, index, ...picture });
    }
    this.story.restoreActors(actors);
    for (const actor of actors) effects.push({ kind: 'story-actor', actor });
    effects.push(
      ...portraits,
      { kind: 'menu', visible: menu.visible, buttons: menu.buttons },
      { kind: 'audio', channel: 'bgm', id: this.state.memory.r8(GS + 4) },
    );
    const endClick =
      clicked && this.trackClick(clicked.person, clicked.original);
    return { effects, endClick };
  }
}
