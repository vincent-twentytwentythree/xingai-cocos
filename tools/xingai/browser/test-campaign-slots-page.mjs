import { IndexedDbCampaignSlotStorage } from '../../../assets/scripts/adapters/xingai/storage/campaign-slots.ts';
import { encodeCampaignSave } from '../../../assets/scripts/core/xingai/save/campaign-slot.ts';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk.ts';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout.ts';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign.ts';

const slots = new IndexedDbCampaignSlotStorage();
const state = new CampaignState({
  image: new Uint8Array(IMAGE_SIZE),
  gbk: new Uint8Array(GBK_TABLE_SIZE),
  people: [],
  shops: [],
});
const slotNumbers = Array.from({ length: 11 }, (_, index) => index - 1);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function rejects(promise, name) {
  try {
    await promise;
  } catch (error) {
    assert(error.name === name, `Expected ${name}, received ${error}`);
    return;
  }
  throw new Error(`Expected ${name}, operation succeeded`);
}

function save(scenario, chapterTitle = `Chapter ${scenario}`, stage = {}) {
  state.scenario = scenario;
  return encodeCampaignSave(state, {
    savedAt: '2026-12-25T00:00:00.000Z',
    chapterTitle,
    playTime: 85,
    checkpoint: {
      kind: 'story',
      cursor: { id: 'R_001', scene: 0, phase: { kind: 'select' } },
      stage,
    },
  });
}

function open(version, onblocked) {
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open('xingai.campaign-slots', version);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked =
      onblocked ?? (() => reject(new Error('Upgrade blocked')));
  });
}

function rawSlots(database, mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('slots', mode);
    const request = action(transaction.objectStore('slots'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function expectSave(slot, expected) {
  const actual = await slots.read(slot);
  assert(
    actual?.body === expected.body && actual?.summary === expected.summary,
    `Slot ${slot} did not contain the expected body and summary`,
  );
}

export async function populate() {
  assert((await slots.read(-1)) === undefined, 'Expected empty autosave');
  for (const invalid of [-2, 10, 1.5, NaN, '0']) {
    await rejects(slots.read(invalid), 'RangeError');
    await rejects(slots.replace(invalid, save(1)), 'RangeError');
  }
  const saves = slotNumbers.map((slot) => save(slot + 1));
  await Promise.all(
    saves.map((entry, index) => slots.replace(slotNumbers[index], entry)),
  );
  const bytes = saves.reduce(
    (size, { body, summary }) =>
      size + new globalThis.TextEncoder().encode(body + summary).byteLength,
    0,
  );
  assert(
    bytes >= 7_000_000,
    `Expected real-size saves, received ${bytes} bytes`,
  );
  await verify();

  const newer = save(154);
  const first = slots.replace(0, newer);
  const between = expectSave(0, newer);
  const last = slots.replace(0, saves[1]);
  await Promise.all([first, between, last]);
  await expectSave(0, saves[1]);
  return bytes;
}

export async function verify() {
  const summaries = await slots.list();
  assert(summaries.length === 11, 'Expected eleven valid slots');
  for (const [index, slot] of slotNumbers.entries()) {
    assert(
      summaries[index].slot === slot && summaries[index].scenario === slot + 1,
      `Incorrect summary for slot ${slot}`,
    );
    await expectSave(slot, save(slot + 1));
  }
}

export async function corrupt() {
  const original = save(1);
  const inconsistent = { ...original, summary: save(2).summary };
  const metadata = JSON.parse(original.summary);
  const future = {
    ...original,
    summary: JSON.stringify({ ...metadata, version: metadata.version + 1 }),
  };
  await rejects(slots.replace(0, inconsistent), 'TypeError');
  await rejects(slots.replace(0, future), 'RangeError');
  await expectSave(0, original);

  const database = await open(1);
  try {
    const invalid = [
      inconsistent,
      future,
      { ...original, summary: '{' },
      { ...original, body: '{' },
      { summary: original.summary },
    ];
    for (const [slot, record] of invalid.entries()) {
      await rawSlots(database, 'readwrite', (store) =>
        store.put({ slot, ...record }),
      );
    }
    await rawSlots(database, 'readwrite', (store) =>
      store.put({ slot: 10, ...original }),
    );
    const visible = (await slots.list()).map(({ slot }) => slot);
    assert(
      JSON.stringify(visible) === '[-1,5,6,7,8,9]',
      `Unexpected slots with corrupt entries: ${visible}`,
    );
    const errors = [
      'TypeError',
      'RangeError',
      'SyntaxError',
      'SyntaxError',
      'TypeError',
    ];
    for (const [slot, name] of errors.entries())
      await rejects(slots.read(slot), name);
    await rawSlots(database, 'readwrite', (store) => store.delete(10));
    await Promise.all(
      invalid.map((_, slot) => slots.replace(slot, save(slot + 1))),
    );
  } finally {
    database.close();
  }
}

export async function interrupt() {
  const prototype = globalThis.IDBObjectStore.prototype;
  const put = prototype.put;
  let requestSucceeded = false;
  prototype.put = function (...args) {
    const request = put.apply(this, args);
    request.onsuccess = () => {
      requestSucceeded = true;
      this.transaction.abort();
    };
    return request;
  };
  try {
    const interrupted = rejects(slots.replace(0, save(42)), 'AbortError');
    await Promise.all([interrupted, expectSave(0, save(1))]);
    assert(
      requestSucceeded,
      'Native put did not succeed before its transaction was aborted',
    );
  } finally {
    prototype.put = put;
  }
}

export function quota() {
  return rejects(
    slots.replace(0, save(42, 'Quota', { padding: 'Q'.repeat(2_000_000) })),
    'QuotaExceededError',
  );
}

export async function clear() {
  const deletion = slots.clearAutosave();
  const afterDeletion = slots.read(-1);
  await deletion;
  assert((await afterDeletion) === undefined, 'Autosave remained after clear');
  assert(
    (await slots.list()).length === 10,
    'Manual slot was lost when clearing autosave',
  );
  await slots.clearAutosave();
}

export async function versionChange() {
  const prototype = globalThis.IDBObjectStore.prototype;
  const put = prototype.put;
  let changed = false;
  let upgraded;
  prototype.put = function (...args) {
    const request = put.apply(this, args);
    this.transaction.db.addEventListener('versionchange', () => {
      changed = true;
    });
    // Keep the native transaction open while Chrome requests a schema upgrade.
    const deadline = Date.now() + 1000;
    const waitForChange = () => {
      if (!changed && Date.now() < deadline)
        this.get(-1).onsuccess = waitForChange;
    };
    request.onsuccess = waitForChange;
    upgraded = open(2);
    return request;
  };
  try {
    await slots.replace(9, save(10));
    const database = await upgraded;
    database.close();
    assert(changed, 'Adapter connection missed the native versionchange event');
    await rejects(slots.read(9), 'VersionError');
  } finally {
    prototype.put = put;
  }
}

export async function blockedOpen() {
  const holder = await open(2);
  let releaseBlocked;
  const blocked = new Promise((resolve) => {
    releaseBlocked = resolve;
  });
  const upgrade = open(3, releaseBlocked);
  try {
    await blocked;
    await rejects(slots.replace(0, save(42)), 'TimeoutError');
    const record = await rawSlots(holder, 'readonly', (store) => store.get(0));
    assert(
      record.body === save(1).body,
      'A blocked open changed the previous save',
    );
  } finally {
    holder.close();
    const database = await upgrade;
    database.close();
  }
}
