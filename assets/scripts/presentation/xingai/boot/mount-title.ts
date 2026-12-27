import { WebPlayerRecord } from '../../../adapters/xingai/storage/player-record';
import { IndexedDbCampaignSlotStorage } from '../../../adapters/xingai/storage/campaign-slots';
import { applyAudioSettings, settingsForm } from '../windows/settings';
import { mountCampaign } from '../session/mount-campaign';
import { showCampaignSlotPicker } from '../windows/campaign-slots';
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
  load: '',
  settings: '',
  exit: '請關閉此分頁離開遊戲',
};

export async function mountXingaiTitle(
  context: XingaiTitleContext,
  player = new WebPlayerRecord(() => window.localStorage),
  storage = new IndexedDbCampaignSlotStorage(),
): Promise<void> {
  context.signal.throwIfAborted();
  const gameCanvas = document.getElementById('GameCanvas');
  if (!(gameCanvas instanceof HTMLCanvasElement))
    throw new Error('Missing Creator game canvas');
  const canvas = gameCanvas;
  const status = new Node('Title message');
  status.layer = context.root.layer;
  context.root.addChild(status);
  status.setPosition(0, -220);
  const label = status.addComponent(Label);
  label.color = Color.WHITE;
  label.fontSize = 16;
  label.lineHeight = 22;
  label.string = '';
  const page = document.documentElement.dataset;
  const updateRecordStatus = () => {
    page.xingaiRecordStorage = player.status;
    label.string = player.status === 'ready' ? '' : '無法儲存玩家記錄';
  };
  updateRecordStatus();
  applyAudioSettings(context.audio, player.record.readSettings());
  let settings: HTMLDialogElement | undefined;
  let closeSlots: (() => void) | undefined;
  const events = new AbortController();
  const closeSettings = () => {
    settings?.remove();
    settings = undefined;
  };
  const close = () => {
    events.abort();
    closeSettings();
    closeSlots?.();
    status.destroy();
  };
  context.signal.addEventListener('abort', close, {
    once: true,
    signal: events.signal,
  });
  function showSettings() {
    if (settings) return;
    const dialog = document.createElement('dialog');
    dialog.dataset.xingaiTitleSettings = '';
    dialog.setAttribute('aria-label', '環境設定');
    dialog.style.maxHeight = '80vh';
    dialog.append(
      settingsForm(
        player.record.readSettings(),
        (next) => {
          player.record.applySettings(next);
          applyAudioSettings(context.audio, player.record.readSettings());
          updateRecordStatus();
        },
        () => dialog.close(),
      ),
    );
    dialog.addEventListener(
      'close',
      () => {
        closeSettings();
        if (!events.signal.aborted) canvas.focus({ preventScroll: true });
      },
      { once: true },
    );
    settings = dialog;
    document.body.append(dialog);
    dialog.showModal();
  }

  function prepareCampaign(onStart?: () => void) {
    return mountCampaign(
      context,
      player,
      storage,
      () => {
        onStart?.();
        view.close();
        close();
      },
      () => {
        player.retryWrite();
        void mountXingaiTitle(context, player, storage).catch(
          (error: unknown) => {
            if (!context.signal.aborted) console.error(error);
          },
        );
      },
    );
  }

  function showSlots() {
    if (closeSlots) return;
    let started = false;
    const campaign = prepareCampaign(() => {
      started = true;
    });
    closeSlots = showCampaignSlotPicker('title-load', campaign.saves, () => {
      closeSlots = undefined;
      if (!started) {
        void campaign.close();
        if (!events.signal.aborted) canvas.focus({ preventScroll: true });
      }
    });
  }

  const view = await mountTitleView({ ...context, canvas }, definition, {
    endings: player.record.endings,
    command(value) {
      label.string = messages[value];
      context.root.emit('xingai-title-command', value);
      if (value === 'settings') showSettings();
      if (value === 'load') showSlots();
      if (value === 'new-game') prepareCampaign().start();
    },
    error(error) {
      label.string = String(error);
      console.error(error);
    },
  }).catch((error: unknown) => {
    if (!events.signal.aborted) close();
    throw error;
  });
  if (!context.signal.aborted) {
    page.xingaiPhase = 'title';
    page.xingaiEndings = String(player.record.endings);
  }
}
