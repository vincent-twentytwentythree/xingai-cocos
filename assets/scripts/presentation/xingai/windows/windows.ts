import type { CampaignWindowData } from '../../../application/xingai/session/campaign';
import type {
  PartySelection,
  SortieAction,
  SortieSelection,
  SortieSortButton,
  TradeMode,
  TradeSelection,
} from '../../../application/xingai/session/session';
import type { ContentSource } from '../../../application/xingai/content';
import type {
  CommonEexProtocol,
  CommonEffect,
  CommonInput,
  CommonInputReply,
} from '../../../core/xingai/eex/handlers/protocol';
import type {
  EexPending,
  EexReply,
} from '../../../core/xingai/eex/machine/host';
import {
  coloredText,
  gbkColumns,
  textPages,
  TextPages,
  type TextGlyph,
} from './text';
import {
  battleTalkBox,
  battleTalkSide,
  dialogueThreeTop,
  battleGoalBox,
  battleGoalLineHeight,
  battleGoalTextWidth,
  choiceBox,
  messageBox,
  sortieCandidateRect,
  sortieDialogRect,
  sortieLayout,
  talkBox,
  type WindowRect,
} from './layout';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import type {
  BattleMessage,
  BattleSpokenLine,
} from '../../../core/xingai/battle/turns/motion';
import { settingsForm } from './settings';
import type { Settings } from '../../../core/xingai/state/records/settings';
import { windowStyles } from './theme';
import { BATTLE_TICK_MILLISECONDS } from '../battle/effects';
import { createPartyWindow, type PartyWindow, type SubmitParty } from './party';
import { createTradeWindow, tradeTitle, type SubmitTrade } from './trade';

const sortieSortNames = ['顺', '武将名', '等级', '攻击', '防御', '精神'];

function place(element: HTMLElement, { x, y, width, height }: WindowRect) {
  Object.assign(element.style, {
    position: 'absolute',
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
  });
}

type ActorAnchor = (
  person: number,
) => { x: number; y: number; direction: number } | undefined;

function button(text: string, action: () => void) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = text;
  control.onclick = action;
  return control;
}

export class CampaignWindows {
  readonly surface = document.createElement('div');
  readonly prompt = document.createElement('div');
  private readonly fade = document.createElement('div');
  private readonly caption = document.createElement('aside');
  private readonly labels = new Map<string, HTMLElement>();
  private readonly cleanup = new AbortController();
  private readonly menu: HTMLButtonElement;
  private readonly sortie: HTMLButtonElement;
  private readonly equipment: HTMLButtonElement;
  private readonly trade: Record<TradeMode, HTMLButtonElement>;
  private sortieAvailable = false;
  private modalAssets?: AbortController;
  private modal?: HTMLElement;
  private cancelPrompt?: () => void;
  private data?: CampaignWindowData;
  private captionColumn = 8;
  private captionY = 368;
  private talkLeft = true;
  private lastSpeaker: number | null = null;
  private battleTalkLeft = true;
  private lastBattleSpeaker: number | null = null;
  private story = true;
  private skipHeld = false;

