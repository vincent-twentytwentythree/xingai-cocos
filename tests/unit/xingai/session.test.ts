import { expect, it, vi } from 'vitest';
import {
  XingaiSession,
  type SessionPorts,
  type SessionUpdate,
} from '../../../assets/scripts/application/xingai/session/session';
import type { EexDocument } from '../../../assets/scripts/core/xingai/eex/decode/decode';
import type { CommonEexProtocol as Protocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import { EexMachine } from '../../../assets/scripts/core/xingai/eex/machine/machine';

type State = { next?: number };

function document(id: number): EexDocument {
  return {
    id: `fixture-${id}`,
    file: `fixture-${id}.eex`,
    kind: 'story',
    scenario_index: id,
    version: [1, 2],
    tlv: [],
    scenes: [
      {
        index: 0,
        offset: 0,
        sections: [
          {
            index: 0,
            offset: 0,
            title: null,
            body_off: 12,
            body_end: 22,
            conditions: [{ op: 0, name: 'end', args: [], off: 10 }],
            body: [
              { op: 0x16, name: 'task', args: [], off: 12 },
              { op: 0, name: 'end', args: [], off: 20 },
            ],
          },
        ],
      },
    ],
  };
}

function fixture() {
  const updates: SessionUpdate<Protocol>[] = [];
  const release = vi.fn();
  const ports: SessionPorts<State, Protocol> = {
    newCampaign: async () => ({ state: {}, firstScenario: 1 }),
    async openScenario(index) {
      const machine = new EexMachine<State, Protocol>(document(index), {
        handler() {
          if (index === 4) return undefined;
          return {
            execute: () => ({
              kind: 'wait',
              request: {
                kind: 'input',
                payload: {
                  kind: 'choice',
                  options: ['Hills', 'Valley'],
                  portrait: null,
                  modal: true,
                  maximum: 1,
                },
              },
            }),
            resume(state, _site, _pending, reply) {
              if (reply.kind !== 'input' || reply.payload.kind !== 'choice')
                return { kind: 'reject', reason: 'Choose a route' };
              if (index === 1)
                state.next = reply.payload.selected[0] === 0 ? 2 : 4;
              return { kind: 'complete' };
            },
          };
        },
      });
      return { machine, release: () => release(index) };
    },
    nextScenario(state, index) {
      return index === 1 ? state.next : undefined;
    },
    async yieldControl() {},
    publish: (update) => updates.push(update),
  };
  function waiting() {
    const phase = updates.at(-1)?.phase;
    if (phase?.kind !== 'waiting') throw new Error('No pending player input');
    return phase;
  }
  return { ports, updates, waiting, release };
}

it('publishes typed waits, rejects stale replies, and opens the selected stage', async () => {
  const { ports, updates, waiting, release } = fixture();
  const session = new XingaiSession(ports);
  await session.newGame();
  const { token } = waiting().pending;
  expect(
    session.reply({ ...token, kind: 'input', payload: { kind: 'ack' } }),
  ).toBe(true);
  expect(waiting().rejected).toContain('Choose a route');
  const answer = {
    ...token,
    kind: 'input',
    payload: { kind: 'choice', selected: [0] },
  } as const;
  expect(session.reply(answer)).toBe(true);
  expect(session.reply(answer)).toBe(false);
  await vi.waitFor(() => expect(waiting().location.index).toBe(2));
  expect(
    updates.flatMap(({ accepted }) => (accepted ? [accepted.reply] : [])),
  ).toEqual([answer]);
  expect(session.reply(answer)).toBe(false);
  expect(release.mock.calls).toEqual([[1]]);
  session.returnToTitle();
  expect(release.mock.calls).toEqual([[1], [2]]);
});

it('reports the first unsupported instruction at its location', async () => {
  const { ports, updates, waiting, release } = fixture();
  const session = new XingaiSession(ports);
  await session.newGame();
  session.reply({
    ...waiting().pending.token,
    kind: 'input',
    payload: { kind: 'choice', selected: [1] },
  });
  await vi.waitFor(() =>
    expect(updates.at(-1)?.phase).toMatchObject({
      kind: 'fault',
      index: 4,
      message: expect.stringContaining(
        'fixture-4.eex scene 0 section 0 body #0 task',
      ),
      fault: { code: 'missing-handler' },
    }),
  );
  expect(release.mock.calls).toEqual([[1], [4]]);
});

it('releases a stage completed after returning to title without publishing its entry', async () => {
  const { ports, updates, release } = fixture();
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const session = new XingaiSession({
    ...ports,
    async openScenario(index, state) {
      await gate;
      return ports.openScenario(index, state);
    },
  });
  const starting = session.newGame();
  await Promise.resolve();
  session.returnToTitle();
  finish();
  await starting;
  expect(updates.at(-1)?.phase.kind).toBe('title');
  expect(updates.some(({ entered }) => entered)).toBe(false);
  expect(release).toHaveBeenCalledWith(1);
});
