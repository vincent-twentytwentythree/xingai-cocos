import type {
  CampaignSaveSummary,
  EncodedCampaignSave,
} from '../../../core/xingai/save/campaign-slot';

export const AUTOSAVE_SLOT = -1;
export const MANUAL_SLOT_COUNT = 10;

export interface CampaignSlotSummary extends CampaignSaveSummary {
  readonly slot: number;
}

/** Slots are numbered -1 for autosave and 0 through 9 for manual saves. */
export interface CampaignSlotStorage {
  /** Return undefined for an empty slot. An invalid save rejects. */
  read(slot: number): Promise<EncodedCampaignSave | undefined>;
  /** Resolve after commit. On failure, the previous slot remains intact. */
  replace(slot: number, save: EncodedCampaignSave): Promise<void>;
  /** Return valid entries in ascending slot order. */
  list(): Promise<readonly CampaignSlotSummary[]>;
  clearAutosave(): Promise<void>;
}
