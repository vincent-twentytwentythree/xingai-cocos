import {
  _decorator,
  BlockInputEvents,
  Component,
  Node,
  Prefab,
  ResolutionPolicy,
  UITransform,
  view,
} from 'cc';
import { AudioCues } from '../../adapters/audio/cues';
import {
  loadAudio,
  loadJson,
  loadPrefab,
  loadSprite,
} from '../../adapters/cocos/resources';
import { fitWebDesktop } from '../../adapters/cocos/viewport';
import { CocosSlotStorage } from '../../adapters/storage/cocos-storage';
import { SaveSlots } from '../../application/save-slots';
import type { SaveSlot } from '../../application/save-slots';
import { validateRewards } from '../../core/inventory/progression';
import { GameSession } from '../../application/session';
import type { SessionView, Update } from '../../application/session';
import type { BattleCommand } from '../../core/battle/engine';
import { sameCell, statsFor } from '../../core/battle/rules';
import { loadCatalog } from '../../core/model/catalog';
import type { BattleUnit, Cell } from '../../core/model/types';
import { byId } from '../../core/model/validation';
import { validateScript } from '../../core/narrative/script';
import { BattleBoard } from '../components/board';
import { coast } from '../components/coast';
import {
  button,
  colors,
  empty,
  label,
  nodeAt,
  plate,
} from '../components/widgets';
import type { Frame } from '../components/widgets';

type Panel = 'bag' | 'save' | 'settings';

@_decorator.ccclass('RelayGame')
export class RelayGame extends Component {
  private session: GameSession | null = null;
  private controls: Prefab | null = null;
  private board: BattleBoard | null = null;
  private audio: AudioCues | null = null;
  private background: Node | null = null;
  private ui: Node | null = null;
  private current: SessionView | null = null;
  private panel: Panel | null = null;
  private selected = '';
  private skill = '';
  private muted = false;
  private fast = false;
  private busy = false;
  private active = false;
  private error = '';
  private slotNotice = '';
  private releaseViewport: (() => void) | null = null;

  protected onEnable(): void {
    this.active = true;
    this.releaseViewport = fitWebDesktop();
    view.setDesignResolutionSize(1280, 720, ResolutionPolicy.FIXED_HEIGHT);
    this.node.on(Node.EventType.SIZE_CHANGED, this.resize, this);
    void this.initialize();
  }

  protected onDisable(): void {
    this.active = false;
    this.releaseViewport?.();
    this.releaseViewport = null;
    this.unscheduleAllCallbacks();
    this.node.targetOff(this);
    this.audio?.stop();
    if (this.audio?.node.isValid) this.audio.node.destroy();
    this.board?.dispose();
    this.ui?.destroy();
    this.background?.destroy();
    this.board = null;
    this.audio = null;
    this.ui = null;
    this.background = null;
    this.current = null;
    this.session = null;
    this.controls = null;
    this.busy = false;
    this.panel = null;
    this.selected = '';
    this.skill = '';
  }

  private lifetime = 0;

  private async initialize(): Promise<void> {
    const lifetime = ++this.lifetime;
    const origin = { x: 0, y: 0, width: 1, height: 1 };
    this.background = nodeAt(this.node, 'Coast background', origin);
    this.ui = nodeAt(this.node, 'Signal Bridge interface', origin);
    this.render();
    try {
      const [
        catalog,
        story,
        rewards,
        controls,
        keeper,
        ally,
        drone,
        move,
        attack,
        signal,
      ] = await Promise.all([
        loadCatalog({ read: loadJson }, 'data/relay-catalog'),
        loadJson('data/relay-story'),
        loadJson('data/relay-rewards'),
        loadPrefab('prefabs/Control'),
        loadSprite('textures/keeper'),
        loadSprite('textures/ally'),
        loadSprite('textures/drone'),
        loadAudio('audio/move'),
        loadAudio('audio/attack'),
        loadAudio('audio/signal'),
      ]);
      if (!this.active || lifetime !== this.lifetime) return;
      this.controls = controls;
      this.session = new GameSession(
        {
          catalog,
          script: validateScript(story),
          rewards: validateRewards(rewards, catalog),
          seed: 42,
          start: {
            scene: 'dock',
            party: ['mara'],
            inventory: {
              stacks: [
                { id: 'pike', quantity: 1 },
                { id: 'coat', quantity: 1 },
              ],
            },
          },
        },
        new SaveSlots(new CocosSlotStorage()),
      );
      this.board = new BattleBoard(
        this.node,
        catalog,
        { player: keeper, ally, enemy: drone },
        (cell) => this.cell(cell),
      );
      this.board.surface.setSiblingIndex(
        this.ui ? this.ui.getSiblingIndex() : 1,
      );
      this.audio = new AudioCues(nodeAt(this.node, 'Audio cues', origin), {
        move,
        attack,
        signal,
      });
      this.audio.setEnabled(!this.muted);
      this.current = this.session.view();
      this.render();
    } catch (error) {
      if (this.active && lifetime === this.lifetime) {
        this.error = error instanceof Error ? error.message : String(error);
        this.render();
      }
    }
  }

