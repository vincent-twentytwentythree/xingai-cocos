import { readFileSync } from 'node:fs';
import { SaveSlots } from '../../assets/scripts/application/save-slots';
import type {
  SaveSlot,
  SlotStorage,
} from '../../assets/scripts/application/save-slots';
import { GameSession } from '../../assets/scripts/application/session';
import type {
  Campaign,
  Update,
} from '../../assets/scripts/application/session';
import { validateRewards } from '../../assets/scripts/core/inventory/progression';
import { validateCatalog } from '../../assets/scripts/core/model/catalog';
import { validateScript } from '../../assets/scripts/core/narrative/script';

function resource(name: string): unknown {
  return JSON.parse(
    readFileSync(
      new URL('../../assets/resources/data/' + name + '.json', import.meta.url),
      'utf8',
    ),
  );
}

const catalog = validateCatalog(resource('relay-catalog'));
export const campaign: Campaign = {
  catalog,
  script: validateScript(resource('relay-story')),
  rewards: validateRewards(resource('relay-rewards'), catalog),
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
};

export class MemorySlots implements SlotStorage {
  readonly data = new Map<SaveSlot, string>();
  fail = false;

  async read(slot: SaveSlot): Promise<string | null> {
    return this.data.get(slot) ?? null;
  }

  async write(slot: SaveSlot, data: string): Promise<void> {
    if (this.fail) throw new Error('Quota exceeded');
    this.data.set(slot, data);
  }
}

export function setup(backend = new MemorySlots()) {
  const slots = new SaveSlots(backend);
  return { session: new GameSession(campaign, slots), backend, slots };
}

export function confirm(session: GameSession): Update {
  const request = session.view().request;
  if (!request) throw new Error('Expected active narrative request');
  return session.respond({ kind: 'confirm', token: request.token });
}

export function reachGate(
  session: GameSession,
  option: 'bell' | 'quiet' = 'quiet',
): void {
  session.start();
  session.equip('mara', 'pike');
  const choice = confirm(session).view.request;
  if (choice?.op !== 'choose') throw new Error('Expected tide route choice');
  session.respond({ kind: 'option', token: choice.token, option });
  if (option === 'bell') confirm(session);
  confirm(session);
  confirm(session);
}

export function beginBattle(session: GameSession): Update {
  const request = session.view().request;
  if (request?.op !== 'wait') throw new Error('Expected gate event');
  return session.respond({
    kind: 'event',
    token: request.token,
    event: request.event,
  });
}
