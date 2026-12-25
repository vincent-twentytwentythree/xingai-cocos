import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ScenarioState } from '../../assets/scripts/core/model/types';
import {
  advanceScript,
  startScript,
  validateCheckpoint,
} from '../../assets/scripts/core/narrative/runner';
import type {
  NarrativeResult,
  Response,
} from '../../assets/scripts/core/narrative/runner';
import { validateScript } from '../../assets/scripts/core/narrative/script';

const source: unknown = JSON.parse(
  readFileSync(
    new URL('../../assets/resources/data/relay-story.json', import.meta.url),
    'utf8',
  ),
);
const script = validateScript(source);
const initial: ScenarioState = {
  scene: 'dock',
  variables: {},
  actors: {},
  rewards: [],
};

function waiting(result: NarrativeResult) {
  if (result.kind !== 'waiting') throw new Error('Expected story request');
  return result;
}

function answer(
  result: ReturnType<typeof waiting>,
  response?: Response,
  scope = 'playing',
) {
  return advanceScript(
    script,
    result.checkpoint,
    result.scenario,
    scope,
    response ?? { kind: 'confirm', token: result.request.token },
  );
}

describe('STORY-01 interpreter and suspended checkpoints', () => {
  it.each(['bell', 'quiet'])(
    'runs the %s branch and resumes event and battle waits',
    (option) => {
      const first = waiting(
        advanceScript(script, startScript(script), initial, 'playing'),
      );
      const choices = waiting(answer(first));
      expect(choices.request.op).toBe('choose');
      expect(
        answer(choices, {
          kind: 'option',
          token: choices.request.token,
          option: 'missing',
        }),
      ).toMatchObject({ kind: 'rejected' });
      let next = waiting(
        answer(choices, {
          kind: 'option',
          token: choices.request.token,
          option,
        }),
      );
      expect(next.scenario.variables.warned).toBe(option === 'bell');
      if (option === 'bell') {
        expect(next.request.id).toBe('bell-echo');
        next = waiting(answer(next));
      }
      expect(next.request.op).toBe('move');
      const scene = waiting(answer(next));
      expect(scene.scenario.actors.mara).toEqual({ x: 2, y: 1 });
      const gate = waiting(answer(scene));
      expect(gate.scenario.scene).toBe('bridge');
      expect(
        answer(gate, {
          kind: 'event',
          token: gate.request.token,
          event: 'closed',
        }),
      ).toMatchObject({ kind: 'rejected' });
      const event: Response = {
        kind: 'event',
        token: gate.request.token,
        event: 'gate-open',
      };
      const battle = waiting(answer(gate, event));
      expect(battle.request.op).toBe('battle');
      expect(answer(battle, event)).toMatchObject({ kind: 'rejected' });

      const checkpoint: unknown = JSON.parse(JSON.stringify(battle.checkpoint));
      const restored = waiting(
        advanceScript(
          script,
          validateCheckpoint(checkpoint, script),
          battle.scenario,
          'loaded',
        ),
      );
      const response: Response = {
        kind: 'result',
        outcome: 'victory',
        token: battle.request.token,
      };
      expect(answer(restored, response, 'loaded')).toMatchObject({
        kind: 'rejected',
      });
      const reward = waiting(
        answer(
          restored,
          { ...response, token: restored.request.token },
          'loaded',
        ),
      );
      const uninterrupted = waiting(answer(battle, response));
      expect(reward.checkpoint).toEqual(uninterrupted.checkpoint);
      expect(reward.scenario).toEqual(uninterrupted.scenario);
      expect(reward.request).toMatchObject({
        op: 'reward',
        reward: 'relay-coil',
      });
      const tower = waiting(answer(reward, undefined, 'loaded'));
      const dialogue = waiting(answer(tower, undefined, 'loaded'));
      expect(dialogue.scenario.scene).toBe('tower');
      expect(answer(dialogue, undefined, 'loaded')).toMatchObject({
        kind: 'done',
      });
    },
  );
});

describe('STORY-02 validation and execution budget', () => {
  it.each([
    [{ op: 'invented' }, /op: expected one of/],
    [
      { op: 'say', next: 'first', speaker: 'Mara', text: 5 },
      /text: expected nonempty text/,
    ],
    [{ op: 'jump', next: 'missing' }, /unknown step missing/],
  ])('rejects invalid step %#', (step, message) => {
    expect(() =>
      validateScript({
        version: 1,
        id: 'test',
        entry: 'first',
        steps: [{ id: 'first', ...step }],
      }),
    ).toThrow(message);
  });

  it('rejects cycles atomically and accepts a program at the budget', () => {
    const first = {
      id: 'first',
      op: 'set',
      variable: 'attempted',
      value: true,
      next: 'last',
    };
    const build = (last: object) =>
      validateScript({
        version: 1,
        id: 'test',
        entry: 'first',
        steps: [first, { id: 'last', ...last }],
      });
    const loop = build({ op: 'jump', next: 'first' });
    expect(
      advanceScript(loop, startScript(loop), initial, 'playing', undefined, 8),
    ).toMatchObject({ kind: 'rejected', code: 'budget' });
    expect(initial.variables).toEqual({});
    const ends = build({ op: 'end' });
    expect(
      advanceScript(ends, startScript(ends), initial, 'playing', undefined, 2),
    ).toMatchObject({
      kind: 'done',
      scenario: { variables: { attempted: true } },
    });
  });
});
