import type {
  MediaLease,
  WebMediaAssets,
} from '../../../adapters/xingai/media/assets';
import { ContentError } from '../../../application/xingai/content';
import type {
  TrainingCommand,
  TrainingEffect,
  TrainingFighter,
  TrainingSnapshot,
} from '../../../core/xingai/duel/training';
import { duelSheet, type DuelSheet } from './duel-playback';

const tick = 50;
const labels: Record<TrainingCommand, string> = {
  start: '开始',
  attack: '攻击',
  charge: '突击',
  defend: '防御',
  evade: '回避',
  flee: '逃跑',
};
const scriptedNormalControls = { strategy: '策略', item: '道具' } as const;
const backdrop = (landscape: number) =>
  `gfx/ui/u_select/${String(landscape + 5).padStart(2, '0')}.png`;

type Port = {
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
  sound(id: number, signal: AbortSignal): void;
  className(person: number): string | undefined;
};

type Pose = {
  sheet: DuelSheet;
  frame: number;
  flash?: boolean;
};

type Overlay = {
  poses?: Partial<Record<TrainingFighter['slot'], Pose>>;
  numbers?: readonly TrainingFighter['slot'][];
  damage?: number;
  speech?: { slot: TrainingFighter['slot']; text: string };
};

function control(text: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  return button;
}

export class TrainingView {
  private readonly overlay = document.createElement('section');
  private readonly box = document.createElement('div');
  private readonly canvas = document.createElement('canvas');
  private readonly context = this.canvas.getContext('2d')!;
  private readonly round = document.createElement('output');
  private readonly panels = document.createElement('div');
  private readonly commands = document.createElement('div');
  private readonly outcome = document.createElement('div');
  private readonly textures = new Map<string, MediaLease<ImageBitmap>>();
  private state?: TrainingSnapshot;
  private life?: AbortController;
  private input?: AbortController;
  private started = false;

  constructor(
    private readonly surface: HTMLElement,
    private readonly media: Pick<WebMediaAssets, 'texture'>,
    private readonly port: Port,
  ) {
    this.overlay.dataset.xingaiWait = 'training-command';
    this.overlay.dataset.xingaiTraining = '';
    this.overlay.setAttribute('role', 'dialog');
    this.overlay.setAttribute('aria-modal', 'true');
    this.box.dataset.xingaiSystem = '';
    this.box.dataset.xingaiTrainingBox = '';
    this.round.dataset.xingaiTrainingRound = '';
    this.round.setAttribute('aria-label', '回合数');
    this.panels.dataset.xingaiTrainingPanels = '';
    this.commands.dataset.xingaiTrainingCommands = '';
    this.outcome.dataset.xingaiTrainingResult = '';
    this.outcome.hidden = true;
    this.outcome.setAttribute('role', 'status');
    this.canvas.dataset.xingaiTrainingPicture = '';
    this.canvas.width = 294;
    this.canvas.height = 150;
    this.box.append(this.canvas, this.round, this.panels, this.commands);
    this.overlay.append(this.box, this.outcome);
  }

  async apply(effect: TrainingEffect, stage: AbortSignal): Promise<void> {
    if (stage.aborted) return;
    if (effect.cue === 'open') {
      await this.open(effect.state, stage);
      return;
    }
    const signal = this.life?.signal;
    const before = this.state;
    if (!before || !signal || signal.aborted) return;
    this.input?.abort();
    this.overlay.dataset.trainingCue = effect.cue;
    switch (effect.cue) {
      case 'walk':
        this.started = true;
        this.paintCommands();
        await this.walk(before, effect.state, signal);
        break;
      case 'hit':
      case 'clash':
        await this.strike(before, effect, signal);
        break;
      case 'speech':
        this.draw(effect.state, { speech: effect });
        await this.hold(signal, 1000);
        break;
      case 'duel-command':
        if (
          (effect.player === 'defend' || effect.player === 'evade') &&
          (effect.opponent === 'defend' || effect.opponent === 'evade')
        ) {
          this.port.sound(6, signal);
          await this.port.wait(2 * tick, signal);
        }
        break;
      case 'result':
        this.overlay.dataset.trainingResult = effect.fled
          ? 'fled'
          : (['loss', 'win', 'draw'] as const)[effect.result];
        if (
          effect.state.entry === 'menu' &&
          !effect.fled &&
          effect.result !== 1
        )
          await this.message(effect.result === 0 ? '战败' : '平手', signal);
        break;
      case 'duel-level':
        this.port.sound(11, signal);
        await this.message('单挑等级提升', signal);
        break;
      case 'closed':
        this.close();
        return;
    }
    if (signal.aborted) return;
    this.state = effect.state;
    this.paintState(effect.state);
    this.draw(effect.state);
  }

