import { battleSpeakerUnit } from '../../battle/map/deployment';
import { levelUpPerson } from '../../state/records/growth';
import type { CampaignState } from '../../state/records/campaign';
import {
  GS,
  R_SPRITES,
  S_SPRITES,
  SORTIE_EXCLUDED,
  SORTIE_FORCED,
  SORTIE_PENDING,
  SORTIE_RING,
} from '../../state/records/layout';
import type {
  EexHandler,
  EexHost,
  EexInvocation,
  EexPending,
} from '../machine/host';
import { eexDataHandler } from './data';
import { dialog3Battle, dialog3Header } from './dialog3';
import {
  COMMON_EXTENSION_SUBS,
  extensionNumbers,
  runCommonExtension,
} from './extensions';
import { readEexInteger, type EexIntegerWidth } from './operands';
import {
  changeClass,
  getItemHandler,
  join,
  loseItem,
  raisePartyToAverage,
  setEquipment,
  writePersonAttribute,
  type EexItem,
  type EexClass,
} from './party';
import {
  complete,
  effects,
  effectWait,
  inputWait,
  type CommonEexProtocol,
  type CommonEffect,
  type CommonInput,
  type CommonResult,
} from './protocol';
import {
  appendEexHistory,
  eexSpeaker,
  expandEexText,
  writeEexText,
} from './text';
import { transfer, type TransferRules } from './transfer';

const CHOICE = 0x494fc8;
const MENU = GS + 0x10;
const TOOLBAR = 0x501fff;
const DRAWN = 0x501bfb;
type Handler = EexHandler<CampaignState, CommonEexProtocol>;
type Execute = Handler['execute'];
type Resume = NonNullable<Handler['resume']>;

export interface CommonHostOptions extends TransferRules {
  readonly items: readonly EexItem[];
  readonly classes?: readonly EexClass[];
  readonly recomputeAbilities?: (game: CampaignState, person: number) => void;
}

function operand(
  game: CampaignState,
  invocation: EexInvocation,
  index: number,
  width: EexIntegerWidth = 'u16',
): number {
  return readEexInteger(
    game.variables,
    invocation.instruction.args[index],
    width,
  );
}

function scriptText(invocation: EexInvocation, index = 0): string {
  const value = invocation.instruction.args[index];
  if (typeof value !== 'string')
    throw new TypeError('Expected EEX text operand');
  return value;
}

const reject = {
  kind: 'reject',
  reason: 'Reply payload does not match this EEX request',
} as const;
const ack: Resume = (_game, _invocation, _pending, reply) =>
  (
    reply.kind === 'effect'
      ? reply.payload?.kind === 'done'
      : reply.payload?.kind === 'ack'
  )
    ? complete
    : reject;
const synchronous = (execute: Execute): Handler => ({ execute });
const acknowledged = (execute: Execute): Handler => ({ execute, resume: ack });

function toolbar(
  game: CampaignState,
  invocation: EexInvocation,
): CommonEffect[] {
  if (invocation.site.scenarioKind !== 'story' || game.memory.r8(MENU) === 0)
    return [];
  game.resetToolbarGreetings();
  return [
    { kind: 'menu', visible: true, buttons: game.memory.r8(TOOLBAR) !== 0 },
  ];
}

function dialogPages(
  game: CampaignState,
  text: string,
  battle: boolean,
): Extract<CommonInput, { kind: 'dialogue' }>[] {
  let speaker: number | null = null;
  const pages: Extract<CommonInput, { kind: 'dialogue' }>[] = [];
  for (const [index, page] of text.split('\n&').entries()) {
    let segment = page;
    if (index > 0 || segment.startsWith('&')) {
      const value = index > 0 ? segment : segment.slice(1);
      const newline = value.indexOf('\n');
      const header = newline < 0 ? value : value.slice(0, newline);
      if (battle && /^\d{1,3}$/.test(header)) {
        const slot = Number(header);
        if (slot >= 250 || !game.unit(slot).onMap) break;
        speaker = game.unit(slot).personId;
      } else {
        speaker =
          battle && header === ''
            ? game.memory.r16(0x4b5df0)
            : eexSpeaker(game, header);
      }
      segment = newline < 0 ? '' : value.slice(newline + 1);
    }
    const unit =
      battle && speaker !== null && speaker !== 0xffff
        ? battleSpeakerUnit(game, speaker)
        : undefined;
    if (battle && speaker !== null && speaker !== 0xffff && !unit?.onMap)
      continue;
    pages.push({
      kind: 'dialogue',
      speaker: speaker === 0xffff ? null : speaker,
      text: expandEexText(game, segment),
      style: 0x20,
      ...(unit && {
        battleAnchor: { person: unit.personId, cell: unit.position },
      }),
    });
  }
  return pages;
}

