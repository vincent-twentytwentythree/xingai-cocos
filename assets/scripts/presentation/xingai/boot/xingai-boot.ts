import {
  _decorator,
  Color,
  Component,
  Director,
  director,
  Label,
  Node,
  ResolutionPolicy,
  UITransform,
  view,
} from 'cc';
import { PREVIEW } from 'cc/env';
import { fitWebDesktop } from '../../../adapters/cocos/viewport';
import { openCreatorContent } from '../../../adapters/xingai/content/creator-content';
import type { WebMediaAssets } from '../../../adapters/xingai/media/assets';
import { WebAudioMixer } from '../../../adapters/xingai/media/audio';
import { openCreatorMedia } from '../../../adapters/xingai/media/creator-media';
import type { ContentStage } from '../../../application/xingai/content';
import { playOpeningLogo } from './intro';
import { mountXingaiTitle } from './mount-title';

export const XINGAI_WIDTH = 640;
export const XINGAI_HEIGHT = 480;

// A running Creator instance can keep serving an unnamed current_scene
// after the project's preview start scene changes. Respect explicit previews.
if (
  PREVIEW &&
  typeof window !== 'undefined' &&
  !new URLSearchParams(window.location.search).has('scene')
) {
  director.once(Director.EVENT_AFTER_SCENE_LAUNCH, () => {
    if (director.getScene()?.name === '') director.loadScene('Xingai');
  });
}

@_decorator.ccclass('XingaiBoot')
export class XingaiBoot extends Component {
  private lifetime?: AbortController;
  private content?: ContentStage;
  private media?: WebMediaAssets;
  private audio?: WebAudioMixer;
  private presentation?: Node;
  private restoreViewport?: () => void;

  protected onEnable(): void {
    this.lifetime = new AbortController();
    this.restoreViewport = fitWebDesktop();
    view.setDesignResolutionSize(
      XINGAI_WIDTH,
      XINGAI_HEIGHT,
      ResolutionPolicy.SHOW_ALL,
    );
    this.show('loading', 'Loading Xingai…');
    void this.startBoot(this.lifetime.signal);
  }

  protected onDisable(): void {
    this.lifetime?.abort();
    this.lifetime = undefined;
    this.releaseStage();
    this.releaseAudio();
    this.presentation?.destroy();
    this.presentation = undefined;
    this.restoreViewport?.();
    this.restoreViewport = undefined;
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.xingaiPhase;
      delete document.documentElement.dataset.xingaiLogo;
    }
  }

  private async startBoot(signal: AbortSignal): Promise<void> {
    try {
      if (
        typeof document === 'undefined' ||
        typeof AudioContext === 'undefined'
      ) {
        throw new Error('The opening media requires a Web Desktop build.');
      }
      const content = await openCreatorContent();
      const createMedia = await openCreatorMedia(content.identity.generation);
      if (signal.aborted) return;
      const audio = new WebAudioMixer();
      this.audio = audio;
      this.content = content.createStage();
      this.media = createMedia(this.content, audio.context);
      this.show('logo', 'Loading the opening movie…');
      const result = await playOpeningLogo(this.media, audio, signal);
      if (signal.aborted || result === 'cancelled') return;
      document.documentElement.dataset.xingaiLogo = result;
      this.releaseStage();
      this.content = content.createStage();
      this.media = createMedia(this.content, audio.context);
      const root = this.replacePresentation('Xingai Title');
      await mountXingaiTitle({
        root,
        content,
        media: this.media,
        audio,
        signal,
      });
    } catch (error) {
      if (signal.aborted) return;
      this.releaseStage();
      this.releaseAudio();
      const reason = error instanceof Error ? error.message : String(error);
      this.show(
        'error',
        `Xingai could not start.\n${reason}\nCheck the local build and packaged resources.`,
      );
    }
  }

  private releaseStage(): void {
    this.media?.close();
    this.content?.close();
    this.media = undefined;
    this.content = undefined;
  }

  private releaseAudio(): void {
    void this.audio?.close().catch(() => undefined);
    this.audio = undefined;
  }

  private replacePresentation(name: string): Node {
    if (this.presentation) {
      this.presentation.removeFromParent();
      this.presentation.destroy();
    }
    const root = new Node(name);
    root.layer = this.node.layer;
    this.node.addChild(root);
    root.addComponent(UITransform).setContentSize(XINGAI_WIDTH, XINGAI_HEIGHT);
    this.presentation = root;
    return root;
  }

  private show(phase: 'loading' | 'logo' | 'error', text: string): void {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.xingaiPhase = phase;
      if (phase === 'loading') window.dispatchEvent(new Event('xingai-boot'));
    }
    const root = this.replacePresentation('Xingai Status');
    const status = new Node('Message');
    status.layer = root.layer;
    root.addChild(status);
    const label = status.addComponent(Label);
    label.string = text;
    label.color = Color.WHITE;
    label.fontSize = 18;
    label.lineHeight = 27;
    label.horizontalAlign = Label.HorizontalAlign.CENTER;
    label.overflow = Label.Overflow.RESIZE_HEIGHT;
    status.getComponent(UITransform)?.setContentSize(XINGAI_WIDTH - 64, 90);
  }
}
