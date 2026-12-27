import {
  Color,
  Graphics,
  ImageAsset,
  Label,
  Mask,
  Node,
  Rect,
  Size,
  Sprite,
  SpriteFrame,
  Texture2D,
  UITransform,
} from 'cc';
import type { WebMediaAssets } from '../../../adapters/xingai/media/assets';
import { BattlePictureLayer } from './map-pictures';
import type { BattlePictures } from '../../../core/xingai/battle/map/pictures';
import {
  ContentError,
  type ContentSource,
} from '../../../application/xingai/content';
import type {
  BattleBoardArtwork,
  BattleBoardMap,
  BattleBoardSnapshot,
  BattleBoardUnit,
} from '../../../application/xingai/session/battle-board';
import { facingToward } from '../../../core/xingai/battle/map/movement';
import type { BattleResultPanel } from '../../../core/xingai/battle/results';
import type {
  BattleMessage,
  BattleSpokenLine,
  BattleMotion,
  BattleStrategyIntro,
  BattleStrategyPopup,
} from '../../../core/xingai/battle/turns/motion';
import type { CommonEffect } from '../../../core/xingai/eex/handlers/protocol';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import { runStoryTimeline } from '../story/timeline';
import {
  BATTLE_CELL,
  BATTLE_VIEW,
  battleCameraDuration,
  battleCameraNeedsFocus,
  battleCellAt,
  battleUnitPose,
  centerBattleCamera,
  clampBattleCamera,
  ScriptedBattleCamera,
} from './layout';
import {
  advanceScriptedEffectCamera,
  advanceScriptedPoseCamera,
  BATTLE_TICK_MILLISECONDS,
  battleCellOnScreen,
  battleMarkArtwork,
  battleTintAlpha,
  scriptedPoseFrame,
  scriptedPoseSteps,
  strategyReaction,
  type BattleReaction,
  type CellAnimationIndex,
  type ScriptedPoseStep,
} from './effects';
import { resultPanelTiming } from './result-panel-frame';

type CellEffect = Extract<CommonEffect, { kind: 'battle-cell-effect' }>;
type UnitPoseEffect = Extract<CommonEffect, { kind: 'battle-unit-pose' }>;
type MapMark = Extract<CommonEffect, { kind: 'battle-map-mark' }>;
type MapPatch = BattleBoardArtwork['patches'][number];
type Marker = BattleBoardArtwork['markers'][number];
type StrikeMotion = Extract<BattleMotion, { kind: 'strike' }>;
type StrategyMotion = Extract<BattleMotion, { kind: 'strategy' }>;
type FrameKind = 'strip' | 'flash' | 'attack' | 'attack-flash';
const ITEM_LIFT_MILLISECONDS = 13 * BATTLE_TICK_MILLISECONDS;

const c = (cell: UnitPosition) => ({
  x: (cell.x + 0.5) * BATTLE_CELL,
  y: -(cell.y + 0.5) * BATTLE_CELL,
});

const pointKey = ({ x, y }: UnitPosition) => `${x},${y}`;

function matchingResults(motions: readonly BattleMotion[], index: number) {
  const slots = new Set<number>();
  for (let next = index + 1; next < motions.length; ++next) {
    const motion = motions[next];
    if (motion.kind === 'camera' && motion.mode === 'attribute') continue;
    if (motion.kind !== 'result-panel') break;
    slots.add(motion.slot);
  }
  return slots;
}

interface UnitSprite {
  readonly sprite: Sprite;
  readonly frames: readonly SpriteFrame[];
  unit: BattleBoardUnit;
  walkFrame?: number;
  action?: { readonly frame: SpriteFrame; readonly mirror: boolean };
  scripted?: {
    readonly step: ScriptedPoseStep;
    readonly frames: readonly SpriteFrame[];
    readonly started: number;
  };
  flash?: { readonly sprite: Sprite; readonly frames: readonly SpriteFrame[] };
}

interface Reaction {
  item: UnitSprite;
  pose: BattleReaction;
  frame?: SpriteFrame;
  mirror: boolean;
  cell: UnitPosition;
}

function layer(parent: Node, name: string): Node {
  const node = new Node(name);
  node.layer = parent.layer;
  parent.addChild(node);
  return node;
}

function sprite(
  parent: Node,
  name: string,
  width: number,
  height: number,
): Sprite {
  const node = layer(parent, name);
  node.addComponent(UITransform).setContentSize(width, height);
  const artwork = node.addComponent(Sprite);
  artwork.sizeMode = Sprite.SizeMode.CUSTOM;
  return artwork;
}

function remove(node: Node): void {
  node.removeFromParent();
  node.destroy();
}

/** Draws scene snapshots and presentation effects. It does not submit turn commands. */
export class BattleRenderer {
  private readonly stage: Node;
  private readonly world: Node;
  private readonly mapSprite: Sprite;
  private readonly patchLayer: Node;
  private readonly markLayer: Node;
  private readonly unitLayer: Node;
  private readonly tintLayer: Graphics;
  private readonly effectLayer: Node;
  private readonly life = new AbortController();
  private motion?: AbortController;
  private itemLift?: () => void;
  private readonly artwork = new Map<string, Promise<readonly SpriteFrame[]>>();
  private readonly releaseArtwork: (() => void)[] = [];
  private readonly units = new Map<number, UnitSprite>();
  private readonly patches: {
    readonly entry: MapPatch;
    readonly sprite: Sprite;
  }[] = [];
  private readonly marks = new Map<
    string,
    {
      readonly entry: Marker;
      readonly sprite: Sprite;
      readonly frames: readonly SpriteFrame[];
    }
  >();
  private animationIndex?: Promise<CellAnimationIndex>;
  private readonly pictures?: BattlePictureLayer;
  private boardArtwork?: BattleBoardArtwork;
  private tint?: BattleBoardArtwork['tint'];
  private visibility?: readonly number[];
  private markFrame = 0;
  private readonly markTimer: number;
  private map?: BattleBoardMap;
  private camera = { x: 0, y: 0 };
  private readonly scriptedCamera = new ScriptedBattleCamera();
  private cameraScroll?: {
    readonly target: UnitPosition;
    readonly cancel: AbortController;
    readonly advance: (milliseconds: number) => void;
  };
  private frame = 0;
  private readonly idleTimer: number;

  constructor(
    root: Node,
    private readonly media: Pick<WebMediaAssets, 'texture'>,
    private readonly content: Pick<ContentSource, 'read'>,
    private readonly sound: (id: number, signal: AbortSignal) => Promise<void>,
    pictures?: BattlePictures,
  ) {
    this.stage = layer(root, 'Battle Viewport');
    this.stage
      .addComponent(UITransform)
      .setContentSize(BATTLE_VIEW.width, BATTLE_VIEW.height);
    this.stage.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
    this.world = layer(this.stage, 'Battle World');
    this.mapSprite = sprite(this.world, 'Battle Map', 0, 0);
    this.patchLayer = layer(this.world, 'Battle Terrain Patches');
    const lower = layer(this.world, 'Battle Pictures Below Units');
    this.markLayer = layer(this.world, 'Battle Map Marks');
    this.unitLayer = layer(this.world, 'Battle Units');
    const upper = layer(this.world, 'Battle Pictures Above Units');
    if (pictures)
      this.pictures = new BattlePictureLayer(
        pictures,
        this.life.signal,
        () => this.animations(),
        (key) => this.frames(key),
        (above) => sprite(above ? upper : lower, 'Battle Map Picture', 0, 0),
      );
    const tint = layer(this.world, 'Battle Tint');
    tint.addComponent(UITransform).setAnchorPoint(0, 0);
    this.tintLayer = tint.addComponent(Graphics);
    this.effectLayer = layer(this.world, 'Battle Cell Effects');
    this.idleTimer = window.setInterval(() => {
      this.frame = 1 - this.frame;
      this.units.forEach((unit) => this.pose(unit));
    }, 250);
    this.markTimer = window.setInterval(() => {
      if (!this.marks.size) return;
      this.markFrame = (this.markFrame + 1) & 7;
      this.marks.forEach((mark) => this.poseMark(mark));
    }, 200);
  }

