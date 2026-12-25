import {
  ImageAsset,
  Mask,
  Node,
  Rect,
  Size,
  Sprite,
  SpriteFrame,
  Texture2D,
  UITransform,
} from 'cc';
import type {
  MediaLease,
  WebMediaAssets,
} from '../../../adapters/xingai/media/assets';
import type { CommonEffect } from '../../../core/xingai/eex/handlers/protocol';
import { STORY_VIEW } from '../../../core/xingai/story/geometry';
import {
  storyActorFrame,
  storyWalkPose,
  type StoryActor,
} from '../../../core/xingai/story/stage';
import type { Bounds } from '../title/input';
import { sortStoryDepth, storyNodePosition } from './layout';
import { runStoryTimeline } from './timeline';

export interface StoryVisuals {
  portrait?(face: number): string | undefined;
}
interface Picture {
  readonly image: ImageAsset;
  readonly texture: Texture2D;
  readonly lease: MediaLease<ImageBitmap>;
}
interface ActorSprite {
  readonly sprite: Sprite;
  readonly sequence: number;
  depth: number;
  pose: StoryActor;
}

function layer(parent: Node, name: string): Node {
  const node = new Node(name);
  node.layer = parent.layer;
  parent.addChild(node);
  return node;
}

function remove(node: Node): void {
  node.removeFromParent();
  node.destroy();
}

/** Draws only typed visual state. The host owns route planning, clicks and script progression. */
export class StoryRenderer {
  private readonly stage: Node;
  private readonly background: Node;
  private readonly actors: Node;
  private readonly portraits: Node;
  private readonly lifetime = new AbortController();
  private readonly pictures = new Map<string, Promise<Picture>>();
  private readonly readyPictures = new Map<string, Picture>();
  private readonly frames = new Map<string, SpriteFrame>();
  private readonly actorSprites = new Map<number, ActorSprite>();
  private readonly portraitSprites = new Map<number, Sprite>();
  private sequence = 0;

  constructor(
    root: Node,
    private readonly media: Pick<WebMediaAssets, 'texture'>,
    private readonly visuals: StoryVisuals = {},
  ) {
    this.stage = layer(root, 'Story Stage');
    const viewport = layer(this.stage, 'Story Viewport');
    viewport
      .addComponent(UITransform)
      .setContentSize(STORY_VIEW.width, STORY_VIEW.height);
    viewport.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
    const world = layer(viewport, 'Story World');
    this.background = layer(world, 'Background');
    this.actors = layer(world, 'Actors');
    this.portraits = layer(viewport, 'Portraits');
  }

  actorAnchor(person: number) {
    const pose = this.actorSprites.get(person)?.pose;
    return pose && { ...pose.foot, direction: pose.direction };
  }