function hasTalkPages(text: string): boolean {
  // Carriage returns are dropped before splitting. A trailing newline
  // terminates the final line without opening another page.
  return text.replace(/\r/g, '') !== '';
}

function dialogueSpeaker(speaker: number | null): CommonEffect {
  return {
    kind: 'dialogue-speaker',
    speaker:
      speaker !== null && speaker >= 0 && speaker < 0x400 ? speaker : null,
  };
}

function dialogueWait(
  game: CampaignState,
  invocation: EexInvocation,
  cursor: Extract<CommonEexProtocol['continuation'], { kind: 'dialogue' }>,
  effects?: readonly CommonEffect[],
): CommonResult {
  const { pages } = cursor;
  let { index } = cursor;
  const initial = [...(effects ?? [])];
  if (invocation.site.scenarioKind === 'story') {
    while (index < pages.length && !hasTalkPages(pages[index].text))
      initial.push(dialogueSpeaker(pages[index++].speaker));
  }
  if (index === pages.length)
    return {
      kind: 'complete',
      effects: [
        ...initial,
        ...(invocation.nextOp === 0x14 ? [] : toolbar(game, invocation)),
      ],
    };
  const page = pages[index];
  const cell = page.battleAnchor?.cell;
  if (cell && (game.variables.ev(4087) & 0xff) === 0)
    return inputWait(page, { ...cursor, index }, [
      ...initial,
      { kind: 'battle-camera', cell, dialogueFocus: true },
    ]);
  return inputWait(
    page,
    { ...cursor, index },
    initial.length ? initial : effects,
  );
}

const dialogue: Handler = {
  execute(game, invocation) {
    const pages = dialogPages(
      game,
      scriptText(invocation),
      invocation.site.scenarioKind === 'battle',
    );
    if (pages.length === 0) return complete;
    const hide: CommonEffect[] =
      game.memory.r8(TOOLBAR) !== 0
        ? [{ kind: 'menu', visible: false, buttons: false }]
        : [];
    return dialogueWait(
      game,
      invocation,
      { kind: 'dialogue', pages, index: 0 },
      hide,
    );
  },
  resume(game, invocation, pending, reply) {
    const c = pending.continuation;
    if (
      reply.kind !== 'input' ||
      reply.payload?.kind !== 'ack' ||
      c?.kind !== 'dialogue'
    )
      return reject;
    return dialogueWait(game, invocation, { ...c, index: c.index + 1 });
  },
};

function singleDialogue(
  invocation: EexInvocation,
  speaker: number | null,
  text: string,
  style: number,
): CommonResult {
  if (invocation.site.scenarioKind === 'story' && !hasTalkPages(text))
    return { kind: 'complete', effects: [dialogueSpeaker(speaker)] };
  return inputWait({ kind: 'dialogue', text, speaker, style });
}

type Dialog3Continuation = Extract<
  CommonEexProtocol['continuation'],
  { kind: 'dialogue-three' }
>;

function nextDialog3(
  game: CampaignState,
  invocation: EexInvocation,
  cursor: Dialog3Continuation,
  initialEffects: CommonEffect[] = [],
): CommonResult {
  for (let index = cursor.index; index < cursor.segments.length; index++) {
    const entry = dialog3Header(game, cursor.segments[index]);
    game.variables.setEv(4031, entry.unitMode);
    const dialogue =
      invocation.site.scenarioKind === 'battle'
        ? dialog3Battle(game, entry.persons, entry.mask)
        : { persons: entry.persons };
    if (dialogue) {
      const { persons, focus } = dialogue;
      const effects = [...initialEffects];
      if (focus && (game.variables.ev(4087) & 0xff) === 0)
        effects.push({
          kind: 'battle-camera',
          cell: focus,
          dialogueFocus: true,
        });
      return inputWait(
        { kind: 'dialogue-three', persons, mask: entry.mask, text: entry.text },
        { ...cursor, index },
        effects,
      );
    }
    game.variables.setEv(4031, cursor.savedUnitMode);
  }
  const restore = invocation.nextOp === 0x7a ? [] : toolbar(game, invocation);
  return { kind: 'complete', effects: initialEffects.concat(restore) };
}

