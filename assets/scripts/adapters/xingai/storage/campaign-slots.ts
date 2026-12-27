import {
  AUTOSAVE_SLOT,
  MANUAL_SLOT_COUNT,
  type CampaignSlotStorage,
  type CampaignSlotSummary,
} from '../../../application/xingai/storage/campaign-slots';
import {
  CampaignSave,
  decodeCampaignSaveSummary,
  type EncodedCampaignSave,
} from '../../../core/xingai/save/campaign-slot';

const DATABASE = 'xingai.campaign-slots';
const VERSION = 1;
const STORE = 'slots';
const OPEN_TIMEOUT_MS = 3000;

function validSlot(slot: unknown): slot is number {
  return (
    typeof slot === 'number' &&
    Number.isInteger(slot) &&
    slot >= AUTOSAVE_SLOT &&
    slot < MANUAL_SLOT_COUNT
  );
}

function checkSlot(slot: number): void {
  if (!validSlot(slot)) throw new RangeError(`Invalid campaign slot ${slot}`);
}

function readRecord(record: unknown) {
  if (
    typeof record !== 'object' ||
    record === null ||
    !('slot' in record) ||
    !validSlot(record.slot) ||
    !('body' in record) ||
    typeof record.body !== 'string' ||
    !('summary' in record) ||
    typeof record.summary !== 'string'
  )
    throw new TypeError('Invalid campaign slot record');

  const { slot, body, summary } = record;
  const metadata = decodeCampaignSaveSummary(summary);
  const embedded = CampaignSave.decode(body).summary;
  if (
    metadata.version !== embedded.version ||
    metadata.scenario !== embedded.scenario ||
    metadata.savedAt !== embedded.savedAt ||
    metadata.chapterTitle !== embedded.chapterTitle
  )
    throw new TypeError('Campaign slot summary does not match its body');
  return { slot, save: { body, summary }, metadata };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(DATABASE, VERSION);
    let failed = false;
    function fail(error: unknown) {
      failed = true;
      globalThis.clearTimeout(timeout);
      reject(error);
    }
    // An open can queue behind a blocked delete or upgrade without its own blocked event.
    const timeout = globalThis.setTimeout(() => {
      fail(new DOMException('Campaign storage open timed out', 'TimeoutError'));
    }, OPEN_TIMEOUT_MS);
    request.onblocked = () => {
      fail(new DOMException('Campaign storage is blocked', 'BlockedError'));
    };
    request.onerror = () => fail(request.error);
    request.onupgradeneeded = () => {
      if (failed) request.transaction?.abort();
      else request.result.createObjectStore(STORE, { keyPath: 'slot' });
    };
    request.onsuccess = () => {
      globalThis.clearTimeout(timeout);
      const database = request.result;
      if (failed) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

export class IndexedDbCampaignSlotStorage implements CampaignSlotStorage {
  private pending = Promise.resolve();

  async read(slot: number): Promise<EncodedCampaignSave | undefined> {
    checkSlot(slot);
    return this.enqueue(async () => {
      const record = await this.transaction<unknown>('readonly', (store) =>
        store.get(slot),
      );
      return record === undefined ? undefined : readRecord(record).save;
    });
  }

  async replace(
    slot: number,
    { body, summary }: EncodedCampaignSave,
  ): Promise<void> {
    checkSlot(slot);
    return this.enqueue(async () => {
      const record = { slot, body, summary };
      readRecord(record);
      await this.transaction('readwrite', (store) => store.put(record));
    });
  }

  list(): Promise<readonly CampaignSlotSummary[]> {
    return this.enqueue(async () => {
      const records = await this.transaction<unknown[]>('readonly', (store) =>
        store.getAll(),
      );
      const summaries: CampaignSlotSummary[] = [];
      for (const record of records) {
        try {
          const { slot, metadata } = readRecord(record);
          summaries.push({ slot, ...metadata });
        } catch {
          // A corrupt or unsupported record does not hide other slots.
        }
      }
      return summaries;
    });
  }

  clearAutosave(): Promise<void> {
    return this.enqueue(async () => {
      await this.transaction('readwrite', (store) =>
        store.delete(AUTOSAVE_SLOT),
      );
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async transaction<T>(
    mode: IDBTransactionMode,
    start: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const database = await openDatabase();
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(STORE, mode);
        const request = start(transaction.objectStore(STORE));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => {
          reject(
            transaction.error ??
              new DOMException(
                'Campaign storage transaction aborted',
                'AbortError',
              ),
          );
        };
      });
    } finally {
      database.close();
    }
  }
}
