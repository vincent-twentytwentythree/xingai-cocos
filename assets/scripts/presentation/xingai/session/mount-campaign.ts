import { createCampaignSession } from '../../../application/xingai/session/campaign';
import type {
  CommonEffect,
  CommonEexProtocol,
} from '../../../core/xingai/eex/handlers/protocol';
import type { SessionUpdate } from '../../../application/xingai/session/session';
import { ContentError } from '../../../application/xingai/content';
import { playPresentedMovie } from '../boot/intro';
import type { XingaiTitleContext } from '../boot/mount-title';
import { StoryRenderer } from '../story/renderer';
import { logicalPoint } from '../title/input';
import { CampaignWindows } from '../windows/windows';
import { CampaignPlayback } from './campaign-playback';

export function mountCampaign(
  { root, content, media, audio, signal }: XingaiTitleContext,
  onTitle: () => void,
): void {
  const canvas = document.getElementById('GameCanvas');
  if (!(canvas instanceof HTMLCanvasElement))
    throw new Error('Missing Creator game canvas');
  const screen = document.createElement('main');
  screen.dataset.xingaiCampaign = '';
  document.body.append(screen);
  let idleGeneration: number | undefined;
  const windows = new CampaignWindows(screen, canvas, content, {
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
  const events = new AbortController();
  let lifetime = new AbortController();
  let generation: number | undefined;
  let renderer: StoryRenderer | undefined;
  let queue = Promise.resolve();
  let press: { id: number; generation: number } | undefined;
  let failed = false;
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

  function backButton() {
    const back = document.createElement('button');
    back.type = 'button';
    back.textContent = '返回標題';
    back.onclick = () => {
      close();
      onTitle();
    };
    return back;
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

  async function present(
    effect: CommonEffect,
    scene: StoryRenderer,
    stage: AbortSignal,
  ): Promise<void> {
    if (effect.kind === 'audio' || effect.kind === 'movie') {
      await playback.apply(effect, stage);
      return;
    }
    await windows.effect(effect, stage);
    if (!stage.aborted) await scene.apply(effect);
  }

  async function render(
    update: SessionUpdate<CommonEexProtocol>,
    stage: AbortSignal,
    scene: StoryRenderer,
  ) {
    if (update.entered) windows.enter(update.entered.index % 2 === 0);
    for (const effect of update.effects) {
      if (stage.aborted) return;
      await present(effect, scene, stage);
    }
    if (stage.aborted) return;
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
          windows.show(
            step.pending,
            stage,
            (reply) => session.reply(reply),
            (id) => scene.actorAnchor(id),
          );
        } else {
          await present(request.payload, scene, stage);
          if (request.payload.kind === 'delay')
            await wait(request.payload.milliseconds, stage);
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
        close();
        onTitle();
        break;
      case 'battle-turn': {
        const panel = document.createElement('section');
        panel.dataset.xingaiReviewEnd = '';
        const heading = document.createElement('h2');
        heading.textContent = '我軍階段';
        const marker = document.createElement('small');
        marker.textContent = `試玩版 T21 · ${step.location.file.replace(/\.eex$/, '')}`;
        const detail = document.createElement('p');
        detail.textContent =
          '出陣完畢。本次試玩到此結束，戰場畫面與操作尚未開放。';
        const back = backButton();
        panel.append(marker, heading, detail, back);
        prompt.append(panel);
        back.focus({ preventScroll: true });
        break;
      }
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

  const session = createCampaignSession(content, (update, data) => {
    if (events.signal.aborted || signal.aborted || failed) return;
    windows.use(data);
    idleGeneration = undefined;
    press = undefined;
    if (!renderer || update.generation !== generation) {
      lifetime.abort();
      renderer?.close();
      lifetime = new AbortController();
      renderer = new StoryRenderer(root, media, {
        portrait: (face) =>
          `gfx/portraits/large/${String(face).padStart(3, '0')}.png`,
      });
      generation = update.generation;
      queue = Promise.resolve();
    }
    const stage = lifetime.signal;
    const scene = renderer;
    queue = queue
      .then(() => render(update, stage, scene))
      .catch((error: unknown) => {
        if (stage.aborted) return;
        failed = true;
        playback.close();
        scene.close();
        fault(error instanceof Error ? error.message : String(error));
      });
  });

  const point = (event: PointerEvent) =>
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
        !event.isPrimary ||
        event.button !== 0 ||
        idleGeneration === undefined ||
        windows.menuOpen ||
        !point(event)
      )
        return;
      press = { id: event.pointerId, generation: idleGeneration };
    },
    options,
  );
  canvas.addEventListener(
    'pointerup',
    (event) => {
      if (press?.id !== event.pointerId) return;
      const current = press;
      press = undefined;
      const at = point(event);
      if (at && !windows.menuOpen && current.generation === idleGeneration)
        session.click(current.generation, at.x, at.y);
    },
    options,
  );
  const cancelPress = (event: PointerEvent) => {
    if (press?.id === event.pointerId) press = undefined;
  };
  canvas.addEventListener('pointercancel', cancelPress, options);
  canvas.addEventListener('pointerleave', cancelPress, options);

  function close() {
    if (events.signal.aborted) return;
    events.abort();
    lifetime.abort();
    playback.close();
    renderer?.close();
    signal.removeEventListener('abort', close);
    session.returnToTitle();
    windows.close();
    screen.remove();
  }
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  else {
    void audio.unlock().catch(() => undefined);
    void session.newGame();
  }
}