const dialog3: Handler = {
  execute(game, invocation) {
    const text = scriptText(invocation);
    const segments = text.startsWith('&') ? text.slice(1).split('\n&') : [];
    const hide: CommonEffect[] =
      game.memory.r8(TOOLBAR) !== 0
        ? [{ kind: 'menu', visible: false, buttons: false }]
        : [];
    return nextDialog3(
      game,
      invocation,
      {
        kind: 'dialogue-three',
        segments,
        index: 0,
        savedUnitMode: game.variables.ev(4031),
      },
      hide,
    );
  },
  resume(game, invocation, pending, reply) {
    const cursor = pending.continuation;
    if (
      reply.kind !== 'input' ||
      reply.payload?.kind !== 'ack' ||
      cursor?.kind !== 'dialogue-three'
    )
      return reject;
    game.variables.setEv(4031, cursor.savedUnitMode);
    return nextDialog3(game, invocation, {
      ...cursor,
      index: cursor.index + 1,
    });
  },
};

const info: Handler = {
  execute(game, invocation) {
    const category = game.variables.ev(4071);
    if (category === 0)
      return singleDialogue(
        invocation,
        null,
        expandEexText(game, scriptText(invocation)),
        0x20,
      );
    const changed = appendEexHistory(
      game,
      category & 0xff,
      scriptText(invocation),
    );
    game.variables.setEv(4071, 0);
    return {
      kind: 'complete',
      changed: true,
      effects: changed ? [{ kind: 'history-changed' }] : [],
    };
  },
  resume(game, _invocation, _pending, reply) {
    if (reply.kind !== 'input' || reply.payload?.kind !== 'ack') return reject;
    game.variables.setEv(4071, 0);
    return complete;
  },
};

function choiceResult(
  game: CampaignState,
  pending: Parameters<Resume>[2],
  reply: Parameters<Resume>[3],
): ReturnType<Resume> {
  if (
    pending.request.kind !== 'input' ||
    pending.request.payload.kind !== 'choice' ||
    reply.kind !== 'input' ||
    reply.payload?.kind !== 'choice' ||
    !Array.isArray(reply.payload.selected)
  )
    return reject;
  const { options, maximum, modal } = pending.request.payload;
  const selected = reply.payload.selected;
  const multi = pending.continuation?.kind === 'multi-choice';
  const unique = new Set(selected);
  if (
    (!modal && selected.length !== 1) ||
    selected.length > maximum ||
    unique.size !== selected.length ||
    selected.some(
      (index) =>
        !Number.isInteger(index) || index < 0 || index >= options.length,
    )
  )
    return reject;
  if (multi) {
    for (const index of selected) game.variables.setEv(index, 1);
  } else if (selected.length > 0) {
    game.memory.w32(CHOICE, selected[0] + 1);
  }
  return { kind: 'complete', changed: selected.length !== 0 };
}

const choice: Handler = {
  execute(game, invocation) {
    const options = expandEexText(game, scriptText(invocation))
      .split('\n')
      .filter(Boolean)
      .slice(0, 6)
      .map((line) => line.replace(/\r/g, ''));
    if (options.length === 0) return complete;
    const id = operand(game, invocation, 1);
    if (id === 0x3ff && game.variables.ev(4083) !== 0)
      return { kind: 'fault', reason: 'Choice duel requires the duel host' };
    return inputWait({
      kind: 'choice',
      options,
      portrait: id === 0xffff ? 0 : id,
      modal: false,
      maximum: 1,
    });
  },
  resume: (game, _invocation, pending, reply) =>
    choiceResult(game, pending, reply),
};

function modalChoiceInput(game: CampaignState, invocation: EexInvocation) {
  const [mode = 0, maximum = 0] = extensionNumbers(
    game,
    invocation.instruction,
  );
  const options = expandEexText(game, invocation.instruction.ext?.text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 9);
  if (options.length === 0) return undefined;
  const wait = inputWait(
    {
      kind: 'choice',
      options,
      portrait: null,
      modal: true,
      maximum:
        mode === 0
          ? 1
          : maximum > 0
            ? Math.min(maximum, options.length)
            : options.length,
    },
    mode !== 0 ? { kind: 'multi-choice' } : undefined,
  );
  return { options, wait };
}

