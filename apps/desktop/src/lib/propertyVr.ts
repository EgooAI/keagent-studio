import { queryOptions } from "@tanstack/react-query";
import { request } from "../components/panoramaClient";

// Shared cards can contain a title or repeat the same link as Markdown.
export function pastedVrLink(text: string) {
  const links = new Set<string>();
  for (const match of text.matchAll(
    /https:\/\/[^\s<>"'（）【】，。！？、\[\]]+/giu,
  )) {
    let value = match[0];
    const excess =
      (value.match(/\)/g)?.length ?? 0) - (value.match(/\(/g)?.length ?? 0);
    if (excess > 0)
      value = value.replace(/\)+$/, (tail) =>
        tail.slice(Math.min(excess, tail.length)),
      );
    try {
      const url = new URL(value);
      if (
        /^(?:open\.realsee\.com|(?:www\.)?realsee\.(?:com|cn))$/i.test(
          url.hostname,
        ) &&
        !url.username &&
        !url.password &&
        !url.port
      )
        links.add(value);
    } catch {
      /* The field validator handles unrecognized input. */
    }
  }
  if (links.size === 1) return [...links][0];
}
export type VrImportStatus = {
  phase: "downloading" | "converting" | "saving" | "succeeded" | "failed";
  completed: number;
  total: number;
  error?: string;
  notice?: string;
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
