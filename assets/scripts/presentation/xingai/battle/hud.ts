import type { WebMediaAssets } from '../../../adapters/xingai/media/assets';
import type {
  BattleBoardSnapshot,
  BattleBoardUnit,
} from '../../../application/xingai/session/battle-board';
import type { CampaignWindowData } from '../../../application/xingai/session/campaign';
import type {
  BattleTurnCommand,
  BattleTurnSelection,
} from '../../../application/xingai/session/session';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import { terrainRecovery } from '../../../core/xingai/battle/turns/upkeep';
import {
  battleCellCommand,
  battleHudMode,
  battleTargetCells,
  type BattleTarget,
} from './commands';
import {
  battleAbilityMenuLayout,
  battleActionMenuPosition,
  BATTLE_CELL,
  BATTLE_VIEW,
} from './layout';
import { BattleOverview, type BattleOverviewState } from './overview';
import type { BattleRenderer } from './renderer';

type Information = 'objective' | 'status' | 'terrain';
type Panel =
  | 'strategies'
  | 'items'
  | 'exchange'
  | 'skills'
  | 'end-phase'
  | 'system-menu'
  | 'settings'
  | 'no-units'
  | Information;

export interface BattleHudSettings {
  readonly overview: BattleOverviewState;
  showHealth: boolean;
  showStatus: boolean;
}

interface BattleHudControls {
  party(mode: 'roster' | 'inventory'): void;
  history(): void;
  slots(mode: 'save' | 'load'): void;
  returnToTitle(): void;
  fastForward(): boolean;
  setFastForward(enabled: boolean): void;
  dialogChanged(open: boolean): void;
}

const INFORMATION_LABELS: Record<Information, string> = {
  objective: '勝利條件',
  status: '部隊狀態',
  terrain: '地形情報',
};
const WEATHER = ['晴', '陰', '雨', '暴雨', '雪'];
const PHASE = { player: '我軍', ally: '友軍', enemy: '敵軍' };
const AILMENTS = ['麻', '禁', '亂', '毒'];
const BUFFS = ['攻', '防', '精', '爆', '士', '移'];
const EXCHANGE_LABELS = ['交換武器', '交換護具', '交換輔助裝備'];

function conditions(unit: BattleBoardUnit): string {
  const ailments = unit.status.flatMap((turns, index) =>
    turns ? [`${AILMENTS[index]}${turns}`] : [],
  );
  const buffs = unit.buffs.flatMap((level, index) =>
    level === 3 ? [] : [`${BUFFS[index]}${level > 3 ? '↑' : '↓'}`],
  );
  return [...ailments, ...buffs].join('\u3000');
}

function button(label: string, command: string, click: () => void) {
  const element = document.createElement('button');
  element.type = 'button';
  element.dataset.battleCommand = command;
  element.textContent = label;
  element.onclick = click;
  return element;
}

function resourceBar(label: string, value: number, max: number, type: string) {
  const row = document.createElement('div');
  row.dataset.battleResource = type;
  const bar = document.createElement('progress');
  bar.setAttribute('aria-label', label);
  bar.max = Math.max(1, max);
  bar.value = value;
  row.append(label, bar, `${value}/${max}`);
  return row;
}

function position(element: HTMLElement, { x, y }: UnitPosition) {
  element.style.left = `${x}px`;
  element.style.top = `${y}px`;
}

export class BattleHud {
  readonly element = document.createElement('div');
  private readonly overlay = document.createElement('div');
  private readonly detail = document.createElement('div');
  private readonly actions = document.createElement('nav');
  private readonly stage = document.createElement('div');
  private readonly tools = document.createElement('nav');
  private readonly terrain = document.createElement('div');
  private readonly overview: BattleOverview;
  private readonly selected?: BattleBoardUnit;
  private readonly units = new Map<string, BattleBoardUnit>();
  private hovered?: BattleBoardUnit;
  private hoverCell?: UnitPosition;
  private lastCell?: UnitPosition;
  private inspected?: BattleBoardUnit;
  private detailed?: BattleBoardUnit;
  private target?: BattleTarget;
  private panel?: Panel;
  private closed = false;
  private cells: readonly UnitPosition[] = [];
  private loadsAbilityBackdrop = false;

