import type { DomainEvent } from '../events/domain';
import type { ScenarioState } from '../model/types';
import {
  byId,
  choice,
  DataError,
  id,
  integer,
  object,
} from '../model/validation';
import type { Command, Script } from './script';

type Immediate = Extract<Command, { op: 'end' | 'if' | 'set' | 'jump' }>;
type Blocking = Exclude<Command, Immediate>;
export type Request = Blocking & { readonly token: string };

export interface Checkpoint {
  readonly script: string;
  readonly step: string;
  readonly sequence: number;
  readonly status: 'ready' | 'waiting' | 'done';
}

export type Response =
  | { readonly token: string; readonly kind: 'confirm' }
  | { readonly token: string; readonly kind: 'option'; readonly option: string }
  | { readonly token: string; readonly kind: 'event'; readonly event: string }
  | {
      readonly token: string;
      readonly kind: 'result';
      readonly outcome: 'victory' | 'defeat';
    };

interface NarrativeCommit {
  readonly checkpoint: Checkpoint;
  readonly scenario: ScenarioState;
  readonly events: readonly DomainEvent[];
}

export type NarrativeResult =
  | (NarrativeCommit & { readonly kind: 'waiting'; readonly request: Request })
  | (NarrativeCommit & { readonly kind: 'done' })
  | {
      readonly kind: 'rejected';
      readonly code: 'response' | 'budget';
      readonly step: string;
    };

export function startScript(script: Script): Checkpoint {
  return {
    script: script.id,
    step: script.entry,
    sequence: 0,
    status: 'ready',
  };
}

export function validateCheckpoint(raw: unknown, script: Script): Checkpoint {
  const row = object(raw, 'checkpoint');
  const checkpoint = {
    script: id(row.script, 'checkpoint.script'),
    step: id(row.step, 'checkpoint.step'),
    sequence: integer(
      row.sequence,
      'checkpoint.sequence',
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    status: choice(row.status, 'checkpoint.status', [
      'ready',
      'waiting',
      'done',
    ]),
  };
  const command = byId(script.steps, checkpoint.step, 'checkpoint.step');
  if (
    checkpoint.script !== script.id ||
    (checkpoint.status === 'waiting' &&
      (checkpoint.sequence === 0 || !isBlocking(command))) ||
    (checkpoint.status === 'done' && command.op !== 'end')
  ) {
    throw new DataError('checkpoint', 'incompatible script position');
  }
  return checkpoint;
}

function isBlocking(command: Command): command is Blocking {
  return (
    command.op !== 'end' &&
    command.op !== 'if' &&
    command.op !== 'set' &&
    command.op !== 'jump'
  );
}

function makeRequest(
  command: Blocking,
  checkpoint: Checkpoint,
  scope: string,
): Request {
  return {
    ...command,
    token: scope + ':' + checkpoint.script + ':' + checkpoint.sequence,
  };
}

function respond(
  command: Request,
  response: Response,
  scenario: ScenarioState,
): { next: string; scenario: ScenarioState; event?: DomainEvent } | undefined {
  if (command.token !== response.token) return;
  if (command.op === 'choose') {
    const option =
      response.kind === 'option' &&
      command.options.find((option) => option.id === response.option);
    if (option) return { scenario, next: option.next };
    return;
  }
  const next = command.next;
  if (command.op === 'wait') {
    if (response.kind === 'event' && response.event === command.event)
      return { next, scenario };
    return;
  }
  if (command.op === 'battle') {
    if (response.kind !== 'result') return;
    return {
      next,
      scenario: {
        ...scenario,
        variables: {
          ...scenario.variables,
          [command.result]: response.outcome,
        },
      },
      event: {
        type: 'story-variable',
        variable: command.result,
        value: response.outcome,
      },
    };
  }
  if (response.kind !== 'confirm') return;
  if (command.op === 'move') {
    return {
      next,
      scenario: {
        ...scenario,
        actors: { ...scenario.actors, [command.actor]: command.to },
      },
      event: { type: 'actor-moved', actor: command.actor, to: command.to },
    };
  }
  if (command.op === 'scene') {
    return {
      next,
      scenario: { ...scenario, scene: command.scene },
      event: { type: 'scene-changed', scene: command.scene },
    };
  }
  return { next, scenario };
}

export function advanceScript(
  script: Script,
  checkpoint: Checkpoint,
  scenario: ScenarioState,
  scope: string,
  response?: Response,
  budget = 128,
): NarrativeResult {
  integer(budget, 'budget', 1, 4096);
  let current = validateCheckpoint(checkpoint, script);
  let state = scenario;
  const events: DomainEvent[] = [];
  const steps = new Map(script.steps.map((command) => [command.id, command]));
  const rejected = (code: 'response' | 'budget'): NarrativeResult => ({
    kind: 'rejected',
    code,
    step: current.step,
  });
  if (response && current.status !== 'waiting') return rejected('response');
  if (current.status === 'done')
    return { kind: 'done', checkpoint: current, scenario: state, events };

  for (let count = 0; count < budget; count++) {
    const command = steps.get(current.step);
    if (!command)
      throw new DataError('checkpoint.step', 'missing step ' + current.step);
    if (isBlocking(command)) {
      if (current.status === 'ready') {
        current = {
          ...current,
          status: 'waiting',
          sequence: current.sequence + 1,
        };
      }
      const request = makeRequest(command, current, scope);
      if (!response)
        return {
          kind: 'waiting',
          checkpoint: current,
          request,
          scenario: state,
          events,
        };
      const commit = respond(request, response, state);
      if (!commit) return rejected('response');
      state = commit.scenario;
      if (commit.event) events.push(commit.event);
      current = { ...current, step: commit.next, status: 'ready' };
      response = undefined;
      continue;
    }
    if (command.op === 'end') {
      return {
        kind: 'done',
        checkpoint: { ...current, status: 'done' },
        scenario: state,
        events,
      };
    }
    if (command.op === 'set') {
      state = {
        ...state,
        variables: { ...state.variables, [command.variable]: command.value },
      };
      events.push({
        type: 'story-variable',
        variable: command.variable,
        value: command.value,
      });
    }
    const next =
      command.op === 'if'
        ? scenarioValue(state, command.variable) === command.equals
          ? command.yes
          : command.no
        : command.next;
    current = { ...current, step: next };
  }
  return rejected('budget');
}

function scenarioValue(state: ScenarioState, key: string) {
  return Object.hasOwn(state.variables, key) ? state.variables[key] : undefined;
}