  private resize(): void {
    if (!this.busy) this.render();
  }

  private apply(update: Update, animate = false): void {
    this.error = update.error ?? '';
    this.audio?.play(update.events);
    const delay =
      animate && !this.fast ? (this.board?.animate(update.events) ?? 0) : 0;
    const next = () => {
      this.busy = false;
      this.current = update.view;
      if (this.current.mode !== 'battle') this.skill = '';
      this.render();
      if (
        this.current.mode === 'battle' &&
        this.current.state?.battle?.faction !== 'player'
      ) {
        this.scheduleOnce(this.runAI, this.fast ? 0 : 0.12);
      }
    };
    if (delay > 0) {
      this.busy = true;
      this.scheduleOnce(next, delay);
    } else next();
  }

  private runAI(): void {
    if (
      !this.session ||
      this.busy ||
      this.panel ||
      this.current?.mode !== 'battle' ||
      this.current.state?.battle?.faction === 'player'
    )
      return;
    const update = this.session.advanceAI();
    if (update.error) {
      this.error = update.error;
      this.render();
      return;
    }
    this.apply(update, true);
  }

  private perform(action: BattleCommand): void {
    if (!this.session || this.busy || this.panel) return;
    this.apply(this.session.command(action), true);
  }

  private cell(cell: Cell): void {
    const battle = this.current?.state?.battle;
    if (
      !battle ||
      this.busy ||
      this.panel ||
      this.current?.mode !== 'battle' ||
      battle.faction !== 'player'
    )
      return;
    const occupant = battle.units.find(
      (unit) => unit.hp > 0 && sameCell(unit.cell, cell),
    );
    const choices = this.current.actions;
    const target =
      occupant &&
      choices.find(
        (action) =>
          action.type === 'skill' &&
          action.unit === this.selected &&
          action.skill === this.skill &&
          action.target === occupant.id,
      );
    if (target) {
      this.skill = '';
      this.perform(target);
      return;
    }
    const attack =
      !this.skill &&
      occupant &&
      occupant.faction === 'enemy' &&
      choices.find(
        (action) =>
          action.type === 'attack' &&
          action.unit === this.selected &&
          action.target === occupant.id,
      );
    const move =
      !this.skill &&
      !occupant &&
      choices.find(
        (action) =>
          action.type === 'move' &&
          action.unit === this.selected &&
          sameCell(action.to, cell),
      );
    const action = attack || move;
    if (action) this.perform(action);
    else if (occupant) {
      this.selected = occupant.id;
      this.skill = '';
      this.render();
    }
  }

  private showPanel(panel: Panel | null): void {
    if (this.busy) return;
    this.panel = panel;
    this.slotNotice = '';
    this.render();
    if (panel === 'save' && this.session) {
      void this.session.autosaveStatus().then((failure) => {
        if (failure && this.panel === 'save' && !this.busy) {
          this.slotNotice = failure;
          this.render();
        }
      });
    }
    if (!panel) this.runAI();
  }