  constructor(
    private readonly turn: BattleTurnSelection,
    private readonly snapshot: BattleBoardSnapshot,
    private readonly board: BattleRenderer,
    private readonly data: CampaignWindowData | undefined,
    private readonly media: Pick<WebMediaAssets, 'texture'>,
    private readonly submit: (command: BattleTurnCommand) => boolean,
    private readonly settings: BattleHudSettings,
    private readonly controls: BattleHudControls,
  ) {
    // Scripted placements can leave multiple sprites on the same tile.
    // Only the current grid occupant receives clicks and inspections.
    for (const unit of snapshot.units)
      if (unit.occupiesCell) this.units.set(this.cellKey(unit.cell), unit);
    this.selected = snapshot.units.find(
      ({ slot }) => slot === turn.selection?.slot,
    );
    this.element.dataset.battleHud = battleHudMode(turn);
    if (this.selected)
      this.element.dataset.battleSelected = String(this.selected.slot);
    this.overlay.dataset.battleOverlay = '';
    this.overlay.setAttribute('aria-hidden', 'true');
    this.actions.dataset.battleActions = '';
    this.actions.setAttribute('aria-label', '戰鬥指令');
    this.actions.oncontextmenu = (event) => {
      event.preventDefault();
      this.cancel();
    };
    this.detail.dataset.battleDetail = '';
    this.detail.hidden = true;
    this.stage.dataset.battleRound = '';
    const round =
      snapshot.roundLimit > 0 && snapshot.round >= snapshot.roundLimit
        ? `最終回合 / ${snapshot.roundLimit}`
        : `第 ${snapshot.round} 回合${snapshot.roundLimit ? ` / ${snapshot.roundLimit}` : ''}`;
    this.stage.textContent = [
      round,
      PHASE[snapshot.phase],
      WEATHER[snapshot.weather],
    ]
      .filter(Boolean)
      .join('\u3000');
    this.overview = new BattleOverview(
      snapshot,
      board,
      settings.overview,
      media,
      () => {
        this.hover();
        this.sync();
      },
    );
    this.terrain.dataset.battleTerrain = '';
    this.terrain.hidden = true;
    this.tools.dataset.battleTools = '';
    this.tools.setAttribute('aria-label', '戰場情報');
    if (!turn.selection)
      this.tools.append(
        button('選單', 'system-menu', () => this.choose('system-menu')),
      );
    for (const [panel, shortcut] of [
      ['objective', 'V'],
      ['status', 'U'],
      ['terrain', 'T'],
    ] as const) {
      const option = button(INFORMATION_LABELS[panel], panel, () =>
        this.choose(panel),
      );
      option.setAttribute('aria-keyshortcuts', shortcut);
      option.title = `${INFORMATION_LABELS[panel]} (${shortcut})`;
      this.tools.append(option);
    }
    this.tools.append(this.overview.minimap);
    this.element.append(
      this.overlay,
      this.detail,
      this.terrain,
      this.stage,
      this.tools,
      this.overview.element,
      this.actions,
    );
    if (turn.confirmEndPhase) this.panel = 'end-phase';
  }

  mount(parent: HTMLElement): void {
    // The action grid has its actual dimensions only after insertion.
    parent.append(this.element);
    this.paint();
  }

  get hasDialog(): boolean {
    return !!this.panel;
  }

  close(): void {
    this.closed = true;
    this.overview.close();
    this.element.remove();
  }

  hover(cell?: UnitPosition): void {
    this.hoverCell = cell;
    if (cell) this.lastCell = cell;
    this.hovered = cell && this.units.get(this.cellKey(cell));
    this.paintDetail();
    this.paintTerrain();
  }

  click(cell: UnitPosition): void {
    if (this.closed || this.panel) return;
    this.inspected = this.units.get(this.cellKey(cell));
    const command = battleCellCommand(
      this.turn,
      cell,
      this.cells,
      this.inspected?.slot,
      this.target,
    );
    if (command && this.send(command)) return;
    this.hover(cell);
  }

  contextMenu(cell?: UnitPosition): void {
    if (this.closed) return;
    if (this.panel || this.target || this.turn.selection) {
      this.cancel();
      return;
    }
    const unit = cell && this.units.get(this.cellKey(cell));
    if (unit) {
      this.inspected = unit;
      this.hover(cell);
      this.choose('status');
    } else {
      this.choose('system-menu');
    }
  }

