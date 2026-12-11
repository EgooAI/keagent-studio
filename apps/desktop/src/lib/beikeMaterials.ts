import type { BeikeHouseDetail, Property } from "@keagent/shared-types";
import type { QueryClient } from "@tanstack/react-query";
import { request } from "../components/panoramaClient";
import { savePropertyVrLink } from "../components/PropertyForm";
import type { VrImportStatus } from "./propertyVr";

export type ImageReport = Record<
  "floorplan" | "interior" | "community",
  {
    found: number;
    saved: number;
    failed: number;
    error?: string;
    unavailable?: boolean;
  }
>;

export type ListingImageProgress = {
  group: keyof ImageReport;
  saved: number;
  total: number;
  failed: number;
};

export function imageProgressText(progress: ListingImageProgress) {
  const label = {
    floorplan: "户型图",
    interior: "房源实拍图",
    community: "小区实景图",
  }[progress.group];
  if (!progress.total) return `正在查询${label}…`;
  return `${label}已就绪 ${progress.saved}/${progress.total} 张${progress.failed ? `，${progress.failed} 张失败` : ""}`;
}

export async function collectBeikeMaterials(
  property: Property,
  house: BeikeHouseDetail,
  fromBrowser: boolean,
  client: QueryClient,
) {
  const number = property.propertyNumber.normalize("NFKC").trim();
  if (number !== house.id)
    throw new Error("贝壳返回的素材与当前房源编号不一致");
  const images = request<ImageReport>("property-beike-images", {
    propertyId: property.id,
    city: property.city,
    number,
    fromBrowser,
    floorplan: (house.floorPlanUrls || []).map((url, i) => ({
      url,
      label: "户型图 " + (i + 1),
    })),
    interior: house.interiorPhotos || [],
    community: house.communityPhotos || [],
  });
  async function startVr() {
    if (!house.vrUrl && !property.details?.vrUrl) return;
    if (house.vrUrl && house.vrUrl !== property.details?.vrUrl)
      await savePropertyVrLink(property, house.vrUrl, client);
    const status = await request<VrImportStatus>("property-vr-import", {
      propertyId: property.id,
      background: true,
      fromListing: true,
    });
    const queryKey = ["property-vr-status", property.id];
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, status);
  }
  const [pictures, vr] = await Promise.allSettled([images, startVr()]);
  await Promise.all(
    [
      ["property-production-material", property.id],
      ["workspace"],
      ["studio-step1-properties"],
    ].map((queryKey) => client.invalidateQueries({ queryKey })),
  );
  if (pictures.status === "rejected") throw pictures.reason;
  if (vr.status === "rejected") throw vr.reason;
  const failed = Object.entries(pictures.value).filter(
    ([, group]) => group.error,
  );
  if (failed.length)
    throw new Error(
      failed
        .map(
          ([key, group]) =>
            ({
              floorplan: "户型图",
              interior: "室内实拍",
              community: "小区实景",
            })[key as keyof ImageReport] +
            "：" +
            group.error,
        )
        .join("；"),
    );
}