  private render(): void {
    const background = this.background;
    const ui = this.ui;
    if (!background || !ui) return;
    empty(background);
    empty(ui);
    const size = this.node.getComponent(UITransform)?.contentSize;
    const w = size?.width || 1280;
    const h = size?.height || 720;
    const area = { x: 0, y: 0, width: w, height: h };
    plate(background, 'Ocean surface', area, colors.deep);
    const active = this.current;
    if (!active || !this.session || !this.controls) {
      label(
        ui,
        'Load status',
        this.error || 'Opening Signal Bridge…',
        { ...area, width: w - 32 },
        20,
        colors.text,
        true,
        true,
      );
      return;
    }
    const compact = w < 820;
    const margin = compact ? 18 : 34;
    const headerY = h / 2 - 38;
    label(
      ui,
      'Game name',
      'SIGNAL BRIDGE',
      { x: -w / 2 + margin + 76, y: headerY, width: 152, height: 36 },
      18,
      colors.brass,
    );
    this.control(
      ui,
      'Settings',
      'Settings',
      { x: w / 2 - margin - 42, y: headerY, width: 84, height: 34 },
      () => this.showPanel('settings'),
    );
    this.control(
      ui,
      'Save and load',
      'Save / Load',
      { x: w / 2 - margin - 132, y: headerY, width: 88, height: 34 },
      () => this.showPanel('save'),
    );

    if (active.mode === 'battle' || active.mode === 'result')
      this.renderBattle(ui, area, margin, compact, active);
    else {
      this.board?.render(area, null, [], undefined);
      if (active.mode === 'menu' || active.mode === 'complete')
        this.renderMenu(ui, area, compact, active.mode === 'complete');
      else this.renderStory(ui, area, compact, active);
    }
    if (this.panel) this.renderPanel(ui, area, active);
    if (this.error) {
      label(
        ui,
        'Action feedback',
        this.error,
        { x: 0, y: -h / 2 + 18, width: w - margin * 2, height: 30 },
        15,
        colors.red,
        true,
      );
    }
  }

  private control(
    parent: Node,
    name: string,
    text: string,
    frame: Frame,
    action: () => void,
    style: 'primary' | 'quiet' | 'active' = 'quiet',
    disabled = false,
  ): void {
    if (this.controls)
      button(this.controls, parent, name, text, frame, action, style, disabled);
  }

  private renderMenu(
    ui: Node,
    area: Frame,
    compact: boolean,
    complete: boolean,
  ): void {
    const heroW = compact ? area.width - 36 : Math.min(area.width * 0.54, 740);
    const heroX = compact ? 0 : (area.width - heroW) / 2 - 45;
    const heroY = compact ? 115 : -20;
    coast(
      ui,
      { x: heroX, y: heroY, width: heroW, height: compact ? 240 : 490 },
      complete,
    );
    const w = compact
      ? area.width - 52
      : Math.min(440, area.width - heroW - 105);
    const x = compact ? 0 : -area.width / 2 + 55 + w / 2;
    const y = compact ? -106 : 45;
    label(
      ui,
      'Title',
      complete ? 'The beacon holds' : 'Signal\nBridge',
      { x, y, width: w, height: compact ? 108 : 190 },
      compact ? 49 : 75,
      colors.text,
      compact,
      true,
    );
    label(
      ui,
      'Premise',
      complete
        ? 'The island has its light again.'
        : 'Guide Mara and Rook across the tidal crossing and restore the island beacon.',
      { x, y: y - (compact ? 86 : 134), width: w, height: 72 },
      20,
      colors.muted,
      compact,
      true,
    );
    this.control(
      ui,
      'Start expedition',
      complete ? 'Start a new expedition' : 'Start expedition',
      {
        x: compact ? 0 : x - w / 2 + 107,
        y: y - (compact ? 160 : 211),
        width: 214,
        height: 48,
      },
      () => {
        if (this.session) {
          this.selected = '';
          this.apply(this.session.start());
        }
      },
      'primary',
    );
  }