  cancel(): boolean {
    if (this.closed) return false;
    if (this.turn.confirmEndPhase) return this.send({ kind: 'cancel' });
    if (this.panel === 'no-units') {
      this.choose('end-phase');
      return true;
    }
    if (this.panel || this.target) {
      if (this.target?.kind === 'skill') {
        this.target = undefined;
        this.choose('skills');
        return true;
      }
      const returnTo = this.target?.kind ?? this.panel;
      this.panel = undefined;
      this.target = undefined;
      this.paint();
      const command =
        returnTo === 'strategies'
          ? 'strategy'
          : returnTo === 'items'
            ? 'item'
            : returnTo === 'skills'
              ? 'skill'
              : returnTo === 'settings'
                ? 'system-menu'
                : returnTo;
      this.element
        .querySelector<HTMLButtonElement>(`[data-battle-command="${command}"]`)
        ?.focus({ preventScroll: true });
      return true;
    }
    if (this.overview.open) {
      this.overview.toggle();
      return true;
    }
    if (this.turn.selection)
      return this.send({
        kind:
          this.turn.selection.mode === 'action' && this.selected?.moved
            ? 'undo'
            : 'cancel',
      });
    if (this.inspected) {
      this.inspected = undefined;
      this.paintDetail();
      return true;
    }
    return false;
  }

  sync(): void {
    if (this.closed) return;
    this.paintOverlay();
    this.placeActions();
    this.placeDetail();
    this.paintTerrain();
    this.overview.sync();
  }

  shortcut(key: string, repeat: boolean): boolean {
    if (this.closed) return false;
    if (key === 'Escape') {
      if (!repeat && !this.cancel()) this.choose('system-menu');
      return true;
    }
    if (this.panel && (key === 'ArrowUp' || key === 'ArrowDown')) {
      const focused = document.activeElement;
      if (!this.actions.contains(focused) || focused?.tagName !== 'BUTTON')
        return false;
      const buttons = Array.from(
        this.actions.querySelectorAll<HTMLButtonElement>('button:enabled'),
      );
      const index = buttons.findIndex((button) => button === focused);
      const delta = key === 'ArrowUp' ? -1 : 1;
      buttons[(index + delta + buttons.length) % buttons.length]?.focus();
      return true;
    }
    if (this.panel) return false;
    const pan: Record<string, UnitPosition> = {
      ArrowLeft: { x: -BATTLE_CELL, y: 0 },
      ArrowRight: { x: BATTLE_CELL, y: 0 },
      ArrowUp: { x: 0, y: -BATTLE_CELL },
      ArrowDown: { x: 0, y: BATTLE_CELL },
    };
    const delta = pan[key];
    if (delta) {
      this.board.panBy(delta);
      this.hover();
      this.sync();
      return true;
    }
    const commands: Record<string, string> = {
      m: 'overview',
      v: 'objective',
      u: 'status',
      t: 'terrain',
      w: 'wait',
      e: 'end-phase',
    };
    const normalized = key.toLowerCase();
    const command = commands[normalized];
    if (command) {
      const option = this.element.querySelector<HTMLButtonElement>(
        `[data-battle-command="${command}"]:enabled`,
      );
      if (!repeat) option?.click();
      return !!option;
    }
    if (normalized === 'n' && !this.turn.selection) {
      if (!repeat) this.nextUnit();
      return true;
    }
    if (key === '5' || key === '6') {
      if (!repeat) {
        if (key === '5') this.settings.showHealth = !this.settings.showHealth;
        else this.settings.showStatus = !this.settings.showStatus;
        this.paintOverlay();
      }
      return true;
    }
    return false;
  }

  private nextUnit(): void {
    const units = this.snapshot.units.filter(
      ({ slot, kind, moved }) =>
        slot < 60 &&
        kind === 0 &&
        !moved &&
        this.turn.selectable.includes(slot),
    );
    if (!units.length) {
      this.choose('no-units');
      return;
    }
    const index = units.findIndex(({ slot }) => slot === this.inspected?.slot);
    const unit = units[(index + 1) % units.length];
    this.closeSystemMenu();
    this.inspected = unit;
    this.board.centerOn(unit.cell);
    this.hover(unit.cell);
    this.sync();
  }

