import type {
  EexClass,
  EexItem,
} from '../../assets/scripts/core/xingai/eex/handlers/party';
import { GBK_TABLE_SIZE } from '../../assets/scripts/core/xingai/state/memory/gbk';
import { IMAGE_SIZE } from '../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../assets/scripts/core/xingai/state/records/campaign';
import {
  NO_PERSON,
  PARTY_HISTORY,
} from '../../assets/scripts/core/xingai/state/records/layout';
import { CampaignParty } from '../../assets/scripts/core/xingai/story/party';
import { CampaignTrade } from '../../assets/scripts/core/xingai/story/trade';

const item = (id: number, category_code: number, type: number): EexItem => ({
  id,
  category_code,
  type,
  name: String(id),
  growth: category_code === 2 ? 255 : 0,
  price: 3,
  treasure: false,
  unk_18: 0,
});

export function setupParty() {
  const people = [0, 1, 2, 3].map((id) => ({
    id,
    name: String(id),
    face: 0,
    army: 0,
    attack: 100,
    defense: 50,
    spirit: 100,
    agility: 100,
    morale: 100,
    hp: 100,
    mp: 10,
    class: id === 2 ? 3 : 0,
    level: id === 1 ? 3 : 2,
    exp: 0,
    weapon: null,
    armor: null,
    accessory: null,
  }));
  const state = new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people,
    shops: [],
  });
  state.memory.w16(PARTY_HISTORY + 1, NO_PERSON);
  const items = new Map(
    [item(1, 0, 0), item(2, 0, 0), item(70, 1, 20), item(110, 2, 0x20)].map(
      (entry) => [entry.id, entry],
    ),
  );
  const classes = new Map<number, EexClass>([
    [0, { id: 0, family: 0, equip_raw: [1] }],
    [3, { id: 3, family: 1, equip_raw: [0] }],
  ]);
  return {
    state,
    items,
    party: new CampaignParty(state, items, classes, true),
    trade: new CampaignTrade(state, items, classes),
  };
}
