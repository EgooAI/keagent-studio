import { useState } from "react";
import { App } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { Property } from "@keagent/shared-types";
import { delistedMessage, useBeikeListing } from "./useBeikeListing";
import {
  collectBeikeMaterials,
  type ListingImageProgress,
} from "./beikeMaterials";
import { hasDesktopPush } from "./desktopEvents";
import { request as productionRequest } from "../components/panoramaClient";
import type { VrImportStatus } from "./propertyVr";
import { formatClientError } from "./userError";

export function useQuickFetchPropertyVr() {
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const readBeike = useBeikeListing();
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const { data: imageProgress } = useQuery({
    queryKey: ["property-image-progress"],
    queryFn: () =>
      productionRequest<Record<string, ListingImageProgress>>(
        "property-image-progress",
      ),
    enabled: !!window.desktop,
    refetchInterval: hasDesktopPush() ? false : 1000,
    retry: false,
  });

  async function fetchVrForProperty(
    property: Pick<
      Property,
      "id" | "city" | "propertyNumber" | "community" | "title" | "details"
    > &
      Partial<Property>,
  ) {
    if (!window.desktop) {
      navigate(`/properties/${property.id}`);
      return false;
    }
    if (fetchingId || imageProgress?.[property.id]) return false;

    const label = property.community || property.title || "该房源";
    setFetchingId(property.id);
    try {
      const number = property.propertyNumber?.normalize("NFKC").trim();
      if (property.city && /^\d+$/.test(number)) {
        const detail = await readBeike({ city: property.city, number });
        if (!detail) return false;
        const house = detail.houses[0];
        if (!house) {
          modal.warning({ title: delistedMessage, okText: "知道了" });
          return false;
        }
        await collectBeikeMaterials(
          property as Property,
          house,
          detail.fromBrowser,
          queryClient,
        );
        message.success(`已检查「${label}」的房源素材`);
        return true;
      }
      if (property.details?.vrUrl) {
        const status = await productionRequest<VrImportStatus>(
          "property-vr-import",
          {
            propertyId: property.id,
            background: true,
          },
        );
        const vrJobKey = ["property-vr-status", property.id];
        await queryClient.cancelQueries({ queryKey: vrJobKey });
        queryClient.setQueryData(vrJobKey, status);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["workspace"] }),
          queryClient.invalidateQueries({
            queryKey: ["studio-step1-properties"],
          }),
        ]);
        void message.success(`已开始在后台为「${label}」下载 3D 实景画面`);
        return true;
      }
      navigate(`/properties/${property.id}?tab=materials`);
      return false;
    } catch (error) {
      void message.warning(
        formatClientError(
          error,
          `未能获取「${label}」的素材，可在房源详情重试`,
        ),
      );
      return false;
    } finally {
      setFetchingId((curr) => (curr === property.id ? null : curr));
    }
  }

  return {
    fetchingId,
    imageProgress,
    fetchVrForProperty,
  };
}