const modalChoice: Handler = {
  execute(game, invocation) {
    const input = modalChoiceInput(game, invocation);
    if (!input) return complete;
    if (input.wait.continuation)
      input.options.forEach((_, index) => game.variables.setEv(index, 0));
    return input.wait;
  },
  resume: (game, _invocation, pending, reply) =>
    choiceResult(game, pending, reply),
};

const yesNo: Handler = {
  execute: () => inputWait({ kind: 'yes-no', text: '可以吗？' }),
  resume(game, invocation, _pending, reply) {
    if (
      reply.kind !== 'input' ||
      reply.payload?.kind !== 'yes-no' ||
      typeof reply.payload.yes !== 'boolean'
    )
      return reject;
    return {
      kind: 'complete',
      test: Number(reply.payload.yes) === operand(game, invocation, 0),
    };
  },
};

const fade: Handler = {
  execute(game, invocation) {
    const toBlack = invocation.instruction.op === 0x1d;
    if (!toBlack) game.memory.w8(DRAWN, 1);
    return effectWait({ kind: 'fade', toBlack });
  },
  resume(game, invocation, pending, reply) {
    const valid = ack(game, invocation, pending, reply);
    if (valid.kind === 'reject') return valid;
    const changed =
      invocation.instruction.op === 0x1d && game.memory.r8(DRAWN) !== 0;
    if (invocation.instruction.op === 0x1d) game.memory.w8(DRAWN, 0);
    return { kind: 'complete', changed };
  },
};

const changeResource: Handler = {
  execute(game, invocation) {
    const kind = operand(game, invocation, 0, 'u8');
    const op = operand(game, invocation, 1, 'u8');
    const value = operand(game, invocation, 2, 'u32');
    if (kind === 0 && op < 3) {
      const previous = game.gold;
      game.gold =
        op === 0 ? value : op === 1 ? previous + value : previous - value;
      return { kind: 'complete', changed: game.gold !== previous };
    }
    if (kind === 1) {
      const previous = game.memory.r8(0x510cf9);
      game.memory.w8(0x510cf9, value);
      return { kind: 'complete', changed: previous !== (value & 0xff) };
    }
    if (kind === 2 && op < 3) {
      const from = game.loyalty;
      if (op === 0) {
        game.loyalty = value;
        return { kind: 'complete', changed: game.loyalty !== from };
      }
      const to =
        op === 1 ? Math.min(100, from + value) : Math.max(0, from - value);
      return effectWait(
        { kind: 'loyalty', from, to },
        { kind: 'loyalty', value: to },
      );
    }
    return complete;
  },
  resume(game, _invocation, pending, reply) {
    if (
      reply.kind !== 'effect' ||
      reply.payload?.kind !== 'done' ||
      pending.continuation?.kind !== 'loyalty'
    )
      return reject;
    const changed = game.loyalty !== pending.continuation.value;
    game.loyalty = pending.continuation.value;
    return { kind: 'complete', changed };
  },
};

function label(
  game: CampaignState,
  invocation: EexInvocation,
  kind: 'title' | 'place' | 'chapter',
): CommonResult {
  const chapter = kind === 'chapter';
  const text = expandEexText(game, scriptText(invocation, chapter ? 1 : 0));
  const number = chapter ? operand(game, invocation, 0) : undefined;
  if (number !== undefined)
    game.memory.w8(0x510cf9, Math.max(0, (number & 0xff) - 1));
  else
    writeEexText(
      game,
      kind === 'title' ? 0x49f1cc : 0x4b0758,
      kind === 'title' ? 22 : 23,
      text,
    );
  const payload: CommonEffect = { kind: 'label', label: kind, text, number };
  return !chapter && game.memory.r8(DRAWN) !== 0
    ? inputWait({ kind: 'message', text, style: 2 }, undefined, [payload])
    : effectWait(payload);
}

