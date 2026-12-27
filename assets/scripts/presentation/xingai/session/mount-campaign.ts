import {
  createCampaignSession,
  type CampaignWindowData,
} from '../../../application/xingai/session/campaign';
import type {
  CommonEffect,
  CommonEexProtocol,
} from '../../../core/xingai/eex/handlers/protocol';
import type { SessionUpdate } from '../../../application/xingai/session/session';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import { mainStoryReply } from './main-story';
import { CampaignSaveController } from '../../../application/xingai/storage/campaign-save-controller';
import type { CampaignSlotStorage } from '../../../application/xingai/storage/campaign-slots';
import { ContentError } from '../../../application/xingai/content';
import { playPresentedMovie } from '../boot/intro';
import type { XingaiTitleContext } from '../boot/mount-title';
import { BattleHud, type BattleHudSettings } from '../battle/hud';
import { resetBattleOverview } from '../battle/layout';
import {
  BATTLE_START_TICKS,
  BATTLE_TICK_MILLISECONDS,
} from '../battle/effects';
import { BattleRenderer } from '../battle/renderer';
import { BattleResultWindow } from '../battle/result-panel';
import { ScriptedDuelView } from '../battle/duel-view';
import { TrainingView } from '../battle/training-view';
import { StoryRenderer } from '../story/renderer';
import { logicalPoint } from '../title/input';
import { CampaignWindows } from '../windows/windows';
import { showCampaignSlotPicker } from '../windows/campaign-slots';
import { CampaignPlayback } from './campaign-playback';
import type { WebPlayerRecord } from '../../../adapters/xingai/storage/player-record';
import { applyAudioSettings } from '../windows/settings';
import { showEndingCredits } from './ending-credits';

