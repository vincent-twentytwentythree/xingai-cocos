import {
  storyFoot,
  storyRoute,
  storyStep,
  STORY_FRAME,
  STORY_VIEW,
  STORY_STEP_MS,
  type StoryDirection,
  type StoryGrid,
  type StoryPoint,
} from './geometry';

export interface StoryActor {
  readonly person: number;
  readonly sprite: number;
  readonly x: number;
  readonly y: number;
  readonly elevation: number;
  readonly direction: StoryDirection;
  readonly action: number;
  readonly frame: number;
  readonly foot: StoryPoint;
}

export interface StoryWalkStep extends StoryPoint {
  readonly direction: StoryDirection;
  readonly foot: StoryPoint;
}

export interface StoryWalk {
  readonly person: number;
  readonly from: StoryActor;
  readonly steps: readonly StoryWalkStep[];
  readonly to: StoryActor;
  readonly durationMs: number;
}

export type StoryEffect =
  | { readonly kind: 'story-actor'; readonly actor: StoryActor }
  | { readonly kind: 'story-actor-remove'; readonly person: number }
  | {
      readonly kind: 'story-movement';
      readonly walks: readonly StoryWalk[];
      readonly durationMs: number;
    }
  | {
      readonly kind: 'story-portrait';
      readonly person: number;
      readonly face: number;
      readonly action: 'show' | 'move' | 'hide';
      readonly position?: StoryPoint;
    };

const normalizeAction = (n: number) => (n <= 18 ? n : 0);
const direction = (n: number) => (n & 3) as StoryDirection;

export class StoryStage {
  readonly #actors = new Map<number, StoryActor>();
  readonly #walks = new Map<number, StoryWalk>();
  #grid?: StoryGrid;

  clickedPerson?: number;

  setGrid(grid?: StoryGrid): void {
    this.#grid = grid;
  }

  actor(person: number): StoryActor | undefined {
    return this.#actors.get(person);
  }

  /** Accepted poses in insertion order, which resolves equal-depth rendering and clicks. */
  actors(): readonly StoryActor[] {
    return Array.from(this.#actors.values());
  }

  restoreActors(actors: readonly StoryActor[]): void {
    this.clear();
    for (const actor of actors) this.#actors.set(actor.person, actor);
  }

  appear(
    person: number,
    sprite: number,
    x: number,
    y: number,
    facing: number,
    action: number,
  ): StoryActor | undefined {
    if (this.#actors.has(person)) return undefined;
    const actor = {
      person,
      sprite,
      x,
      y,
      elevation: 0,
      foot: storyFoot(x, y),
      direction: direction(facing),
      action: normalizeAction(action),
      frame: action > 0 && action <= 18 ? action + 2 : 0,
    };
    this.#actors.set(person, actor);
    return actor;
  }

  face(person: number, facing: number, action: number): StoryActor | undefined {
    const current = this.#actors.get(person);
    if (!current) return undefined;
    const nextAction =
      action === 0xffff ? current.action : normalizeAction(action);
    const actor = {
      ...current,
      direction: facing === 0xffff ? current.direction : direction(facing),
      action: nextAction,
      frame: nextAction === 0 ? 0 : nextAction + 2,
    };
    this.#actors.set(person, actor);
    return actor;
  }

  sprite(person: number, sprite: number): StoryActor | undefined {
    const current = this.#actors.get(person);
    if (!current || current.sprite === sprite) return undefined;
    const actor = { ...current, sprite };
    this.#actors.set(person, actor);
    return actor;
  }

  remove(person: number): boolean {
    this.#walks.delete(person);
    return this.#actors.delete(person);
  }

  clear(): void {
    this.#actors.clear();
    this.#walks.clear();
  }

  plan(person: number, x: number, y: number, facing: number): void {
    const from = this.#actors.get(person);
    if (!from) return;
    const route = storyRoute(from, { x, y }, this.#grid);
    if (!route) return;
    let point: StoryPoint = from;
    const steps = route.map((dir): StoryWalkStep => {
      point = storyStep(point, dir);
      return {
        ...point,
        direction: dir,
        foot: storyFoot(point.x, point.y, from.elevation),
      };
    });
    const to = {
      ...from,
      x: point.x,
      y: point.y,
      direction: direction(facing <= 3 ? facing : 0),
      foot: storyFoot(point.x, point.y, from.elevation),
    };
    this.#walks.set(person, {
      person,
      from,
      steps,
      to,
      durationMs: steps.length * STORY_STEP_MS,
    });
  }

  movement(): Extract<StoryEffect, { kind: 'story-movement' }> | undefined {
    const walks = Array.from(this.#walks.values());
    if (walks.length === 0) return undefined;
    return {
      kind: 'story-movement',
      walks,
      durationMs: Math.max(...walks.map((walk) => walk.durationMs)),
    };
  }

  finishMovement(): StoryActor[] {
    const updates: StoryActor[] = [];
    this.#walks.forEach(({ person, to }) => {
      this.#actors.set(person, to);
      updates.push(to);
    });
    this.#walks.clear();
    return updates;
  }

  actorAt(x: number, y: number): number | undefined {
    if (!(
      x >= STORY_VIEW.x &&
      x < STORY_VIEW.width &&
      y >= STORY_VIEW.y &&
      y < STORY_VIEW.y + STORY_VIEW.height
    ))
      return undefined;
    let best: StoryActor | undefined;
    this.#actors.forEach((actor) => {
      if (actor.action === 18 || (best && actor.foot.y <= best.foot.y)) return;
      const foot = actor.foot;
      if (
        x >= foot.x + 4 &&
        x < foot.x + STORY_FRAME.width - 4 &&
        y >= foot.y - STORY_FRAME.height + 4 &&
        y < foot.y - 4
      )
        best = actor;
    });
    return best?.person;
  }
}

/** Sprite sheet and screen rectangles share the reference's top-left origin. */
export function storyActorFrame(actor: StoryActor) {
  return {
    resource: `gfx/rpg_sprites/${String(actor.sprite).padStart(3, '0')}.png`,
    source: {
      x: actor.frame * STORY_FRAME.width,
      y: actor.direction * STORY_FRAME.height,
      ...STORY_FRAME,
    },
    destination: {
      x: actor.foot.x,
      y: actor.foot.y - STORY_FRAME.height,
      ...STORY_FRAME,
    },
    drawOrder: storyFoot(actor.x, actor.y, actor.elevation).y,
    visible: actor.action !== 18,
  };
}

/** Sample the original four-frame walk cycle and linear 55 ms grid steps. */
export function storyWalkPose(walk: StoryWalk, elapsedMs: number): StoryActor {
  if (walk.steps.length === 0 || elapsedMs >= walk.durationMs) return walk.to;
  const elapsed = Math.max(0, elapsedMs);
  const index = Math.floor(elapsed / STORY_STEP_MS);
  const from = walk.steps[index - 1] ?? walk.from;
  const to = walk.steps[index];
  const fraction = (elapsed % STORY_STEP_MS) / STORY_STEP_MS;
  return {
    ...walk.from,
    x: from.x,
    y: from.y,
    direction: to.direction,
    frame: [0, 1, 0, 2][Math.floor(elapsed / 120) % 4],
    foot: {
      x: from.foot.x + (to.foot.x - from.foot.x) * fraction,
      y: from.foot.y + (to.foot.y - from.foot.y) * fraction,
    },
  };
}
