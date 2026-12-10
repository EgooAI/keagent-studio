import { useState } from "react";
import { App } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { Property } from "@keagent/shared-types";
import { useBeikeListing } from "./useBeikeListing";
import { savePropertyVrLink } from "../components/PropertyForm";
import { request as productionRequest } from "../components/panoramaClient";
import type { VrImportStatus } from "./propertyVr";
import { formatClientError } from "./userError";

export function useQuickFetchPropertyVr() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const readBeike = useBeikeListing();
  const [fetchingId, setFetchingId] = useState<string | null>(null);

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
    if (fetchingId) return false;

    const label = property.community || property.title || "该房源";
    setFetchingId(property.id);
    try {
      let hasVrUrl = Boolean(property.details?.vrUrl);
      if (!hasVrUrl) {
        if (!property.city || !/^\d+$/.test((property.propertyNumber || "").trim())) {
          navigate(`/properties/${property.id}?tab=materials`);
          return false;
        }
        const link = await readBeike("vr", {
          city: property.city,
          number: property.propertyNumber.trim(),
        });
        if (!link) return false;
        const workspace = queryClient.getQueryData<{ properties: Property[] }>([
          "workspace",
        ]);
        const fullProp =
          workspace?.properties.find((p) => p.id === property.id) ||
          (property as Property);
        await savePropertyVrLink(fullProp, link, queryClient);
        hasVrUrl = true;
      }

      if (hasVrUrl) {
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
      return false;
    } catch (error) {
      void message.warning(
        formatClientError(error, `未能获取「${label}」的实景画面，可在房源详情重试`),
      );
      return false;
    } finally {
      setFetchingId((curr) => (curr === property.id ? null : curr));
    }
  }

  return {
    fetchingId,
    fetchVrForProperty,
  };
}