export function mountCampaign(
  { root, content, media, audio, signal }: XingaiTitleContext,
  player: WebPlayerRecord,
  storage: CampaignSlotStorage,
  onStart: () => void,
  onTitle: () => void,
) {
  const canvas = document.getElementById('GameCanvas');
  if (!(canvas instanceof HTMLCanvasElement))
    throw new Error('Missing Creator game canvas');
  const screen = document.createElement('main');
  screen.dataset.xingaiCampaign = '';
  let started = false;
  let closeSlots: (() => void) | undefined;
  let closed: ReturnType<CampaignSaveController['dispose']> | undefined;
  let idleGeneration: number | undefined;
  const windows = new CampaignWindows(screen, canvas, content, {
    settingsChanged(settings) {
      applyAudioSettings(audio, settings);
      document.documentElement.dataset.xingaiRecordStorage = player.status;
    },
    slots(mode, restoreFocus) {
      if (idleGeneration !== undefined) openSlots(mode, restoreFocus);
    },
    training() {
      return (
        idleGeneration !== undefined && session.openTraining(idleGeneration)
      );
    },
    sortie() {
      if (idleGeneration === undefined) return;
      const opened = session.openSortie(idleGeneration);
      if (!opened) return;
      let current = opened;
      windows.showSortie(
        current,
        (action) => session.submitSortie(current, action),
        (side) => {
          const sorted = session.sortSortie(current, side);
          if (sorted) current = sorted;
          return sorted;
        },
      );
    },
    trade(mode) {
      if (idleGeneration === undefined) return;
      const selection = session.openTrade(idleGeneration, mode);
      if (selection)
        windows.showTrade(selection, (current, command) =>
          session.submitTrade(current, command),
        );
    },
    party(mode) {
      if (idleGeneration === undefined) return;
      const selection = session.openParty(idleGeneration);
      if (selection)
        windows.showParty(mode, selection, (current, command) =>
          session.submitParty(current, command),
        );
    },
  });
  const prompt = windows.prompt;
  const results = new BattleResultWindow(windows.surface, media);
  const events = new AbortController();
  let lifetime = new AbortController();
  let generation: number | undefined;
  let renderer: StoryRenderer | undefined;
  let board: BattleRenderer | undefined;
  let boardScene: number | undefined;
  let battleHud: BattleHud | undefined;
  let windowData: CampaignWindowData | undefined;
  let preDuelTrack: number | undefined;
  const battleHudSettings: BattleHudSettings = {
    overview: { open: false },
    showHealth: false,
    showStatus: false,
  };
  let battlePress:
    | {
        id: number;
        x: number;
        y: number;
        mode: 'click' | 'touch' | 'pan';
      }
    | undefined;
  let queue = Promise.resolve();
  let press: { id: number; generation: number } | undefined;
  let failed = false;
  let opening = false;
  const replayOriginal =
    new URLSearchParams(window.location.search).get('opening') === 'original';
  let motionSequence = 0;
  let fastForward = false;
  let scriptedPlayback: AbortController | undefined;
  let playerCameraRound: number | undefined;
  const fastButton = document.createElement('button');
  fastButton.type = 'button';
  fastButton.dataset.battleFastForward = '';
  fastButton.textContent = '快進';
  fastButton.title = '快進戰鬥 (F)';
  fastButton.setAttribute('aria-keyshortcuts', 'F');
  fastButton.setAttribute('aria-pressed', 'false');
  fastButton.onclick = () => {
    setFastForward(!fastForward);
    prompt
      .querySelector<HTMLButtonElement>(
        '[data-xingai-battle-speaker] [data-xingai-advance], [data-xingai-wait="strategy-popup"] [data-xingai-advance]',
      )
      ?.focus({ preventScroll: true });
  };
  function setFastForward(enabled: boolean) {
    fastForward = enabled;
    fastButton.setAttribute('aria-pressed', String(fastForward));
    if (fastForward) {
      board?.skipMotions();
      scriptedPlayback?.abort();
    }
  }
  const font = media.font(
    'fonts/NotoSerifSC-game.otf',
    'Xingai Windows',
    'fonts/OFL.txt',
  );
  void font
    .then((lease) => {
      if (events.signal.aborted) lease.release();
      else
        events.signal.addEventListener('abort', () => lease.release(), {
          once: true,
        });
    })
    .catch(() => undefined);

  const phase = (name: string) => {
    document.documentElement.dataset.xingaiPhase = name;
  };

  function releaseInput(): void {
    if (battlePress && canvas instanceof HTMLCanvasElement) {
      const { id } = battlePress;
      if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    }
    press = battlePress = undefined;
  }

  function openSlots(mode: 'save' | 'load', restoreFocus: () => void) {
    if (closeSlots) return;
    releaseInput();
    windows.releaseHeldInput();
    closeSlots = showCampaignSlotPicker(
      mode,
      saves,
      () => {
        closeSlots = undefined;
        if (!events.signal.aborted) restoreFocus();
      },
      mode !== 'save' || windowData?.manualSaveEnabled() === true,
    );
  }

  function backButton() {
    const back = document.createElement('button');
    back.type = 'button';
    back.textContent = '返回標題';
    back.onclick = leave;
    return back;
  }

  function battleControls(): void {
    const back = backButton();
    back.dataset.storyBack = '';
    fastButton.inert = false;
    prompt.append(back, fastButton);
  }

  function focusBattleMenu(): void {
    battleHud?.element
      .querySelector<HTMLButtonElement>('[data-battle-command="system-menu"]')
      ?.focus({ preventScroll: true });
  }

  function clearMotion(): void {
    delete screen.dataset.battleMotion;
    delete screen.dataset.battleMotionActor;
    delete screen.dataset.battleMotionTarget;
  }

  function fault(text: string) {
    phase('fault');
    const message = document.createElement('section');
    message.dataset.xingaiFault = '';
    message.textContent = text;
    message.append(backButton());
    windows.enter();
    prompt.replaceChildren(message);
  }

  function wait(milliseconds: number, stage: AbortSignal): Promise<void> {
    if (stage.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        window.clearTimeout(timer);
        stage.removeEventListener('abort', finish);
        resolve();
      };
      const timer = window.setTimeout(finish, milliseconds);
      stage.addEventListener('abort', finish, { once: true });
    });
  }

  const missing = (error: unknown) =>
    error instanceof ContentError && error.code === 'missing-key';
  const playback = new CampaignPlayback({
    async clip(key) {
      try {
        return await media.audioClip(key);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    },
    music: (clip) => audio.playMusic(clip),
    effect: (clip, loop) => audio.playEffect(clip, loop),
    async movie(key, skippable, stage) {
      try {
        await content.resolve(key);
      } catch (error) {
        if (missing(error)) return;
        throw error;
      }
      if (!stage.aborted)
        await playPresentedMovie(media, audio, stage, { key, skippable });
    },
    wait,
  });
  function playScopedSound(id: number, stage: AbortSignal): void {
    void playback
      .apply({ kind: 'audio', channel: 'se', id }, stage, true)
      .catch((error: unknown) => {
        if (!stage.aborted) console.error(error);
      });
  }
  const training = new TrainingView(windows.surface, media, {
    wait,
    sound: playScopedSound,
    className: (person) => windowData?.sortiePerson(person).className,
  });
  const duel = new ScriptedDuelView(windows.surface, media, {
    wait,
    sound: playScopedSound,
    textSpeed: () => windowData?.textSpeed() ?? 1,
    canAdvance: () => !windows.menuOpen,
    before: prompt,
    actorAnchor: (person) => board?.actorAnchor(person),
    battle: () => board !== undefined,
  });

  async function present(
    effect: CommonEffect,
    scene: StoryRenderer,
    stage: AbortSignal,
  ): Promise<void> {
    if (
      effect.kind === 'battle-unit-pose' ||
      effect.kind === 'battle-start' ||
      effect.kind === 'battle-turn-wait' ||
      effect.kind === 'battle-item-lift'
    ) {
      const playingBoard = board;
      if (!playingBoard || stage.aborted) return;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      scriptedPlayback = controller;
      stage.addEventListener('abort', cancel, { once: true });
      if (fastForward) cancel();
      battleControls();
      try {
        if (effect.kind === 'battle-unit-pose') {
          screen.dataset.battleScriptedPose = String(effect.action);
          screen.dataset.battleScriptedActor = String(effect.slot);
          await playingBoard.playScriptedPose(effect, controller.signal);
        } else if (effect.kind === 'battle-turn-wait') {
          await playingBoard.playTurnWait(effect.focus, controller.signal);
        } else if (effect.kind === 'battle-item-lift') {
          await playingBoard.playItemLift(effect, stage, controller.signal);
        } else if (!controller.signal.aborted) {
          const banner = document.createElement('div');
          banner.dataset.battleStartBanner = '';
          banner.setAttribute('role', 'status');
          banner.style.color = windowData?.color(0x12) ?? '#fff';
          banner.textContent = '开始作战';
          windows.surface.append(banner);
          try {
            await wait(
              BATTLE_START_TICKS * BATTLE_TICK_MILLISECONDS,
              controller.signal,
            );
          } finally {
            banner.remove();
          }
        }
      } finally {
        stage.removeEventListener('abort', cancel);
        if (scriptedPlayback === controller) {
          scriptedPlayback = undefined;
          delete screen.dataset.battleScriptedPose;
          delete screen.dataset.battleScriptedActor;
        }
      }
      return;
    }
    if (effect.kind === 'battle-reward') {
      await windows.showBattleReward(effect, stage, () => fastForward);
      return;
    }
    if (effect.kind === 'training') {
      phase('running');
      windows.setIdle(false);
      windows.clearPrompt();
      await training.apply(effect, stage);
      return;
    }
    if (effect.kind === 'scripted-duel') {
      if (effect.cue === 'setup') {
        phase('running');
        windows.clearPrompt();
      }
      await duel.apply(effect, stage);
      return;
    }
    if (effect.kind === 'audio' || effect.kind === 'movie') {
      await playback.apply(effect, stage);
      return;
    }
    if (effect.kind === 'ending-credits') {
      await playback.apply({ kind: 'audio', channel: 'bgm', id: 0x10 }, stage);
      try {
        await showEndingCredits(
          windows.surface,
          content,
          media,
          effect.ending,
          stage,
        );
      } finally {
        await playback.apply(
          { kind: 'audio', channel: 'bgm', id: 0xff },
          stage,
        );
      }
      return;
    }
    await windows.effect(effect, stage);
    if (!stage.aborted) {
      await scene.apply(effect);
      await board?.apply(effect);
    }
  }

  async function render(
    update: SessionUpdate<CommonEexProtocol>,
    stage: AbortSignal,
    scene: StoryRenderer,
    data?: CampaignWindowData,
  ) {
    if (stage.aborted) return;
    if (update.entered) windows.enter(update.entered.index % 2 === 0);
    const hasMotion = update.effects.some(
      (effect) => effect.kind === 'battle-motion',
    );
    const existingBoard = board !== undefined;
    if (update.board) {
      results.preload();
      screen.dataset.battleMap = String(update.board.map.id);
      screen.dataset.battleRoundNumber = String(update.board.round);
      screen.dataset.battlePhase = update.board.phase;
      board ??= new BattleRenderer(
        root,
        media,
        content,
        (id, effectSignal) =>
          playback.apply({ kind: 'audio', channel: 'se', id }, effectSignal),
        windowData?.openBattlePictures(),
      );
      if (!hasMotion || !existingBoard) await board.draw(update.board);
      if ('location' in update.phase) {
        const { scene } = update.phase.location;
        if (boardScene === 0 && scene === 1) board.enterBattleTurns();
        boardScene = scene;
      }
    }
    const acceptedRequest = update.accepted?.request;
    if (
      acceptedRequest?.kind === 'input' &&
      acceptedRequest.payload.kind === 'choice' &&
      !acceptedRequest.payload.modal &&
      !acceptedRequest.payload.layout
    ) {
      // The portrait choice returns from its two-tick selection flash timer.
      board?.resumeAuthoredFromTimer();
    }
    let dialogueCamera: UnitPosition | undefined;
    for (const [index, effect] of update.effects.entries()) {
      if (stage.aborted) return;
      if (effect.kind !== 'battle-motion') {
        if (effect.kind === 'battle-camera' && effect.dialogueFocus)
          dialogueCamera = board?.dialogueOrigin;
        const next = update.effects[index + 1];
        if (
          effect.kind === 'audio' &&
          effect.channel === 'bgm' &&
          next?.kind === 'scripted-duel' &&
          next.cue === 'setup'
        )
          preDuelTrack = playback.currentTrack ?? 255;
        await present(effect, scene, stage);
        continue;
      }
      const playingBoard = board;
      if (playingBoard) {
        phase('running');
        windows.clearPrompt();
        battleControls();
        try {
          await playingBoard.playMotions(
            effect,
            update.board?.units ?? [],
            (motion) => {
              screen.dataset.battleMotion = motion.kind;
              screen.dataset.battleMotionSequence = String(++motionSequence);
              switch (motion.kind) {
                case 'retreat-dialogue':
                case 'critical-dialogue':
                  screen.dataset.battleMotionActor = String(motion.slot);
                  delete screen.dataset.battleMotionTarget;
                  break;
                case 'walk':
                  screen.dataset.battleMotionActor = String(motion.slot);
                  delete screen.dataset.battleMotionTarget;
                  break;
                case 'strike':
                  screen.dataset.battleMotionActor = String(
                    motion.attacker.slot,
                  );
                  screen.dataset.battleMotionTarget = String(
                    motion.target.slot,
                  );
                  break;
                case 'strategy':
                  screen.dataset.battleMotionActor = String(motion.caster.slot);
                  screen.dataset.battleMotionTarget = `${motion.cell.x},${motion.cell.y}`;
                  break;
                case 'strategy-intro':
                case 'strategy-popup':
                  screen.dataset.battleMotionActor = String(motion.caster.slot);
                  delete screen.dataset.battleMotionTarget;
                  break;
                case 'retreat':
                  screen.dataset.battleMotionActor = String(motion.unit.slot);
                  delete screen.dataset.battleMotionTarget;
                  break;
                case 'result-panel':
                case 'skill-message':
                case 'level-up':
                case 'equipment-level-up':
                  screen.dataset.battleMotionActor = String(motion.slot);
                  delete screen.dataset.battleMotionTarget;
                  break;
              }
            },
            (panel, playbackSignal) =>
              results.show(
                panel,
                playingBoard.cameraOrigin,
                playbackSignal,
                data?.color,
              ),
            (motion, camera, beforeScroll, signal) =>
              windows.showBattleDialogue(motion, signal, camera, beforeScroll),
            (motion, signal) => windows.showStrategyPopup(motion.text, signal),
            (message, signal) => windows.showBattleMessage(message, signal),
            stage,
            () => fastForward,
          );
        } finally {
          if (!stage.aborted) clearMotion();
        }
      }
      if (update.board && !stage.aborted) await board?.draw(update.board);
    }
    if (update.board && !stage.aborted) await board?.syncArtwork();
    if (stage.aborted) return;
    if (
      update.effects.some(
        (effect) => effect.kind === 'scripted-duel' && effect.cue === 'closed',
      )
    )
      preDuelTrack = undefined;
    const step = update.phase;
    if (update.entered) {
      screen.dataset.scenario = update.entered.file;
    }
    if (update.entered || update.accepted?.request.kind === 'input') {
      window.dispatchEvent(
        new CustomEvent('xingai-session', {
          detail: { entered: update.entered?.file, accepted: update.accepted },
        }),
      );
    }
    if (stage.aborted) return;
    phase(step.kind);
    windows.setIdle(step.kind === 'idle');
    windows.clearPrompt();
    switch (step.kind) {
      case 'loading':
        prompt.textContent = '載入中…';
        break;
      case 'waiting': {
        const { request, token } = step.pending;
        if (request.kind === 'input') {
          const input = request.payload;
          if (input.kind !== 'dialogue') board?.finishAuthoredCamera();
          if (input.kind === 'training-command') {
            training.showCommands(
              input.state,
              input.commands,
              stage,
              (command) =>
                session.reply({
                  ...token,
                  kind: 'input',
                  payload: { kind: 'training-command', command },
                }),
            );
            break;
          }
          if (
            input.kind === 'dialogue' &&
            input.layout === 'scripted-duel' &&
            duel.input(input.text, stage, () =>
              session.reply({
                ...token,
                kind: 'input',
                payload: { kind: 'ack' },
              }),
            )
          )
            break;
          windows.show(
            step.pending,
            stage,
            (reply) => session.reply(reply),
            (id) => board?.actorAnchor(id) ?? scene.actorAnchor(id),
            board?.cameraDestination,
            dialogueCamera ?? board?.dialogueOrigin,
          );
          board?.finishAuthoredCamera();
        } else {
          await present(request.payload, scene, stage);
          if (request.payload.kind === 'delay') {
            await wait(request.payload.milliseconds, stage);
            if (!stage.aborted)
              board?.advanceAuthoredWait(request.payload.milliseconds);
          }
          if (request.payload.kind === 'frame') await wait(16, stage);
          if (!stage.aborted)
            session.reply({
              ...token,
              kind: 'effect',
              payload: { kind: 'done' },
            });
        }
        break;
      }
      case 'transition':
      case 'ended':
        leave();
        break;
      case 'battle-turn': {
        board?.finishAuthoredCamera();
        battleControls();
        if (board && update.board) {
          if (playerCameraRound === undefined)
            resetBattleOverview(
              battleHudSettings.overview,
              update.board.map,
              data?.settings().bits ?? 0,
            );
          if (playerCameraRound !== update.board.round) {
            playerCameraRound = update.board.round;
            const [lead] = update.board.units;
            if (lead) board.centerOn(lead.cell);
          }
          battleHud = new BattleHud(
            step.turn,
            update.board,
            board,
            data,
            media,
            (command) =>
              !stage.aborted && session.submitBattleTurn(step.turn, command),
            battleHudSettings,
            {
              party(mode) {
                if (stage.aborted) return;
                const selection = session.openBattleParty(step.turn);
                if (selection)
                  windows.showParty(
                    mode,
                    selection,
                    (current, command) => session.submitParty(current, command),
                    focusBattleMenu,
                  );
              },
              history() {
                if (!stage.aborted) windows.showHistory(focusBattleMenu);
              },
              slots(mode) {
                if (!stage.aborted) openSlots(mode, focusBattleMenu);
              },
              returnToTitle() {
                if (!stage.aborted) leave();
              },
              fastForward: () => fastForward,
              setFastForward,
              dialogChanged(open) {
                if (open) battlePress = undefined;
                fastButton.inert = open;
                const back = prompt.querySelector('[data-story-back]');
                if (back instanceof HTMLElement) back.inert = open;
              },
            },
          );
          battleHud.mount(prompt);
          if (step.turn.confirmEndPhase)
            battleHud.element
              .querySelector<HTMLButtonElement>(
                '[data-battle-command="confirm-end-phase"]',
              )
              ?.focus({ preventScroll: true });
        }
        break;
      }
      case 'running':
        if (hasMotion) battleControls();
        break;
      case 'idle': {
        idleGeneration = update.generation;
        const back = backButton();
        back.dataset.storyBack = '';
        prompt.append(back);
        break;
      }
      case 'fault':
        fault(step.message);
        break;
    }
  }

  const session = createCampaignSession(
    content,
    (update, data) => {
      if (events.signal.aborted || signal.aborted || failed) return;
      if (update.entered) {
        // A fresh entry (including an entry autosave) runs setup. A resumed
        // prompt in an existing save always belongs to the player.
        opening =
          !replayOriginal &&
          update.entered.file === 'R_150.eex' &&
          update.phase.kind === 'running';
      }
      const automatic = opening ? mainStoryReply(update.phase) : undefined;
      if (!automatic) saves.observe(update);
      // Reloading can interrupt a transaction started on pagehide. Write a
      // stable camp or player checkpoint while the tab is still active.
      if (update.phase.kind === 'idle' || update.phase.kind === 'battle-turn')
        void saves.flush();
      if (!started) {
        started = true;
        onStart();
        document.body.append(screen);
      }
      if (update.restored) {
        lifetime.abort();
        windows.releaseHeldInput();
        training.close();
        duel.close();
        playback.reset();
        preDuelTrack = undefined;
        windows.setIdle(false);
        windows.enter((update.entered?.index ?? 0) % 2 === 0);
        closeSlots?.();
      }
      if (data && data !== windowData)
        applyAudioSettings(audio, data.settings());
      windowData = data;
      document.documentElement.dataset.xingaiRecordStorage = player.status;
      windows.use(data);
      idleGeneration = undefined;
      releaseInput();
      battleHud?.close();
      battleHud = undefined;
      if (!renderer || update.generation !== generation) {
        lifetime.abort();
        renderer?.close();
        board?.close();
        board = undefined;
        boardScene = undefined;
        delete screen.dataset.battleMap;
        delete screen.dataset.battleRoundNumber;
        delete screen.dataset.battlePhase;
        delete screen.dataset.battleMotionSequence;
        clearMotion();
        motionSequence = 0;
        playerCameraRound = undefined;
        lifetime = new AbortController();
        renderer = new StoryRenderer(root, media, {
          portrait: (face) =>
            `gfx/portraits/large/${String(face).padStart(3, '0')}.png`,
        });
        generation = update.generation;
        const track = preDuelTrack;
        preDuelTrack = undefined;
        queue =
          track === undefined
            ? Promise.resolve()
            : playback.apply(
                { kind: 'audio', channel: 'bgm', id: track },
                lifetime.signal,
              );
      }
      const stage = lifetime.signal;
      const scene = renderer;
      queue = queue
        .then(() => {
          if (!automatic) return render(update, stage, scene, data);
          if (!stage.aborted && !session.reply(automatic))
            throw new Error('Could not advance main story setup');
        })
        .catch((error: unknown) => {
          if (stage.aborted) return;
          failed = true;
          training.close();
          duel.close();
          playback.close();
          scene.close();
          board?.close();
          fault(error instanceof Error ? error.message : String(error));
        });
    },
    undefined,
    () => queue,
    undefined,
    true,
    player.record,
  );

  const saves = new CampaignSaveController(session, storage, {
    onError({ operation, error }) {
      if (events.signal.aborted) return;
      document.documentElement.dataset.xingaiSaveError = operation;
      console.warn('Xingai campaign storage failed', operation, error);
    },
  });

  const point = (event: Pick<MouseEvent, 'clientX' | 'clientY'>) =>
    logicalPoint(
      { x: event.clientX, y: event.clientY },
      canvas.getBoundingClientRect(),
      { width: 640, height: 480 },
    );
  const options = { signal: events.signal };
  canvas.addEventListener(
    'pointerdown',
    (event) => {
      if (
        battleHud &&
        event.isPrimary &&
        (event.button === 0 || event.button === 1)
      ) {
        const at = point(event);
        if (at && !battleHud.hasDialog && !windows.menuOpen && !closeSlots) {
          const mode =
            event.button === 1
              ? 'pan'
              : event.pointerType === 'touch'
                ? 'touch'
                : 'click';
          event.preventDefault();
          canvas.setPointerCapture(event.pointerId);
          battlePress = { id: event.pointerId, ...at, mode };
        }
        return;
      }
      if (
        !event.isPrimary ||
        event.button !== 0 ||
        idleGeneration === undefined ||
        windows.menuOpen ||
        closeSlots ||
        !point(event)
      )
        return;
      press = { id: event.pointerId, generation: idleGeneration };
    },
    options,
  );
  canvas.addEventListener(
    'pointermove',
    (event) => {
      if (!battleHud || battleHud.hasDialog || windows.menuOpen || closeSlots)
        return;
      if (battlePress?.id !== event.pointerId || battlePress.mode === 'click') {
        const at = point(event);
        battleHud.hover(at && board?.cellAt(at));
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const scale = Math.min(rect.width / 640, rect.height / 480);
      if (!scale) return;
      const at = {
        x: (event.clientX - rect.left - (rect.width - 640 * scale) / 2) / scale,
        y: (event.clientY - rect.top - (rect.height - 480 * scale) / 2) / scale,
      };
      const x = battlePress.x - at.x;
      const y = battlePress.y - at.y;
      if (battlePress.mode === 'touch' && Math.hypot(x, y) < 7) return;
      board?.panBy({ x, y });
      battlePress = { id: event.pointerId, ...at, mode: 'pan' };
      battleHud.hover();
      battleHud.sync();
    },
    options,
  );
  canvas.addEventListener(
    'pointerup',
    (event) => {
      if (battlePress?.id === event.pointerId) {
        const { mode } = battlePress;
        battlePress = undefined;
        const at = point(event);
        const cell = at && board?.cellAt(at);
        if (mode !== 'pan' && cell) battleHud?.click(cell);
        return;
      }
      if (press?.id !== event.pointerId) return;
      const current = press;
      press = undefined;
      const at = point(event);
      if (
        at &&
        !windows.menuOpen &&
        !closeSlots &&
        current.generation === idleGeneration
      )
        session.click(current.generation, at.x, at.y);
    },
    options,
  );
  const cancelPress = (event: PointerEvent) => {
    if (press?.id === event.pointerId) press = undefined;
    if (battlePress?.id === event.pointerId) battlePress = undefined;
  };
  canvas.addEventListener('pointercancel', cancelPress, options);
  canvas.addEventListener(
    'pointerleave',
    (event) => {
      if (!canvas.hasPointerCapture(event.pointerId)) cancelPress(event);
      battleHud?.hover();
    },
    options,
  );
  canvas.addEventListener('lostpointercapture', cancelPress, options);
  canvas.addEventListener(
    'contextmenu',
    (event) => {
      if (!battleHud) return;
      event.preventDefault();
      if (windows.menuOpen || closeSlots) return;
      const at = point(event);
      battleHud.contextMenu(at && board?.cellAt(at));
    },
    options,
  );
  function handleBattleKey(event: KeyboardEvent): void {
    if (
      event.defaultPrevented ||
      windows.menuOpen ||
      closeSlots ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey
    )
      return;
    if (
      fastButton.isConnected &&
      !fastButton.inert &&
      event.key.toLowerCase() === 'f'
    ) {
      if (!event.repeat) fastButton.click();
      event.preventDefault();
    } else if (battleHud?.shortcut(event.key, event.repeat))
      event.preventDefault();
  }

  // Creator stops key events at the canvas before they reach window on bubble.
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.target === canvas) handleBattleKey(event);
    },
    { ...options, capture: true },
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.target !== canvas) handleBattleKey(event);
    },
    options,
  );

  const flush = () => void saves.flush();
  window.addEventListener('pagehide', flush, options);
  window.addEventListener('blur', flush, options);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') flush();
    },
    options,
  );

  function close() {
    if (closed) return closed;
    events.abort();
    lifetime.abort();
    closeSlots?.();
    releaseInput();
    training.close();
    duel.close();
    playback.close();
    renderer?.close();
    board?.close();
    battleHud?.close();
    signal.removeEventListener('abort', close);
    session.returnToTitle();
    closed = saves.dispose();
    windows.close();
    screen.remove();
    return closed;
  }

  function leave() {
    void close().then(() => {
      if (!signal.aborted) onTitle();
    });
  }

  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  return {
    saves,
    close,
    start() {
      void audio.unlock().catch(() => undefined);
      void session.newGame();
    },
  };
}
