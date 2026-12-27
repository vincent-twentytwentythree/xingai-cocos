/** Observe the loaded Creator campaign, optionally supplying its battle-reset clock. */
export async function observeSessionEvidence(
  {
    battleClock,
    successorSave,
    entrySaves,
    observeStoryActors = false,
    captureInstructions = true,
    observePlayerPrompts = false,
  } = {},
  tacticalCapture,
) {
  const { System, btoa, document, getComputedStyle, performance } = globalThis;
  const metrics = globalThis.xingaiCampaignMetrics;
  const startTacticalCapture = await tacticalCapture;
  const [{ XingaiSession }, { EexMachine }, { view }] = await Promise.all([
    System.import('chunks:///_virtual/session.ts'),
    System.import('chunks:///_virtual/machine.ts'),
    System.import('cc'),
  ]);
  const segments = [];
  const randomOwners = new WeakSet();
  const wrappedRandom = new WeakSet();
  const running = new WeakMap();
  let active;
  let sortieCommit;
  let tactical;
  const clockReads = [];
  const battleState = 0x4b3d08;

  function installBattleClock() {
    const original = performance.now;
    const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
    const site = new RegExp(':' + battleClock.line + ':(\\d+)\\)?$');
    performance.now = function () {
      const frame = new Error().stack?.split('\n')[2]?.trim();
      const column = Number(frame?.match(site)?.[1]);
      if (
        frame?.includes(battleClock.url + ':') &&
        column >= battleClock.column &&
        column < battleClock.column + 'performance.now()'.length
      ) {
        const measured = original.call(this);
        if (descriptor) Object.defineProperty(performance, 'now', descriptor);
        else delete performance.now;
        clockReads.push({ frame, measured, supplied: battleClock.seed });
        return battleClock.seed;
      }
      return original.call(this);
    };
  }

  const scenarioId = (file) => file.replace(/\.eex$/, '');
  const base64 = (bytes) => {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return btoa(binary);
  };
  function snapshot(game) {
    const { ranges, heap, pages } = game.memory.snapshot();
    return {
      memory: {
        ranges: ranges.map(base64),
        heap: base64(heap),
        pages: Object.fromEntries(
          Array.from(pages, ([key, bytes]) => [key, base64(bytes)]),
        ),
      },
      randomSeed: game.random.seed,
      ...(battleClock && {
        battle: {
          result: game.memory.r8(battleState + 1),
          round: game.memory.r8(battleState + 2) + 1,
        },
      }),
      choiceRegister: game.memory.r32(0x494fc8) | 0,
      state: {
        scenarioIndex: game.scenario,
        gold: game.gold,
        settings: Array.from({ length: 4 }, (_, i) =>
          game.memory.r8(0x4b0770 + i),
        ),
        party: game.party,
        inventory: game.inventory.entries().map(({ id, level, exp }) => ({
          id,
          lvl: level,
          exp,
        })),
        flags: Object.fromEntries(
          [1709, 1710, 1749].map((id) => [id, game.variables.flag(id)]),
        ),
        eventVariables: Object.fromEntries(
          [4025, 4027, 4051, 4071].map((id) => [id, game.variables.ev(id)]),
        ),
        consumables: Object.fromEntries(
          Array.from({ length: 0xff - 0xa0 }, (_, i) => i + 0xa0)
            .map((id) => [id, game.inventory.consumables(id)])
            .filter(([, count]) => count),
        ),
      },
    };
  }
  function wrap(prototype, name, observer) {
    const original = prototype[name];
    if (typeof original !== 'function')
      throw new TypeError('Published observer target is missing: ' + name);
    prototype[name] = function (...args) {
      return observer.call(this, original, args);
    };
  }
  if (observeStoryActors) {
    const [{ StoryStage, storyActorFrame }, { STORY_VIEW }] = await Promise.all(
      [
        System.import('chunks:///_virtual/stage.ts'),
        System.import('chunks:///_virtual/geometry.ts'),
      ],
    );
    const clipped = ({ x, y, width, height }, inset) => {
      const left = Math.max(STORY_VIEW.x, x + inset);
      const top = Math.max(STORY_VIEW.y, y + inset);
      const right = Math.min(
        STORY_VIEW.x + STORY_VIEW.width,
        x + width - inset,
      );
      const bottom = Math.min(
        STORY_VIEW.y + STORY_VIEW.height,
        y + height - inset,
      );
      return [left, top, right - left, bottom - top];
    };
    wrap(StoryStage.prototype, 'actorAt', function (original, [x, y]) {
      const person = original.call(this, x, y);
      if (active?.id.startsWith('R_') && active.idle) {
        const actor = this.actors().find((actor) => actor.person === person);
        const destination = actor && storyActorFrame(actor).destination;
        (active.actorClicks ??= []).push({
          location: {
            file: active.id + '.eex',
            scene: active.idle.activeScene,
            section: null,
            instruction: null,
          },
          after: active.events.length,
          idleOrdinal: active.idleCount,
          viewport: active.viewport,
          logical: [x, y],
          actor: destination
            ? {
                person,
                bounds: clipped(destination, 0),
                hitBounds: clipped(destination, 4),
              }
            : null,
        });
      }
      return person;
    });
  }
  if (successorSave || entrySaves)
    wrap(
      XingaiSession.prototype,
      'captureCheckpoint',
      function (original, args) {
        const save = original.apply(this, args);
        if (entrySaves && save && this.active?.entering && active)
          active.entrySave = save;
        if (
          successorSave &&
          save &&
          this.active?.entering &&
          active?.id === successorSave.file &&
          active.index === successorSave.index &&
          segments.at(-2)?.id === battleClock.scenario
        ) {
          if (globalThis.xingaiSuccessorSave)
            throw new Error('Repeated successor entry checkpoint');
          globalThis.xingaiSuccessorSave = save;
        }
        return save;
      },
    );
  // Entry publication captures the save before the successor's script runs.
  if (successorSave?.file.startsWith('S_'))
    wrap(XingaiSession.prototype, 'run', function (original, args) {
      if (
        active?.id === successorSave.file &&
        active.index === successorSave.index &&
        segments.at(-2)?.id === battleClock.scenario
      ) {
        if (!globalThis.xingaiSuccessorSave)
          throw new Error('Missing successor battle entry checkpoint');
        return Promise.resolve();
      }
      return original.apply(this, args);
    });
  function observeRandom(random) {
    const prototype = Object.getPrototypeOf(random);
    if (wrappedRandom.has(prototype)) return;
    wrappedRandom.add(prototype);
    wrap(prototype, 'draw', function (original, args) {
      const before = this.seed;
      const value = original.apply(this, args);
      if (active && randomOwners.has(this)) {
        const wait = active.waits.at(-1);
        const here = active.lastSite;
        active.random.push({
          site: here,
          eventIndex: active.events.length,
          bound: args[0],
          purpose: args[1],
          before,
          after: this.seed,
          value,
          consumed: args[0] >= 2,
          ...(wait?.request.payload.kind === 'training-command' &&
            wait.location.file === here?.file &&
            wait.location.scene === here.scene &&
            wait.location.section === here.section &&
            wait.location.instruction === here.pc && {
              trainingWait: active.waits.length - 1,
            }),
          ...(battleClock && { ordinal: this.snapshot().ordinal - 1 }),
        });
      }
      return value;
    });
  }
  wrap(XingaiSession.prototype, 'commitSortie', function (original, args) {
    const [, stage, selected] = args;
    sortieCommit = {
      selected,
      forced: stage.options.locked,
      parameter: 1,
      showedDialog: !stage.automatic,
    };
    try {
      return original.apply(this, args);
    } finally {
      sortieCommit = undefined;
    }
  });
  wrap(XingaiSession.prototype, 'emit', function (original, args) {
    const [phase, details] = args;
    if (details?.entered) {
      const { file, index } = details.entered;
      const { state, stage } = this.active;
      const id = scenarioId(file);
      metrics?.mark('stage-entry', { file: id, index, visit: segments.length });
      if (active) active.destination = id;
      tactical?.close();
      tactical = undefined;
      const { width, height } = view.getDesignResolutionSize();
      active = {
        id,
        index,
        viewport: [width, height],
        entry: snapshot(state),
        events: [],
        waits: [],
        replies: [],
        windows: [],
        sorties: [],
        effects: {},
        surfaces: [],
        random: [],
        faults: [],
      };
      segments.push(active);
      globalThis.restorePictureYield?.();
      if (battleClock?.scenario === id) {
        globalThis.observePicturePolls?.(state.memory, this.ports);
        active.instructionCount = 0;
        if (captureInstructions) active.instructions = [];
        if (!clockReads.length) installBattleClock();
      }
      const context = { segment: active, vmScene: 0 };
      running.set(stage.machine, context);
      observeRandom(state.random);
      if (id === battleClock?.scenario)
        tactical = startTacticalCapture?.(
          state,
          active,
          () => context.vmScene,
          observePlayerPrompts,
        );
      randomOwners.add(state.random);
    }
    const segment = active;
    tactical?.phase(phase);
    if (segment) {
      for (const effect of details?.effects ?? []) {
        segment.effects[effect.kind] = (segment.effects[effect.kind] ?? 0) + 1;
        if (
          effect.kind === 'training' &&
          effect.cue === 'result' &&
          effect.state.entry === 'script'
        ) {
          const accepted = details.accepted;
          if (accepted?.request.payload.kind !== 'training-command') {
            segment.faults.push('Training result without its accepted command');
            continue;
          }
          const { mode, landscape, fighters } = effect.state;
          (segment.trainingResults ??= []).push({
            after: segment.events.length,
            trainingWait: segment.waits.length - 1,
            location: accepted.location,
            data: {
              player: fighters[0].person,
              opponent: fighters[1].person,
              landscape,
              mode,
              result: effect.result,
            },
          });
        }
      }
      if (phase.kind === 'idle') {
        segment.idle = segment.lastSite;
        if (entrySaves) segment.idleCount = (segment.idleCount ?? 0) + 1;
      }
      if (sortieCommit) {
        const { state } = this.active;
        const selected = [];
        for (let slot = 0; slot <= sortieCommit.selected.length; slot++) {
          const person = state.memory.r16(0x48b350 + 2 * slot);
          if (person === 0xffff) break;
          selected.push(person);
        }
        segment.sorties.push({
          after: segment.events.length,
          // The script's committed limit can exceed the available roster.
          // Visible lineup slots are measured separately in the sortie dialog.
          data: { ...sortieCommit, maximum: state.sortieMax, selected },
          snapshot: snapshot(state),
        });
        sortieCommit = undefined;
      }
      if (phase.kind === 'waiting')
        segment.waits.push({
          after: segment.events.length,
          location: phase.location,
          request: phase.pending.request,
          ...(phase.pending.request.payload.kind === 'grant' &&
            this.active && { snapshot: snapshot(this.active.state) }),
          ...(battleClock &&
            phase.pending.request.payload.kind === 'yes-no' &&
            phase.pending.request.payload.text === '再玩一次吗？' &&
            this.active && { battle: snapshot(this.active.state).battle }),
        });
      if (details?.accepted) {
        const accepted = details.accepted;
        const payload = accepted.request.payload;
        if (payload.kind === 'caption' && payload.style === 0) {
          const observation = globalThis.xingaiPlayerWindow(
            segment.id,
            false,
            true,
          );
          if (observation) segment.windows.push(observation);
        }
        segment.replies.push({
          after: segment.events.length,
          ...accepted,
          ...(['choice', 'grant'].includes(accepted.request.payload.kind) &&
            this.active && { snapshot: snapshot(this.active.state) }),
        });
      }
      if (phase.kind === 'fault') segment.faults.push(phase.message);
    }
    const result = original.apply(this, args);
    if (segment) {
      const surface = [
        ...document.querySelectorAll(
          '[data-xingai-wait], [data-xingai-effect-wait]',
        ),
      ].map((node) => ({
        kind: Object.values(node.dataset)[0],
        text: node.innerText,
      }));
      if (surface.length && phase.location?.file === segment.id + '.eex')
        segment.surfaces.push(surface);
    }
    return result;
  });
  wrap(EexMachine.prototype, 'advance', function (original, args) {
    const context = running.get(this);
    const started = metrics && performance.now();
    const result = original.apply(this, args);
    if (context) {
      const { segment } = context;
      if (metrics && context.vmScene !== result.cursor.scene)
        metrics.mark('scene-change', {
          file: segment.id,
          visit: segments.length - 1,
          from: context.vmScene,
          to: result.cursor.scene,
          advanceMs: performance.now() - started,
        });
      context.vmScene = result.cursor.scene;
      if (result.kind === 'finish' || result.kind === 'transition') {
        segment.finish = result.reason ?? result.transition;
        if (segment.id.startsWith('S_')) {
          globalThis.finishPictureTicks?.();
          segment.exit = snapshot(args[0]);
        }
        if (battleClock || result.transition?.kind === 'title')
          segment.exitSite = segment.lastSite;
      }
      if (result.kind === 'yield' && result.reason !== 'budget')
        context.section = undefined;
    }
    return result;
  });
  wrap(XingaiSession.prototype, 'release', function (original, args) {
    const stage = this.active;
    const segment = stage && running.get(stage.stage.machine)?.segment;
    if (segment?.id.startsWith('R_') && segment.finish?.kind === 'title')
      segment.exit = snapshot(stage.state);
    const result = original.apply(this, args);
    // The native story exit follows actor-click cleanup and precedes the next entry.
    if (segment?.id.startsWith('R_') && segment.finish) {
      metrics?.mark('stage-exit', {
        file: segment.id,
        index: segment.index,
        visit: segments.length - 1,
      });
      segment.exit ??= snapshot(stage.state);
    }
    return result;
  });
  wrap(EexMachine.prototype, 'invocation', function (original, args) {
    const result = original.apply(this, args);
    const context = running.get(this);
    if (!context || !result || args[0].pending) return result;
    const { site, instruction } = result;
    const { segment } = context;
    segment.lastSite = site;
    const observingBattle = battleClock?.scenario === segment.id;
    if (observingBattle) segment.instructionCount++;
    if (segment.instructions)
      segment.instructions.push([
        site.scene,
        site.section,
        site.block,
        site.pc,
        site.offset,
        site.opcode,
      ]);
    if (site.block !== 'body') return result;
    if (
      context.section === undefined ||
      (observingBattle &&
        (context.section !== site.section || context.scene !== site.scene))
    ) {
      context.section = site.section;
      context.scene = site.scene;
      segment.events.push({
        kind: 'section',
        scene: site.scene,
        section: site.section,
        instruction: null,
        data: {
          title:
            this.document.scenes[site.scene].sections[site.section].title ?? '',
        },
      });
    }
    // Battle instructions use a compact stream to keep section and RNG indices stable.
    if (observingBattle) return result;
    const data = { operation: site.operation, depth: site.depth };
    if (site.operation === 'set_flag' && instruction.args.length === 2)
      [data.flag, data.flagValue] = instruction.args;
    else data.arguments = instruction.args;
    segment.events.push({
      kind: 'instruction',
      scene: site.scene,
      section: site.section,
      instruction: site.pc,
      data,
    });
    return result;
  });
  globalThis.xingaiEvidence = segments;
  if (battleClock) globalThis.xingaiBattleClockReads = clockReads;
  globalThis.xingaiPlayerWindow = (
    scenario,
    allowSortie,
    completedCaption = false,
    measureVisibility = false,
  ) => {
    if (active?.id !== scenario) return;
    const panel = document.querySelector(
      '[data-xingai-effect-wait], [data-xingai-wait]',
    );
    const battleSpeaker =
      panel?.dataset.xingaiBattleSpeaker ??
      panel?.dataset.xingaiCriticalSpeaker;
    const popup = panel?.dataset.xingaiWait === 'strategy-popup';
    const battleMessage = panel?.hasAttribute('data-xingai-battle-message');
    const site = active.lastSite;
    const live =
      (popup || battleMessage || battleSpeaker !== undefined) &&
      site?.file === scenario + '.eex'
        ? {
            location: {
              file: site.file,
              scene: site.scene,
              section: site.section,
              instruction: site.pc,
            },
            after: active.events.length,
            request: {
              payload: popup
                ? { kind: 'strategy-popup' }
                : battleMessage
                  ? { kind: 'message' }
                  : { kind: 'dialogue', speaker: Number(battleSpeaker) },
            },
          }
        : active.waits.at(-1);
    const canvas = document
      .getElementById('GameCanvas')
      .getBoundingClientRect();
    const caption = document.querySelector('[data-xingai-caption]');
    const scale = Math.min(
      canvas.width / active.viewport[0],
      canvas.height / active.viewport[1],
    );
    const originX = canvas.x + (canvas.width - active.viewport[0] * scale) / 2;
    const originY = canvas.y + (canvas.height - active.viewport[1] * scale) / 2;
    const rectangles = (nodes) =>
      nodes.map((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [
          (x - originX) / scale,
          (y - originY) / scale,
          width / scale,
          height / scale,
        ];
      });
    const point = (node, index) => {
      const rect = node.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, hit: node === hit?.closest('button') ? index : -1 };
    };
    if (!panel) {
      const toolbar =
        allowSortie &&
        document.querySelector(
          '[data-xingai-sortie-toolbar]:enabled:not([hidden])',
        );
      if (
        toolbar &&
        active.idle &&
        document.documentElement.dataset.xingaiPhase === 'idle'
      ) {
        return {
          file: active.id,
          location: {
            file: scenario + '.eex',
            scene: active.idle.activeScene,
            section: null,
            instruction: null,
          },
          after: active.events.length,
          kind: 'sortie-open',
          ready: true,
          viewport: active.viewport,
          boxes: rectangles([toolbar]),
          hitTargets: rectangles([toolbar]),
          lines: [
            getComputedStyle(toolbar).color === 'rgba(0, 0, 0, 0)'
              ? ''
              : toolbar.innerText,
          ],
          label: toolbar.title,
          speaker: '',
          targets: [point(toolbar, 0)],
        };
      }
      if (
        live?.request.payload.kind !== 'caption' ||
        !caption ||
        caption.hidden ||
        !caption.lastElementChild
      )
        return;
      if (completedCaption)
        return {
          file: active.id,
          location: live.location,
          after: live.after,
          kind: 'caption',
          ready: true,
          passive: true,
          viewport: active.viewport,
          boxes: rectangles([caption]),
          hitTargets: [],
          lines: caption.lastElementChild.innerText.split('\n'),
          speaker: '',
          hit: -1,
        };
      const typingLine = caption.dataset.typingLine;
      if (typingLine === undefined) return;
      if (
        active.windows.at(-1) &&
        active.windows.at(-1).kind === 'caption' &&
        active.windows.at(-1).typingLine === typingLine &&
        active.windows.at(-1).location.scene === live.location.scene &&
        active.windows.at(-1).location.section === live.location.section &&
        active.windows.at(-1).location.instruction === live.location.instruction
      )
        return;
      const x = canvas.x + canvas.width / 2;
      const y = canvas.y + canvas.height / 2;
      return {
        file: active.id,
        location: live.location,
        after: live.after,
        kind: 'caption',
        typingLine,
        ready: false,
        targets: [{ x, y, hit: document.elementFromPoint(x, y) ? 0 : -1 }],
      };
    }
    const kind = panel.dataset.xingaiEffectWait ?? panel.dataset.xingaiWait;
    if (live?.request.payload.kind !== kind) return;
    if (kind === 'training-command') {
      if (panel.dataset.trainingReady !== 'true') return;
      const buttons = [
        ...panel.querySelectorAll('[data-xingai-training-command]'),
      ];
      const enabled = buttons.filter((button) => !button.disabled);
      if (
        enabled.length !== live.request.payload.commands.length ||
        enabled.some(
          (button) =>
            !live.request.payload.commands.includes(
              button.dataset.xingaiTrainingCommand,
            ),
        )
      )
        return;
      const bounds = rectangles(buttons);
      const box = panel.querySelector('[data-xingai-training-box]');
      if (!box) return;
      return {
        file: active.id,
        location: live.location,
        after: live.after,
        kind,
        ready: true,
        viewport: active.viewport,
        boxes: rectangles([box]),
        hitTargets: bounds,
        lines: buttons.map((node) => node.innerText),
        speaker: '',
        trainingControls: buttons.map((node, index) => ({
          command: node.dataset.xingaiTrainingCommand,
          label: node.innerText,
          enabled: !node.disabled,
          bounds: bounds[index],
        })),
        targets: buttons.map((node, index) => point(node, index)),
      };
    }
    const system = panel.querySelector('[data-xingai-system]');
    const modal = kind === 'choice' && !!system;
    if (
      kind === 'choice' &&
      !modal &&
      panel.dataset.xingaiChoiceState !== 'ready'
    )
      return;
    const targets = [...panel.querySelectorAll('button')];
    const boxSelector = {
      choice: '[data-xingai-choice-box]',
      message: '[data-xingai-sand]',
      grant: '[data-xingai-sand]',
      dialogue:
        ':scope > [data-xingai-art], :scope > [data-xingai-sand-tiles] > [data-xingai-art]',
      'dialogue-three': ':scope > [data-xingai-art]',
      'strategy-popup':
        '[data-xingai-sand], [data-xingai-sand] > [data-xingai-art]',
    }[kind];
    const boxes = system
      ? [system]
      : kind === 'caption'
        ? [caption]
        : [...panel.querySelectorAll(boxSelector)];
    const textNodes = [
      ...new Set(
        [...panel.querySelectorAll('[data-xingai-glyph]')].map(
          (glyph) => glyph.parentElement,
        ),
      ),
    ];
    const speakerNode =
      kind === 'dialogue-three'
        ? panel.querySelector(':scope > p')
        : kind === 'dialogue' &&
            !panel.hasAttribute('data-xingai-battle-goal') &&
            !panel.querySelector('[data-xingai-sand]')
          ? textNodes.shift()
          : undefined;
    const speaker = speakerNode?.innerText ?? '';
    const text =
      kind === 'caption'
        ? [caption.lastElementChild]
        : kind === 'dialogue-three'
          ? textNodes.filter((node) => node !== speakerNode)
          : textNodes;
    const measured = (nodes) =>
      rectangles(nodes).map((bounds, index) => {
        const node = nodes[index];
        const style = getComputedStyle(node);
        const advanceSurface = node.hasAttribute('data-xingai-advance');
        return {
          bounds,
          visible: node.checkVisibility({
            opacityProperty: !advanceSurface,
            visibilityProperty: true,
          }),
          textured: style.backgroundImage !== 'none',
          text: node.textContent,
          ...(advanceSurface && { advanceSurface, opacity: style.opacity }),
        };
      });
    return {
      file: active.id,
      location: live.location,
      after: live.after,
      kind,
      modal,
      selected: modal
        ? targets.findIndex(
            (node) => node.getAttribute('aria-pressed') === 'true',
          )
        : -1,
      ready: panel.dataset.xingaiTextState !== 'typing',
      viewport: active.viewport,
      boxes: rectangles(boxes),
      hitTargets: rectangles(targets),
      lines: modal
        ? targets.map((node) =>
            [...node.childNodes]
              .filter((child) => child.nodeName !== 'I')
              .map((child) => child.textContent)
              .join(''),
          )
        : text.flatMap((node) => node.innerText.split('\n')),
      speaker,
      targets: targets.map((node, index) => {
        const target = point(node, index);
        return kind === 'yes-no'
          ? {
              ...target,
              logical: [
                (target.x - originX) / scale,
                (target.y - originY) / scale,
              ],
            }
          : target;
      }),
      ...(kind === 'yes-no' && {
        buttonLabels: targets.map((node) => node.innerText),
      }),
      ...(measureVisibility && {
        visibility: {
          art: measured(
            boxes.filter((node) => node.hasAttribute('data-xingai-art')),
          ),
          speaker: measured(
            speakerNode
              ? [...speakerNode.querySelectorAll('[data-xingai-glyph]')]
              : [],
          ),
          text: measured(
            text.flatMap((node) => [
              ...node.querySelectorAll('[data-xingai-glyph]'),
            ]),
          ),
          controls: measured(targets),
        },
        speakerId: live.request.payload.speaker,
        battleText: panel.dataset.xingaiBattleText,
        battleMessage,
        ...(panel.dataset.xingaiDialogueCameras && {
          dialogueCameras: JSON.parse(panel.dataset.xingaiDialogueCameras),
        }),
      }),
    };
  };
}