  private cellKey({ x, y }: UnitPosition): string {
    return `${x},${y}`;
  }

  private send(command: BattleTurnCommand): boolean {
    return !this.closed && this.submit(command);
  }

  private choose(panel: Panel): void {
    this.panel = panel;
    this.paint();
    this.actions
      .querySelector<HTMLElement>('[data-battle-setting], button:enabled')
      ?.focus({ preventScroll: true });
  }

  private aim(target: BattleTarget): void {
    this.panel = undefined;
    this.target = target;
    this.paint();
    this.actions
      .querySelector<HTMLButtonElement>('button')
      ?.focus({ preventScroll: true });
  }

  private closeSystemMenu(): void {
    if (this.panel !== 'system-menu') return;
    this.cancel();
  }

  private systemMenu(): HTMLElement {
    const menu = document.createElement('div');
    menu.dataset.battleSystemMenu = '';
    const open = (action: () => void) => () => {
      this.closeSystemMenu();
      action();
    };
    const options: ReadonlyArray<readonly [string, string, (() => void)?]> = [
      ['end-phase', '結束回合', () => this.choose('end-phase')],
      ['next-unit', '檢索未行動部隊', () => this.nextUnit()],
      ['roster', '武將一覽', open(() => this.controls.party('roster'))],
      [
        'inventory',
        '持有道具一覽',
        open(() => this.controls.party('inventory')),
      ],
      ['history', '歷史情報', open(() => this.controls.history())],
      [
        'objective',
        INFORMATION_LABELS.objective,
        () => this.choose('objective'),
      ],
      [
        'overview',
        '戰場縮小圖',
        open(() => {
          if (!this.overview.open) this.overview.toggle();
        }),
      ],
      ['settings', '環境設定', () => this.choose('settings')],
      ['save', '保存', open(() => this.controls.slots('save'))],
      ['load', '讀取', open(() => this.controls.slots('load'))],
      ['return-title', '返回標題', () => this.controls.returnToTitle()],
    ];
    for (const [id, label, action] of options) {
      const option = document.createElement('button');
      option.type = 'button';
      option.textContent = label;
      option.dataset.battleSystemCommand = id;
      option.disabled = !action;
      if (action) option.onclick = action;
      menu.append(option);
    }
    return menu;
  }

  private environmentSettings(): HTMLElement {
    const panel = document.createElement('div');
    panel.dataset.battlePanel = 'settings';
    const title = document.createElement('p');
    title.textContent = '環境設定';
    panel.append(title);
    for (const [id, label, checked, change] of [
      [
        'show-health',
        '顯示生命條',
        this.settings.showHealth,
        (enabled: boolean) => {
          this.settings.showHealth = enabled;
          this.paintOverlay();
        },
      ],
      [
        'show-status',
        '顯示增減益狀態',
        this.settings.showStatus,
        (enabled: boolean) => {
          this.settings.showStatus = enabled;
          this.paintOverlay();
        },
      ],
      [
        'fast-forward',
        '快進戰鬥',
        this.controls.fastForward(),
        this.controls.setFastForward,
      ],
    ] as const) {
      const field = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.battleSetting = id;
      checkbox.checked = checked;
      checkbox.onchange = () => change(checkbox.checked);
      field.append(checkbox, label);
      panel.append(field);
    }
    const data = this.data;
    if (data) {
      for (const [id, label, names, value, change] of [
        [
          'text-speed',
          '文字速度',
          ['即時', '快速', '普通'],
          data.textSpeed(),
          data.setTextSpeed,
        ],
        [
          'move-speed',
          '部隊移動速度',
          ['快速', '普通', '緩慢'],
          data.moveSpeed(),
          data.setMoveSpeed,
        ],
      ] as const) {
        const field = document.createElement('label');
        const select = document.createElement('select');
        select.dataset.battleSetting = id;
        for (const [index, name] of names.entries()) {
          const option = document.createElement('option');
          option.value = String(index);
          option.textContent = name;
          select.append(option);
        }
        select.value = String(value);
        select.onchange = () => change(Number(select.value));
        field.append(label, select);
        panel.append(field);
      }
    }
    return panel;
  }