function changeScene(
  game: CampaignState,
  invocation: EexInvocation,
): CommonResult {
  const mode = operand(game, invocation, 0, 'u8');
  const a = (i: number) => operand(game, invocation, i);
  const normalize = (value: number) => (value === 0xffff ? 0 : value);
  let index: number;
  switch (mode) {
    case 0:
      index = normalize(a(1));
      break;
    case 1:
      index =
        a(2) === 0
          ? 114
          : a(1) !== 0xffff
            ? a(1)
            : a(3) !== 0xffff
              ? a(3) + 40
              : 114;
      break;
    case 2:
      index = normalize(a(3));
      break;
    case 3:
      index =
        (a(4) === 0xffff ? 99 : a(4)) + (game.variables.ev(4051) & 0xff) * 100;
      game.memory.w16(0x510cfe, index);
      game.variables.setEv(4051, 0);
      break;
    default:
      return effectWait({ kind: 'frame' });
  }
  game.memory.w8(0x4ac63c, mode);
  game.memory.w8(0x4ac63d, mode === 3 ? 0xff : index);
  return effectWait({
    kind: 'background',
    mode,
    index: mode === 3 ? index & 0xffff : index & 0xff,
  });
}

function sprite(game: CampaignState, invocation: EexInvocation): CommonResult {
  const base = invocation.instruction.op === 0x75 ? S_SPRITES : R_SPRITES;
  const address = base + 2 * operand(game, invocation, 0);
  const value = operand(game, invocation, 1);
  const changed = game.memory.r16(address) !== value;
  game.memory.w16(address, value);
  return { kind: 'complete', changed };
}

function sortieSetup(
  game: CampaignState,
  invocation: EexInvocation,
): CommonResult {
  const memory = game.memory;
  const enabled = (operand(game, invocation, 0) & 0xff) !== 0;
  if (!enabled) {
    game.sortieMax = 1;
    game.resetSortie();
    return {
      kind: 'complete',
      changed: true,
      effects:
        invocation.site.scenarioKind === 'story'
          ? [{ kind: 'menu', visible: false, buttons: false }]
          : [],
    };
  }
  const maximum = operand(game, invocation, 1, 'raw');
  game.sortieMax = maximum === 0 ? 1 : maximum & 0xff;
  [SORTIE_FORCED, SORTIE_EXCLUDED].forEach((base, ring) => {
    const cursor = SORTIE_RING + ring * 4;
    const start = memory.r32(cursor);
    for (let entry = 0; entry < 5; ++entry) {
      memory.w16(
        base + 2 * (start + entry),
        operand(game, invocation, 2 + ring * 5 + entry),
      );
    }
    memory.w32(cursor, start + 5 === 20 ? 0 : start + 5);
  });
  memory.w8(TOOLBAR, 1);
  if (invocation.site.scenarioKind !== 'story')
    return { kind: 'complete', changed: true };
  game.resetToolbarGreetings();
  return {
    kind: 'complete',
    changed: true,
    effects: [{ kind: 'menu', visible: true, buttons: true }],
  };
}

