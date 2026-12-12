import { coverHooks } from "./cover-hooks.mjs";
import { isDefaultTour } from "./panorama-sequence.mjs";

export function usesListingCoverRows(snapshot) {
  if (isDefaultTour(snapshot)) return true;
  const cover = snapshot?.schema?.parts?.cover;
  return typeof cover === "string" && /^(wdj-listing-three-line|wdj-tour-cover-wide)@/.test(cover);
}

// Reviewed listing titles store the first and third lines together. Earlier
// FrameCraft drafts used the single coverTitle field for the selling point.
export function listingCoverRows({ config, property, coverReason }) {
  const title = String(config.coverTitle || "").trim();
  const custom = title.includes("\n") ? title.split(/\r?\n/) : [];
  const copy = config.framecraftCopy || {};
  return [
    custom[0] || property.community || property.title || "",
    coverReason || (!custom.length && title) || copy.cover_title || coverHooks(property)[0],
    custom[1] || copy.cover_subtitle ||
      [property.areaSqm > 0 && `建面${property.areaSqm}㎡`, property.layout].filter(Boolean).join(" · "),
  ].map(value => String(value).trim());
}