  private paint(): void {
    const selection = this.turn.selection;
    const choosingDestination =
      battleHudMode(this.turn) === 'move' && !this.panel;
    this.cells = this.panel ? [] : battleTargetCells(this.turn, this.target);
    this.actions.replaceChildren();
    this.actions.toggleAttribute(
      'data-battle-ability-menu',
      this.panel === 'strategies' ||
        this.panel === 'items' ||
        (this.panel === 'skills' && !selection?.skills?.sealed),
    );
    this.actions.style.display = choosingDestination ? 'none' : '';
    this.overview.element.inert = !!this.panel;
    this.controls.dialogChanged(!!this.panel);
    for (const option of this.tools.querySelectorAll('button'))
      option.disabled = !!this.panel;
    this.actions.dataset.mode = this.panel
      ? 'dialog'
      : this.target
        ? 'target'
        : 'menu';
    if (this.panel) {
      this.actions.setAttribute('role', 'dialog');
      this.actions.setAttribute('aria-modal', 'true');
    } else {
      this.actions.removeAttribute('role');
      this.actions.removeAttribute('aria-modal');
    }
    const back = button(
      this.panel === 'end-phase' ? '否' : '取消',
      'back',
      () => this.cancel(),
    );
    if (this.panel === 'system-menu') {
      this.actions.append(this.systemMenu(), back);
    } else if (this.panel === 'settings') {
      this.actions.append(this.environmentSettings(), back);
    } else if (this.panel === 'no-units') {
      const message = document.createElement('p');
      message.dataset.battlePanel = 'no-units';
      message.textContent = '沒有可以行動的部隊。';
      back.textContent = '確定';
      this.actions.append(message, back);
    } else if (
      this.panel === 'objective' ||
      this.panel === 'status' ||
      this.panel === 'terrain'
    ) {
      this.actions.append(this.information(this.panel), back);
    } else if (this.panel === 'end-phase') {
      const prompt = document.createElement('p');
      prompt.textContent = '結束所有部隊的命令嗎？';
      this.actions.append(
        prompt,
        button('是', 'confirm-end-phase', () =>
          this.send({ kind: 'end-phase' }),
        ),
        back,
      );
    } else if (this.panel === 'strategies' || this.panel === 'items') {
      const title = document.createElement('p');
      title.textContent =
        this.panel === 'strategies'
          ? `策略\u3000（ＭＰ ${this.selected?.mp ?? 0}）`
          : '道具';
      const list = document.createElement('div');
      list.dataset.battleChoices = '';
      for (const choice of this.panel === 'strategies'
        ? (selection?.strategies ?? [])
        : (selection?.items ?? [])) {
        if ('strategy' in choice) {
          const { strategy, pick, mpCost, menuBlock, situationBlock } = choice;
          const option = button(
            `${strategy.name}\u3000${mpCost}`,
            'choose-strategy',
            () => {
              if (situationBlock) return;
              if (pick === 'none')
                this.send({ kind: 'strategy', id: strategy.id });
              else this.aim({ kind: 'strategy', id: strategy.id });
            },
          );
          option.dataset.battleStrategy = String(strategy.id);
          option.disabled = !!menuBlock;
          list.append(option);
        } else {
          const { id, count } = choice;
          const option = button(
            `${this.data?.itemName(id) || id}\u3000×${count}`,
            'choose-item',
            () => this.aim({ kind: 'item', id }),
          );
          option.dataset.battleItem = String(id);
          list.append(option);
        }
      }
      this.actions.append(title, list, back);
      this.placeAbilityMenu(title, list);
    } else if (this.panel === 'exchange' || this.panel === 'skills') {
      const title = document.createElement('p');
      const list = document.createElement('div');
      list.dataset.battleChoices = '';
      if (this.panel === 'exchange') {
        title.textContent = '交換';
        for (const { id, cells } of selection?.exchange ?? []) {
          const option = button(EXCHANGE_LABELS[id], 'choose-exchange', () =>
            this.aim({ kind: 'exchange', id }),
          );
          option.dataset.battleEquipment = String(id);
          option.disabled = !cells.length;
          list.append(option);
        }
      } else {
        title.textContent = selection?.skills?.sealed
          ? '禁咒期間無法使用必殺'
          : `必杀\u3000（气 ${this.selected?.morale ?? 0}）`;
        for (const { id, name, cost, affordable } of selection?.skills
          ?.choices ?? []) {
          const option = button(`${name}\u3000${cost}`, 'choose-skill', () =>
            this.aim({ kind: 'skill', id }),
          );
          option.dataset.battleSkill = String(id);
          option.disabled = !affordable;
          list.append(option);
        }
      }
      this.actions.append(title, list, back);
      if (this.panel === 'skills' && !selection?.skills?.sealed)
        this.placeAbilityMenu(title, list);
    } else if (this.target) {
      const title = document.createElement('span');
      if (this.target.kind === 'attack') title.textContent = '選擇攻擊目標';
      else if (this.target.kind === 'siege') title.textContent = '選擇圍攻目標';
      else if (this.target.kind === 'exchange')
        title.textContent = '選擇交換部隊';
      else if (this.target.kind === 'skill')
        title.textContent = this.cells.length
          ? '選擇必殺目標'
          : '範圍內沒有可攻擊的部隊';
      else title.textContent = '選擇目標';
      this.actions.append(title, back);
    } else if (!selection) {
      this.actions.append(
        button('結束回合', 'end-phase', () => this.choose('end-phase')),
      );
    } else if (!choosingDestination) {
      if (selection.mode === 'action') {
        const attack = button('攻擊', 'attack', () =>
          this.aim({ kind: 'attack' }),
        );
        const strategies = button('策略', 'strategy', () =>
          this.choose('strategies'),
        );
        const items = button('道具', 'item', () => this.choose('items'));
        const exchange = button('交換', 'exchange', () =>
          this.choose('exchange'),
        );
        const siege = button('圍攻', 'siege', () =>
          this.aim({ kind: 'siege' }),
        );
        const skill = button('必殺', 'skill', () => {
          if (selection.skills?.family) this.send({ kind: 'skill' });
          else this.choose('skills');
        });
        attack.disabled = !selection.attackCells.length;
        strategies.disabled = !selection.strategies?.length;
        items.disabled = !selection.items?.length;
        exchange.disabled = !selection.exchange;
        siege.disabled = !selection.siegeCells?.length;
        skill.disabled = !selection.skills;
        this.actions.append(attack, strategies, items, exchange, siege, skill);
      } else {
        const title = document.createElement('p');
        title.textContent =
          selection.mode === 'strategy-attack'
            ? '選擇攻擊目標'
            : selection.mode === 'extra-move'
              ? '再次移動'
              : '選擇移動位置';
        this.actions.append(title);
      }
      if (selection.mode !== 'strategy-attack')
        this.actions.append(
          button(
            selection.mode === 'action' ? '待命' : '留在原地',
            'wait',
            () => this.send({ kind: 'wait' }),
          ),
        );
      const cancel =
        selection.mode === 'action' && this.selected?.moved ? 'undo' : 'cancel';
      this.actions.append(
        button(cancel === 'undo' ? '撤銷移動' : '取消', cancel, () =>
          this.cancel(),
        ),
      );
    }
    this.sync();
    this.paintDetail();
  }