  async draw({ map, units, artwork }: BattleBoardSnapshot): Promise<void> {
    const newField = this.map !== map;
    const [[image], sheets] = await Promise.all([
      this.frames(map.imageKey),
      Promise.all(units.map((unit) => this.frames(unit.resource, 'strip'))),
    ]);
    if (this.life.signal.aborted) return;

    if (newField) {
      this.finishAuthoredCamera();
      this.stopCamera();
      this.patches.splice(0).forEach(({ sprite }) => remove(sprite.node));
      this.marks.forEach(({ sprite }) => remove(sprite.node));
      this.marks.clear();
      this.markFrame = 0;
      this.tintLayer.clear();
      this.tint = undefined;
      this.visibility = undefined;
      this.map = map;
      const width = map.width * BATTLE_CELL;
      const height = map.height * BATTLE_CELL;
      this.mapSprite.spriteFrame = image;
      this.mapSprite.node
        .getComponent(UITransform)!
        .setContentSize(width, height);
      this.mapSprite.node.setPosition(width / 2, -height / 2);
      const lead = units.find(({ slot }) => slot === 0);
      this.setCamera(
        lead ? centerBattleCamera(map, lead.cell) : { x: 0, y: 0 },
      );
    }
    this.boardArtwork = artwork;
    await this.pictures?.sync();
    if (this.life.signal.aborted) return;

    const visible = new Set(units.map(({ slot }) => slot));
    this.units.forEach((item, slot) => {
      if (visible.has(slot)) return;
      remove(item.sprite.node);
      this.units.delete(slot);
    });
    units.forEach((unit, index) => {
      const prior = this.units.get(unit.slot);
      const frames = sheets[index];
      const item = {
        sprite:
          prior?.sprite ??
          sprite(
            this.unitLayer,
            `Battle Unit ${unit.slot}`,
            BATTLE_CELL,
            BATTLE_CELL,
          ),
        frames,
        unit,
        flash: prior?.flash,
        scripted:
          !newField &&
          prior?.unit.person === unit.person &&
          prior.unit.resource === unit.resource
            ? prior.scripted
            : undefined,
      };
      item.sprite.node.active = true;
      this.units.set(unit.slot, item);
      this.place(item, unit.cell);
    });
    this.orderUnits();
  }

  actorAnchor(person: number) {
    const item = Array.from(this.units.values()).find(
      ({ unit }) => unit.person === person,
    );
    if (!item) return;
    const { cell, facing } = item.unit;
    return {
      x: (cell.x + 0.5) * BATTLE_CELL - this.camera.x,
      y: (cell.y + 0.5) * BATTLE_CELL - this.camera.y,
      direction: facing,
    };
  }

  cellAt(point: UnitPosition): UnitPosition | undefined {
    return this.map && battleCellAt(this.map, this.camera, point);
  }

  cellOrigin({ x, y }: UnitPosition): UnitPosition {
    return {
      x: x * BATTLE_CELL - this.camera.x,
      y: y * BATTLE_CELL - this.camera.y,
    };
  }

  panBy({ x, y }: UnitPosition): void {
    this.finishAuthoredCamera();
    this.stopCamera();
    this.setCamera({ x: this.camera.x + x, y: this.camera.y + y });
  }

  centerOn(cell: UnitPosition): void {
    this.finishAuthoredCamera();
    this.stopCamera();
    if (this.map) this.setCamera(centerBattleCamera(this.map, cell));
  }

  get cameraOrigin(): UnitPosition {
    return { ...this.camera };
  }

  get cameraDestination(): UnitPosition {
    return this.cameraScroll?.target ?? this.cameraOrigin;
  }

  get dialogueOrigin(): UnitPosition {
    return this.scriptedCamera.position ?? this.cameraOrigin;
  }

  finishAuthoredCamera(): void {
    this.scriptedCamera.reset();
  }

  enterBattleTurns(): void {
    // The native phase banner outlasts any map pan and ends in a tween callback.
    this.settleCamera();
    this.finishAuthoredCamera();
  }

  advanceAuthoredWait(milliseconds: number): void {
    this.scriptedCamera.wait(milliseconds);
  }

  resumeAuthoredFromTimer(): void {
    this.scriptedCamera.resumeFromTimer();
  }

  private focusAuthored(cell: UnitPosition): void {
    if (!this.map) return;
    const origin = this.dialogueOrigin;
    this.scriptedCamera.focus(origin, centerBattleCamera(this.map, cell));
    this.stopCamera();
    this.setCamera(origin);
    this.scrollTo(cell);
  }

  async apply(effect: CommonEffect): Promise<void> {
    if (!this.map || this.life.signal.aborted) return;
    switch (effect.kind) {
      case 'battle-camera':
        if (effect.dialogueFocus) {
          this.focusAuthored(effect.cell);
          this.finishAuthoredCamera();
        } else this.focusAuthored(effect.cell);
        break;
      case 'battle-refresh':
        for (const item of this.units.values()) {
          const pose = item.scripted?.step.pose;
          if (pose === 'stand' || pose === 'weak') {
            item.scripted = undefined;
            this.pose(item);
          }
        }
        break;
      case 'battle-item-lift-end':
        this.itemLift?.();
        break;
      case 'battle-unit-appear': {
        const item = this.units.get(effect.slot);
        this.focusAuthored(effect.cell);
        await this.cue(0xf);
        if (item && !this.animationSignal.aborted) {
          const colour = item.sprite.color.clone();
          try {
            await this.animate(300, (elapsed) => {
              const alpha = Math.round((colour.a * elapsed) / 300);
              item.sprite.color = new Color(
                colour.r,
                colour.g,
                colour.b,
                alpha,
              );
            });
            this.scriptedCamera.walk(300, 1);
          } finally {
            if (!this.life.signal.aborted) item.sprite.color = colour;
          }
        }
        if (!this.animationSignal.aborted) {
          await this.animate(200, () => undefined);
          this.advanceAuthoredWait(200);
        }
        break;
      }
      case 'battle-goal-area': {
        this.finishAuthoredCamera();
        if (effect.focus) this.scrollTo(effect.focus);
        const area = layer(this.world, 'Battle Goal Area');
        area.setSiblingIndex(this.markLayer.getSiblingIndex());
        const paint = area.addComponent(Graphics);
        try {
          await this.animate(3000, (elapsed) => {
            paint.clear();
            if (elapsed >= 3000 || elapsed % 1000 >= 500) return;
            const pulse = 0.75 + 0.25 * Math.sin(performance.now() / 250);
            paint.fillColor = new Color(
              255,
              230,
              51,
              Math.round(255 * 0.22 * pulse),
            );
            for (let y = effect.from.y; y <= effect.to.y; ++y)
              for (let x = effect.from.x; x <= effect.to.x; ++x)
                paint.rect(
                  x * BATTLE_CELL + 2,
                  -(y + 1) * BATTLE_CELL + 2,
                  BATTLE_CELL - 4,
                  BATTLE_CELL - 4,
                );
            paint.fill();
          });
        } finally {
          if (area.isValid) area.destroy();
        }
        if (!this.life.signal.aborted) {
          // The six blink timers outlast the pan and resume the script in the timer pass.
          this.settleCamera();
          this.resumeAuthoredFromTimer();
        }
        break;
      }
      case 'battle-unit-blink': {
        const item = this.units.get(effect.slot);
        if (!item) return;
        await this.blink(item);
        this.finishAuthoredCamera();
        break;
      }
      case 'battle-cell-effect':
        await this.playCellEffect(effect);
        if (!effect.authoredCamera) this.finishAuthoredCamera();
        break;
      case 'battle-group-effect': {
        const camera = this.dialogueOrigin;
        const impacts = effect.impacts?.filter(({ cell }) =>
          battleCellOnScreen(cell, camera),
        );
        const reactions = await this.reactions(
          (impacts ?? []).map(({ slot, cell, recovery }) => ({
            slot,
            cell,
            pose: recovery ? 'cheer' : 'hurt',
          })),
        );
        let impact: Promise<unknown> | undefined;
        const showImpact = () => {
          if (impacts)
            impact ??= Promise.all([
              this.react(reactions, undefined, 500, this.animationSignal),
              ...impacts
                .filter(({ change }) => change !== 0)
                .map(({ cell, change }) =>
                  this.floatText(
                    cell,
                    String(Math.abs(change)),
                    change > 0 ? new Color(139, 255, 145) : Color.WHITE,
                    500,
                  ),
                ),
            ]);
        };
        await this.playCellAnimation(
          'meff',
          effect.id,
          effect.cells,
          showImpact,
          true,
        );
        if (
          impacts &&
          effect.cells.some((cell) => battleCellOnScreen(cell, camera))
        ) {
          this.advanceAuthoredWait(500);
          if (!this.animationSignal.aborted) {
            showImpact();
            await Promise.all([impact, this.animate(500, () => undefined)]);
          }
        }
        break;
      }
      case 'battle-map-mark':
        await this.applyMapMark(effect);
        break;
      case 'battle-tint':
        this.drawTint(effect);
        break;
      case 'battle-walk': {
        const item = this.units.get(effect.slot);
        if (item) {
          await this.walk(item, effect.path);
          this.scriptedCamera.walk(
            item.unit.stepMilliseconds,
            effect.path.length,
          );
        }
        break;
      }
    }
  }

