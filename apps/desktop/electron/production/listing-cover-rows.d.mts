import type { PanoramaDraft, ProductionTemplateSnapshot } from "@keagent/shared-types";

export function usesListingCoverRows(snapshot?: ProductionTemplateSnapshot): boolean;
export function listingCoverRows(draft: Pick<PanoramaDraft, "property" | "config" | "coverReason">): [string, string, string];