const common: Readonly<Partial<Record<number, Handler>>> = {
  0x04: yesNo,
  0x06: synchronous(sortieSetup),
  0x07: synchronous((game) => {
    const pending = game.memory.r32(SORTIE_PENDING) !== 0;
    if (pending) game.memory.w32(SORTIE_PENDING, 0);
    return { kind: 'complete', test: pending, changed: pending };
  }),
  0x08: synchronous((game, invocation) => {
    const value = operand(game, invocation, 0);
    const changed = game.memory.r8(MENU) !== (value & 0xff);
    game.memory.w8(MENU, value);
    return {
      kind: 'complete',
      changed,
      effects: value === 0 ? [] : toolbar(game, invocation),
    };
  }),
  0x09: acknowledged((game, i) => {
    const milliseconds = 100 * operand(game, i, 0, 'raw');
    return milliseconds > 0
      ? effectWait({ kind: 'delay', milliseconds })
      : complete;
  }),
  0x0d: synchronous((game) => {
    const changed = game.memory.r8(MENU) !== 0;
    game.memory.w8(MENU, 0);
    return { kind: 'complete', changed };
  }),
  0x12: choice,
  0x13: synchronous((game, i) => {
    const test = game.memory.r32s(CHOICE) === operand(game, i, 0, 'i32');
    if (test) game.memory.w32(CHOICE, -1);
    return { kind: 'complete', test, changed: test };
  }),
  0x14: dialogue,
  0x7a: dialog3,
  0x15: acknowledged((game, i) =>
    i.site.scenarioKind === 'battle'
      ? { kind: 'fault', reason: 'Battle dialogue requires unit selection' }
      : singleDialogue(
          i,
          operand(game, i, 0, 'i16'),
          expandEexText(game, scriptText(i, 2)),
          0,
        ),
  ),
  0x16: info,
  0x11: synchronous((game, i) => {
    const offset = game.variables.ev(4051);
    const scenario = (Math.imul(offset, 200) + operand(game, i, 0)) & 0xffff;
    const changed = scenario !== game.scenario || offset !== 0;
    game.scenario = scenario;
    game.variables.setEv(4051, 0);
    return { kind: 'complete', changed, effects: [{ kind: 'actors-clear' }] };
  }),
  0x17: acknowledged((game, i) => label(game, i, 'place')),
  0x18: acknowledged((game, i) => label(game, i, 'title')),
  0x1c: fade,
  0x1d: fade,
  0x1e: acknowledged(() => effectWait({ kind: 'frame' })),
  0x22: acknowledged((game, i) =>
    effectWait({ kind: 'movie', id: operand(game, i, 0) }),
  ),
  0x23: acknowledged((game, i) =>
    effectWait({
      kind: 'audio',
      channel: 'se',
      id: operand(game, i, 0),
      mode: operand(game, i, 1, 'raw'),
    }),
  ),
  0x24: synchronous((game, i) => {
    const id = operand(game, i, 0);
    const track = id === 0xff ? 0xff : id + 2;
    if (track > 0xff || (track === 0xff && id !== 0xff)) return complete;
    const changed = game.memory.r8(GS + 4) !== track;
    game.memory.w8(GS + 4, track);
    return {
      kind: 'complete',
      changed,
      effects: [{ kind: 'audio', channel: 'bgm', id: track }],
    };
  }),
  0x27: acknowledged(changeScene),
  0x2c: acknowledged((game, i) => {
    const values = [1, 2, 3]
      .map((index) => operand(game, i, index))
      .map((value) => (value === 0xffff ? 0 : value));
    return effectWait({
      kind: 'caption',
      text: expandEexText(game, scriptText(i)),
      x: values[0],
      y: values[1],
      style: values[2],
    });
  }),
  0x2f: synchronous(() => effects({ kind: 'actors-clear' })),
  0x35: synchronous(sprite),
  0x37: synchronous((game, i) => {
    const value =
      [game.gold, Math.min(game.scenario >> 1, 127), game.loyalty][
        operand(game, i, 0)
      ] ?? 0;
    const threshold = operand(game, i, 1, 'raw');
    const cmp = operand(game, i, 2);
    return {
      kind: 'complete',
      test:
        cmp === 0
          ? value >= threshold
          : cmp === 1
            ? value < threshold
            : value === threshold,
    };
  }),
  0x3a: changeResource,
  0x67: acknowledged((game, i) => label(game, i, 'chapter')),
  0x69: acknowledged((game, i) =>
    inputWait({
      kind: 'message',
      text: expandEexText(game, scriptText(i)),
      style: 2,
    }),
  ),
  0x6a: synchronous(() => ({
    kind: 'transition',
    transition: { kind: 'title' },
  })),
  0x6e: synchronous((game, i) => ({
    kind: 'complete',
    test:
      game.random.draw(100, 'test_random') <
      Math.min(100, operand(game, i, 0, 'u8')),
    changed: true,
  })),
  0x6f: synchronous(loseItem),
  0x75: synchronous(sprite),
};

const extensions = new Set<number>(COMMON_EXTENSION_SUBS);
const extension = synchronous(runCommonExtension);

function equalsCheckpointData(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (
    !actual ||
    !expected ||
    typeof actual !== 'object' ||
    typeof expected !== 'object'
  )
    return false;
  if (Array.isArray(actual) !== Array.isArray(expected)) return false;
  const fields = Object.entries(expected).filter(
    ([, value]) => value !== undefined,
  );
  if (
    Object.keys(actual).filter(
      (key) => actual[key as keyof typeof actual] !== undefined,
    ).length !== fields.length
  )
    return false;
  return fields.every(
    ([key, value]) =>
      Object.hasOwn(actual, key) &&
      equalsCheckpointData(actual[key as keyof typeof actual], value),
  );
}

