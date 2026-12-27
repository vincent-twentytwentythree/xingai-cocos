import type { WebAudioMixer } from '../../../adapters/xingai/media/audio';
import {
  defaultSettings,
  type Settings,
} from '../../../core/xingai/state/records/settings';

const checks = [
  '背景音樂',
  '音效',
  '戰鬥時自動最大化',
  '自動顯示戰場縮圖',
  '按鍵翻頁',
];
const displayOptions = [
  '生命條',
  '增益狀態',
  '部隊狀態',
  '雙擊暴擊',
  '地形狀態',
  '自動存檔',
  '策略等級',
  '攻擊方描邊',
  '保留裝備',
  '行動順序',
  'AI 仇恨',
  '危險區域',
  '升級提示',
  'AI 方針',
  '增益回合',
  '連續使用功勳',
  '跳過戰鬥過程',
  '暴擊不語',
  '撤退部隊',
  '預覽行動路線',
  '極速移動',
];

export function applyAudioSettings(
  audio: WebAudioMixer,
  { bits, volume }: Settings,
): void {
  audio.setVolume('music', (bits & 1) !== 0 ? volume / 100 : 0);
  audio.setVolume('effects', (bits & 2) !== 0 ? 1 : 0);
}

export function settingsForm(
  initial: Settings,
  apply: (settings: Settings) => void,
  close: () => void,
): HTMLFormElement {
  const form = document.createElement('form');
  form.dataset.xingaiSettings = '';
  form.setAttribute('aria-label', '環境設定');
  form.style.display = 'grid';
  form.style.gap = '5px';

  function control(parent: HTMLElement, title: string, input: HTMLElement) {
    const label = document.createElement('label');
    label.style.display = 'block';
    label.append(title, ' ', input);
    parent.append(label);
  }
  function check(parent: HTMLElement, title: string, name: string) {
    const input = document.createElement('input');
    input.name = name;
    input.type = 'checkbox';
    control(parent, title, input);
    return input;
  }
  function select(title: string, name: string, labels: readonly string[]) {
    const input = document.createElement('select');
    input.name = name;
    labels.forEach((label, index) =>
      input.add(new Option(label, String(index))),
    );
    control(form, title, input);
    return input;
  }

  const toggles = checks.map((label, index) =>
    check(form, label, `option-${index}`),
  );
  const textSpeed = select('文字速度', 'text-speed', ['即時', '快速', '普通']);
  textSpeed.dataset.xingaiTextSpeed = '';
  const moveSpeed = select('移動速度', 'move-speed', ['快', '普通', '慢']);
  const acceleration = select('加速', 'acceleration', [
    '加速 1',
    '加速 2',
    '加速 3',
    '加速 4',
    '無',
  ]);
  const pattern = select('視窗花色', 'pattern', [
    '花色 1',
    '花色 2',
    '花色 3',
    '花色 4',
    '無',
  ]);
  const volume = document.createElement('input');
  volume.name = 'volume';
  volume.type = 'range';
  volume.min = '0';
  volume.max = '100';
  control(form, '音量', volume);

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = '顯示選項';
  details.append(summary);
  const options = displayOptions.map((label, index) =>
    check(details, label, `display-option-${index}`),
  );
  form.append(details);

  let draft = initial;
  function edit(settings: Settings) {
    draft = settings;
    toggles.forEach((input, index) => {
      input.checked = (settings.bits & (1 << index)) !== 0;
    });
    options.forEach((input, index) => {
      input.checked = settings.displayOptions[index] !== 0;
    });
    textSpeed.value = String(settings.textSpeed);
    moveSpeed.value = String(settings.moveSpeed);
    acceleration.value = String(settings.acceleration);
    pattern.value = String(settings.pattern);
    volume.value = String(settings.volume);
  }
  edit(initial);

  const actions = document.createElement('div');
  const save = document.createElement('button');
  save.type = 'submit';
  save.dataset.xingaiSettingsSave = '';
  save.textContent = '確定';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.dataset.xingaiSettingsCancel = '';
  cancel.textContent = '取消';
  cancel.onclick = close;
  const defaults = document.createElement('button');
  defaults.type = 'button';
  defaults.dataset.xingaiSettingsDefaults = '';
  defaults.textContent = '恢復預設';
  defaults.onclick = () => edit(defaultSettings());
  actions.append(save, cancel, defaults);
  form.append(actions);
  form.onsubmit = (event) => {
    event.preventDefault();
    const display = draft.displayOptions.slice();
    options.forEach((input, index) => {
      if (input.checked !== (display[index] !== 0))
        display[index] = Number(input.checked);
    });
    const bits = toggles.reduce(
      (value, input, index) => value | (Number(input.checked) << index),
      draft.bits & ~0x1f,
    );
    apply({
      bits,
      textSpeed: Number(textSpeed.value),
      moveSpeed: Number(moveSpeed.value),
      acceleration: Number(acceleration.value),
      pattern: Number(pattern.value),
      volume: Number(volume.value),
      displayOptions: display,
    });
    close();
  };
  return form;
}
