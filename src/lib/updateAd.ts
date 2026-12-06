export interface UpdateAdSlotConfig {
  /** Custom 16:9 banner image URL. Leave empty to show the clean text-only "Ad Space For Rent" placeholder. */
  imageUrl: string;
  /** Optional click-through hyperlink (http:// or https://). Leave empty for a non-clickable placeholder. */
  linkUrl: string;
  /** Optional alt / tooltip label shown on hover. */
  title?: string;
}

/**
 * Update dialog 16:9 ad slot configuration (default empty).
 * Set `imageUrl` and/or `linkUrl` to display a clickable 16:9 banner inside UpdateDialog.
 */
export const UPDATE_DIALOG_AD: UpdateAdSlotConfig = {
  imageUrl: "",
  linkUrl: "",
  title: "",
};