  private placeAbilityMenu(title: HTMLElement, list: HTMLElement): void {
    const context = document.createElement('canvas').getContext('2d');
    const options = Array.from(list.querySelectorAll('button'));
    const firstEnabled = options.findIndex((option) => !option.disabled);
    if (context) context.font = getComputedStyle(this.actions).font;
    const width = Math.max(
      0,
      ...[title, ...options].map(
        ({ textContent }) => context?.measureText(textContent ?? '').width ?? 0,
      ),
    );
    const box = battleAbilityMenuLayout(
      options.length,
      width,
      firstEnabled < 0 ? options.length - 1 : firstEnabled,
    );
    this.actions.style.setProperty('--battle-ability-width', `${box.width}px`);
    this.actions.style.setProperty(
      '--battle-ability-height',
      `${box.height}px`,
    );
    list.style.top = `${box.rowTop}px`;
    list.style.height = `${box.listHeight}px`;
    list.scrollTop = box.scrollTop;
    if (this.loadsAbilityBackdrop) return;
    this.loadsAbilityBackdrop = true;
    void this.media
      .texture('gfx/ui/mark/01.png')
      .then((lease) => {
        try {
          if (this.closed) return;
          const tile = document.createElement('canvas');
          tile.width = tile.height = 48;
          tile.getContext('2d')?.drawImage(lease.value, 0, 0, 48, 48);
          this.actions.style.setProperty(
            '--battle-ability-pattern',
            `url("${tile.toDataURL()}")`,
          );
        } finally {
          lease.release();
        }
      })
      .catch(() => undefined);
  }

