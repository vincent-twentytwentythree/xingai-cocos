import {
  ImageAsset,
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
import type { WebAudioMixer } from '../../../adapters/xingai/media/audio';
import {
  endingVisibility,
  logicalPoint,
  TitleInput,
  type Bounds,
  type TitleCommand,
  type TitleHitArea,
  type ViewSize,
} from './input';

export interface Artwork {
  readonly key: string;
  readonly crop?: Bounds;
}

export interface TitleImage {
  readonly artwork: Artwork;
  readonly bounds: Bounds;
}

export interface TitleButton extends TitleHitArea {
  readonly idle: Artwork;
  readonly highlighted: Artwork;
}

export interface TitleDefinition {
  readonly size: ViewSize;
  readonly background: TitleImage;
  readonly emblems: readonly [TitleImage, TitleImage, TitleImage];
  readonly buttons: readonly TitleButton[];
  readonly music?: string;
  readonly hoverSound?: string;
}

export interface TitleViewContext {
  readonly root: Node;
  readonly canvas: HTMLCanvasElement;
  readonly media: WebMediaAssets;
  readonly audio: WebAudioMixer;
  readonly signal: AbortSignal;
}

export interface TitleActions {
  readonly endings: number;
  command(value: TitleCommand): void;
  error?(error: unknown): void;
}

export interface TitleView {
  setEndings(mask: number): void;
  close(): void;
}

interface TitleTexture {
  readonly image: ImageAsset;
  readonly texture: Texture2D;
  readonly lease: MediaLease<ImageBitmap>;
}

export async function mountTitleView(
  { root, canvas, media, audio, signal }: TitleViewContext,
  definition: TitleDefinition,
  actions: TitleActions,
): Promise<TitleView> {
  const { background, emblems, buttons, size, music, hoverSound } = definition;
  const initial = endingVisibility(actions.endings);
  signal.throwIfAborted();
  const scene = new Node('Title Artwork');
  scene.layer = root.layer;
  root.addChild(scene);
  const textures = new Map<string, TitleTexture>();
  const frames: SpriteFrame[] = [];
  const audioLeases: MediaLease<AudioBuffer>[] = [];
  const events = new AbortController();
  const options = { signal: events.signal };
  let model: TitleInput | undefined;
  let stopMusic: (() => void) | undefined;
  let closed = false;
  let capturedPointer: number | undefined;
  const originalTab = canvas.getAttribute('tabindex');
  let changedTab = false;
  const close = () => {
    if (closed) return;
    closed = true;
    events.abort();
    if (
      capturedPointer !== undefined &&
      canvas.hasPointerCapture(capturedPointer)
    ) {
      canvas.releasePointerCapture(capturedPointer);
    }
    model?.close();
    stopMusic?.();
    scene.removeFromParent();
    scene.destroy();
    for (const frame of frames) frame.destroy();
    for (const { texture, image, lease } of Array.from(textures.values())) {
      texture.destroy();
      image.destroy();
      lease.release();
    }
    for (const lease of audioLeases) lease.release();
    if (changedTab) {
      if (originalTab === null) canvas.removeAttribute('tabindex');
      else canvas.setAttribute('tabindex', originalTab);
    }
  };
  signal.addEventListener('abort', close, { ...options, once: true });

  const artwork = [
    background.artwork,
    ...emblems.map((emblem) => emblem.artwork),
    ...buttons.flatMap((button) => [button.idle, button.highlighted]),
  ];
  const loadTexture = async (key: string) => {
    const lease = await media.texture(key);
    if (closed) {
      lease.release();
      return;
    }
    const image = new ImageAsset(lease.value);
    const texture = new Texture2D();
    textures.set(key, { image, texture, lease });
    texture.image = image;
    texture.setFilters(Texture2D.Filter.NEAREST, Texture2D.Filter.NEAREST);
  };
  const loadAudio = async (key: string | undefined) => {
    if (!key) return;
    const lease = await media.audioClip(key);
    if (closed) lease.release();
    else {
      audioLeases.push(lease);
      return lease;
    }
  };
  const frameFor = ({ key, crop }: Artwork) => {
    const { image, texture } = textures.get(key)!;
    const rect = crop ?? {
      x: 0,
      y: 0,
      width: image.width,
      height: image.height,
    };
    if (
      rect.x < 0 ||
      rect.y < 0 ||
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.x + rect.width > image.width ||
      rect.y + rect.height > image.height
    )
      throw new RangeError(`Title artwork crop is outside ${key}`);
    const frame = new SpriteFrame();
    frames.push(frame);
    frame.reset({
      texture,
      rect: new Rect(rect.x, rect.y, rect.width, rect.height),
      originalSize: new Size(rect.width, rect.height),
    });
    frame.packable = false;
    return frame;
  };
  const spriteAt = (name: string, bounds: Bounds, frame: SpriteFrame) => {
    const node = new Node(name);
    node.layer = scene.layer;
    scene.addChild(node);
    node.setPosition(
      bounds.x + bounds.width / 2 - size.width / 2,
      size.height / 2 - bounds.y - bounds.height / 2,
      0,
    );
    const sprite = node.addComponent(Sprite);
    sprite.sizeMode = Sprite.SizeMode.CUSTOM;
    sprite.spriteFrame = frame;
    node.getComponent(UITransform)!.setContentSize(bounds.width, bounds.height);
    return sprite;
  };

  try {
    const [musicLease, hoverLease] = await Promise.all([
      loadAudio(music),
      loadAudio(hoverSound),
      Promise.all(
        Array.from(new Set(artwork.map(({ key }) => key)), loadTexture),
      ),
    ]);
    signal.throwIfAborted();
    spriteAt('Background', background.bounds, frameFor(background.artwork));
    const marks = emblems.map(
      ({ artwork, bounds }, index) =>
        spriteAt(`Emblem ${index + 1}`, bounds, frameFor(artwork)).node,
    );
    const setEndings = (mask: number) => {
      if (closed) return;
      endingVisibility(mask).forEach((visible, index) => {
        marks[index].active = visible;
      });
    };
    initial.forEach((visible, index) => {
      marks[index].active = visible;
    });
    const controls = buttons.map((button) => {
      const idle = frameFor(button.idle);
      return {
        idle,
        highlighted: frameFor(button.highlighted),
        sprite: spriteAt(button.command, button.bounds, idle),
      };
    });
    let playingMusic = false;
    const startMusic = () => {
      if (
        !closed &&
        !playingMusic &&
        musicLease &&
        audio.context.state === 'running'
      ) {
        stopMusic = audio.playMusic(musicLease).stop;
        playingMusic = true;
      }
    };
    const unlock = () => {
      void audio
        .unlock()
        .then(startMusic)
        .catch((error: unknown) => {
          if (!closed) actions.error?.(error);
        });
    };
    model = new TitleInput(
      buttons,
      (active) => {
        controls.forEach((control, index) => {
          control.sprite.spriteFrame =
            index === active ? control.highlighted : control.idle;
        });
        if (active >= 0 && hoverLease && audio.context.state === 'running')
          audio.playEffect(hoverLease);
      },
      (command) => actions.command(command),
    );

    const local = ({ clientX, clientY }: PointerEvent) =>
      logicalPoint(
        { x: clientX, y: clientY },
        canvas.getBoundingClientRect(),
        size,
      );
    const use = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.isPrimary || event.button !== 0) return;
        canvas.focus({ preventScroll: true });
        unlock();
        if (model?.press(event.pointerId, local(event))) {
          canvas.setPointerCapture(event.pointerId);
          capturedPointer = event.pointerId;
          use(event);
        }
      },
      options,
    );
    canvas.addEventListener(
      'pointermove',
      (event) => {
        if (event.isPrimary)
          model?.move(local(event), event.pointerType === 'touch');
      },
      options,
    );
    canvas.addEventListener(
      'pointerleave',
      (event) => {
        if (event.isPrimary)
          model?.move(undefined, event.pointerType === 'touch');
      },
      options,
    );
    canvas.addEventListener(
      'pointerup',
      (event) => {
        if (
          model?.release(
            event.pointerId,
            local(event),
            event.pointerType === 'touch',
          )
        )
          use(event);
      },
      options,
    );
    const cancel = (event: PointerEvent) => {
      if (capturedPointer === event.pointerId) capturedPointer = undefined;
      model?.cancelPointer(event.pointerId);
    };
    canvas.addEventListener('pointercancel', cancel, options);
    canvas.addEventListener('lostpointercapture', cancel, options);
    canvas.addEventListener(
      'keydown',
      (event) => {
        if (model?.keyDown(event.key, event.repeat)) {
          unlock();
          use(event);
        }
      },
      options,
    );
    canvas.addEventListener(
      'keyup',
      (event) => {
        if (model?.keyUp(event.key)) use(event);
      },
      options,
    );
    canvas.addEventListener('blur', () => model?.blur(), options);
    if (canvas.tabIndex < 0) {
      canvas.tabIndex = 0;
      changedTab = true;
    }
    canvas.focus({ preventScroll: true });
    startMusic();
    return { setEndings, close };
  } catch (error) {
    close();
    throw error;
  }
}