  showCommands(
    state: TrainingSnapshot,
    commands: readonly TrainingCommand[],
    stage: AbortSignal,
    submit: (command: TrainingCommand) => boolean,
  ): void {
    const life = this.life?.signal;
    if (!life || life.aborted || stage.aborted) return;
    this.input?.abort();
    const input = new AbortController();
    this.input = input;
    const { signal } = input;
    const stop = () => input.abort();
    life.addEventListener('abort', stop, { once: true, signal });
    stage.addEventListener('abort', stop, { once: true, signal });
    this.state = state;
    this.started = !commands.includes('start');
    this.paintState(state);
    const send = (command: TrainingCommand) => {
      if (!signal.aborted && commands.includes(command) && submit(command))
        stop();
    };
    this.paintCommands(commands, send);
    this.overlay.dataset.trainingReady = 'true';
    signal.addEventListener(
      'abort',
      () => {
        delete this.overlay.dataset.trainingReady;
      },
      { once: true },
    );
    let frame = 4;
    const timer = window.setInterval(() => {
      frame = frame === 4 ? 5 : 4;
      this.draw(state, {}, frame);
    }, 300);
    this.draw(state, {}, frame);
    this.overlay.addEventListener(
      'keydown',
      (event) => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' '))
          event.preventDefault();
        if (event.key === 'Escape' && commands.includes('flee')) {
          event.preventDefault();
          send('flee');
        }
      },
      { signal },
    );
    signal.addEventListener(
      'abort',
      () => {
        window.clearInterval(timer);
        for (const child of this.commands.querySelectorAll('button'))
          child.disabled = true;
      },
      { once: true },
    );
    this.commands.querySelector<HTMLButtonElement>('button:enabled')?.focus({
      preventScroll: true,
    });
  }

  close(): void {
    this.input?.abort();
    this.input = undefined;
    this.life?.abort();
    this.life = undefined;
    this.state = undefined;
    this.started = false;
    this.overlay.remove();
    delete this.overlay.dataset.trainingCue;
    delete this.overlay.dataset.trainingResult;
    this.outcome.replaceChildren();
    this.outcome.hidden = true;
    this.commands.replaceChildren();
    this.panels.replaceChildren();
    for (const lease of this.textures.values()) lease.release();
    this.textures.clear();
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private async open(
    state: TrainingSnapshot,
    stage: AbortSignal,
  ): Promise<void> {
    this.close();
    const life = new AbortController();
    this.life = life;
    const { signal } = life;
    stage.addEventListener('abort', () => this.close(), { once: true, signal });
    this.state = state;
    this.overlay.dataset.trainingMode = String(state.mode);
    this.overlay.dataset.trainingEntry = state.entry;
    this.overlay.dataset.trainingEntry = state.entry;
    this.overlay.dataset.trainingCue = 'open';
    const title = document.createElement('header');
    title.textContent = state.entry === 'script' ? '单挑' : '练武场';
    this.overlay.setAttribute('aria-label', title.textContent);
    this.box.querySelector('header')?.remove();
    this.box.prepend(title);
    this.surface.append(this.overlay);
    this.paintState(state);
    this.paintCommands();
    const keys = new Set([
      backdrop(state.landscape),
      ...state.fighters.flatMap((fighter) =>
        (['mov', 'atk', 'spc'] as const).map((sheet) =>
          duelSheet(fighter, sheet),
        ),
      ),
    ]);
    await Promise.all(
      Array.from(keys, async (key) => {
        try {
          const texture = await this.media.texture(key);
          if (signal.aborted) texture.release();
          else this.textures.set(key, texture);
        } catch (error) {
          if (
            !signal.aborted &&
            !(error instanceof ContentError && error.code === 'missing-key')
          )
            throw error;
        }
      }),
    );
    if (!signal.aborted) this.draw(state, {}, 4);
  }

  private paintState(state: TrainingSnapshot) {
    this.round.textContent = `${state.round}/10`;
    this.panels.replaceChildren(
      ...[state.fighters[1], state.fighters[0]].map((fighter) => {
        const duel = state.mode === 2;
        const panel = document.createElement('fieldset');
        panel.dataset.xingaiTrainingFighter = String(fighter.slot);
        const name = document.createElement('legend');
        name.textContent = fighter.name;
        const identity = document.createElement('div');
        identity.dataset.xingaiTrainingIdentity = '';
        identity.textContent = this.port.className(fighter.person) ?? '';
        if (!duel) {
          const level = document.createElement('span');
          level.textContent = `Lv ${fighter.level}`;
          identity.append(level);
        }
        panel.append(name, identity);
        const gauges: [string, number, number, string][] = [
          ['HP', fighter.hp, fighter.maxHp, '#e03030'],
          [
            duel ? 'SP' : 'MP',
            fighter.resource,
            fighter.maxResource,
            '#3050e0',
          ],
        ];
        if (!duel) {
          gauges.push([
            'Exp',
            fighter.experience === 255 ? 100 : fighter.experience,
            100,
            '#e0c030',
          ]);
          ['攻击', '防御', '精神', '爆发', '士气'].forEach((stat, index) => {
            gauges.push([stat, fighter.stats[index], 500, '#30a040']);
          });
        }
        gauges.forEach(([label, value, max, color], index) => {
          const row = document.createElement('div');
          row.dataset.xingaiTrainingGauge = label;
          row.append(label);
          const bar = document.createElement('span');
          bar.setAttribute('role', 'meter');
          bar.setAttribute('aria-label', label);
          bar.setAttribute('aria-valuemin', '0');
          bar.setAttribute('aria-valuemax', String(Math.max(max, 1)));
          bar.setAttribute('aria-valuenow', String(Math.min(max, value)));
          bar.style.setProperty('--gauge-color', color);
          bar.style.setProperty(
            '--gauge-percent',
            `${100 * Math.min(1, Math.max(0, value / Math.max(max, 1)))}%`,
          );
          bar.textContent =
            duel || index >= 3 ? String(value) : `${value}/${Math.max(max, 1)}`;
          row.append(bar);
          panel.append(row);
        });
        return panel;
      }),
    );
  }

  private paintCommands(
    enabled: readonly TrainingCommand[] = [],
    send?: (command: TrainingCommand) => void,
  ) {
    const primary = this.started ? 'attack' : 'start';
    const visible: (TrainingCommand | keyof typeof scriptedNormalControls)[] = [
      primary,
    ];
    if (this.state?.mode === 2) visible.push('charge', 'defend', 'evade');
    if (this.state?.entry === 'script' && this.state.mode === 1)
      visible.push('strategy', 'item', 'flee');
    if (this.state?.entry === 'menu') visible.push('flee');
    this.commands.replaceChildren(
      ...visible.map((command) => {
        const unavailable = command === 'strategy' || command === 'item';
        const button = control(
          unavailable ? scriptedNormalControls[command] : labels[command],
        );
        button.dataset.xingaiTrainingCommand = command;
        button.disabled = unavailable || !enabled.includes(command);
        if (send && !unavailable) button.onclick = () => send(command);
        return button;
      }),
    );
  }

  private draw(state: TrainingSnapshot, overlay: Overlay = {}, idle = 8) {
    const context = this.context;
    context.clearRect(0, 0, 294, 150);
    context.imageSmoothingEnabled = false;
    const land = this.textures.get(backdrop(state.landscape))?.value;
    if (land) context.drawImage(land, 0, 0, 288, 144);
    for (const fighter of [state.fighters[1], state.fighters[0]]) {
      const pose = overlay.poses?.[fighter.slot] ?? {
        sheet: 'mov',
        frame: idle,
      };
      const image = this.textures.get(duelSheet(fighter, pose.sheet))?.value;
      const attack = pose.sheet === 'atk';
      const width = attack ? 64 : 48;
      if (!image || (pose.frame + 1) * width > image.height) continue;
      const x = fighter.x - (attack && fighter.slot === 0 ? 8 : 0);
      const y = attack ? 48 : 56;
      const mirrored =
        fighter.facing === 1 && !(pose.sheet === 'spc' && pose.frame >= 3);
      context.save();
      context.translate(x + (mirrored ? width : 0), y);
      if (mirrored) context.scale(-1, 1);
      if (pose.flash) context.filter = 'sepia(1) saturate(5)';
      context.drawImage(
        image,
        0,
        pose.frame * width,
        width,
        width,
        0,
        0,
        width,
        width,
      );
      context.restore();
    }
    context.font = '14px "Xingai Windows", serif';
    if (overlay.numbers) {
      context.fillStyle = '#ff4d33';
      for (const fighter of state.fighters)
        if (overlay.numbers.includes(fighter.slot))
          context.fillText(
            overlay.damage ? String(overlay.damage) : 'MISS',
            fighter.x + 16,
            40,
          );
    }
    if (overlay.speech) {
      const { slot, text } = overlay.speech;
      const fighter = state.fighters[slot === 0 ? 0 : 1];
      context.font = '12px "Xingai Windows", serif';
      const width = Math.min(
        294,
        Math.ceil(context.measureText(text).width) + 12,
      );
      const x = Math.max(0, Math.min(294 - width, fighter.x + 24 - width / 2));
      context.fillStyle = 'white';
      context.fillRect(x, 8, width, 20);
      context.strokeStyle = 'black';
      context.strokeRect(x + 0.5, 8.5, width - 1, 19);
      context.fillStyle = 'black';
      context.fillText(text, x + 6, 22, width - 12);
    }
  }

  private async walk(
    before: TrainingSnapshot,
    state: TrainingSnapshot,
    signal: AbortSignal,
  ) {
    const distance = Math.max(
      ...state.fighters.map((fighter, i) =>
        Math.abs(fighter.x - before.fighters[i].x),
      ),
    );
    for (let moved = 8; moved <= distance + 7 && !signal.aborted; moved += 8) {
      const step = (index: 0 | 1) => {
        const fighter = state.fighters[index];
        const from = before.fighters[index].x;
        const dx = fighter.x - from;
        return {
          ...fighter,
          x: from + Math.sign(dx) * Math.min(moved, Math.abs(dx)),
        };
      };
      this.draw(
        { ...state, fighters: [step(0), step(1)] },
        {},
        4 + ((moved / 8) % 2),
      );
      await this.port.wait(tick, signal);
    }
  }

  private async strike(
    before: TrainingSnapshot,
    effect: Extract<TrainingEffect, { cue: 'hit' | 'clash' }>,
    signal: AbortSignal,
  ) {
    const clash = effect.cue === 'clash';
    const duel = effect.state.mode === 2;
    const attacker = clash ? 0 : effect.attacker;
    const target = attacker === 0 ? 60 : 0;
    const numbers: readonly TrainingFighter['slot'][] = clash
      ? [0, 60]
      : [target];
    const archer = !clash && before.fighters[attacker === 0 ? 0 : 1].archer;
    this.port.sound(archer ? 37 : 32, signal);
    const impact = duel ? 3 : 2;
    const critical = !clash && effect.critical;
    const block = !clash && effect.block;
    for (let frame = 0; frame < (duel ? 5 : 4) && !signal.aborted; ++frame) {
      const poses: Overlay['poses'] = {};
      if (frame < 4) {
        poses[attacker] = { sheet: 'atk', frame: 8 + frame };
        if (clash) poses[target] = poses[attacker];
      }
      if (frame === impact) {
        if (!clash && (!duel || effect.damage))
          poses[target] = {
            sheet: 'spc',
            frame: effect.damage ? 3 : 2,
            flash: critical || duel,
          };
        this.port.sound(
          critical || (duel && effect.damage >= 2)
            ? 36
            : effect.damage
              ? 35
              : block
                ? 30
                : clash
                  ? 31
                  : 7,
          signal,
        );
      }
      this.draw(frame < impact ? before : effect.state, {
        poses,
        damage: effect.damage,
        numbers:
          frame >= impact && (!duel || effect.damage) ? numbers : undefined,
      });
      await this.port.wait(2 * tick, signal);
    }
    if (!signal.aborted && !duel) await this.port.wait(4 * tick, signal);
    if (duel && effect.damage === 2) {
      const surviving = effect.state.fighters.filter(
        (fighter) => numbers.includes(fighter.slot) && fighter.hp,
      );
      if (!surviving.length || (clash && surviving.length !== 2)) return;
      for (let frame = 0; frame < 4 && !signal.aborted; ++frame) {
        const poses: Overlay['poses'] = {};
        for (const fighter of surviving)
          poses[fighter.slot] = {
            sheet: 'spc',
            frame: 3,
            flash: frame % 2 === 0,
          };
        this.port.sound(6, signal);
        this.draw(effect.state, { poses, numbers, damage: effect.damage });
        await this.port.wait(4 * tick, signal);
      }
    }
  }

  private async hold(
    signal: AbortSignal,
    milliseconds?: number,
    ack?: HTMLButtonElement,
  ) {
    const listen = new AbortController();
    const dismiss = () => listen.abort();
    signal.addEventListener('abort', dismiss, {
      once: true,
      signal: listen.signal,
    });
    if (signal.aborted) dismiss();
    if (ack) {
      ack.addEventListener('click', dismiss, { signal: listen.signal });
      this.outcome.addEventListener(
        'keydown',
        (event) => {
          if (event.repeat && (event.key === 'Enter' || event.key === ' '))
            event.preventDefault();
        },
        { signal: listen.signal },
      );
    } else
      this.overlay.addEventListener('pointerdown', dismiss, {
        signal: listen.signal,
      });
    try {
      if (milliseconds !== undefined)
        await this.port.wait(milliseconds, listen.signal);
      else if (!listen.signal.aborted)
        await new Promise<void>((resolve) =>
          listen.signal.addEventListener('abort', () => resolve(), {
            once: true,
          }),
        );
    } finally {
      dismiss();
    }
  }

  private async message(text: string, signal: AbortSignal) {
    const label = document.createElement('p');
    label.textContent = text;
    const ack = control('确定');
    ack.dataset.xingaiTrainingAck = '';
    this.outcome.append(label, ack);
    this.outcome.hidden = false;
    ack.focus({ preventScroll: true });
    await this.hold(signal, undefined, ack);
    if (signal.aborted) return;
    this.outcome.hidden = true;
    this.outcome.replaceChildren();
  }
}
