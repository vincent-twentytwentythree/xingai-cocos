import { sys } from 'cc';
import type { SaveSlot, SlotStorage } from '../../application/save-slots';

const prefix = 'signal-bridge/save/';

export class CocosSlotStorage implements SlotStorage {
  async read(slot: SaveSlot): Promise<string | null> {
    return sys.localStorage.getItem(prefix + slot);
  }

  async write(slot: SaveSlot, contents: string): Promise<void> {
    sys.localStorage.setItem(prefix + slot, contents);
  }
}
