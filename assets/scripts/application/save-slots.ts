export type SaveSlot = 'manual' | 'auto';

export interface SlotStorage {
  read(slot: SaveSlot): Promise<string | null>;
  /** Replace a slot atomically, leaving its previous value intact on failure. */
  write(slot: SaveSlot, contents: string): Promise<void>;
}

export class SaveSlots {
  private readonly pending = new Map<SaveSlot, Promise<void>>();

  constructor(private readonly storage: SlotStorage) {}

  read(slot: SaveSlot): Promise<string | null> {
    const previous = this.pending.get(slot);
    return previous
      ? previous.catch(() => undefined).then(() => this.storage.read(slot))
      : this.storage.read(slot);
  }

  write(slot: SaveSlot, data: string): Promise<void> {
    const previous = this.pending.get(slot) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.storage.write(slot, data));
    this.pending.set(slot, next);
    const finish = () => {
      if (this.pending.get(slot) === next) this.pending.delete(slot);
    };
    void next.then(finish, finish);
    return next;
  }
}
