import { mountCampaign } from '../session/mount-campaign';
import { Color, Label, Node } from 'cc';
import type { PackageContent } from '../../../adapters/xingai/content/package-content';
import type { WebMediaAssets } from '../../../adapters/xingai/media/assets';
import type { WebAudioMixer } from '../../../adapters/xingai/media/audio';

export interface XingaiTitleContext {
  readonly root: Node;
  readonly content: PackageContent;
  readonly media: WebMediaAssets;
  readonly audio: WebAudioMixer;
  readonly signal: AbortSignal;
}

import { mountTitleView, type TitleDefinition } from '../title/view';
import type { TitleCommand } from '../title/input';

function emblem(index: number) {
  return {
    artwork: { key: `gfx/screens/0${index + 1}.png` },
    bounds: { x: 188 + 100 * index, y: 340, width: 64, height: 64 },
  };
}

function buttonFrame(index: number) {
  return {
    key: 'gfx/ui/u_select/11.png',
    crop: { x: 0, y: 44 * index, width: 176, height: 44 },
  };
}

const commands: TitleCommand[] = ['new-game', 'load', 'settings', 'exit'];
const definition: TitleDefinition = {
  size: { width: 640, height: 480 },
  background: {
    artwork: { key: 'gfx/screens/00.jpg' },
    bounds: { x: 0, y: 40, width: 640, height: 400 },
  },
  emblems: [emblem(0), emblem(1), emblem(2)],
  buttons: commands.map((command, index) => ({
    command,
    bounds: { x: 432, y: 88 + 64 * index, width: 176, height: 44 },
    idle: buttonFrame(index),
    highlighted: buttonFrame(index + 4),
  })),
  music: 'audio/bgm/18.mp3',
  hoverSound: 'audio/se/se15.wav',
};

const messages: Record<TitleCommand, string> = {
  'new-game': '',
  load: '讀取進度：存檔功能移植中',
  settings: '環境設定：設定功能移植中',
  exit: '請關閉此分頁離開遊戲',
};

export async function mountXingaiTitle(
  context: XingaiTitleContext,
): Promise<void> {
  const canvas = document.getElementById('GameCanvas');
  if (!(canvas instanceof HTMLCanvasElement))
    throw new Error('Missing Creator game canvas');
  const status = new Node('Title message');
  status.layer = context.root.layer;
  context.root.addChild(status);
  status.setPosition(0, -220);
  const label = status.addComponent(Label);
  label.color = Color.WHITE;
  label.fontSize = 16;
  label.lineHeight = 22;
  label.string = '';
  const view = await mountTitleView({ ...context, canvas }, definition, {
    endings: 0,
    command(value) {
      label.string = messages[value];
      context.root.emit('xingai-title-command', value);
      if (value === 'new-game') {
        view.close();
        status.destroy();
        mountCampaign(context, () => {
          void mountXingaiTitle(context).catch((error: unknown) => {
            if (!context.signal.aborted) console.error(error);
          });
        });
      }
    },
    error(error) {
      label.string = String(error);
      console.error(error);
    },
  });
  if (!context.signal.aborted)
    document.documentElement.dataset.xingaiPhase = 'title';
}