/** Check reconstructible story input against its decoded instruction and saved variables. */
export function verifyStoryInput(
  game: CampaignState,
  invocation: EexInvocation,
  pending: EexPending<CommonEexProtocol>,
): boolean {
  const { instruction } = invocation;
  if (pending.request?.kind !== 'input') return false;
  const matches = (result?: CommonResult) =>
    result?.kind === 'wait' &&
    equalsCheckpointData(pending.request, result.request) &&
    equalsCheckpointData(pending.continuation, result.continuation);
  const continuation = pending.continuation;
  switch (instruction.op) {
    case 0x14: {
      if (continuation?.kind !== 'dialogue') return false;
      const { index } = continuation;
      const pages = dialogPages(game, scriptText(invocation), false);
      return (
        Number.isInteger(index) &&
        index >= 0 &&
        index < pages.length &&
        matches(inputWait(pages[index], { kind: 'dialogue', pages, index }))
      );
    }
    case 0x7a: {
      if (continuation?.kind !== 'dialogue-three') return false;
      const { index, savedUnitMode } = continuation;
      const text = scriptText(invocation);
      const segments = text.startsWith('&') ? text.slice(1).split('\n&') : [];
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= segments.length ||
        !Number.isInteger(savedUnitMode) ||
        savedUnitMode < 0 ||
        savedUnitMode > 0xffffffff
      )
        return false;
      const {
        persons,
        mask,
        text: page,
        unitMode,
      } = dialog3Header(game, segments[index]);
      return (
        game.variables.ev(4031) === unitMode &&
        matches(
          inputWait(
            { kind: 'dialogue-three', persons, mask, text: page },
            { kind: 'dialogue-three', index, segments, savedUnitMode },
          ),
        )
      );
    }
    case 0x16:
      return (
        game.variables.ev(4071) === 0 && matches(info.execute(game, invocation))
      );
    case 0x17:
    case 0x18:
      return (
        game.memory.r8(DRAWN) !== 0 &&
        matches(
          inputWait({
            kind: 'message',
            text: expandEexText(game, scriptText(invocation)),
            style: 2,
          }),
        )
      );
    case 0x72:
      return (
        instruction.ext?.sub === 34 &&
        matches(modalChoiceInput(game, invocation)?.wait)
      );
    case 0x04:
    case 0x12:
    case 0x15:
    case 0x69:
      return matches(common[instruction.op]?.execute(game, invocation));
    default:
      return false;
  }
}

export function createCommonEexHost(
  options: CommonHostOptions,
): EexHost<CampaignState, CommonEexProtocol> {
  const items = new Map(options.items.map((item) => [item.id, item]));
  const grant = getItemHandler(items);
  const classes = options.classes
    ? new Map(options.classes.map((cls) => [cls.id, cls]))
    : undefined;
  const partyJoin = synchronous((game, invocation) =>
    join(game, invocation, { classes, levelUp: options.levelUp }),
  );
  const equipment = synchronous((game, invocation) =>
    setEquipment(game, invocation, items),
  );
  const classChange = synchronous((game, invocation) =>
    changeClass(game, invocation, items, classes, options.recomputeAbilities),
  );
  const attributes = synchronous((game, invocation) => {
    const changed = writePersonAttribute(
      game,
      operand(game, invocation, 0),
      operand(game, invocation, 1, 'u8'),
      operand(game, invocation, 2, 'u8'),
      operand(game, invocation, 3, 'raw'),
      options.growthSum,
    );
    return changed === undefined ? complete : { kind: 'complete', changed };
  });
  const dataTransfer = synchronous((game, instruction) =>
    transfer(game, instruction, options),
  );
  const partyToAverage = synchronous((game) => ({
    kind: 'complete',
    changed: raisePartyToAverage(
      game,
      options.levelUp ??
        ((state, person, levels) =>
          levelUpPerson(state, person, levels, () => undefined)),
    ),
  }));
  return {
    handler(instruction) {
      if (instruction.op === 0x72) {
        const sub = instruction.ext?.sub;
        if (sub === 18) return partyToAverage;
        return sub === 34
          ? modalChoice
          : sub !== undefined && extensions.has(sub)
            ? extension
            : undefined;
      }
      if (instruction.op === 0x38) return attributes;
      if (instruction.op === 0x3b) return partyJoin;
      if (instruction.op === 0x3d) return grant;
      if (instruction.op === 0x3e) return equipment;
      if (instruction.op === 0x52) return classChange;
      if (instruction.op === 0x78) return dataTransfer;
      return eexDataHandler(instruction) ?? common[instruction.op];
    },
  };
}