  private renderStory(
    ui: Node,
    area: Frame,
    compact: boolean,
    active: SessionView,
  ): void {
    const req = active.request;
    if (!req) return;
    const w = Math.min(area.width - 36, 800);
    const story = active.state?.scenario;
    const tower = story?.scene === 'tower';
    coast(ui, { x: 0, y: 96, width: w, height: 302 }, tower);
    const actor = story?.actors.mara;
    if (actor && !tower) {
      label(
        ui,
        'Mara position',
        '◆ Mara',
        {
          x: -w / 3 + (actor.x * w) / 10,
          y: 49 - actor.y * 17,
          width: 84,
          height: 26,
        },
        15,
        colors.brass,
      );
    }
    const box = plate(
      ui,
      'Dialogue panel',
      { x: 0, y: -174, width: w, height: 226 },
      colors.surface,
      colors.stroke,
    );
    const body =
      req.op === 'say'
        ? req.text
        : req.op === 'choose'
          ? req.prompt
          : req.op === 'move'
            ? 'Mara heads for the tidal crossing.'
            : req.op === 'scene'
              ? req.scene === 'tower'
                ? 'The tower lantern is within reach.'
                : 'The bridge gate is ahead.'
              : req.op === 'wait'
                ? 'The gate is ready. Open it when the company is in position.'
                : 'Recover the relay coil for the lighthouse.';
    const heading =
      req.op === 'say' ? req.speaker : tower ? 'Beacon tower' : 'Tidal landing';
    label(
      box,
      'Speaker',
      heading,
      { x: 0, y: 80, width: w - 36, height: 28 },
      19,
      colors.brass,
    );
    label(
      box,
      'Dialogue text',
      body,
      { x: 0, y: 29, width: w - 36, height: 66 },
      compact ? 19 : 22,
      colors.text,
      false,
      true,
    );
    const send = (option?: string) => {
      if (!this.session || this.busy) return;
      const token = req.token;
      this.apply(
        this.session.respond(
          option
            ? { kind: 'option', token, option }
            : req.op === 'wait'
              ? { kind: 'event', token, event: req.event }
              : { kind: 'confirm', token },
        ),
      );
    };
    if (req.op === 'choose') {
      const width =
        req.options.length > 2 ? w - 36 : Math.min((w - 52) / 2, 270);
      req.options.forEach((option, index) =>
        this.control(
          box,
          'Choice ' + option.id,
          option.label,
          {
            x: (index - (req.options.length - 1) / 2) * (width + 10),
            y: -59,
            width,
            height: 42,
          },
          () => send(option.id),
          'primary',
        ),
      );
    } else {
      this.control(
        box,
        'Continue story',
        req.op === 'wait'
          ? 'Open gate'
          : req.op === 'reward'
            ? 'Collect relay coil'
            : 'Continue',
        { x: w / 2 - 108, y: -59, width: 181, height: 42 },
        () => send(),
        'primary',
      );
    }
    this.control(
      ui,
      'Inventory',
      'Inventory',
      { x: 0, y: -area.height / 2 + 45, width: 144, height: 37 },
      () => this.showPanel('bag'),
    );
  }

  private renderBattle(
    ui: Node,
    area: Frame,
    margin: number,
    compact: boolean,
    active: SessionView,
  ): void {
    const battle = active.state?.battle;
    if (!battle || !this.session || !active.state) return;
    const panelW = compact ? area.width - margin * 2 : 315;
    const boardW = compact
      ? area.width - margin * 2
      : area.width - panelW - margin * 3;
    const boardH = compact ? 290 : area.height - 158;
    const boardX = compact ? 0 : -area.width / 2 + margin + boardW / 2;
    const boardY = compact ? 81 : -18;
    const map = byId(
      this.session.campaign.catalog.maps,
      battle.mapId,
      'view.map',
    );
    const focus = battle.units.find(
      (unit) => unit.id === this.selected && unit.hp > 0,
    );
    const actions = active.actions.filter(
      (action) => 'unit' in action && action.unit === focus?.id,
    );
    const targets: Cell[] = [];
    for (const action of actions) {
      if (!this.skill && action.type === 'move') targets.push(action.to);
      if (
        (!this.skill && action.type === 'attack') ||
        (action.type === 'skill' && action.skill === this.skill)
      ) {
        const unit = battle.units.find((unit) => unit.id === action.target);
        if (unit) targets.push(unit.cell);
      }
    }
    this.board?.render(
      { x: boardX, y: boardY, width: boardW, height: boardH },
      battle,
      targets,
      focus?.cell,
    );
    label(
      ui,
      'Battle heading',
      map.name + '  /  Round ' + battle.round,
      { x: boardX, y: area.height / 2 - 84, width: boardW, height: 30 },
      21,
      colors.text,
      compact,
    );
    const panelHeight = compact ? 229 : area.height - 158;
    const panel = plate(
      ui,
      'Battle HUD',
      {
        x: compact ? 0 : area.width / 2 - margin - panelW / 2,
        y: compact ? -182 : -18,
        width: panelW,
        height: panelHeight,
      },
      colors.surface,
      colors.stroke,
    );
    const title =
      battle.faction === 'player'
        ? 'Your turn'
        : battle.faction === 'ally'
          ? 'Rook’s turn'
          : 'Storm scouts';
    const top = panelHeight / 2 - 25;
    label(
      panel,
      'Faction',
      title,
      { x: 0, y: top, width: panelW - 32, height: 29 },
      22,
      colors.brass,
    );
    if (focus) this.unitDetails(panel, panelW, top, active, focus, actions);
    else
      label(
        panel,
        'Battle instructions',
        'Select a unit. Tap a highlighted tile to move or attack.',
        { x: 0, y: top - 53, width: panelW - 32, height: 61 },
        18,
        colors.muted,
        false,
        true,
      );
    const end = active.actions.find((command) => command.type === 'end-turn');
    this.control(
      panel,
      'End turn',
      'End turn',
      { x: panelW / 2 - 76, y: -panelHeight / 2 + 25, width: 127, height: 36 },
      () => {
        if (end) this.perform(end);
      },
      'primary',
      !end,
    );
    for (const [index, delta] of [-0.14, 0.14].entries()) {
      this.control(
        panel,
        index ? 'Zoom in' : 'Zoom out',
        index ? '+' : '−',
        {
          x: -panelW / 2 + 30 + index * 45,
          y: -panelHeight / 2 + 25,
          width: 40,
          height: 34,
        },
        () => {
          if (this.board) this.board.setZoom(this.board.zoom + delta);
        },
      );
    }
    if (active.mode === 'result') {
      const w = Math.min(480, area.width - 40);
      const result = plate(
        ui,
        'Battle result',
        { x: 0, y: 0, width: w, height: 206 },
        colors.deep,
        colors.brass,
      );
      label(
        result,
        'Outcome',
        battle.outcome === 'victory' ? 'Crossing secured' : 'Crossing lost',
        { x: 0, y: 35, width: w - 24, height: 55 },
        35,
        colors.text,
        true,
      );
      this.control(
        result,
        'Continue from result',
        'Continue',
        { x: 0, y: -53, width: 185, height: 46 },
        () => {
          if (this.session) this.apply(this.session.continueBattle());
        },
        'primary',
      );
    }
  }

