import { parseCell } from '../model/catalog';
import type { Cell, StoryValue } from '../model/types';
import {
  choice,
  DataError,
  id,
  integer,
  list,
  object,
  text,
  unique,
} from '../model/validation';
import { parseStoryValue } from '../state/game';

type Step = { readonly id: string };
type Next = Step & { readonly next: string };
export type Command =
  | (Step & { readonly op: 'end' })
  | (Next & {
      readonly op: 'say';
      readonly speaker: string;
      readonly text: string;
    })
  | (Step & {
      readonly op: 'choose';
      readonly prompt: string;
      readonly options: readonly Option[];
    })
  | (Step & {
      readonly op: 'if';
      readonly variable: string;
      readonly equals: StoryValue;
      readonly yes: string;
      readonly no: string;
    })
  | (Next & {
      readonly op: 'set';
      readonly variable: string;
      readonly value: StoryValue;
    })
  | (Next & { readonly op: 'move'; readonly actor: string; readonly to: Cell })
  | (Next & { readonly op: 'scene'; readonly scene: string })
  | (Next & { readonly op: 'wait'; readonly event: string })
  | (Next & { readonly op: 'reward'; readonly reward: string })
  | (Next & {
      readonly op: 'battle';
      readonly map: string;
      readonly result: string;
    })
  | (Next & { readonly op: 'jump' });

export interface Option {
  readonly id: string;
  readonly label: string;
  readonly next: string;
}

export interface Script {
  readonly id: string;
  readonly entry: string;
  readonly steps: readonly Command[];
}

const operations = [
  'end',
  'say',
  'choose',
  'if',
  'set',
  'move',
  'scene',
  'wait',
  'reward',
  'battle',
  'jump',
] as const;

function parseStep(value: unknown, at: string): Command {
  const row = object(value, at);
  const step = id(row.id, at + '.id');
  const path = at + '.' + step;
  const op = choice(row.op, path + '.op', operations);
  if (op === 'end') return { id: step, op };
  if (op === 'choose') {
    const options = list(
      row.options,
      path + '.options',
      (value, at) => {
        const option = object(value, at);
        return {
          id: id(option.id, at + '.id'),
          label: text(option.label, at + '.label'),
          next: id(option.next, at + '.next'),
        };
      },
      1,
      12,
    );
    unique(options, path + '.options', (option) => option.id);
    return {
      id: step,
      op,
      prompt: text(row.prompt, path + '.prompt'),
      options,
    };
  }
  if (op === 'if') {
    return {
      id: step,
      op,
      variable: id(row.variable, path + '.variable'),
      equals: parseStoryValue(row.equals, path + '.equals'),
      yes: id(row.yes, path + '.yes'),
      no: id(row.no, path + '.no'),
    };
  }
  const head = { id: step, next: id(row.next, path + '.next') };
  switch (op) {
    case 'say':
      return {
        ...head,
        op,
        speaker: text(row.speaker, path + '.speaker'),
        text: text(row.text, path + '.text'),
      };
    case 'set':
      return {
        ...head,
        op,
        variable: id(row.variable, path + '.variable'),
        value: parseStoryValue(row.value, path + '.value'),
      };
    case 'move':
      return {
        ...head,
        op,
        actor: id(row.actor, path + '.actor'),
        to: parseCell(row.to, path + '.to'),
      };
    case 'scene':
      return { ...head, op, scene: id(row.scene, path + '.scene') };
    case 'wait':
      return { ...head, op, event: id(row.event, path + '.event') };
    case 'reward':
      return { ...head, op, reward: id(row.reward, path + '.reward') };
    case 'battle':
      return {
        ...head,
        op,
        map: id(row.map, path + '.map'),
        result: id(row.result, path + '.result'),
      };
    case 'jump':
      return { ...head, op };
  }
}

export function validateScript(raw: unknown): Script {
  const row = object(raw, '$');
  integer(row.version, 'version', 1, 1);
  const key = id(row.id, 'id');
  const entry = id(row.entry, 'entry');
  const steps = list(row.steps, 'steps', parseStep, 1);
  unique(steps, 'steps', (step) => step.id);
  const targets = new Set(steps.map((step) => step.id));
  if (!targets.has(entry))
    throw new DataError('entry', 'unknown step ' + entry);
  for (const step of steps) {
    const edges =
      step.op === 'end'
        ? []
        : step.op === 'if'
          ? [step.yes, step.no]
          : step.op === 'choose'
            ? step.options.map((option) => option.next)
            : [step.next];
    for (const target of edges) {
      if (!targets.has(target))
        throw new DataError('steps.' + step.id, 'unknown step ' + target);
    }
  }
  return { id: key, entry, steps };
}