  private information(panel: Information): HTMLElement {
    const information = document.createElement('div');
    information.dataset.battlePanel = panel;
    const title = document.createElement('p');
    title.textContent = INFORMATION_LABELS[panel];
    const content = document.createElement('p');
    if (panel === 'objective') {
      const { objective, roundLimit } = this.snapshot;
      const limit = roundLimit ? `回合限制：${roundLimit} 回合` : '';
      content.textContent = [objective || '目前無法顯示', limit]
        .filter(Boolean)
        .join('\n');
    } else {
      const reference =
        this.selected ??
        this.inspected ??
        this.snapshot.units.find(
          ({ slot }) => slot === this.turn.selectable[0],
        );
      const cell = this.hoverCell ?? this.lastCell ?? reference?.cell;
      const occupant = cell && this.units.get(this.cellKey(cell));
      const unit = occupant ?? reference;
      if (panel === 'terrain') {
        content.textContent =
          (cell && this.terrainText(cell, occupant)) ||
          '將游標移至戰場上的地格';
      } else if (unit) {
        const name =
          this.data?.sortiePerson(unit.person)?.name || String(unit.person);
        const action = unit.spent ? '已行動' : unit.moved ? '已移動' : '待命';
        const morale = unit.morale == null ? '' : `\u3000氣 ${unit.morale}/255`;
        content.textContent = [
          `${name}\u3000${unit.friendly ? '友軍' : '敵軍'}\u3000${action}`,
          `兵 ${unit.hp}/${unit.maxHp}\u3000策 ${unit.mp}/${unit.maxMp}${morale}`,
          conditions(unit),
          this.terrainText(unit.cell, unit),
        ]
          .filter(Boolean)
          .join('\n');
      } else {
        content.textContent = '將游標移至戰場上的部隊';
      }
    }
    information.append(title, content);
    return information;
  }

  private terrainText(cell: UnitPosition, unit?: BattleBoardUnit): string {
    const id = this.snapshot.terrain[cell.y * this.snapshot.map.width + cell.x];
    if (id === undefined || id === 0xff) return '';
    const name = this.snapshot.terrainNames[id] || `地形 ${id}`;
    const recovery = terrainRecovery(id);
    return [
      name,
      unit?.terrainEffect !== undefined && `地形適性 ${unit.terrainEffect}%`,
      recovery > 0 && `恢復 ${recovery}%`,
    ]
      .filter(Boolean)
      .join('\u3000');
  }

  private paintTerrain(): void {
    const cell = this.hoverCell;
    const text = cell && !this.hovered && this.terrainText(cell);
    this.terrain.hidden = !text || this.detail.hidden === false;
    if (!cell || !text) return;
    this.terrain.textContent = text;
    this.terrain.dataset.battleTerrain = this.cellKey(cell);
    this.terrain.dataset.side =
      this.board.cellOrigin(cell).x + BATTLE_CELL / 2 > BATTLE_VIEW.width / 2
        ? 'left'
        : 'right';
  }

