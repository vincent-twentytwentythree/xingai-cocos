import type { CampaignSaveController } from '../../../application/xingai/storage/campaign-save-controller';
import {
  AUTOSAVE_SLOT,
  MANUAL_SLOT_COUNT,
  type CampaignSlotSummary,
} from '../../../application/xingai/storage/campaign-slots';
import { slotPickerStyles } from './theme';

export type CampaignSlotMode = 'save' | 'load' | 'title-load';

type SlotActions = Pick<
  CampaignSaveController,
  'list' | 'saveManual' | 'load' | 'cancelLoad'
>;

export function showCampaignSlotPicker(
  mode: CampaignSlotMode,
  actions: SlotActions,
  onClose: () => void,
  saveEnabled = true,
): () => void {
  const dialog = document.createElement('dialog');
  dialog.dataset.xingaiSlotPicker = mode;
  const style = document.createElement('style');
  style.textContent = slotPickerStyles;
  const title = document.createElement('header');
  title.textContent = mode === 'save' ? '存儲進度' : '讀取進度';
  dialog.setAttribute('aria-label', title.textContent);
  const rows = document.createElement('div');
  const status = document.createElement('p');
  status.dataset.xingaiSlotStatus = '';
  status.setAttribute('role', 'status');
  const done = document.createElement('button');
  done.type = 'button';
  done.dataset.xingaiSlotClose = '';
  done.textContent = '關閉';
  done.autofocus = true;
  let closed = false;
  let busy = false;
  let listed = false;
  let summaries: ReadonlyMap<number, CampaignSlotSummary> = new Map();

  const close = () => {
    if (closed) return;
    closed = true;
    actions.cancelLoad();
    if (dialog.open) dialog.close();
    dialog.remove();
    onClose();
  };

  const row = (slot: number, summary?: CampaignSlotSummary) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.xingaiSlot = String(slot);
    button.disabled = !listed || busy || (mode !== 'save' && !summary);
    const number = document.createElement('span');
    number.textContent = slot === AUTOSAVE_SLOT ? '繼續遊戲' : String(slot + 1);
    const label = document.createElement('span');
    label.textContent = summary
      ? summary.chapterTitle.trim() || `劇本 ${summary.scenario}`
      : listed
        ? '——空——'
        : '——';
    button.append(number, label);
    if (summary) {
      const time = document.createElement('time');
      time.dateTime = summary.savedAt;
      // Keep the stored instant portable but show the player's local wall clock.
      const saved = new Date(summary.savedAt);
      if (Number.isFinite(saved.getTime())) {
        const two = (n: number) => String(n).padStart(2, '0');
        time.textContent =
          `${saved.getFullYear()}-${two(saved.getMonth() + 1)}-${two(saved.getDate())} ` +
          `${two(saved.getHours())}:${two(saved.getMinutes())}`;
      }
      button.append(time);
    }
    button.onclick = () => void select(slot);
    return button;
  };

  const paint = () => {
    const autosave = summaries.get(AUTOSAVE_SLOT);
    rows.replaceChildren(
      ...(mode === 'title-load' && autosave
        ? [row(AUTOSAVE_SLOT, autosave)]
        : []),
      ...Array.from({ length: MANUAL_SLOT_COUNT }, (_, slot) =>
        row(slot, summaries.get(slot)),
      ),
    );
    dialog.setAttribute('aria-busy', String(busy));
  };

  async function refresh(message = '') {
    busy = true;
    paint();
    status.textContent = '正在讀取存檔列表…';
    const result = await actions.list();
    if (closed) return;
    busy = false;
    if (result.kind === 'listed') {
      listed = true;
      summaries = new Map(
        result.slots.map((summary) => [summary.slot, summary]),
      );
      paint();
      status.textContent = message;
    } else {
      paint();
      status.textContent = message
        ? `${message} 無法讀取存檔列表。`
        : '無法讀取存檔列表。';
    }
  }

  async function select(slot: number) {
    if (busy || closed) return;
    busy = true;
    paint();
    done.focus({ preventScroll: true });
    status.textContent = mode === 'save' ? '正在保存進度…' : '正在讀取進度…';
    if (mode === 'save') {
      const result = await actions.saveManual(slot);
      if (closed) return;
      if (result.kind === 'saved') {
        await refresh('進度已保存。');
        return;
      }
      status.textContent =
        result.kind === 'disabled'
          ? '目前禁止存檔'
          : result.kind === 'unavailable'
            ? '目前無法保存進度。'
            : '進度保存失敗。';
    } else {
      const result = await actions.load(slot);
      if (closed) return;
      if (result.kind === 'loaded') {
        close();
        return;
      }
      status.textContent =
        result.kind === 'empty' ? '這個存檔是空的。' : '無法讀取這個進度。';
    }
    busy = false;
    paint();
  }

  done.onclick = close;
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>('button:enabled'),
    );
    const focused = buttons.findIndex((button) => button === event.target);
    const move = event.key === 'ArrowDown' ? 1 : -1;
    buttons[(focused + move + buttons.length) % buttons.length]?.focus();
  });
  dialog.addEventListener('keyup', (event) => event.stopPropagation());
  dialog.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    close();
  });
  dialog.append(style, title, rows, status, done);
  if (saveEnabled) {
    void refresh();
  } else {
    status.textContent = '目前禁止存檔';
  }
  document.body.append(dialog);
  dialog.showModal();
  return close;
}
