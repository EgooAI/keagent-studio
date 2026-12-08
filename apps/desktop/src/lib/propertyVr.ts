import { queryOptions } from "@tanstack/react-query";
import { hasDesktopPush } from "./desktopEvents";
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
  phase:
    "idle" | "downloading" | "converting" | "saving" | "succeeded" | "failed";
  completed: number;
  total: number;
  error?: string;
  notice?: string;
};

export function isVrImporting(status?: VrImportStatus | null): boolean {
  return Boolean(
    status &&
    (status.phase === "downloading" ||
      status.phase === "converting" ||
      status.phase === "saving"),
  );
}

export function vrProgressText(status?: VrImportStatus | null): string {
  if (!status) return "VR 获取中…";
  const ratio =
    status.total > 0 ? `（${status.completed}/${status.total}）` : "…";
  if (status.phase === "saving") return `正在保存 VR 图${ratio}`;
  if (status.phase === "converting") return `正在处理 VR 图${ratio}`;
  return `VR 获取中${ratio}`;
}

export function vrProgressPercent(status?: VrImportStatus | null): number {
  if (!status || status.total <= 0) return 0;
  return Math.min(
    100,
    Math.max(0, Math.round((status.completed / status.total) * 100)),
  );
}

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
      !hasDesktopPush() && isVrImporting(query.state.data) ? 700 : false,
    refetchOnMount: "always",
    retry: false,
  });
}