  private paintOverlay(): void {
    const kind =
      this.target?.kind ??
      (this.turn.selection?.mode === 'strategy-attack' ? 'attack' : 'move');
    const fragment = document.createDocumentFragment();
    const marker = (cell: UnitPosition) => {
      const at = this.board.cellOrigin(cell);
      if (
        at.x <= -BATTLE_CELL ||
        at.y <= -BATTLE_CELL ||
        at.x >= BATTLE_VIEW.width ||
        at.y >= BATTLE_VIEW.height
      )
        return;
      const element = document.createElement('span');
      position(element, at);
      element.dataset.battleCell = this.cellKey(cell);
      fragment.append(element);
      return element;
    };
    const occupants = new Map(
      this.turn.selection?.attackOccupants?.map(({ cell, slot }) => [
        this.cellKey(cell),
        slot,
      ]),
    );
    for (const cell of this.cells) {
      const element = marker(cell);
      if (!element) continue;
      element.dataset.battleHighlight = kind;
      const slot =
        kind === 'attack' ? occupants.get(this.cellKey(cell)) : undefined;
      if (slot !== undefined)
        element.dataset.battleAttackOccupant = String(slot);
    }
    for (const unit of this.snapshot.units) {
      const selectable = this.turn.selectable.includes(unit.slot);
      const element = marker(unit.cell);
      if (!element) continue;
      element.dataset.battleUnit = String(unit.slot);
      if (selectable) element.dataset.battleSelectable = '';
      if (unit === this.selected) element.dataset.battleHighlight = 'selected';
      if (unit.overviewVisible && this.settings.showHealth) {
        const hp = document.createElement('progress');
        hp.dataset.battleUnitHp = '';
        hp.max = Math.max(1, unit.maxHp);
        hp.value = unit.hp;
        element.append(hp);
      }
      if (unit.overviewVisible && this.settings.showStatus) {
        const text = conditions(unit);
        if (text) {
          const status = document.createElement('small');
          status.dataset.battleUnitStatus = '';
          status.textContent = text;
          element.append(status);
        }
      }
    }
    this.overlay.replaceChildren(fragment);
  }

  private placeActions(): void {
    if (
      this.panel ||
      this.target ||
      !this.selected ||
      battleHudMode(this.turn) === 'move'
    ) {
      this.actions.style.removeProperty('left');
      this.actions.style.removeProperty('top');
      return;
    }
    position(
      this.actions,
      battleActionMenuPosition(
        this.board.cellOrigin(this.selected.cell),
        this.actions.offsetWidth,
        this.actions.offsetHeight,
      ),
    );
  }

  private paintDetail(): void {
    const unit = this.hovered ?? this.selected ?? this.inspected;
    if (unit === this.detailed) return;
    this.detailed = unit;
    this.detail.hidden = !unit;
    this.detail.replaceChildren();
    if (!unit) return;
    this.detail.dataset.battleDetail = String(unit.slot);
    const identity = this.data?.sortiePerson(unit.person);
    const name = document.createElement('strong');
    name.textContent = identity?.name || String(unit.person);
    name.dataset.battleSide = String(unit.kind);
    const job = document.createElement('span');
    job.textContent = identity
      ? `${identity.className} Lv ${identity.level}`
      : '';
    const lines = document.createElement('div');
    const heading = document.createElement('div');
    heading.dataset.battleIdentity = '';
    heading.append(name, job);
    lines.append(
      heading,
      resourceBar('兵', unit.hp, unit.maxHp, 'hp'),
      resourceBar('策', unit.mp, unit.maxMp, 'mp'),
    );
    if (unit.morale != null)
      lines.append(resourceBar('氣', unit.morale, 255, 'morale'));
    const terrain = document.createElement('small');
    terrain.dataset.battleTerrainDetail = '';
    terrain.textContent = this.terrainText(unit.cell, unit);
    lines.append(terrain);
    const status = conditions(unit);
    if (status) {
      const condition = document.createElement('small');
      condition.dataset.battleStatus = '';
      condition.textContent = status;
      lines.append(condition);
    }
    if (unit.spent) {
      const spent = document.createElement('small');
      spent.textContent = '已行動';
      lines.append(spent);
    }
    this.detail.append(lines);
    this.placeDetail();
    const file = this.data?.portrait(unit.person).resource;
    if (!file) return;
    const portrait = document.createElement('canvas');
    portrait.width = portrait.height = 80;
    this.detail.prepend(portrait);
    void this.media
      .texture(file)
      .then((lease) => {
        try {
          if (!this.closed && portrait.isConnected) {
            const context = portrait.getContext('2d');
            if (context) {
              context.imageSmoothingEnabled = false;
              context.drawImage(lease.value, 0, 0, 80, 80);
            }
          }
        } finally {
          lease.release();
        }
      })
      .catch(() => undefined);
  }

  private placeDetail(): void {
    if (!this.detailed) return;
    this.detail.dataset.side =
      this.board.cellOrigin(this.detailed.cell).x + BATTLE_CELL / 2 >
      BATTLE_VIEW.width / 2
        ? 'left'
        : 'right';
  }
}