  private unitDetails(
    panel: Node,
    w: number,
    top: number,
    active: SessionView,
    unit: BattleUnit,
    actions: readonly BattleCommand[],
  ): void {
    if (!this.session || !active.state) return;
    const catalog = this.session.campaign.catalog;
    const character = byId(
      catalog.characters,
      unit.characterId,
      'view.character',
    );
    const stats = statsFor(catalog, active.state, unit);
    label(
      panel,
      'Unit information',
      character.name +
        '    HP ' +
        unit.hp +
        '/' +
        stats.hp +
        '    Charge ' +
        unit.energy,
      { x: 0, y: top - 33, width: w - 30, height: 25 },
      16,
      colors.text,
    );
    const guard = actions.find((action) => action.type === 'guard');
    const labels = character.skillIds.map((key) => ({
      key,
      name: byId(catalog.skills, key, 'view.skill').name,
    }));
    labels.push({ key: 'guard-action', name: 'Guard' });
    labels.forEach((option, index) => {
      const available =
        option.key === 'guard-action'
          ? !!guard
          : actions.some(
              (action) =>
                action.type === 'skill' && action.skill === option.key,
            );
      const width = (w - 42) / 2;
      this.control(
        panel,
        'Skill ' + option.key,
        option.name,
        {
          x: ((index % 2) - 0.5) * (width + 9),
          y: top - 69 - Math.floor(index / 2) * 38,
          width,
          height: 32,
        },
        () => {
          if (option.key === 'guard-action' && guard) this.perform(guard);
          else {
            this.skill = this.skill === option.key ? '' : option.key;
            this.render();
          }
        },
        this.skill === option.key ? 'active' : 'quiet',
        !available,
      );
    });
  }