  constructor(
    container: HTMLElement,
    canvas: HTMLCanvasElement,
    private readonly content: ContentSource,
    private readonly open: {
      sortie(): void;
      trade(mode: TradeMode): void;
      party(mode: PartyWindow): void;
      training(): boolean;
      slots(mode: 'save' | 'load', restoreFocus: () => void): void;
      settingsChanged(settings: Settings): void;
    },
  ) {
    const style = document.createElement('style');
    style.textContent = windowStyles;
    this.surface.dataset.xingaiSurface = '';
    this.fade.dataset.xingaiFade = '';
    this.caption.dataset.xingaiCaption = '';
    this.caption.hidden = true;
    this.menu = button('選單', () => this.showMenu('main'));
    this.menu.dataset.xingaiWindowMenu = '';
    this.menu.hidden = true;
    this.sortie = button('出征', () => {
      if (!this.modal && !this.sortie.hidden) open.sortie();
    });
    this.sortie.dataset.xingaiSortieToolbar = '';
    this.sortie.title = '出征';
    this.sortie.setAttribute('aria-label', '出征');
    this.sortie.hidden = true;
    this.texture('gfx/ui/exe/344.png', [this.sortie], this.cleanup.signal);
    this.equipment = button('装备', () => {
      if (!this.modal && !this.equipment.hidden) open.party('equipment');
    });
    this.equipment.dataset.xingaiEquipmentToolbar = '';
    this.equipment.title = '装备';
    this.equipment.hidden = true;
    this.texture('gfx/ui/exe/343.png', [this.equipment], this.cleanup.signal);
    const tradeButton = (mode: TradeMode, icon: number) => {
      const control = button(tradeTitle[mode], () => {
        if (!this.modal && !control.hidden) open.trade(mode);
      });
      control.dataset.xingaiTradeToolbar = mode;
      control.title = tradeTitle[mode];
      control.hidden = true;
      this.texture(`gfx/ui/exe/${icon}.png`, [control], this.cleanup.signal);
      return control;
    };
    this.trade = {
      buy: tradeButton('buy', 342),
      sell: tradeButton('sell', 341),
    };
    this.surface.append(
      this.fade,
      this.caption,
      this.prompt,
      this.menu,
      this.sortie,
      this.equipment,
      this.trade.buy,
      this.trade.sell,
    );
    container.append(style, this.surface);
    const fit = () => {
      const rect = canvas.getBoundingClientRect();
      const scale = Math.min(rect.width / 640, rect.height / 480);
      this.surface.style.left = `${rect.left + (rect.width - 640 * scale) / 2}px`;
      this.surface.style.top = `${rect.top + (rect.height - 480 * scale) / 2}px`;
      this.surface.style.transform = `scale(${scale})`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    const { signal } = this.cleanup;
    window.addEventListener('resize', fit, { signal });
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Control') this.skipHeld = true;
        if (
          event.key === 'Escape' &&
          !event.repeat &&
          !event.defaultPrevented &&
          !this.menu.hidden &&
          !this.modal
        ) {
          event.preventDefault();
          this.showMenu('main');
        }
      },
      { signal },
    );
    window.addEventListener(
      'keyup',
      (event) => {
        if (event.key === 'Control') this.skipHeld = false;
      },
      { signal },
    );
    window.addEventListener(
      'blur',
      () => {
        this.skipHeld = false;
      },
      { signal },
    );
    canvas.addEventListener(
      'contextmenu',
      (event) => {
        if (this.menu.hidden || this.modal) return;
        event.preventDefault();
        this.showMenu('main');
      },
      { signal },
    );
    signal.addEventListener('abort', () => observer.disconnect(), {
      once: true,
    });
    fit();
  }

  use(data?: CampaignWindowData) {
    this.data = data;
    this.menu.disabled = !data;
  }

  setIdle(idle: boolean) {
    this.menu.hidden = !idle;
    this.sortie.hidden = !idle || !this.sortieAvailable;
    this.equipment.hidden = !idle || !this.data?.equipmentEnabled();
    for (const mode of ['buy', 'sell'] as const)
      this.trade[mode].hidden = !idle || !this.data?.tradeEnabled(mode);
    if (
      !idle &&
      (this.modalAssets ||
        this.modal?.dataset.xingaiWindowModal === 'trade' ||
        this.modal?.dataset.xingaiWindowModal === 'party')
    )
      this.dismiss();
  }

  get menuOpen(): boolean {
    return this.modal !== undefined;
  }

  releaseHeldInput(): void {
    this.skipHeld = false;
  }

  clearPrompt() {
    this.cancelPrompt?.();
    this.cancelPrompt = undefined;
    this.prompt.replaceChildren();
  }

  enter(story = true) {
    this.story = story;
    this.sortieAvailable = false;
    this.sortie.hidden = true;
    this.equipment.hidden = true;
    this.trade.buy.hidden = this.trade.sell.hidden = true;
    this.clearPrompt();
    this.dismiss();
    this.clearCaption();
    for (const label of this.labels.values()) label.remove();
    this.labels.clear();
    if (story) this.paintLabels();
  }

  close() {
    this.enter();
    this.cleanup.abort();
    this.surface.remove();
  }

  async showBattleReward(
    reward: Extract<CommonEffect, { kind: 'battle-reward' }>,
    stage: AbortSignal,
    fastForward: () => boolean,
  ) {
    if (stage.aborted) return;
    const events = new AbortController();
    const { signal } = events;
    stage.addEventListener('abort', () => events.abort(), {
      once: true,
      signal,
    });
    const panel = document.createElement('section');
    panel.dataset.battleReward = '';
    panel.setAttribute('aria-label', '作战奖励');
    const artwork = document.createElement('div');
    const advance = button('', () => round?.abort());
    advance.dataset.battleRewardAdvance = '';
    advance.setAttribute('aria-label', '繼續');
    let round: AbortController | undefined;
    panel.append(artwork, advance);
    this.surface.append(panel);
    advance.focus({ preventScroll: true });
    panel.addEventListener(
      'contextmenu',
      (event) => {
        event.preventDefault();
        round?.abort();
      },
      { signal },
    );
    window.addEventListener(
      'keydown',
      (event) => {
        if (['Enter', ' ', 'Escape', 'Control'].includes(event.key)) {
          if (!event.repeat) round?.abort();
          if (event.key !== 'Control') event.preventDefault();
        }
      },
      { signal, capture: true },
    );
    const ticks = (count: number) =>
      this.wait(count * BATTLE_TICK_MILLISECONDS, signal);
    const rounds = async () => {
      if (signal.aborted || this.skipHeld || fastForward()) return;
      const input = new AbortController();
      round = input;
      signal.addEventListener('abort', () => input.abort(), {
        once: true,
        signal: input.signal,
      });
      try {
        await this.wait(30 * 2 * BATTLE_TICK_MILLISECONDS, input.signal);
      } finally {
        input.abort();
        round = undefined;
      }
    };
    const writeTitle = (text: string, top: number, color: number) => {
      const line = document.createElement('p');
      line.dataset.battleRewardTitle = '';
      line.textContent = text;
      line.style.top = `${top}px`;
      line.style.color = this.color(color, color === 0x43 ? '#ffff00' : '#fff');
      artwork.append(line);
    };
    try {
      panel.dataset.battleRewardPhase = 'title';
      writeTitle(reward.mode ? '全程作战结束' : '作战结束', 24, 0x12);
      await ticks(10);
      if (signal.aborted) return;
      writeTitle(
        reward.mode
          ? '恭贺您实现统一大业'
          : `酬金   ${String(reward.gold).padStart(5, ' ')}`,
        216,
        reward.mode ? 0x12 : 0x43,
      );
      await rounds();
      const count = reward.items.filter((item) => item.id < 0x200).length;
      if (signal.aborted || reward.mode || count === 0) return;
      panel.dataset.battleRewardPhase = 'loot';
      artwork.replaceChildren();
      writeTitle('战利品', 24, 0x12);
      let y = count < 3 ? 336 : 240;
      for (const item of reward.items) {
        await ticks(20);
        if (signal.aborted) return;
        this.sand(artwork, { x: 200, y, width: 240, height: 48 }, signal);
        if (item.icon !== undefined) {
          this.texture(
            `gfx/icons/items/large/${String(item.icon).padStart(3, '0')}.png`,
            [this.art(artwork, { x: 216, y: y + 8, width: 32, height: 32 })],
            signal,
          );
        }
        const name = this.text(
          artwork,
          { x: 280, y: y + 16, width: 160, height: 16 },
          0xac,
        );
        name.textContent = item.consumable
          ? `${item.name}×${item.level + 1}`
          : item.name;
        y += 96;
      }
      await ticks(20);
      await rounds();
    } finally {
      events.abort();
      panel.remove();
    }
  }

  async effect(effect: CommonEffect, stage: AbortSignal): Promise<void> {
    if (stage.aborted) return;
    if (effect.kind === 'fade') {
      this.clearCaption();
      const next = effect.toBlack ? '1' : '0';
      const animation = this.fade.animate(
        [{ opacity: this.fade.style.opacity || '0' }, { opacity: next }],
        { duration: 240 },
      );
      this.fade.style.opacity = next;
      const cancel = () => animation.cancel();
      stage.addEventListener('abort', cancel, { once: true });
      try {
        await animation.finished;
      } catch (error) {
        if (!stage.aborted) throw error;
      } finally {
        stage.removeEventListener('abort', cancel);
      }
    } else if (effect.kind === 'menu') {
      this.sortieAvailable = effect.visible && effect.buttons;
      if (!this.sortieAvailable)
        this.sortie.hidden =
          this.equipment.hidden =
          this.trade.buy.hidden =
          this.trade.sell.hidden =
            true;
    } else if (effect.kind === 'dialogue-speaker')
      this.storySpeaker(effect.speaker);
    else if (effect.kind === 'background') this.clearCaption();
    else if (effect.kind === 'caption') await this.showCaption(effect, stage);
    else if (effect.kind === 'label') await this.showLabel(effect, stage);
  }

  showTrade(selection: TradeSelection, submit: SubmitTrade) {
    const data = this.data;
    if (!data) return;
    const modal = createTradeWindow(
      selection,
      submit,
      (id) => data.portrait(id).name,
      () => {
        this.dismiss();
        this.trade[selection.mode].focus({ preventScroll: true });
      },
    );
    this.modal = modal;
    this.blockToolbar(true);
    this.surface.append(modal);
    modal.querySelector('button')?.focus({ preventScroll: true });
  }

  showParty(
    mode: PartyWindow,
    selection: PartySelection,
    submit: SubmitParty,
    restoreFocus = () =>
      (mode === 'equipment' ? this.equipment : this.menu).focus({
        preventScroll: true,
      }),
  ) {
    const data = this.data;
    if (!data) return;
    if (mode === 'equipment' && !selection.equipmentEnabled) {
      submit(selection, { kind: 'cancel' });
      return;
    }
    this.dismiss();
    const assets = mode === 'equipment' ? new AbortController() : undefined;
    this.modalAssets = assets;
    const modal = createPartyWindow(
      mode,
      selection,
      submit,
      data,
      () => {
        this.dismiss();
        restoreFocus();
      },
      assets && {
        content: this.content,
        signal: assets.signal,
        texture: (key, nodes) => {
          void this.texture(key, nodes, assets.signal);
        },
      },
    );
    this.modal = modal;
    this.blockToolbar(true);
    this.surface.append(modal);
    modal.querySelector<HTMLElement>('[data-xingai-party-done]')?.focus({
      preventScroll: true,
    });
  }

  showHistory(restoreFocus: () => void) {
    this.showMenu('history', restoreFocus);
  }

  showSortie(
    selection: SortieSelection,
    submit: (action: SortieAction) => boolean,
    sort: (side: SortieSortButton) => SortieSelection | undefined,
  ) {
    const data = this.data;
    if (!data) return;
    const { candidates, locked, minimum, maximum } = selection;
    const chosen = [...locked];
    const assets = new AbortController();
    const modal = document.createElement('section');
    modal.dataset.xingaiWindowModal = 'sortie';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', '选择武将');
    modal.setAttribute('aria-modal', 'true');
    place(modal, sortieLayout.outerFrame);
    modal.style.setProperty(
      '--sortie-scale',
      String(sortieLayout.pictureScale),
    );
    const title = document.createElement('header');
    title.textContent = '选择武将';
    const roster = document.createElement('div');
    roster.dataset.xingaiSortieRoster = '';
    place(roster, sortieLayout.roster);
    const lineup = document.createElement('div');
    lineup.dataset.xingaiSortieLineup = '';
    place(lineup, sortieLayout.lineup);
    const inspect = this.sortieInspector(modal, data, assets.signal);
    const sortControls = (['left', 'right'] as const).map((side, index) => {
      const control = button('', () => {
        const next = sort(side);
        if (next) paintOrder(next);
      });
      control.dataset.xingaiSortieSort = side;
      place(control, { x: 408, y: 244 + index * 22, width: 88, height: 16 });
      control.append(document.createElement('span'));
      return { side, control };
    });
    const count = document.createElement('div');
    count.dataset.xingaiSortieCount = '';
    count.setAttribute('aria-live', 'polite');
    place(count, sortieLayout.count);
    const complete = (action: SortieAction) => {
      if (!submit(action)) return;
      this.dismiss();
      if (action.kind === 'cancel') this.sortie.focus({ preventScroll: true });
    };
    const confirm = button('决定', () =>
      complete({ kind: 'confirm', people: chosen }),
    );
    confirm.dataset.xingaiSortieConfirm = '';
    place(confirm, sortieLayout.confirm);
    const cancel = button('取消', () => complete({ kind: 'cancel' }));
    cancel.dataset.xingaiSortieCancel = '';
    place(cancel, sortieLayout.cancel);
    const position = button('战场位置', () => undefined);
    place(position, sortieLayout.position);
    position.disabled = true;
    this.texture('gfx/ui/u_select/03.jpg', [roster], assets.signal);
    this.texture('gfx/ui/u_select/04.jpg', [lineup], assets.signal);
    const slots = Array.from({ length: maximum }, (_, index) => {
      const slot = document.createElement('div');
      place(slot, {
        x: (index % 10) * 51,
        y: Math.floor(index / 10) * 64,
        width: 51,
        height: 64,
      });
      const frame =
        index < locked.length ? '02' : index < minimum ? '01' : '00';
      this.texture(`gfx/ui/u_select/${frame}.png`, [slot], assets.signal);
      lineup.append(slot);
      return slot;
    });
    let hovered: HTMLButtonElement | undefined;
    const units = new Map(
      candidates.map((person) => {
        const unit = data.sortiePerson(person);
        const fixed = locked.includes(person);
        const control = button('', () => toggle(person));
        const deployed = button('', () => toggle(person));
        const sprites: HTMLElement[] = [];
        control.dataset.xingaiSortieCandidate = String(person);
        if (fixed) control.dataset.xingaiSortieForced = '';
        deployed.dataset.xingaiSortieSelected = String(person);
        const highlight = () => {
          if (control === hovered) return;
          hovered?.removeAttribute('data-xingai-sortie-hovered');
          hovered = control;
          control.dataset.xingaiSortieHovered = '';
          inspect(person, unit);
        };
        for (const entry of [control, deployed]) {
          entry.disabled = fixed;
          entry.setAttribute('aria-label', unit.name);
          const sprite = document.createElement('span');
          sprite.dataset.xingaiSortieSprite = '';
          entry.append(sprite);
          sprites.push(sprite);
          entry.onpointerenter = entry.onfocus = highlight;
        }
        this.texture(unit.sprite, sprites, assets.signal);
        const name = document.createElement('span');
        name.textContent = unit.name;
        const level = document.createElement('span');
        level.textContent = String(unit.level);
        control.append(level, name);
        return [person, { person, control, deployed, fixed }] as const;
      }),
    );
    function paintOrder(order: SortieSelection) {
      order.candidates.forEach((person, index) => {
        const control = units.get(person)!.control;
        place(control, sortieCandidateRect(index));
        roster.insertBefore(control, sortControls[0].control);
      });
      for (const { side, control } of sortControls) {
        const key = order.sort?.[side];
        control.hidden = key === undefined;
        if (key === undefined) continue;
        control.firstElementChild!.textContent = `<${sortieSortNames[key]}>`;
        control.setAttribute(
          'aria-pressed',
          String(key === order.sort?.current),
        );
      }
    }
    function paint() {
      const full = chosen.length === maximum;
      for (const { person, control, deployed, fixed } of units.values()) {
        const index = chosen.indexOf(person);
        control.setAttribute('aria-pressed', String(index >= 0));
        control.disabled = fixed || (full && index < 0);
        if (index >= 0) slots[index].append(deployed);
        else deployed.remove();
      }
      count.textContent = `出阵武将  - ${String(chosen.length).padStart(2)}/${String(maximum).padStart(2)}`;
      confirm.disabled = chosen.length < minimum;
    }
    function toggle(person: number) {
      if (locked.includes(person)) return;
      const index = chosen.indexOf(person);
      if (index >= 0) chosen.splice(index, 1);
      else if (chosen.length < maximum) chosen.push(person);
      paint();
    }
    roster.append(...sortControls.map(({ control }) => control));
    modal.append(title, roster, count, lineup, position, confirm, cancel);
    modal.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        complete({ kind: 'cancel' });
      }
    });
    this.modal = modal;
    this.modalAssets = assets;
    this.blockToolbar(true);
    this.surface.append(modal);
    paintOrder(selection);
    paint();
    cancel.focus({ preventScroll: true });
  }

  private sortieInspector(
    modal: HTMLElement,
    data: CampaignWindowData,
    signal: AbortSignal,
  ) {
    const field = (
      rect: WindowRect,
      text = '',
      kind = 'text',
      parent = modal,
    ) => {
      const node = document.createElement('div');
      node.dataset.xingaiSortieInfo = kind;
      node.textContent = text;
      place(node, rect);
      parent.append(node);
      return node;
    };
    const group = (rect: WindowRect, label: string) => {
      const node = field(
        { ...rect, y: rect.y + 6, height: rect.height - 6 },
        '',
        'group',
      );
      const legend = document.createElement('span');
      legend.textContent = label;
      node.append(legend);
    };
    group(sortieDialogRect(348, 1, 125, 294), '武将情报');
    const face = field(sortieDialogRect(352, 12, 80, 80), '', 'face');
    const name = field(sortieDialogRect(434, 13, 38, 10));
    const className = field(sortieDialogRect(434, 23, 35, 8));
    const abilities = ['Lv', '武力', '统率', '智力', '敏捷', '运气'].map(
      (label, index) => {
        const y = [33, 44, 54, 64, 74, 84][index];
        field(sortieDialogRect(434, y, 21, 8), label);
        return field(sortieDialogRect(456, y, 14, 8), '', 'value');
      },
    );
    const barColors = ['#40c840', '#2878d0', '#e2c82c', '#32c1d2'];
    const gauges = [
      'HP',
      'MP',
      'Exp',
      '攻击',
      '防御',
      '精神',
      '爆发',
      '士气',
      '移动',
    ].map((label, index) => {
      const y = 94 + 22 * index;
      group(sortieDialogRect(352, y, 117, 21), label);
      const bar =
        index < 8
          ? field(sortieDialogRect(356, y + 9, 87, 7), '', 'bar')
          : undefined;
      if (bar) {
        bar.hidden = true;
        bar.style.setProperty(
          '--sortie-bar-color',
          barColors[Math.min(index, 3)],
        );
      }
      return {
        bar,
        value: field(sortieDialogRect(446, y + 8, 18, 8), '', 'value'),
      };
    });
    return (
      person: number,
      unit: ReturnType<CampaignWindowData['sortiePerson']>,
    ) => {
      const portrait = data.portrait(person).resource;
      face.replaceChildren();
      if (portrait) {
        const image = document.createElement('div');
        face.append(image);
        void this.texture(portrait, [image], signal);
      }
      name.textContent = unit.name;
      className.textContent = unit.className;
      const { abilities: raw, exp, stats } = data.sortieDetail(person);
      const attributes = [unit.level, ...raw];
      abilities.forEach((field, index) => {
        field.textContent = String(attributes[index]);
      });
      const values = [
        stats[5],
        stats[6],
        exp === 0xff ? 100 : exp,
        ...stats.slice(0, 5),
        stats[7],
      ];
      gauges.forEach(({ bar, value }, index) => {
        value.textContent =
          index === 2 && exp === 0xff ? 'MAX' : String(values[index]);
        if (bar) {
          const maximum = [1000, 255, 100][index] ?? 1200;
          bar.style.setProperty(
            '--sortie-bar-fill',
            `${Math.min(100, (values[index] / maximum) * 100)}%`,
          );
          bar.hidden = false;
        }
      });
    };
  }

  showBattleDialogue(
    motion: BattleSpokenLine,
    stage: AbortSignal,
    camera: UnitPosition,
    beforeScroll: UnitPosition,
  ): Promise<void> {
    if (stage.aborted) return Promise.resolve();
    const { speaker, text, cell } = motion;
    const { panel, signal, cancel } = this.inputPanel('dialogue', stage);
    panel.dataset.xingaiBattleSpeaker = String(speaker);
    panel.dataset.xingaiBattleText = text;
    // Keep the battle controls above the full-screen advance button.
    this.prompt.prepend(panel);
    return new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
      this.dialogue(
        panel,
        {
          kind: 'dialogue',
          speaker,
          text,
          style: 0,
          battleAnchor: { person: speaker, cell },
        },
        signal,
        cancel,
        undefined,
        camera,
        beforeScroll,
        true,
      );
    });
  }

  showStrategyPopup(text: string, stage: AbortSignal): Promise<void> {
    if (stage.aborted) return Promise.resolve();
    const line = text.split('\n')[0];
    const { panel, signal, cancel } = this.inputPanel('strategy-popup', stage);
    panel.setAttribute('aria-label', line);
    this.prompt.prepend(panel);
    const layout = messageBox(line, true);
    this.sand(panel, layout.box, signal, true);
    this.write(this.text(panel, layout.text, 0xac), coloredText(line));
    panel.dataset.xingaiTextState = 'ready';
    this.advanceButton(panel, () => {
      if (!this.modal) cancel();
    });
    return this.wait((this.speed() + 1) * 1000, signal).then(cancel);
  }

  showBattleMessage(message: BattleMessage, stage: AbortSignal): Promise<void> {
    if (stage.aborted) return Promise.resolve();
    const { panel, signal, cancel } = this.inputPanel('message', stage);
    panel.dataset.xingaiBattleMessage = '';
    this.prompt.prepend(panel);
    const advance = () => {
      if (!this.modal) cancel();
    };
    if (message.style === 2) {
      this.paintMessage(panel, message.text, true, signal, advance);
    } else {
      this.system(
        panel,
        { kind: 'message', ...message },
        false,
        signal,
        advance,
      );
    }
    panel.dataset.xingaiTextState = 'ready';
    const duration =
      message.style === 2 ? (this.speed() + 1) * 1000 : undefined;
    return this.wait(duration, signal).then(cancel);
  }

  private paintMessage(
    panel: HTMLElement,
    text: string,
    battle: boolean,
    signal: AbortSignal,
    advance: () => void,
  ) {
    const line = text.split('\n')[0];
    const layout = messageBox(line, battle);
    this.sand(panel, layout.box, signal);
    this.write(this.text(panel, layout.text, 0xac), coloredText(line));
    this.advanceButton(panel, advance);
  }

  private inputPanel(
    kind: CommonInput['kind'] | 'strategy-popup',
    stage: AbortSignal,
  ) {
    const events = new AbortController();
    const { signal } = events;
    const cancel = () => events.abort();
    stage.addEventListener('abort', cancel, { once: true, signal });
    this.cancelPrompt = cancel;
    const panel = document.createElement('section');
    panel.dataset.xingaiWait = kind;
    panel.setAttribute('aria-label', '劇情視窗');
    panel.tabIndex = -1;
    signal.addEventListener('abort', () => panel.remove(), { once: true });
    return { panel, signal, cancel };
  }

  show(
    pending: EexPending<CommonEexProtocol>,
    stage: AbortSignal,
    reply: (value: EexReply<CommonEexProtocol>) => boolean,
    actorAnchor?: ActorAnchor,
    battleCamera?: UnitPosition,
    dialogueCamera?: UnitPosition,
  ) {
    if (pending.request.kind !== 'input' || stage.aborted) return;
    this.clearPrompt();
    const input = pending.request.payload;
    const { panel, signal, cancel } = this.inputPanel(input.kind, stage);
    const submit = (payload: CommonInputReply) => {
      if (
        !signal.aborted &&
        !this.modal &&
        panel.isConnected &&
        reply({ ...pending.token, kind: 'input', payload })
      )
        cancel();
    };
    this.prompt.append(panel);
    if (input.kind === 'dialogue') {
      this.dialogue(
        panel,
        input,
        signal,
        submit,
        actorAnchor,
        battleCamera,
        dialogueCamera,
      );
    } else if (input.kind === 'dialogue-three') {
      this.dialogueThree(panel, input, signal, submit);
    } else if (input.kind === 'choice' && input.layout) {
      this.trainingChoice(panel, input, signal, submit);
    } else if (input.kind === 'choice' && !input.modal) {
      this.choice(panel, input, signal, submit);
    } else if (
      input.kind === 'grant' ||
      (input.kind === 'message' && input.style === 2)
    ) {
      this.paintMessage(
        panel,
        placeSpelling(input.text),
        !this.story,
        signal,
        () => submit({ kind: 'ack' }),
      );
      void this.wait((this.speed() + 1) * 1000, signal).then(() =>
        submit({ kind: 'ack' }),
      );
    } else {
      this.system(
        panel,
        input,
        pending.continuation?.kind === 'multi-choice',
        signal,
        submit,
      );
    }
  }

  private speed() {
    return this.data?.textSpeed() ?? 1;
  }

  private clickMode() {
    return this.data?.clickMode() ?? true;
  }

  private color(index: number, fallback: string) {
    return this.data?.color(index) ?? fallback;
  }

  private advanceButton(
    panel: HTMLElement,
    advance: (event?: MouseEvent) => void,
  ) {
    const hit = button('', advance);
    hit.dataset.xingaiAdvance = '';
    hit.setAttribute('aria-label', '繼續');
    panel.append(hit);
    hit.focus({ preventScroll: true });
    hit.onkeydown = (event) => {
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
      } else if (!event.repeat && event.key === 'Escape') {
        event.preventDefault();
        advance();
      }
    };
    hit.oncontextmenu = (event) => {
      event.preventDefault();
      if (!this.modal) advance();
    };
    return hit;
  }

  private storySpeaker(person: number | null): void {
    if (person !== this.lastSpeaker) {
      this.lastSpeaker = person;
      this.talkLeft = !this.talkLeft;
    }
    if (person === 0) this.talkLeft = true;
  }

  private dialogue(
    panel: HTMLElement,
    input: Extract<CommonInput, { kind: 'dialogue' }>,
    signal: AbortSignal,
    submit: (payload: CommonInputReply) => void,
    actorAnchor?: ActorAnchor,
    battleCamera?: UnitPosition,
    dialogueCamera?: UnitPosition,
    manualAdvance = false,
  ) {
    if (input.layout === 'battle-goal') {
      this.battleGoal(panel, input.text, signal, submit);
      return;
    }
    const person =
      input.speaker !== null && input.speaker >= 0 && input.speaker < 1024
        ? input.speaker
        : null;
    const battlePerson = input.battleAnchor?.person ?? person;
    if (!this.story && battlePerson !== null) {
      this.battleTalkLeft = battleTalkSide(
        this.battleTalkLeft,
        this.lastBattleSpeaker,
        battlePerson,
        input.speaker,
      );
      this.lastBattleSpeaker = battlePerson;
      panel.dataset.xingaiDialogueCameras = JSON.stringify({
        beforeScroll: dialogueCamera,
        destination: battleCamera,
      });
      const layout = battleTalkBox(
        this.battleTalkLeft,
        battleCamera ?? { x: 0, y: 0 },
        input.battleAnchor?.cell,
        dialogueCamera,
      );
      panel.dataset.xingaiTextState = 'typing';
      const art = [
        layout.mark &&
          this.texture(
            'gfx/ui/mark/09.png',
            [this.art(panel, layout.mark)],
            signal,
          ),
        this.portrait(panel, battlePerson, layout.portrait, signal),
        this.texture(
          `gfx/ui/u_select/${this.battleTalkLeft ? '09' : '10'}.png`,
          [this.art(panel, layout.box)],
          signal,
        ),
      ];
      const name = this.text(panel, layout.name, 0x3a);
      this.write(
        name,
        coloredText(this.data?.portrait(battlePerson).name ?? ''),
      );
      const text = this.text(panel, layout.text, 0x1f);
      void Promise.all(art).then(() => {
        if (signal.aborted) return;
        this.dialoguePages(
          panel,
          text,
          input.text,
          3,
          signal,
          submit,
          Math.floor(layout.text.width / 8),
          manualAdvance,
        );
      });
      return;
    }
    this.storySpeaker(person);
    let target: HTMLElement;
    if (person !== null) {
      const anchor = actorAnchor?.(person);
      const layout = talkBox(this.talkLeft, anchor?.y);
      if (anchor) {
        const right = anchor.direction < 2;
        const mark = this.art(panel, {
          x: anchor.x + (right ? 40 : -16),
          y: anchor.y - 80,
          width: 24,
          height: 24,
        });
        mark.style.backgroundPositionY = right ? '0' : '-24px';
        this.texture('gfx/ui/mark/09.png', [mark], signal);
      }
      panel.dataset.docked = layout.portrait.y === 48 ? 'top' : 'bottom';
      this.portrait(panel, person, layout.portrait, signal);
      const parchment = this.art(panel, layout.box);
      this.texture(
        `gfx/ui/u_select/${this.talkLeft ? '09' : '10'}.png`,
        [parchment],
        signal,
      );
      const name = this.text(panel, layout.name, 0x3a);
      this.write(name, coloredText(this.data?.portrait(person).name ?? ''));
      target = this.text(panel, layout.text, 0x1f);
    } else {
      this.sand(
        panel,
        { x: 160, y: 179, width: 336, height: 144 },
        signal,
        !this.story,
      );
      target = this.text(
        panel,
        { x: 184, y: 195, width: 312, height: 128 },
        0xac,
      );
      target.style.lineHeight = '32px';
    }
    this.dialoguePages(
      panel,
      target,
      input.text,
      person === null ? 4 : 3,
      signal,
      submit,
      0,
      manualAdvance,
    );
  }

  private battleGoal(
    panel: HTMLElement,
    source: string,
    signal: AbortSignal,
    submit: (payload: CommonInputReply) => void,
  ) {
    panel.dataset.xingaiBattleGoal = '';
    const [glyphs] = textPages(source, battleGoalTextWidth >> 3, Infinity);
    const lines = 1 + glyphs.filter(({ text }) => text === '\n').length;
    const layout = battleGoalBox(lines);
    const frame = this.art(panel, layout.box);
    frame.dataset.xingaiBattleGoalFrame = '';
    void this.texture('gfx/ui/mark/01.png', [frame], signal);
    const target = this.text(panel, layout.text, 0x12);
    target.style.lineHeight = `${battleGoalLineHeight}px`;
    const page = new TextPages([glyphs], false, true);
    const paint = () => {
      this.write(target, page.visible);
      panel.dataset.xingaiTextState = page.ready ? 'ready' : 'typing';
    };
    const advance = () => {
      if (this.modal) return;
      if (page.confirm(false)) submit({ kind: 'ack' });
      else paint();
    };
    this.advanceButton(panel, advance);
    paint();
    const timer = window.setInterval(() => {
      if (this.modal) return;
      if (this.skipHeld) advance();
      else if (!page.ready) {
        page.tick();
        paint();
      }
    }, 1000 / 60);
    signal.addEventListener('abort', () => window.clearInterval(timer), {
      once: true,
    });
  }

  private dialogueThree(
    panel: HTMLElement,
    input: Extract<CommonInput, { kind: 'dialogue-three' }>,
    signal: AbortSignal,
    submit: (payload: CommonInputReply) => void,
  ) {
    const [left, middle, right] = input.persons;
    const spacing = left >= 0 && middle >= 0 && right < 0 ? 72 : 6;
    const y = dialogueThreeTop(this.story);
    const names: string[] = [];
    input.persons.forEach((person, index) => {
      if (person < 0) return;
      const portrait = this.data?.portrait(person);
      const slot = this.art(panel, {
        x: 20 + spacing + (192 + spacing) * index,
        y,
        width: 192,
        height: 272,
      });
      const lit = (input.mask & (4 >> index)) !== 0;
      if (lit && portrait?.name) names.push(portrait.name);
      if (!lit) slot.style.filter = 'brightness(60%)';
      if (portrait?.largeResource) {
        this.texture(portrait.largeResource, [slot], signal, portrait.resource);
      }
    });
    const paper = this.art(panel, {
      x: 20,
      y: y + 272,
      width: 600,
      height: 84,
    });
    paper.style.backgroundColor = this.color(0x12, '#fff');
    this.texture('gfx/ui/u_select/22.png', [paper], signal);
    const namesLine = this.text(
      panel,
      { x: 40, y: y + 277, width: 580, height: 20 },
      0x3a,
    );
    this.write(namesLine, coloredText(names.join(' ')));
    const target = this.text(
      panel,
      { x: 40, y: y + 296, width: 580, height: 60 },
      0x1f,
    );
    this.dialoguePages(panel, target, input.text, 3, signal, submit);
  }

  private dialoguePages(
    panel: HTMLElement,
    target: HTMLElement,
    text: string,
    lines: number,
    signal: AbortSignal,
    submit: (payload: CommonInputReply) => void,
    columns = 0,
    manualAdvance = false,
  ) {
    const page = new TextPages(
      textPages(text, columns, lines),
      this.speed() === 0,
      manualAdvance,
      this.story,
    );
    const paint = () => {
      this.write(target, page.visible);
      panel.dataset.xingaiTextState = page.ready ? 'ready' : 'typing';
    };
    let waitMs = 0;
    const extraTick = () => !page.ready && page.visible.at(-1)?.text === '、';
    let tickMs = extraTick() ? 50 : 0;
    let pressedWhileTyping = false;
    const advance = (event?: MouseEvent) => {
      const reveal = event && event.detail > 0 && pressedWhileTyping;
      if (event) pressedWhileTyping = false;
      if (this.modal) return;
      waitMs = 0;
      if (reveal) {
        page.reveal();
        paint();
      } else if (page.confirm(this.speed() === 0 || this.skipHeld)) {
        submit({ kind: 'ack' });
      } else {
        tickMs = extraTick() ? 50 : 0;
        paint();
      }
    };
    const hit = this.advanceButton(panel, advance);
    if (this.story) {
      hit.onpointerdown = (event) => {
        if (event.isPrimary && event.button === 0)
          pressedWhileTyping = !page.ready;
      };
      hit.onpointercancel = () => {
        pressedWhileTyping = false;
      };
    }
    const timer = window.setInterval(() => {
      if (this.modal) return;
      if (!page.ready) {
        if (this.speed() === 0 || this.skipHeld) page.reveal();
        else if (tickMs > 0) {
          tickMs -= 50;
          return;
        } else {
          page.tick();
          if (extraTick()) tickMs = 50;
        }
        paint();
      } else {
        const clickMode = this.clickMode();
        if (!clickMode) waitMs += 50;
        if (page.canAutoAdvance(this.skipHeld, clickMode, waitMs, this.speed()))
          advance();
      }
    }, 50);
    signal.addEventListener('abort', () => window.clearInterval(timer), {
      once: true,
    });
    window.addEventListener(
      'keydown',
      (event) => {
        if (this.modal || event.key !== 'Control') return;
        page.reveal();
        paint();
      },
      { signal },
    );
    paint();
  }

  private choice(
    panel: HTMLElement,
    input: Extract<CommonInput, { kind: 'choice' }>,
    signal: AbortSignal,
    submit: (payload: CommonInputReply) => void,
  ) {
    const box = choiceBox(input.options.length);
    const surface = this.art(panel, box);
    surface.dataset.xingaiChoiceBox = '';
    surface.style.setProperty('--window-white', this.color(0x12, '#fff'));
    this.portrait(
      panel,
      input.portrait ?? 0,
      { x: 88, y: 200, width: 120, height: 120 },
      signal,
    );
    this.texture(
      'gfx/ui/mark/11.png',
      [this.art(panel, { x: 208, y: 260, width: 16, height: 16 })],
      signal,
    );
    const options = document.createElement('div');
    options.dataset.xingaiOptions = '';
    options.style.setProperty('--window-black', this.color(0x1f, '#000'));
    options.style.setProperty('--window-white', this.color(0x12, '#fff'));
    options.style.setProperty('--window-blue', this.color(0x3a, '#00f'));
    options.style.setProperty('--window-red', this.color(0x28, '#f00'));
    let picking = false;
    const controls = input.options.map((text, index) => {
      const control = button('', () => {
        if (picking || this.modal) return;
        picking = true;
        panel.dataset.xingaiChoiceState = 'selected';
        control.dataset.flash = '';
        void this.wait(100, signal).then(() =>
          submit({ kind: 'choice', selected: [index] }),
        );
      });
      control.dataset.xingaiRow = '';
      control.disabled = true;
      control.style.visibility = index === 0 ? 'visible' : 'hidden';
      place(control, {
        x: box.x,
        y: box.y + 3 + index * 19,
        width: box.width,
        height: 18,
      });
      this.write(control, coloredText(`${index + 1}.${text}`));
      options.append(control);
      return control;
    });
    panel.append(options);
    panel.focus({ preventScroll: true });
    panel.dataset.xingaiChoiceState = 'opening';
    void (async () => {
      for (const control of controls) {
        if (signal.aborted) return;
        control.style.visibility = 'visible';
        await this.wait(150, signal);
      }
      if (signal.aborted) return;
      controls.forEach((control) => {
        control.disabled = false;
      });
      panel.dataset.xingaiChoiceState = 'ready';
    })();
    this.arrows(panel, signal);
  }

  private system(
    panel: HTMLElement,
    input: CommonInput,
    checkbox: boolean,
    signal: AbortSignal,
    submit: (payload: CommonInputReply) => void,
  ) {
    const box = document.createElement('div');
    box.dataset.xingaiSystem = '';
    panel.append(box);
    const lines =
      'text' in input ? input.text.replace(/\r/g, '').split('\n') : [];
    const options = input.kind === 'choice' ? input.options : [];
    const width = options.length
      ? Math.min(
          620,
          Math.max(
            240,
            ...options.map((line) => (gbkColumns(line) + 2) * 6 + 100),
          ),
        )
      : Math.min(
          620,
          Math.max(
            input.kind === 'yes-no' ? 181.5 : 94.5,
            ...lines.map((line) => gbkColumns(line) * 6 + 60),
          ),
        );
    const height = options.length
      ? Math.max(options.length * 16 + 20, 96) + 48
      : Math.max(85.5, 54 + lines.length * 16) + 18;
    place(box, {
      x: Math.floor((640 - width) / 2),
      y: Math.floor((480 - height) / 2),
      width,
      height,
    });
    if (input.kind === 'choice') {
      const selected = new Set<number>();
      const ok = button('确定', () =>
        submit({
          kind: 'choice',
          selected: Array.from(selected).sort((a, b) => a - b),
        }),
      );
      const controls = options.map((text, index) => {
        const control = button('', () => {
          if (checkbox && selected.has(index)) selected.delete(index);
          else if (!checkbox) {
            selected.clear();
            selected.add(index);
          } else if (selected.size < input.maximum) selected.add(index);
          controls.forEach(({ element, mark }, i) => {
            mark.textContent = selected.has(i) ? (checkbox ? '✓' : '●') : '';
            element.setAttribute('aria-pressed', String(selected.has(i)));
          });
          ok.disabled = selected.size === 0;
        });
        const mark = document.createElement('i');
        control.dataset.systemOption = '';
        if (!checkbox) control.dataset.radio = '';
        control.setAttribute('aria-pressed', 'false');
        place(control, {
          x: 71,
          y: 27 + 16 * index,
          width: Math.min(308, width - 76),
          height: 12,
        });
        control.append(mark);
        this.write(control, coloredText(`${index + 1}.${text}`), false);
        box.append(control);
        return { element: control, mark };
      });
      ok.disabled = true;
      place(ok, { x: 5, y: height - 30, width: 55, height: 21 });
      box.append(ok);
      panel.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'Enter' && !ok.disabled && !event.repeat) {
            event.preventDefault();
            ok.click();
          }
        },
        { signal },
      );
    } else {
      const banner = document.createElement('header');
      place(banner, { x: 2, y: 2, width: width - 10, height: 15 });
      banner.textContent = input.kind === 'yes-no' ? '三国志曹操传' : '确认';
      box.append(banner);
      const text = this.text(
        box,
        { x: 47, y: 28, width: width - 50, height: height - 59 },
        0x1f,
      );
      text.style.lineHeight = '16px';
      this.write(text, coloredText(lines.join('\n')), true, 6);
      const labels = input.kind === 'yes-no' ? ['是', '否'] : ['OK'];
      labels.forEach((label, index) => {
        const control = button(label, () =>
          submit(
            input.kind === 'yes-no'
              ? { kind: 'yes-no', yes: index === 0 }
              : { kind: 'ack' },
          ),
        );
        place(control, {
          x: (labels.length === 1 ? 10 : (width - 160) / 2 - 1) + index * 85,
          y: height - 32,
          width: 75,
          height: 21,
        });
        box.append(control);
        if (!index) control.focus({ preventScroll: true });
      });
      panel.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'Escape' && input.kind === 'yes-no') {
            event.preventDefault();
            submit({ kind: 'yes-no', yes: false });
          }
        },
        { signal },
      );
    }
    this.arrows(panel, signal);
  }

  private trainingChoice(
    panel: HTMLElement,
    input: Extract<CommonInput, { kind: 'choice' }>,
    signal: AbortSignal,
    submit: (payload: CommonInputReply) => void,
  ) {
    const choosingMode = input.layout === 'training-mode';
    const modes = ['normal', 'duel', 'auto', 'cancel'];
    const menu = document.createElement('div');
    menu.dataset.xingaiTrainingChoice = choosingMode ? 'mode' : 'person';
    this.texture('gfx/ui/mark/01.png', [menu], signal);
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', choosingMode ? '练武场' : '选择武将');
    if (!choosingMode) {
      const title = document.createElement('header');
      title.textContent = '练武场';
      menu.append(title);
    }
    const controls = input.options.map((label, index) => {
      const row = button(label, () =>
        submit({ kind: 'choice', selected: [index] }),
      );
      row.dataset.xingaiTrainingOption = String(index);
      if (choosingMode) row.dataset.xingaiTrainingMode = modes[index];
      menu.append(row);
      return row;
    });
    const cancel = () =>
      submit({
        kind: 'choice',
        selected: choosingMode ? [modes.indexOf('cancel')] : [],
      });
    panel.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          cancel();
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const index = controls.findIndex(
            (control) => control === document.activeElement,
          );
          const step = event.key === 'ArrowDown' ? 1 : -1;
          controls[(index + step + controls.length) % controls.length]?.focus();
        }
      },
      { signal },
    );
    panel.addEventListener(
      'contextmenu',
      (event) => {
        event.preventDefault();
        if (!choosingMode) cancel();
      },
      { signal },
    );
    panel.addEventListener(
      'click',
      (event) => {
        if (!choosingMode && event.target === panel) cancel();
      },
      { signal },
    );
    panel.append(menu);
    controls[0]?.focus({ preventScroll: true });
  }

  private arrows(panel: HTMLElement, signal: AbortSignal) {
    panel.addEventListener(
      'keydown',
      (event) => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          return;
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        const controls = Array.from(
          panel.querySelectorAll<HTMLButtonElement>('button:enabled'),
        );
        if (!controls.length) return;
        const current = controls.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const direction = event.key === 'ArrowUp' ? -1 : 1;
        controls[
          current < 0
            ? direction === 1
              ? 0
              : controls.length - 1
            : (current + controls.length + direction) % controls.length
        ].focus();
        event.preventDefault();
      },
      { signal },
    );
  }

  private async showLabel(
    effect: Extract<CommonEffect, { kind: 'label' }>,
    stage: AbortSignal,
  ) {
    if (!this.story) return;
    if (effect.label === 'chapter') {
      const label = document.createElement('div');
      label.dataset.xingaiLabel = 'chapter';
      this.surface.insertBefore(label, this.prompt);
      const number = (effect.number ?? 0) & 0xff;
      const title =
        number === 0
          ? '序章'
          : number < 10
            ? `第${'一二三四五六七八九'[number - 1]}章`
            : '终章';
      for (const [index, line] of [title, effect.text].entries()) {
        if (!line) continue;
        label.textContent = line;
        await this.wait((index + 1) * 2000, stage, true);
        if (stage.aborted) break;
        const animation = label.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 400,
        });
        await this.wait(400, stage);
        animation.cancel();
      }
      label.remove();
      if (!stage.aborted) this.fade.style.opacity = '1';
      return;
    }
    this.paintLabels(effect);
  }

  private paintLabels(effect?: Extract<CommonEffect, { kind: 'label' }>) {
    const memory = this.data?.labels();
    const title =
      memory?.title || (effect?.label === 'title' ? effect.text : '');
    const placeName = placeSpelling(
      memory?.place || (effect?.label === 'place' ? effect.text : ''),
    );
    if (!title && !placeName) return;
    for (const [name, width, value] of [
      ['title', 268, title],
      ['place', 176, placeName],
    ] as const) {
      let label = this.labels.get(name);
      if (!label) {
        label = document.createElement('div');
        label.dataset.xingaiLabel = name;
        this.labels.set(name, label);
        this.surface.insertBefore(label, this.prompt);
      }
      const columns = Math.floor(width / 8) - gbkColumns(value);
      label.replaceChildren();
      if (columns < 0) continue;
      const line = this.text(
        label,
        { x: (columns >> 1) * 8 - 1, y: 2, width: width - 2, height: 20 },
        0x12,
      );
      this.write(line, coloredText(value));
    }
  }

  private async showCaption(
    effect: Extract<CommonEffect, { kind: 'caption' }>,
    stage: AbortSignal,
  ) {
    this.caption.hidden = false;
    if (effect.y !== 0) {
      this.captionColumn = 8;
      this.captionY += 24;
    }
    if (!effect.x || (effect.y !== 0 && this.captionY > 439)) {
      this.captionColumn = 8;
      this.captionY = 368;
      this.caption.replaceChildren();
    }
    const dismiss = new AbortController();
    // Each caption line has a separate Win66.type_page call.
    let revealed: boolean;
    const stop = () => {
      if (!this.modal) revealed = true;
    };
    window.addEventListener('pointerdown', stop, {
      signal: dismiss.signal,
    });
    window.addEventListener(
      'keydown',
      (event) => {
        if (
          !this.modal &&
          ['Enter', ' ', 'Escape', 'Control'].includes(event.key)
        )
          stop();
      },
      { signal: dismiss.signal },
    );
    const lines = effect.text.replace(/\r/g, '').split('\n');
    try {
      const glyphs = coloredText(effect.text);
      let offset = 0;
      for (const [index, raw] of lines.entries()) {
        revealed = false;
        this.caption.dataset.typingLine = String(index);
        const line = this.text(
          this.caption,
          {
            x: this.captionColumn * 8,
            y: this.captionY - 360,
            width: 640,
            height: 20,
          },
          0x12,
        );
        let end = offset;
        while (end < glyphs.length && glyphs[end].text !== '\n') end++;
        if (this.speed() === 0 || this.skipHeld)
          this.write(line, glyphs.slice(offset, end));
        else {
          for (let at = offset; at < end; at++) {
            if (stage.aborted) return;
            if (revealed || this.skipHeld) {
              this.write(line, glyphs.slice(at, end), false);
              break;
            }
            this.write(line, [glyphs[at]], false);
            await this.wait(glyphs[at].text === '、' ? 100 : 50, stage);
          }
        }
        offset = end + 1;
        this.captionColumn += gbkColumns(raw);
        if (index < lines.length - 1) {
          this.captionColumn = 8;
          this.captionY += 24;
        }
      }
    } finally {
      delete this.caption.dataset.typingLine;
      dismiss.abort();
    }
    if (!stage.aborted && effect.style) {
      const hold = document.createElement('div');
      hold.dataset.xingaiEffectWait = 'caption';
      this.surface.append(hold);
      const waiting = new AbortController();
      const finish = () => waiting.abort();
      stage.addEventListener('abort', finish, {
        once: true,
        signal: waiting.signal,
      });
      this.advanceButton(hold, finish);
      try {
        await this.wait(
          this.clickMode()
            ? undefined
            : ([500, 1000, 2000][this.speed()] ?? 1000),
          waiting.signal,
          true,
        );
      } finally {
        finish();
        hold.remove();
      }
    }
  }

  private wait(
    milliseconds: number | undefined,
    signal: AbortSignal,
    playerCanEnd = false,
  ): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const listen = new AbortController();
      const finish = () => {
        window.clearTimeout(timer);
        listen.abort();
        if (!this.modal || signal.aborted) resolve();
        else void this.wait(100, signal).then(resolve);
      };
      const timer =
        milliseconds === undefined
          ? undefined
          : window.setTimeout(finish, milliseconds);
      signal.addEventListener('abort', finish, {
        once: true,
        signal: listen.signal,
      });
      if (playerCanEnd) {
        window.addEventListener(
          'pointerdown',
          () => {
            if (!this.modal) finish();
          },
          { signal: listen.signal },
        );
        window.addEventListener(
          'keydown',
          (event) => {
            if (
              !this.modal &&
              ['Enter', ' ', 'Escape', 'Control'].includes(event.key)
            )
              finish();
          },
          { signal: listen.signal },
        );
      }
    });
  }

  private clearCaption() {
    this.caption.replaceChildren();
    this.caption.hidden = true;
    this.captionColumn = 8;
    this.captionY = 368;
  }

  private text(parent: HTMLElement, rect: WindowRect, color: number) {
    const text = document.createElement('p');
    place(text, rect);
    text.style.margin = '0';
    text.style.color = this.color(
      color,
      color === 0x12 ? '#fff' : color === 0x1f ? '#000' : '#000080',
    );
    parent.append(text);
    return text;
  }

  private write(
    target: HTMLElement,
    glyphs: readonly TextGlyph[],
    clear = true,
    column = 8,
  ) {
    if (clear) target.replaceChildren();
    const text = document.createDocumentFragment();
    for (const glyph of glyphs) {
      if (glyph.text === '\n') {
        text.append(document.createElement('br'));
        continue;
      }
      const span = document.createElement('span');
      span.dataset.xingaiGlyph = '';
      span.style.width = `${column * gbkColumns(glyph.text)}px`;
      if (glyph.color !== undefined)
        span.style.color = this.color(glyph.color, '#000');
      span.textContent = glyph.text;
      text.append(span);
    }
    target.append(text);
  }

  private art(parent: HTMLElement, rect: WindowRect) {
    const art = document.createElement('div');
    art.dataset.xingaiArt = '';
    place(art, rect);
    parent.append(art);
    return art;
  }

  private portrait(
    parent: HTMLElement,
    person: number,
    rect: WindowRect,
    signal: AbortSignal,
  ) {
    const key = this.data?.portrait(person).resource;
    if (!key) return;
    parent.dataset.portrait = '';
    return this.texture(key, [this.art(parent, rect)], signal);
  }

  private texture(
    key: string,
    elements: readonly HTMLElement[],
    signal: AbortSignal,
    fallback?: string,
  ) {
    return this.content
      .read(key)
      .catch((error: unknown) => {
        if (!fallback || signal.aborted) throw error;
        for (const element of elements)
          element.style.backgroundPosition = 'center bottom';
        return this.content.read(fallback);
      })
      .then(async (bytes) => {
        if (signal.aborted) return;
        const url = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], {
            type: key.endsWith('.jpg') ? 'image/jpeg' : 'image/png',
          }),
        );
        signal.addEventListener('abort', () => URL.revokeObjectURL(url), {
          once: true,
        });
        const image = new Image();
        image.src = url;
        await image.decode();
        if (signal.aborted) return;
        for (const element of elements)
          element.style.backgroundImage = `url("${url}")`;
      })
      .catch(() => undefined);
  }

  private sand(
    parent: HTMLElement,
    rect: WindowRect,
    signal: AbortSignal,
    individualTiles = false,
  ) {
    const backdrop = this.art(parent, rect);
    backdrop.dataset.xingaiSand = '';
    backdrop.toggleAttribute('data-xingai-sand-tiles', individualTiles);
    backdrop.style.setProperty('--sand-light', this.color(0x80, '#fff5b7'));
    backdrop.style.setProperty('--sand-shade', this.color(0x83, '#9f8b48'));
    backdrop.style.setProperty('--sand-shadow', this.color(0x85, '#837037'));
    backdrop.style.setProperty('--sand-edge', this.color(0x87, '#6a5925'));
    const strips: HTMLElement[] = [];
    const step = individualTiles ? 48 : rect.width;
    for (let y = 0; y < rect.height; y += 48) {
      for (let x = 0; x < rect.width; x += step) {
        const strip = this.art(backdrop, {
          x,
          y,
          width: Math.min(step, rect.width - x),
          height: Math.min(48, rect.height - y),
        });
        strip.style.backgroundRepeat = 'repeat-x';
        strips.push(strip);
      }
    }
    this.texture('gfx/ui/mark/07.png', strips, signal);
  }

  private dismiss() {
    this.modalAssets?.abort();
    this.modalAssets = undefined;
    this.modal?.remove();
    this.modal = undefined;
    this.blockToolbar(false);
  }

  private blockToolbar(inert: boolean) {
    for (const control of [
      this.prompt,
      this.menu,
      this.sortie,
      this.equipment,
      this.trade.buy,
      this.trade.sell,
    ])
      control.inert = inert;
  }

  private showMenu(
    mode: 'main' | 'history' | 'settings',
    restoreFocus = () =>
      (
        this.prompt.querySelector<HTMLElement>('button:enabled') ?? this.menu
      ).focus({ preventScroll: true }),
  ) {
    if (!this.data) return;
    this.dismiss();
    const modal = document.createElement('section');
    modal.dataset.xingaiWindowModal = mode;
    modal.setAttribute('role', 'dialog');
    const close = () => {
      this.dismiss();
      restoreFocus();
    };
    if (mode === 'main') {
      const slots = (mode: 'save' | 'load', label: string) => {
        const control = button(label, () => {
          this.dismiss();
          this.open.slots(mode, restoreFocus);
        });
        control.dataset.xingaiCampSystemCommand = mode;
        return control;
      };
      modal.append(
        button('武將一覽', () => this.open.party('roster')),
        button('持有道具一覽', () => this.open.party('inventory')),
        button('歷史', () => this.showMenu('history')),
        button('設定', () => this.showMenu('settings')),
        slots('save', '保存'),
        slots('load', '讀取'),
      );
      if (this.story && !this.menu.hidden) {
        const training = button('练武场', () => {
          if (this.open.training()) this.dismiss();
        });
        training.dataset.xingaiOpenTraining = '';
        modal.prepend(training);
      }
    } else if (mode === 'history') {
      const items = this.data.history();
      const log = document.createElement('div');
      log.dataset.xingaiHistory = '';
      log.tabIndex = 0;
      log.setAttribute('aria-label', '歷史情報');
      for (const item of items) {
        const line = document.createElement('p');
        line.style.whiteSpace = 'pre-wrap';
        this.write(line, coloredText(item));
        log.append(line);
      }
      if (!items.length) log.textContent = '尚無歷史記錄';
      modal.append(log);
    } else {
      modal.append(
        settingsForm(
          this.data.settings(),
          (settings) => {
            this.data?.applySettings(settings);
            this.open.settingsChanged(settings);
          },
          close,
        ),
      );
    }
    if (mode !== 'settings') modal.append(button('關閉', close));
    modal.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    });
    this.modal = modal;
    this.blockToolbar(true);
    this.surface.append(modal);
    modal
      .querySelector<HTMLElement>('select, button')
      ?.focus({ preventScroll: true });
  }
}

// Keep the source script and serialized place name intact.
function placeSpelling(text: string): string {
  return text === '通往颖川之路' ? '通往颍川之路' : text;
}