  async apply(effect: CommonEffect): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    switch (effect.kind) {
      case 'background':
        if (effect.resource) await this.showBackground(effect.resource);
        break;
      case 'story-actor':
        await this.picture(storyActorFrame(effect.actor).resource);
        if (!this.lifetime.signal.aborted) {
          this.actorPose(effect.actor);
          this.orderActors();
        }
        break;
      case 'story-actor-remove':
        if (this.actorSprites.has(effect.person))
          remove(this.actorSprites.get(effect.person)!.sprite.node);
        this.actorSprites.delete(effect.person);
        break;
      case 'actors-clear':
        for (const actor of Array.from(this.actorSprites.values()))
          remove(actor.sprite.node);
        this.actorSprites.clear();
        break;
      case 'story-movement':
        await Promise.all(
          effect.walks.flatMap((walk) =>
            [walk.from, walk.to].map((actor) =>
              this.picture(storyActorFrame(actor).resource),
            ),
          ),
        );
        await this.animate(effect.durationMs, (elapsed) => {
          for (const walk of effect.walks)
            this.actorPose(storyWalkPose(walk, elapsed));
          this.orderActors();
        });
        break;
      case 'story-portrait':
        await this.showPortrait(effect);
        break;
    }
  }

  close(): void {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    remove(this.stage);
    for (const frame of Array.from(this.frames.values())) frame.destroy();
    for (const { image, texture, lease } of Array.from(
      this.readyPictures.values(),
    )) {
      texture.destroy();
      image.destroy();
      lease.release();
    }
    this.frames.clear();
    this.pictures.clear();
    this.readyPictures.clear();
    this.actorSprites.clear();
    this.portraitSprites.clear();
  }

  private picture(key: string): Promise<Picture> {
    let loading = this.pictures.get(key);
    if (!loading) {
      loading = this.media.texture(key).then((lease) => {
        if (this.lifetime.signal.aborted) {
          lease.release();
          this.lifetime.signal.throwIfAborted();
        }
        const image = new ImageAsset(lease.value);
        const texture = new Texture2D();
        texture.image = image;
        texture.setFilters(Texture2D.Filter.NEAREST, Texture2D.Filter.NEAREST);
        const picture = { image, texture, lease };
        this.readyPictures.set(key, picture);
        return picture;
      });
      this.pictures.set(key, loading);
    }
    return loading;
  }

  private frame(key: string, crop?: Bounds): Promise<SpriteFrame> {
    return this.picture(key).then((picture) => {
      this.lifetime.signal.throwIfAborted();
      return this.frameFrom(key, picture, crop);
    });
  }

  private frameFrom(key: string, picture: Picture, crop?: Bounds): SpriteFrame {
    const { width, height } = picture.image;
    const rect = crop ?? { x: 0, y: 0, width, height };
    const id = `${key}:${rect.x},${rect.y},${rect.width},${rect.height}`;
    let frame = this.frames.get(id);
    if (!frame) {
      if (
        rect.x < 0 ||
        rect.y < 0 ||
        rect.x + rect.width > width ||
        rect.y + rect.height > height
      )
        throw new Error(`${key}: sprite crop outside texture (${id})`);
      frame = new SpriteFrame();
      frame.reset({
        texture: picture.texture,
        rect: new Rect(rect.x, rect.y, rect.width, rect.height),
        originalSize: new Size(rect.width, rect.height),
      });
      frame.packable = false;
      this.frames.set(id, frame);
    }
    return frame;
  }

  private sprite(parent: Node, name: string): Sprite {
    const sprite = layer(parent, name).addComponent(Sprite);
    sprite.sizeMode = Sprite.SizeMode.CUSTOM;
    return sprite;
  }

  private place(sprite: Sprite, frame: SpriteFrame, bounds: Bounds): void {
    const { x, y } = storyNodePosition(bounds);
    sprite.spriteFrame = frame;
    sprite.node.setPosition(x, y);
    sprite.node
      .getComponent(UITransform)!
      .setContentSize(bounds.width, bounds.height);
  }

  private async showBackground(key: string): Promise<void> {
    const frame = await this.frame(key);
    if (this.lifetime.signal.aborted) return;
    for (const child of this.background.children.slice()) remove(child);
    this.place(
      this.sprite(this.background, 'Story Background'),
      frame,
      STORY_VIEW,
    );
  }

  private actorPose(actor: StoryActor): void {
    const { resource, source, destination, drawOrder, visible } =
      storyActorFrame(actor);
    let entry = this.actorSprites.get(actor.person);
    if (!entry) {
      entry = {
        sprite: this.sprite(this.actors, `Actor ${actor.person}`),
        depth: drawOrder,
        pose: actor,
        sequence: this.sequence++,
      };
      this.actorSprites.set(actor.person, entry);
    }
    const picture = this.loadedPicture(resource);
    this.place(
      entry.sprite,
      this.frameFrom(resource, picture, source),
      destination,
    );
    entry.depth = drawOrder;
    entry.pose = actor;
    entry.sprite.node.active = visible;
  }

  private loadedPicture(key: string): Picture {
    const picture = this.readyPictures.get(key);
    if (!picture) throw new Error(`${key}: actor sheet has not loaded`);
    return picture;
  }

  private orderActors(): void {
    sortStoryDepth(this.actorSprites.values()).forEach(({ sprite }, index) =>
      sprite.node.setSiblingIndex(index),
    );
  }

  private async showPortrait(
    effect: Extract<CommonEffect, { kind: 'story-portrait' }>,
  ): Promise<void> {
    let sprite = this.portraitSprites.get(effect.person);
    if (effect.action === 'hide') {
      if (sprite) remove(sprite.node);
      this.portraitSprites.delete(effect.person);
      return;
    }
    const key = this.visuals.portrait?.(effect.face);
    if (!key || !effect.position) return;
    const frame = await this.frame(key);
    if (this.lifetime.signal.aborted) return;
    const target = {
      x: effect.position.x,
      y: effect.position.y + STORY_VIEW.y,
      width: 120,
      height: 120,
    };
    if (!sprite) {
      if (this.portraitSprites.size >= 8) return;
      sprite = this.sprite(this.portraits, `Portrait ${effect.person}`);
      this.portraitSprites.set(effect.person, sprite);
      this.place(sprite, frame, target);
    } else if (effect.action === 'move') {
      const node = sprite.node;
      const { x, y } = storyNodePosition(target);
      const fromX = node.position.x;
      const fromY = node.position.y;
      const steps = Math.ceil(
        Math.max(Math.abs(x - fromX), Math.abs(y - fromY)) / 4,
      );
      await this.animate(steps * 16, (elapsed) => {
        const shift = Math.floor(elapsed / 16) * 4;
        const axis = (from: number, to: number) =>
          from + Math.sign(to - from) * Math.min(Math.abs(to - from), shift);
        node.setPosition(axis(fromX, x), axis(fromY, y));
      });
    } else {
      this.place(sprite, frame, target);
    }
  }

  private animate(
    duration: number,
    draw: (elapsed: number) => void,
  ): Promise<void> {
    return runStoryTimeline(
      {
        now: () => performance.now(),
        request: (next) => requestAnimationFrame(next),
        cancel: (id) => cancelAnimationFrame(id),
      },
      duration,
      this.lifetime.signal,
      draw,
    );
  }
}
