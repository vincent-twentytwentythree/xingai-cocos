import type { EexClass, EexItem } from '../eex/handlers/party';
import type { CampaignState } from '../state/records/campaign';
import { canEquip } from '../state/records/equipment';
import { BAG_SLOTS, CONSUMABLE_START, NO_ITEM } from '../state/records/layout';

export type TradeMode = 'buy' | 'sell';

export type TradeCommand =
  | { readonly kind: 'cancel' }
  | {
      readonly kind: 'buy-equipment';
      readonly item: number;
      readonly person: number;
    }
  | {
      readonly kind: 'buy-items' | 'sell-items';
      readonly item: number;
      readonly count: number;
    }
  | { readonly kind: 'sell-equipment'; readonly slot: number };

interface TradeRow {
  readonly id: number;
  readonly name: string;
  readonly price: number;
  readonly stock: number;
  readonly maxCount: number;
}

interface TradeEquipmentRow extends TradeRow {
  readonly level: number;
  readonly exp: number;
  readonly slot: number;
  readonly eligible: readonly number[];
}

export interface TradeOptions {
  readonly mode: TradeMode;
  readonly gold: number;
  readonly keepers: readonly [number, number];
  readonly people: readonly number[];
  readonly equipment: readonly TradeEquipmentRow[];
  readonly items: readonly TradeRow[];
}

function stockEquipment(state: CampaignState): number[] {
  const shop = state.activeShopRecord;
  const automatic = (state.variables.ev(4088) & 0xff) === 0;
  const level = automatic ? state.partyAverageLevel() : 1;
  const tier = level > 37 ? 2 : level > 17 ? 1 : 0;
  return Array.from({ length: 16 }, (_, row) => {
    if (!automatic || row >= 13)
      return shop?.equipment(automatic ? row - 13 : row) ?? NO_ITEM;
    const id = state.memory.r8(0x482427 + row);
    return id === NO_ITEM ? id : (id + tier) & 0xff;
  });
}

function stockItems(state: CampaignState): number[] {
  const ids: number[] = [];
  const shop = state.activeShopRecord;
  for (let row = 0; row < 16 && shop; ++row) {
    const id = shop.item(row);
    if (id === NO_ITEM) break;
    ids.push(id);
  }
  const ev = (index: number) => state.variables.ev(index) & 0xff;
  const extra: number[] = [];
  for (let i = 0; i < Math.min(ev(4092), 5); ++i) extra.push(200 + i);
  const groups = Math.min(ev(4091) + 1, 3);
  const perGroup = Math.min(ev(4090), 6);
  for (let group = 0; group < groups; ++group)
    for (let i = 0; i < perGroup; ++i) extra.push(208 + 6 * group + i);
  for (let i = 0; i < Math.min(ev(4089), 3); ++i) extra.push(205 + i);
  return ids.concat(extra.slice(0, 12));
}

function priceOf(
  item: EexItem,
  upgrade: boolean,
  buy: boolean,
  level: number,
): number {
  const byte = item.price ?? (buy ? 0 : NO_ITEM);
  const upgradeable = item.category_code < 2;
  if (!buy && byte === NO_ITEM) return -1;
  if (upgradeable && upgrade) return 8000;
  if (buy) return byte * 100;
  const base = byte * 75;
  return upgradeable && level !== NO_ITEM
    ? Math.floor(((level + 1) * base) / 2)
    : base;
}

export class CampaignTrade {
  constructor(
    private readonly state: CampaignState,
    private readonly items: ReadonlyMap<number, EexItem>,
    private readonly classes: ReadonlyMap<number, EexClass>,
  ) {}

  options(mode: TradeMode): TradeOptions {
    const { state } = this;
    const buy = mode === 'buy';
    const bag = state.inventory.entries();
    const people = state.partyIds();
    const upgrade = (state.variables.ev(4039) & 0xff) !== 0;
    const equipment: TradeEquipmentRow[] = [];
    const goods = buy
      ? stockEquipment(state).map((id, slot) => ({
          id,
          slot,
          level: 1,
          exp: 0,
        }))
      : bag;
    for (const gear of goods) {
      const item = this.items.get(gear.id);
      if (!item || (buy && item.category_code > 2)) continue;
      const price = priceOf(item, upgrade, buy, gear.level);
      const eligible = buy
        ? people.filter((id) => {
            const person = state.person(id);
            return canEquip(
              item,
              person.classId,
              this.classes.get(person.classId)?.equip_raw,
            );
          })
        : [];
      const stock = bag.filter(({ id }) => id === item.id).length;
      const maxCount = Number(
        buy ? eligible.length > 0 && price <= state.gold : price >= 0,
      );
      equipment.push({
        ...gear,
        name: item.name.trim(),
        price,
        stock,
        maxCount,
        eligible,
      });
    }
    const items: TradeRow[] = [];
    const ids = buy
      ? stockItems(state)
      : Array.from(
          { length: NO_ITEM - CONSUMABLE_START },
          (_, i) => CONSUMABLE_START + i,
        );
    for (const id of ids) {
      const item = this.items.get(id);
      if (!item || id < CONSUMABLE_START) continue;
      const stock = state.inventory.consumables(id);
      if (!buy && stock === 0) continue;
      const price = priceOf(item, upgrade, buy, 0);
      const maxCount = buy
        ? Math.min(
            255 - stock,
            price > 0 ? Math.floor(state.gold / price) : 255,
          )
        : price >= 0
          ? stock
          : 0;
      items.push({ id, name: item.name.trim(), price, stock, maxCount });
    }
    return {
      mode,
      gold: state.gold,
      keepers: [state.shopKeeper(0), state.shopKeeper(1)],
      people,
      equipment,
      items,
    };
  }

  execute(
    mode: TradeMode,
    command: Exclude<TradeCommand, { kind: 'cancel' }>,
  ): boolean {
    const { state } = this;
    const buy = mode === 'buy';
    if (buy !== command.kind.startsWith('buy-')) return false;
    const options = this.options(mode);
    switch (command.kind) {
      case 'buy-equipment': {
        const row = options.equipment.find(({ id }) => id === command.item);
        if (!row?.maxCount || !row.eligible.includes(command.person))
          return false;
        const item = this.items.get(row.id)!;
        const person = state.person(command.person);
        const slot = item.category_code;
        const old = person.rawEquipment(slot);
        if (old && !state.inventory.put(old.id, old.level, old.exp))
          return false;
        person.setEquipment(slot, row);
        state.gold -= row.price;
        return true;
      }
      case 'sell-equipment': {
        if (command.slot < 0 || command.slot >= BAG_SLOTS) return false;
        const row = options.equipment.find(({ slot }) => slot === command.slot);
        if (!row?.maxCount) return false;
        state.inventory.remove(row.slot);
        state.gold += row.price;
        const item = this.items.get(row.id)!;
        const type = item.type ?? 0;
        if (
          item.category_code < 2 &&
          !item.treasure &&
          row.level >= 3 &&
          type <= 0x18 &&
          (state.variables.ev(4039) & 0xff) === 0
        ) {
          const bonus = state.memory.r8(0x40d597 + (type >> 1));
          state.inventory.changeConsumables(bonus, (row.level - 1) >> 1);
        }
        return true;
      }
      case 'buy-items':
      case 'sell-items': {
        const row = options.items.find(({ id }) => id === command.item);
        if (
          !row ||
          !Number.isInteger(command.count) ||
          command.count < 1 ||
          command.count > row.maxCount
        )
          return false;
        const change = buy ? command.count : -command.count;
        state.inventory.changeConsumables(row.id, change);
        state.gold -= row.price * change;
        return true;
      }
    }
  }
}