  private renderPanel(ui: Node, area: Frame, current: SessionView): void {
    plate(ui, 'Modal backdrop', area, '#102732bd').addComponent(
      BlockInputEvents,
    );
    const w = Math.min(510, area.width - 28);
    const modal = plate(
      ui,
      'Modal',
      { x: 0, y: 0, width: w, height: 418 },
      colors.deep,
      colors.brass,
    );
    const title =
      this.panel === 'bag'
        ? 'Inventory & equipment'
        : this.panel === 'save'
          ? 'Save / Load'
          : 'Settings';
    label(
      modal,
      'Panel title',
      title,
      { x: 0, y: 164, width: w - 38, height: 42 },
      28,
    );
    this.control(
      modal,
      'Close panel',
      'Close',
      { x: 0, y: -163, width: 138, height: 42 },
      () => this.showPanel(null),
    );
    if (this.panel === 'settings') {
      this.control(
        modal,
        'Audio setting',
        this.muted ? 'Sound off' : 'Sound on',
        { x: 0, y: 68, width: w - 42, height: 43 },
        () => {
          this.muted = !this.muted;
          this.audio?.setEnabled(!this.muted);
          this.render();
        },
      );
      this.control(
        modal,
        'Animation setting',
        this.fast ? 'Animations off' : 'Animations on',
        { x: 0, y: 11, width: w - 42, height: 43 },
        () => {
          this.fast = !this.fast;
          this.render();
        },
      );
      if (current.mode !== 'menu')
        this.control(
          modal,
          'Return to menu',
          'Return to main menu',
          { x: 0, y: -46, width: w - 42, height: 43 },
          () => {
            if (this.session) {
              this.panel = null;
              this.apply(this.session.menu());
            }
          },
        );
    } else if (this.panel === 'bag') {
      this.renderInventory(modal, w, current);
    } else {
      this.renderSlots(modal, w, current);
    }
  }

  private renderSlots(modal: Node, w: number, current: SessionView): void {
    const items = [
      {
        id: 'Save manual',
        title: 'Save to manual slot',
        y: 83,
        action: () => this.useSlot('save'),
        disabled: !current.state,
      },
      {
        id: 'Load manual',
        title: 'Load manual slot',
        y: 33,
        action: () => this.useSlot('manual'),
        disabled: false,
      },
      {
        id: 'Load autosave',
        title: 'Load autosave',
        y: -17,
        action: () => this.useSlot('auto'),
        disabled: false,
      },
    ];
    for (const item of items) {
      this.control(
        modal,
        item.id,
        item.title,
        { x: 0, y: item.y, width: w - 42, height: 40 },
        item.action,
        item.id === 'Save manual' ? 'primary' : 'quiet',
        this.busy || item.disabled,
      );
    }
    label(
      modal,
      'Storage status',
      this.slotNotice,
      { x: 0, y: -79, width: w - 34, height: 58 },
      16,
      colors.muted,
      true,
      true,
    );
  }

  private useSlot(action: 'save' | SaveSlot): void {
    const session = this.session;
    if (!session || this.busy) return;
    this.busy = true;
    this.slotNotice = action === 'save' ? 'Saving…' : 'Loading…';
    this.render();
    const operation = action === 'save' ? session.save() : session.load(action);
    void operation.then((update) => {
      if (!this.active || this.session !== session) return;
      this.busy = false;
      if (action !== 'save' && !update.error) {
        this.panel = null;
        this.selected = '';
        this.skill = '';
        this.apply(update);
        return;
      }
      this.slotNotice = update.error ?? 'Manual save written.';
      this.render();
    });
  }

  private renderInventory(modal: Node, w: number, current: SessionView): void {
    if (!this.session || !current.state) return;
    const { catalog } = this.session.campaign;
    const member = current.state.party.members[0];
    const worn = Object.values(member.equipment).map(
      (key) => byId(catalog.equipment, key, 'view.equipment').name,
    );
    label(
      modal,
      'Equipped items',
      'Level ' +
        member.level +
        '  /  ' +
        member.xp +
        ' XP  /  ' +
        (worn.join(', ') || 'No equipment'),
      { x: 0, y: 112, width: w - 38, height: 33 },
      17,
      colors.muted,
    );
    if (!current.state.inventory.stacks.length) {
      label(
        modal,
        'Empty inventory',
        'No items in the bag.',
        { x: 0, y: 68, width: w - 38, height: 33 },
        18,
      );
    }
    current.state.inventory.stacks.slice(0, 5).forEach((entry, index) => {
      const gear = catalog.equipment.find((item) => item.id === entry.id);
      const definition =
        gear ?? byId(catalog.items, entry.id, 'view.inventory');
      const y = 68 - index * 37;
      label(
        modal,
        'Item ' + entry.id,
        definition.name + ' ×' + entry.quantity,
        { x: -46, y, width: w - 150, height: 30 },
        17,
      );
      if (gear)
        this.control(
          modal,
          'Equip ' + gear.id,
          'Equip',
          { x: w / 2 - 71, y, width: 104, height: 31 },
          () => {
            if (this.session)
              this.apply(this.session.equip(member.characterId, gear.id));
          },
          'quiet',
          current.mode !== 'story',
        );
    });
  }
}
