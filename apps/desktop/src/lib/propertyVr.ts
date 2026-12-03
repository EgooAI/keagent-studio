import { queryOptions } from "@tanstack/react-query";
import { request } from "../components/panoramaClient";

export type VrImportStatus = {
  phase: "downloading" | "converting" | "saving" | "succeeded" | "failed";
  completed: number;
  total: number;
  error?: string;
};

export function vrStatusQuery(propertyId: string, includeExisting: boolean) {
  return queryOptions({
    queryKey: ["property-vr-status", propertyId],
    queryFn: () =>
      request<VrImportStatus | null>(
        "property-vr-status",
        includeExisting
          ? { propertyId, includeExisting: true }
          : { propertyId },
      ),
    refetchInterval: (query) =>
      ["downloading", "converting", "saving"].includes(
        query.state.data?.phase ?? "",
      )
        ? 700
        : false,
    refetchOnMount: "always",
    retry: false,
  });
}