  async playScriptedPose(
    effect: UnitPoseEffect,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.life.signal.aborted) return;
    if (effect.focus) this.focusAuthored(effect.focus);
    const item = this.units.get(effect.slot);
    if (!item) return;
    const steps = scriptedPoseSteps(effect.action);
    // Skipping the sprite animation still leaves the authored opening camera
    // for the next dialogue. The real camera can settle independently.
    if (effect.focus)
      advanceScriptedPoseCamera(
        this.scriptedCamera,
        effect.preTicks,
        steps,
        effect.postTicks,
      );
    const sheet = steps
      .map((step) => scriptedPoseFrame(step, effect.facing, 0).sheet)
      .find((sheet) => sheet !== 'mov');
    const frames = sheet
      ? await this.optionalFrames(
          item.unit.resource.replace('/mov/', `/${sheet}/`),
          sheet === 'atk' ? 'attack' : 'strip',
        )
      : [];
    if (this.life.signal.aborted) return;

    const timed =
      effect.preTicks || effect.postTicks || steps.some((step) => step.ticks);
    const waitTicks = (ticks: number) =>
      this.animate(
        ticks * BATTLE_TICK_MILLISECONDS,
        () => this.pose(item),
        signal,
      );
    const show = (step: ScriptedPoseStep) => {
      const { sheet } = scriptedPoseFrame(step, effect.facing, 0);
      item.scripted = {
        step,
        frames: sheet === 'mov' ? item.frames : frames,
        started: performance.now(),
      };
      item.sprite.color = step.dim
        ? new Color(217, 217, 217, 255)
        : Color.WHITE;
      this.pose(item);
    };
    try {
      if (effect.preTicks && !signal.aborted) await waitTicks(effect.preTicks);
      for (const step of steps) {
        if (signal.aborted) return;
        if (step.cue !== undefined) await this.sound(step.cue, signal);
        if (signal.aborted) return;
        show(step);
        if (step.ticks) await waitTicks(step.ticks);
      }
      if (effect.postTicks && !signal.aborted)
        await waitTicks(effect.postTicks);
    } finally {
      if (signal.aborted && !this.life.signal.aborted) {
        if (effect.focus && timed) this.settleCamera();
        const final = steps.at(-1);
        if (final) show(final);
      }
    }
  }

  async playTurnWait(focus: UnitPosition | undefined, signal: AbortSignal) {
    if (focus) this.focusAuthored(focus);
    const duration = 8 * BATTLE_TICK_MILLISECONDS;
    this.advanceAuthoredWait(duration);
    let elapsed = 0;
    await this.animate(
      duration,
      (time) => {
        elapsed = time;
      },
      signal,
    );
    if (signal.aborted) this.cameraScroll?.advance(duration - elapsed);
  }

  async playItemLift(
    effect: Extract<CommonEffect, { kind: 'battle-item-lift' }>,
    stage: AbortSignal,
    signal: AbortSignal,
  ) {
    this.itemLift?.();
    if (
      !this.units.has(effect.slot) ||
      stage.aborted ||
      this.life.signal.aborted
    )
      return;
    const releases: (() => void)[] = [];
    const key = `gfx/icons/items/large/${String(effect.icon).padStart(3, '0')}.png`;
    let icon: Sprite | undefined;
    const clear = () => {
      this.itemLift = undefined;
      stage.removeEventListener('abort', clear);
      if (!this.life.signal.aborted) {
        if (icon) remove(icon.node);
        const item = this.units.get(effect.slot);
        if (item) {
          item.scripted = undefined;
          this.pose(item);
        }
      }
      for (const release of releases.splice(0)) release();
    };
    this.itemLift = clear;
    stage.addEventListener('abort', clear, { once: true });
    try {
      const frames = await this.loadFrames(key, undefined, releases).catch(
        (error: unknown) => {
          if (error instanceof ContentError && error.code === 'missing-key')
            return [];
          throw error;
        },
      );
      if (stage.aborted || this.life.signal.aborted) return;
      await this.playScriptedPose(
        {
          kind: 'battle-unit-pose',
          slot: effect.slot,
          facing: effect.facing,
          action: 1,
          focus: effect.focus,
          preTicks: 0,
          postTicks: 0,
        },
        signal,
      );
      if (effect.focus) this.advanceAuthoredWait(ITEM_LIFT_MILLISECONDS);
      if (signal.aborted || this.life.signal.aborted) return;
      if (frames[0]) {
        icon = sprite(this.effectLayer, 'Lifted item', 32, 32);
        icon.spriteFrame = frames[0];
      }
      await this.sound(14, signal);
      const origin = c(effect.cell);
      await this.animate(
        ITEM_LIFT_MILLISECONDS,
        (elapsed) => {
          const rise = Math.min(
            7,
            Math.floor(elapsed / BATTLE_TICK_MILLISECONDS),
          );
          icon?.node.setPosition(origin.x, origin.y + 1 + rise);
        },
        signal,
      );
    } catch (error) {
      clear();
      throw error;
    } finally {
      // The native lift lasts longer than the pan, even when playback is skipped.
      if (effect.focus && !stage.aborted && !this.life.signal.aborted)
        this.settleCamera();
      if (signal.aborted || this.life.signal.aborted) clear();
    }
  }

  async playMotions(
    {
      motions,
      authoredCamera,
    }: Extract<CommonEffect, { kind: 'battle-motion' }>,
    finalUnits: readonly BattleBoardUnit[],
    onMotion: (motion: BattleMotion) => void,
    showResult: (
      panel: BattleResultPanel,
      signal: AbortSignal,
    ) => Promise<void>,
    showDialogue: (
      motion: BattleSpokenLine,
      camera: UnitPosition,
      beforeScroll: UnitPosition,
      signal: AbortSignal,
    ) => Promise<void>,
    showPopup: (
      motion: BattleStrategyPopup,
      signal: AbortSignal,
    ) => Promise<void>,
    showMessage: (message: BattleMessage, signal: AbortSignal) => Promise<void>,
    stage: AbortSignal,
    fastForward: () => boolean,
  ): Promise<void> {
    if (!this.map || this.life.signal.aborted) return;
    this.finishAuthoredCamera();
    const lifetime = AbortSignal.any([this.life.signal, stage]);
    const movementSpeeds = new Map(
      finalUnits.map(({ slot, stepMilliseconds }) => [slot, stepMilliseconds]),
    );
    let playback = new AbortController();
    this.motion = playback;
    const cancel = () => this.skipMotions();
    const listening = new AbortController();
    lifetime.addEventListener('abort', cancel, { signal: listening.signal });
    try {
      for (const [index, motion] of motions.entries()) {
        if (lifetime.aborted) return;
        if (fastForward()) playback.abort();
        else if (playback.signal.aborted)
          this.motion = playback = new AbortController();
        if (motion.kind === 'retreat' && motion.focus) {
          this.scrollTo(motion.unit.cell);
          if (playback.signal.aborted) this.settleCamera();
        }
        if (
          playback.signal.aborted &&
          motion.kind !== 'camera' &&
          motion.kind !== 'critical-dialogue' &&
          motion.kind !== 'retreat-dialogue' &&
          motion.kind !== 'strategy-intro' &&
          motion.kind !== 'strategy-popup' &&
          motion.kind !== 'skill-message' &&
          motion.kind !== 'level-up' &&
          motion.kind !== 'equipment-level-up'
        ) {
          if (motion.kind === 'walk') {
            const step =
              movementSpeeds.get(motion.slot) ??
              this.units.get(motion.slot)?.unit.stepMilliseconds ??
              0;
            this.cameraScroll?.advance(step * motion.path.length);
            const item = this.units.get(motion.slot);
            const end = motion.path.at(-1);
            if (item && end) {
              item.unit = { ...item.unit, cell: end.cell, facing: end.facing };
              this.place(item, end.cell);
              this.orderUnits();
            }
          }
          if (motion.kind === 'strike' && motion.primary) this.settleCamera();
          if (motion.kind === 'strategy') {
            this.look(motion.cell);
            this.settleCamera();
          }
          // F skips the waits and panels. Keep a short, cancellable action
          // on the board so the player can still see who hit whom.
          if (motion.kind === 'strike' || motion.kind === 'strategy') {
            onMotion(motion);
            if (motion.kind === 'strike')
              await this.strike(motion, false, lifetime);
            else await this.strategy(motion, new Set(), lifetime);
          }
          if (motion.kind === 'result-panel') {
            if (motion.focus) this.scrollTo(motion.cell);
            this.cameraScroll?.advance(resultPanelTiming(motion).duration);
          }
          if (
            motion.kind === 'retreat' &&
            authoredCamera &&
            this.units.has(motion.unit.slot)
          )
            this.completeAuthoredRetreat();
          continue;
        }
        if (
          motion.kind !== 'camera' &&
          (!playback.signal.aborted ||
            motion.kind === 'critical-dialogue' ||
            motion.kind === 'retreat-dialogue' ||
            motion.kind === 'strategy-popup' ||
            motion.kind === 'skill-message' ||
            motion.kind === 'level-up' ||
            motion.kind === 'equipment-level-up')
        )
          onMotion(motion);
        switch (motion.kind) {
          case 'camera':
            if (motion.mode === 'ensure-visible') this.look(motion.cell);
            else if (motion.mode === 'attribute' || motion.mode === 'center') {
              await this.scrollTo(motion.cell, playback.signal);
              if (playback.signal.aborted && !lifetime.aborted)
                this.settleCamera();
            } else {
              this.scrollTo(motion.cell);
              if (motion.preview) {
                await this.animate(800, () => undefined, playback.signal);
                if (playback.signal.aborted) this.settleCamera();
              }
            }
            break;
          case 'retreat-dialogue':
          case 'critical-dialogue': {
            const item = this.units.get(motion.slot);
            if (item) {
              item.unit = { ...item.unit, cell: motion.cell };
              this.place(item, motion.cell);
              this.orderUnits();
            }
            const beforeScroll = this.cameraOrigin;
            if (motion.focus) this.scrollTo(motion.cell);
            if (lifetime.aborted) break;
            const sprite = item?.sprite;
            const grayscale = sprite?.grayscale;
            if (sprite) sprite.grayscale = false;
            try {
              await showDialogue(
                motion,
                this.cameraDestination,
                beforeScroll,
                lifetime,
              );
            } finally {
              if (sprite && !this.life.signal.aborted)
                sprite.grayscale = grayscale ?? false;
            }
            break;
          }
          case 'walk': {
            const item = this.units.get(motion.slot);
            if (!item) break;
            item.unit = {
              ...item.unit,
              cell: motion.from,
              stepMilliseconds:
                movementSpeeds.get(motion.slot) ?? item.unit.stepMilliseconds,
            };
            this.place(item, motion.from);
            await this.walk(item, motion.path, true);
            break;
          }
          case 'strike':
            await this.strike(
              motion,
              matchingResults(motions, index).has(motion.target.slot),
            );
            if (playback.signal.aborted && motion.primary) this.settleCamera();
            break;
          case 'strategy-intro':
          case 'strategy-popup':
            await this.strategyIntro(motion, showPopup, lifetime);
            break;
          case 'skill-message':
            await this.sound(5, lifetime);
            await showMessage(motion.message, lifetime);
            break;
          case 'strategy':
            await this.strategy(motion, matchingResults(motions, index));
            if (playback.signal.aborted) this.settleCamera();
            break;
          case 'result-panel': {
            if (motion.focus) this.scrollTo(motion.cell);
            const resultStarted = performance.now();
            await showResult(motion, playback.signal);
            if (playback.signal.aborted)
              this.cameraScroll?.advance(
                Math.max(
                  0,
                  resultPanelTiming(motion).duration -
                    (performance.now() - resultStarted),
                ),
              );
            if (!playback.signal.aborted) {
              const item = this.units.get(motion.slot);
              if (item) {
                item.unit = {
                  ...item.unit,
                  hp: motion.after.hp,
                  mp: motion.after.mp,
                };
                this.pose(item);
              }
            }
            break;
          }
          case 'level-up':
          case 'equipment-level-up': {
            const pose = {
              kind: 'battle-unit-pose',
              slot: motion.slot,
              facing: motion.facing,
              preTicks: 0,
              postTicks: 0,
            } as const;
            const equipment =
              motion.kind === 'equipment-level-up'
                ? motion.equipment
                : undefined;
            const actions =
              equipment === 'weapon'
                ? [12, 7, 1]
                : equipment === 'armour'
                  ? [12, 2, 0, 2, 0, 1]
                  : [11];
            try {
              if (motion.animate) {
                for (const [index, action] of actions.entries()) {
                  if (playback.signal.aborted) break;
                  await this.playScriptedPose(
                    {
                      ...pose,
                      action,
                      postTicks: equipment === 'armour' && index === 2 ? 2 : 0,
                    },
                    playback.signal,
                  );
                }
              }
              if (!lifetime.aborted)
                await this.sound(equipment ? 0xd : 0xb, playback.signal);
              const messages =
                motion.kind === 'level-up' ? motion.messages : [motion.message];
              for (const message of messages) {
                if (lifetime.aborted) break;
                await showMessage(message, lifetime);
              }
            } finally {
              if (motion.animate && !lifetime.aborted)
                await this.playScriptedPose({ ...pose, action: 0 }, lifetime);
            }
            break;
          }
          case 'retreat': {
            const item = this.units.get(motion.unit.slot);
            if (!item) break;
            const scriptedSilent = motion.silent && authoredCamera;
            const scriptedBlink =
              authoredCamera === true && !motion.silent && !motion.focus;
            const blinkMilliseconds = scriptedBlink
              ? 3 * BATTLE_TICK_MILLISECONDS
              : 90;
            if (scriptedSilent)
              await Promise.all([
                this.cue(6),
                this.animate(4 * BATTLE_TICK_MILLISECONDS, () => undefined),
              ]);
            const duration = scriptedSilent
              ? 12 * BATTLE_TICK_MILLISECONDS
              : scriptedBlink
                ? 4 * blinkMilliseconds
                : 420;
            await Promise.all([
              this.cue(motion.silent ? 0x11 : 0x10),
              this.animate(duration, (elapsed) => {
                item.sprite.node.active =
                  motion.silent ||
                  Math.floor(elapsed / blinkMilliseconds) % 2 ===
                    Number(scriptedBlink);
                if (motion.silent) {
                  const { x, z } = item.sprite.node.scale;
                  item.sprite.node.setScale(x, 1 - elapsed / duration, z);
                }
              }),
            ]);
            if (authoredCamera) this.completeAuthoredRetreat();
            else if (motion.focus) this.settleCamera();
            if (!this.life.signal.aborted) item.sprite.node.active = false;
            break;
          }
        }
      }
    } finally {
      listening.abort();
      this.motion = undefined;
    }
  }

  skipMotions(): void {
    this.motion?.abort();
  }

  private get animationSignal(): AbortSignal {
    return this.motion?.signal ?? this.life.signal;
  }

  private cue(id: number): Promise<void> {
    return this.animationSignal.aborted
      ? Promise.resolve()
      : this.sound(id, this.animationSignal);
  }

  private look(cell: UnitPosition): void {
    if (battleCameraNeedsFocus(this.camera, cell)) this.scrollTo(cell);
  }

  private scrollTo(cell: UnitPosition, signal?: AbortSignal) {
    if (!this.map || this.life.signal.aborted) return;
    this.stopCamera();
    const start = this.camera;
    const target = centerBattleCamera(this.map, cell);
    const duration = battleCameraDuration(start, target);
    if (duration === 0) {
      this.setCamera(target);
      return;
    }
    const cancel = new AbortController();
    let elapsed = 0;
    let skipped = 0;
    const draw = () => {
      const fraction = Math.min(1, (elapsed + skipped) / duration);
      this.setCamera({
        x: start.x + (target.x - start.x) * fraction,
        y: start.y + (target.y - start.y) * fraction,
      });
      if (fraction === 1) this.stopCamera();
    };
    this.cameraScroll = {
      target,
      cancel,
      advance: (milliseconds) => {
        skipped += milliseconds;
        draw();
      },
    };
    return this.animate(
      duration,
      (time) => {
        elapsed = time;
        draw();
      },
      signal ? AbortSignal.any([cancel.signal, signal]) : cancel.signal,
    );
  }

  private stopCamera(): void {
    const scroll = this.cameraScroll;
    this.cameraScroll = undefined;
    scroll?.cancel.abort();
  }

  private settleCamera(): void {
    if (this.cameraScroll) this.cameraScroll.advance(450);
  }

  private completeAuthoredRetreat(): void {
    // The retreat outlasts the native camera pan and ends with a sprite timer.
    this.settleCamera();
    this.resumeAuthoredFromTimer();
  }

  private async walk(
    item: UnitSprite,
    path: Extract<CommonEffect, { kind: 'battle-walk' }>['path'],
    tactical = false,
  ): Promise<void> {
    if (path.length) item.scripted = undefined;
    const duration = tactical
      ? Math.min(item.unit.stepMilliseconds, 1600 / path.length)
      : item.unit.stepMilliseconds;
    try {
      for (const { cell, facing } of path) {
        if (this.animationSignal.aborted) return;
        const start = item.unit.cell;
        item.unit = { ...item.unit, facing };
        if (duration > 0)
          await this.animate(duration, (elapsed) => {
            const fraction = elapsed / duration;
            item.walkFrame = fraction < 0.5 ? 0 : 1;
            this.place(item, {
              x: start.x + (cell.x - start.x) * fraction,
              y: start.y + (cell.y - start.y) * fraction,
            });
            this.orderUnits();
          });
        if (this.animationSignal.aborted) return;
        item.unit = { ...item.unit, cell };
      }
    } finally {
      item.walkFrame = undefined;
      if (!this.life.signal.aborted) {
        this.place(item, item.unit.cell);
        this.orderUnits();
      }
    }
  }

  private unitAction(
    item: UnitSprite | undefined,
    frame: SpriteFrame | undefined,
    mirror = false,
  ): void {
    if (!item || this.life.signal.aborted) return;
    if (frame) item.scripted = undefined;
    item.action = frame ? { frame, mirror } : undefined;
    this.pose(item);
  }

  private async reaction(
    slot: number,
    cell: UnitPosition,
    pose: BattleReaction | undefined,
    facing?: number,
  ): Promise<Reaction | undefined> {
    const item = this.units.get(slot);
    if (!item || !pose) return;
    const frames = await this.optionalFrames(
      item.unit.resource.replace('/mov/', '/spc/'),
      'strip',
    );
    const { index, mirror } = scriptedPoseFrame(
      { pose },
      facing ?? item.unit.facing,
      0,
    );
    return { item, cell, frame: frames[index], mirror, pose };
  }

  private async reactions(
    targets: readonly {
      slot: number;
      cell: UnitPosition;
      pose?: BattleReaction;
    }[],
  ): Promise<Reaction[]> {
    const prepared = await Promise.all(
      targets.map(({ slot, cell, pose }) => this.reaction(slot, cell, pose)),
    );
    return prepared.filter((item): item is Reaction => item !== undefined);
  }

  private async react(
    reactions: readonly Reaction[],
    origin: UnitPosition | undefined,
    duration: number,
    signal: AbortSignal,
  ) {
    if (signal.aborted || !reactions.length) return;
    const tint = new Color(255, 155, 145);
    for (const { item, frame, mirror, pose } of reactions) {
      this.unitAction(item, frame, mirror);
      if (pose === 'hurt') item.sprite.color = tint;
    }
    try {
      await this.animate(
        duration,
        (elapsed) => {
          const progress = elapsed / duration;
          for (const { item, cell, pose } of reactions) {
            const { x, y } = c(cell);
            const force =
              Math.sin(Math.PI * Math.min(1, progress * 2)) *
              (pose === 'defend' ? 2 : 5);
            const dx = origin ? cell.x - origin.x : 0;
            const dy = origin ? cell.y - origin.y : 0;
            const range = Math.hypot(dx, dy);
            // Recoil and cheering displace only the sprite, never the grid occupant.
            if (pose === 'cheer' || !range)
              item.sprite.node.setPosition(x, y + Math.round(force));
            else
              item.sprite.node.setPosition(
                x + Math.round((force * dx) / range),
                y - Math.round((force * dy) / range),
              );
            if (pose === 'hurt' && progress >= 0.6)
              item.sprite.color = Color.WHITE;
          }
        },
        signal,
      );
    } finally {
      if (!this.life.signal.aborted)
        for (const { item, cell } of reactions) {
          item.sprite.color = Color.WHITE;
          this.unitAction(item, undefined);
          this.place(item, cell);
        }
    }
  }

  private async weaponFrames(
    actor: UnitSprite,
    facing: number,
    ticks: readonly number[],
    signal: AbortSignal,
    swing?: number,
    critical = false,
  ) {
    const key = actor.unit.resource.replace('/mov/', '/atk/');
    const [frames, masks] = await Promise.all([
      this.optionalFrames(key, 'attack'),
      critical ? this.optionalFrames(key, 'attack-flash') : [],
    ]);
    const { index, mirror } = scriptedPoseFrame({ pose: 'attack' }, facing, 0);
    // Give every frame its own timer, even if an expensive render misses a tick.
    for (const [i, hold] of ticks.entries()) {
      if (signal.aborted) return;
      this.unitAction(actor, frames[index + i], mirror);
      if (i === 1 && swing !== undefined) await this.cue(swing);
      if (i === 2 && critical && !signal.aborted) {
        const flash = sprite(
          actor.sprite.node,
          'Battle Critical Flash',
          64,
          64,
        );
        flash.spriteFrame = masks[index + i] ?? null;
        try {
          await this.cue(0x21);
          await this.animate(
            8 * BATTLE_TICK_MILLISECONDS,
            (elapsed) => {
              flash.color = new Color(
                255,
                255,
                255,
                Math.min(7, Math.floor(elapsed / BATTLE_TICK_MILLISECONDS)) *
                  25,
              );
            },
            signal,
          );
        } finally {
          if (!this.life.signal.aborted) remove(flash.node);
        }
      }
      await this.animate(
        hold * BATTLE_TICK_MILLISECONDS,
        () => undefined,
        signal,
      );
    }
  }

  private async strike(
    motion: StrikeMotion,
    hasResult: boolean,
    quick?: AbortSignal,
  ): Promise<void> {
    const {
      attacker,
      target,
      damage,
      mpDamage,
      primary,
      critical,
      soundKind,
      bow,
      defeated,
    } = motion;
    const actor = this.units.get(attacker.slot);
    const victim = this.units.get(target.slot);
    const signal = quick ?? this.animationSignal;
    if (!actor || !victim || signal.aborted) return;
    if (!primary && !battleCellOnScreen(target.cell, this.camera)) return;
    const hit = damage > 0 || mpDamage > 0;
    const reaction = await this.reaction(
      target.slot,
      target.cell,
      hit ? 'hurt' : 'defend',
      facingToward(target.cell, attacker.cell),
    );
    if (signal.aborted || !reaction) return;
    const mark = this.targetMarker(target.cell);
    try {
      if (primary) {
        const swing =
          soundKind === 0
            ? 0x22
            : soundKind < 3 && !bow
              ? 0x20
              : soundKind === 1
                ? 0x25
                : soundKind + 0x31;
        await this.weaponFrames(
          actor,
          facingToward(attacker.cell, target.cell),
          quick ? [1, 1, 1, 1] : [2, 6, bow ? 12 : 4, 1],
          signal,
          quick ? undefined : swing,
          critical && !quick,
        );
      }
      if (signal.aborted) return;
      const sound =
        soundKind >= 2
          ? soundKind + 0x38
          : defeated
            ? 7
            : hit
              ? critical
                ? 0x24
                : 0x23
              : critical
                ? 0x1f
                : 0x1e;
      const color = damage
        ? critical
          ? new Color(255, 100, 70)
          : Color.WHITE
        : mpDamage
          ? new Color(134, 187, 255)
          : new Color(231, 214, 173);
      const impact = this.react(
        [reaction],
        attacker.cell,
        (quick ? 3 : 11) * BATTLE_TICK_MILLISECONDS,
        signal,
      );
      await Promise.all([
        impact,
        primary && !quick ? this.cue(sound) : undefined,
        quick || (hit && hasResult)
          ? undefined
          : this.animate(3 * BATTLE_TICK_MILLISECONDS, () => undefined).then(
              () =>
                signal.aborted
                  ? undefined
                  : this.floatText(
                      target.cell,
                      hit ? String(damage || mpDamage) : '未命中',
                      color,
                      8 * BATTLE_TICK_MILLISECONDS,
                    ),
            ),
      ]);
      if (!hasResult)
        victim.unit = {
          ...victim.unit,
          hp: Math.max(0, victim.unit.hp - damage),
        };
    } finally {
      if (!this.life.signal.aborted) {
        remove(mark);
        this.unitAction(actor, undefined);
      }
    }
  }

  private async strategyIntro(
    motion: BattleStrategyIntro | BattleStrategyPopup,
    showPopup: (
      motion: BattleStrategyPopup,
      signal: AbortSignal,
    ) => Promise<void>,
    lifetime: AbortSignal,
  ): Promise<void> {
    const { caster } = motion;
    const popup = motion.kind === 'strategy-popup' ? motion : undefined;
    const intro = motion.kind === 'strategy-intro' ? motion : motion.intro;
    const actor = this.units.get(caster.slot);
    const sheet = actor?.unit.resource.replace('/mov/', '/atk/');
    const frame = (caster.facing === 0 ? 1 : caster.facing === 2 ? 0 : 2) * 4;
    const focus = intro?.focus;
    let flash: Sprite | undefined;
    try {
      if (intro) {
        const frames =
          sheet && !this.animationSignal.aborted
            ? await this.optionalFrames(sheet, 'attack')
            : [];
        const mask =
          intro.critical && frames[frame] && sheet
            ? (await this.optionalFrames(sheet, 'attack-flash'))[frame]
            : undefined;
        if (lifetime.aborted) return;
        if (!this.animationSignal.aborted) {
          this.unitAction(actor, frames[frame], caster.facing === 1);
          await this.animate(8 * BATTLE_TICK_MILLISECONDS, () => undefined);
          await this.cue(8);
        }
        if (focus) this.look(focus);
        if (actor && mask && !this.animationSignal.aborted) {
          flash = sprite(actor.sprite.node, 'Battle Cast Flash', 64, 64);
          flash.spriteFrame = mask;
          flash.color = new Color(255, 255, 255, 153);
        }
      } else if (popup?.family && !this.animationSignal.aborted) {
        await this.playScriptedPose(
          {
            kind: 'battle-unit-pose',
            slot: caster.slot,
            facing: caster.facing,
            action: 7,
            preTicks: 0,
            postTicks: 0,
          },
          this.animationSignal,
        );
      }
      if (lifetime.aborted) return;
      const started = performance.now();
      if (intro || popup?.family) await this.cue(0x27);
      if (popup) await showPopup(popup, lifetime);
      if (intro && !lifetime.aborted) {
        const remaining =
          20 * BATTLE_TICK_MILLISECONDS - (performance.now() - started);
        if (remaining > 0) {
          if (this.animationSignal.aborted)
            this.cameraScroll?.advance(remaining);
          else await this.animate(remaining, () => undefined);
        }
      }
    } finally {
      if (flash && !this.life.signal.aborted) remove(flash.node);
      if (intro) this.unitAction(actor, undefined);
    }
  }

  private async strategy(
    motion: StrategyMotion,
    resultSlots: ReadonlySet<number>,
    quick?: AbortSignal,
  ): Promise<void> {
    const { cell, caster, meff, mcall, targets, followupMeff = 255 } = motion;
    const signal = quick ?? this.animationSignal;
    if (!quick) this.look(cell);
    if (signal.aborted) return;
    const actor = this.units.get(caster.slot);
    const reactions = await this.reactions(
      targets.map(({ slot, cell, code, value }) => ({
        slot,
        cell,
        pose: strategyReaction(code, value),
      })),
    );
    if (signal.aborted) return;
    const mark = this.targetMarker(cell);
    try {
      // The intro holds the ready pose. Release the cast even when the
      // skill has no intro, no map effect or no damage number.
      if (actor) {
        await this.weaponFrames(
          actor,
          caster.facing,
          quick ? [1, 1, 1, 1] : [2, 2, 2, 2],
          signal,
        );
        this.unitAction(actor, undefined);
      }
      if (signal.aborted) return;
      if (quick) {
        await this.react(
          reactions,
          caster.cell,
          3 * BATTLE_TICK_MILLISECONDS,
          signal,
        );
        return;
      }
      if (mcall !== 255) await this.playCellAnimation('mcall', mcall, [cell]);
      if (signal.aborted) return;
      const cells = targets.length
        ? targets.map((target) => target.cell)
        : [cell];
      let impact: Promise<unknown> | undefined;
      const showImpact = () => {
        impact ??= Promise.all([
          this.react(
            reactions,
            caster.cell,
            10 * BATTLE_TICK_MILLISECONDS,
            signal,
          ),
          ...targets
            .filter(
              (target) =>
                battleCellOnScreen(target.cell, this.camera) &&
                (target.value ? !resultSlots.has(target.slot) : !target.code),
            )
            .map((target) =>
              this.floatText(
                target.cell,
                target.value ? String(Math.abs(target.value)) : '未命中',
                target.mp
                  ? new Color(134, 187, 255)
                  : target.value < 0
                    ? new Color(139, 255, 145)
                    : Color.WHITE,
                340,
              ),
            ),
        ]);
      };
      if (meff !== 255)
        await this.playCellAnimation('meff', meff, cells, showImpact);
      if (followupMeff !== 255 && !this.animationSignal.aborted)
        await this.playCellAnimation('meff', followupMeff, cells, showImpact);
      if (!this.animationSignal.aborted) {
        showImpact();
        await impact;
      }
    } finally {
      if (!this.life.signal.aborted) {
        remove(mark);
        this.unitAction(actor, undefined);
      }
    }
  }

  private targetMarker(cell: UnitPosition) {
    const node = layer(this.effectLayer, 'Battle Target');
    node.addComponent(UITransform);
    const marker = node.addComponent(Graphics);
    const { x, y } = c(cell);
    node.setPosition(x, y);
    marker.lineWidth = 2;
    marker.strokeColor = new Color(255, 223, 135, 230);
    for (const [dx, dy] of [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ]) {
      marker.moveTo(dx * 13, dy * 21);
      marker.lineTo(dx * 21, dy * 21);
      marker.lineTo(dx * 21, dy * 13);
    }
    marker.stroke();
    return node;
  }

  private async floatText(
    cell: UnitPosition,
    value: string,
    color: Color,
    duration: number,
  ): Promise<void> {
    if (!value || this.animationSignal.aborted) return;
    const node = layer(this.effectLayer, 'Battle Result');
    node.addComponent(UITransform);
    const label = node.addComponent(Label);
    label.string = value;
    label.fontSize = 16;
    label.lineHeight = 20;
    label.isBold = true;
    label.enableOutline = true;
    label.outlineColor = new Color(23, 19, 15);
    label.outlineWidth = 2;
    const { x, y } = c(cell);
    try {
      await this.animate(duration, (elapsed) => {
        const fraction = elapsed / duration;
        node.setPosition(
          Math.min(
            this.camera.x + BATTLE_VIEW.width - 42,
            Math.max(this.camera.x + 42, x),
          ),
          y + 16 + 14 * fraction,
        );
        label.color = new Color(
          color.r,
          color.g,
          color.b,
          255 * Math.min(1, (1 - fraction) * 4),
        );
      });
    } finally {
      if (!this.life.signal.aborted) remove(node);
    }
  }

  close(): void {
    if (this.life.signal.aborted) return;
    this.itemLift?.();
    this.stopCamera();
    this.life.abort();
    this.skipMotions();
    window.clearInterval(this.idleTimer);
    window.clearInterval(this.markTimer);
    remove(this.stage);
    for (const release of this.releaseArtwork) release();
    this.releaseArtwork.length = 0;
    this.artwork.clear();
    this.units.clear();
  }

  async syncArtwork(): Promise<void> {
    const artwork = this.boardArtwork;
    if (!artwork || this.life.signal.aborted) return;
    this.drawTint(artwork.tint);
    const markers = new Set(artwork.markers.map(({ cell }) => pointKey(cell)));
    for (const { entry } of this.marks.values())
      if (!markers.has(pointKey(entry.cell))) this.removeMark(entry.cell);

    const prior = this.patches.splice(0);
    const pending = artwork.patches.map((entry) => {
      const index = prior.findIndex(
        (patch) =>
          pointKey(patch.entry.cell) === pointKey(entry.cell) &&
          patch.entry.patch === entry.patch,
      );
      if (index !== -1) {
        const [patch] = prior.splice(index, 1);
        this.patches.push(patch);
        return;
      }
      return this.addPatch(entry);
    });
    this.patches.forEach(({ sprite }, index) =>
      sprite.node.setSiblingIndex(index),
    );
    prior.forEach(({ sprite }) => remove(sprite.node));
    await Promise.all([
      ...pending,
      ...artwork.markers.map((entry) => this.setMark(entry)),
    ]);
  }

  private async applyMapMark({ cell, patch, removedPatch, marker }: MapMark) {
    if (patch !== undefined) {
      await this.addPatch({ cell, patch });
      return;
    }
    if (removedPatch !== undefined) {
      const index = this.patches.findIndex(
        ({ entry }) =>
          entry.patch === removedPatch &&
          pointKey(entry.cell) === pointKey(cell),
      );
      if (index !== -1) {
        const [removed] = this.patches.splice(index, 1);
        remove(removed.sprite.node);
      }
    }
    if (marker === null) this.removeMark(cell);
    else await this.setMark({ cell, marker });
  }

  private async addPatch(entry: MapPatch): Promise<void> {
    const { cell, patch } = entry;
    const size = 3 * BATTLE_CELL;
    const paint = sprite(this.patchLayer, 'Battle Terrain Patch', size, size);
    paint.node.setPosition(
      (cell.x + 0.5) * BATTLE_CELL,
      -(cell.y + 0.5) * BATTLE_CELL,
    );
    this.patches.push({ entry, sprite: paint });
    const key = `gfx/effects/map_patches/${String(patch).padStart(3, '0')}.png`;
    const [frame] = await this.optionalFrames(key);
    if (!this.life.signal.aborted) paint.spriteFrame = frame ?? null;
  }

  private async setMark(entry: Marker): Promise<void> {
    const key = pointKey(entry.cell);
    const prior = this.marks.get(key);
    if (prior?.entry.marker === entry.marker) {
      this.poseMark(prior);
      return;
    }
    this.removeMark(entry.cell);
    const art = battleMarkArtwork(entry.marker, this.markFrame, false);
    if (!art) return;
    const frames = await this.optionalFrames(art.key, 'strip');
    if (this.life.signal.aborted || !frames.length) return;
    const { x, y } = entry.cell;
    const paint = sprite(
      this.markLayer,
      'Battle Map Mark',
      BATTLE_CELL,
      BATTLE_CELL,
    );
    paint.node.setPosition((x + 0.5) * BATTLE_CELL, -(y + 0.5) * BATTLE_CELL);
    const mark = { entry, sprite: paint, frames };
    this.marks.set(key, mark);
    this.poseMark(mark);
  }

  private removeMark(cell: UnitPosition): void {
    const key = pointKey(cell);
    const mark = this.marks.get(key);
    if (mark) remove(mark.sprite.node);
    this.marks.delete(key);
  }

  private poseMark({
    entry,
    sprite: paint,
    frames,
  }: {
    readonly entry: Marker;
    readonly sprite: Sprite;
    readonly frames: readonly SpriteFrame[];
  }): void {
    const art = battleMarkArtwork(
      entry.marker,
      this.markFrame,
      this.boardArtwork?.hideCellFrames ?? false,
    );
    paint.node.active = art !== undefined;
    if (!art) return;
    paint.spriteFrame = frames[art.frame] ?? null;
    if (paint.color.a !== art.alpha)
      paint.color = new Color(255, 255, 255, art.alpha);
  }

  private drawTint(tint: BattleBoardArtwork['tint']): void {
    if (!this.map) return;
    const visibility = this.boardArtwork?.visibility;
    if (
      this.tint?.mode === tint.mode &&
      this.tint.level === tint.level &&
      this.tint.color === tint.color &&
      this.visibility === visibility
    )
      return;
    this.tint = tint;
    this.visibility = visibility;
    const { width, height } = this.map;
    const { color, mode } = tint;
    const graphics = this.tintLayer;
    graphics.clear();
    const alpha = battleTintAlpha(tint);
    if (!alpha) return;
    const fill = (amount: number) => {
      graphics.fillColor = new Color(
        color & 255,
        (color >>> 8) & 255,
        (color >>> 16) & 255,
        amount,
      );
    };
    if (mode < 2) {
      fill(alpha);
      graphics.rect(
        0,
        -height * BATTLE_CELL,
        width * BATTLE_CELL,
        height * BATTLE_CELL,
      );
      graphics.fill();
      return;
    }
    for (const seen of [false, true]) {
      fill(seen ? battleTintAlpha(tint, 1) : alpha);
      for (let y = 0; y < height; ++y) {
        for (let x = 0; x < width; ++x) {
          if (Boolean((visibility?.[x + y * width] ?? 0) & 0xd) !== seen)
            continue;
          graphics.rect(
            x * BATTLE_CELL,
            -(y + 1) * BATTLE_CELL,
            BATTLE_CELL,
            BATTLE_CELL,
          );
        }
      }
      graphics.fill();
    }
  }

  setCamera(point: UnitPosition): void {
    if (!this.map) return;
    this.camera = clampBattleCamera(this.map, point);
    this.world.setPosition(
      -BATTLE_VIEW.width / 2 - this.camera.x,
      BATTLE_VIEW.height / 2 + this.camera.y,
    );
  }

  private async blink(item: UnitSprite): Promise<void> {
    if (!item.flash) {
      const frames = await this.frames(item.unit.resource, 'flash');
      if (this.life.signal.aborted) return;
      const flash = sprite(
        item.sprite.node,
        'Battle Unit Flash',
        BATTLE_CELL,
        BATTLE_CELL,
      );
      flash.color = new Color(255, 255, 255, 204);
      item.flash = { sprite: flash, frames };
      this.pose(item);
    }
    const { node } = item.flash.sprite;
    try {
      await this.animate(3000, (elapsed) => {
        node.active = elapsed < 3000 && Math.floor(elapsed / 500) % 2 === 0;
      });
    } finally {
      if (!this.life.signal.aborted) node.active = false;
    }
  }

  private async playCellEffect({
    cell,
    animation,
    id,
    authoredCamera,
  }: CellEffect): Promise<void> {
    await this.playCellAnimation(
      animation,
      id,
      [cell],
      undefined,
      authoredCamera,
    );
  }

  private animations(): Promise<CellAnimationIndex> {
    return (this.animationIndex ??= this.content
      .read('gfx/effects/index.json')
      .then(
        (bytes) =>
          JSON.parse(new TextDecoder().decode(bytes)) as CellAnimationIndex,
      ));
  }

  private async playCellAnimation(
    animation: CellEffect['animation'],
    id: number,
    cells: readonly UnitPosition[],
    onHit?: () => void,
    authoredCamera = false,
  ): Promise<void> {
    const camera = authoredCamera ? this.dialogueOrigin : this.camera;
    const visible = cells
      .filter((cell) => battleCellOnScreen(cell, camera))
      .slice(0, 250);
    if (!visible.length || (!authoredCamera && this.animationSignal.aborted))
      return;
    const index = await this.animations();
    const kind = animation === 'meff' ? 'xben' : 'mcall';
    const number = String(id).padStart(2, '0');
    const anim = index[kind].anims[number] ?? index[kind].anims[id];
    const delay = Math.max(anim?.delay_ms ?? 50, 20);
    if (authoredCamera && anim)
      advanceScriptedEffectCamera(
        this.scriptedCamera,
        delay,
        anim.records.length,
      );
    if (this.animationSignal.aborted) return;
    if (anim?.records.length) {
      const images = await Promise.all(
        Array.from({ length: anim.images }, async (_, image) => {
          const frame = String(image).padStart(2, '0');
          return (
            await this.optionalFrames(
              `gfx/effects/${kind}/${number}/img_${frame}.png`,
            )
          )[0];
        }),
      );
      if (this.animationSignal.aborted) return;
      const sprites = visible.map((cell) => {
        const art = sprite(this.effectLayer, 'Battle Cell Animation', 0, 0);
        return { art, cell, size: art.node.getComponent(UITransform)! };
      });
      const sound = 100 + (anim.sound ?? anim.id & 255);
      let shown = -1;
      const cues: Promise<void>[] = [];
      let audioError: unknown;
      try {
        await this.animate(delay * anim.records.length, (elapsed) => {
          const frameIndex = Math.min(
            Math.floor(elapsed / delay),
            anim.records.length - 1,
          );
          if (frameIndex === shown) return;
          while (shown < frameIndex) {
            const { cue } = anim.records[++shown];
            if (cue === 1) onHit?.();
            if ((shown === 0 && cue !== 2) || cue === 3)
              cues.push(
                this.cue(sound).catch((error: unknown) => {
                  audioError ??= error;
                }),
              );
          }
          const record = anim.records[shown];
          const frame = images[record.image];
          for (const { art, size, cell } of sprites) {
            art.spriteFrame = frame ?? null;
            if (!frame) continue;
            const { width, height } = frame.rect;
            size.setContentSize(width, height);
            art.node.setPosition(
              (cell.x + 0.5) * BATTLE_CELL +
                record.dx +
                (width - anim.size[0]) / 2,
              -(cell.y + 0.5) * BATTLE_CELL -
                record.dy -
                (height - anim.size[1]) / 2,
            );
            art.color = new Color(
              255,
              255,
              255,
              Math.round(Math.max(0, Math.min(1, record.opacity)) * 255),
            );
          }
        });
      } finally {
        if (!this.life.signal.aborted)
          sprites.forEach(({ art }) => remove(art.node));
      }
      await Promise.all(cues);
      if (audioError !== undefined) throw audioError;
    }
    if (animation === 'mcall') await this.animate(200, () => undefined);
  }

  private pose(item: UnitSprite) {
    const { index, mirror } = battleUnitPose(
      item.unit,
      item.walkFrame ?? this.frame,
      item.walkFrame !== undefined,
    );
    const { sprite, action, scripted } = item;
    const authored =
      scripted &&
      scriptedPoseFrame(
        scripted.step,
        item.unit.facing,
        Math.floor((performance.now() - scripted.started) / 250) & 1,
      );
    const frame =
      action?.frame ??
      (authored && scripted?.frames[authored.index]) ??
      item.frames[index];
    if (sprite.spriteFrame !== frame) {
      sprite.spriteFrame = frame;
      sprite.node
        .getComponent(UITransform)!
        .setContentSize(
          frame?.rect.width ?? BATTLE_CELL,
          frame?.rect.height ?? BATTLE_CELL,
        );
    }
    if (item.flash) item.flash.sprite.spriteFrame = item.flash.frames[index];
    sprite.grayscale =
      (item.unit.spent && !action) || scripted?.step.dim === true;
    sprite.node.setScale(
      (action?.mirror ?? authored?.mirror ?? mirror) ? -1 : 1,
      1,
      1,
    );
  }

  private place(item: UnitSprite, cell: UnitPosition): void {
    item.sprite.node.setPosition(
      (cell.x + 0.5) * BATTLE_CELL,
      -(cell.y + 0.5) * BATTLE_CELL,
    );
    this.pose(item);
  }

  private orderUnits(): void {
    Array.from(this.units.values())
      .sort(
        (a, b) =>
          b.sprite.node.position.y - a.sprite.node.position.y ||
          a.unit.slot - b.unit.slot,
      )
      .forEach(({ sprite }, index) => sprite.node.setSiblingIndex(index));
  }

  private async optionalFrames(key: string, kind?: FrameKind) {
    try {
      return await this.frames(key, kind);
    } catch (error) {
      if (error instanceof ContentError && error.code === 'missing-key')
        return [];
      throw error;
    }
  }

  private frames(
    key: string,
    kind?: FrameKind,
  ): Promise<readonly SpriteFrame[]> {
    const flash = kind === 'flash' || kind === 'attack-flash';
    const cacheKey = flash ? `flash:${key}` : key;
    let loading = this.artwork.get(cacheKey);
    if (loading) return loading;
    loading = this.loadFrames(key, kind);
    this.artwork.set(cacheKey, loading);
    return loading;
  }

  private async loadFrames(
    key: string,
    kind?: FrameKind,
    releases = this.releaseArtwork,
  ): Promise<readonly SpriteFrame[]> {
    const lease = await this.media.texture(key);
    if (this.life.signal.aborted) {
      lease.release();
      return [];
    }
    let source: ImageBitmap | HTMLCanvasElement = lease.value;
    if (kind === 'flash' || kind === 'attack-flash') {
      const canvas = document.createElement('canvas');
      canvas.width = source.width;
      canvas.height = source.height;
      const context = canvas.getContext('2d');
      if (!context) {
        lease.release();
        throw new Error('Could not render battle unit flash');
      }
      context.drawImage(source, 0, 0);
      context.globalCompositeOperation = 'source-in';
      context.fillStyle = 'white';
      context.fillRect(0, 0, source.width, source.height);
      source = canvas;
    }
    const image = new ImageAsset(source);
    const texture = new Texture2D();
    texture.image = image;
    texture.setFilters(Texture2D.Filter.NEAREST, Texture2D.Filter.NEAREST);
    const frameSize =
      kind === 'attack' || kind === 'attack-flash' ? 64 : BATTLE_CELL;
    const width = kind ? frameSize : image.width;
    const height = kind ? frameSize : image.height;
    const frames: SpriteFrame[] = [];
    releases.push(() => {
      for (const frame of frames) frame.destroy();
      texture.destroy();
      image.destroy();
      lease.release();
    });
    const count = kind ? Math.floor(image.height / height) : 1;
    if (image.width < width || !count)
      throw new Error(`Battle artwork has an invalid frame size: ${key}`);
    for (let index = 0; index < count; ++index) {
      const frame = new SpriteFrame();
      frame.reset({
        texture,
        rect: new Rect(0, index * height, width, height),
        originalSize: new Size(width, height),
      });
      frame.packable = false;
      frames.push(frame);
    }
    return frames;
  }

  private animate(
    duration: number,
    draw: (elapsed: number) => void,
    signal = this.animationSignal,
  ) {
    return runStoryTimeline(
      {
        now: () => performance.now(),
        request: (tick) => requestAnimationFrame(tick),
        cancel: (id) => cancelAnimationFrame(id),
      },
      duration,
      signal,
      draw,
    );
  }
}
