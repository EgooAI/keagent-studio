import type { SocialPlatform } from "@keagent/shared-types";

export type LeadArea = "todo" | "works" | "review" | "queue";

export const LEAD_SUBNAV_ITEMS: readonly {
  area: LeadArea;
  path: string;
  label: string;
}[] = [
  { area: "todo", path: "/leads", label: "我的待办" },
  { area: "works", path: "/leads/works", label: "作品与评论" },
  { area: "review", path: "/leads/review", label: "线索审核" },
  { area: "queue", path: "/leads/queue", label: "账号队列" },
];

export interface LeadScope {
  accountId: string;
  platform: SocialPlatform;
}

export function leadUrl(
  area: LeadArea,
  scope: LeadScope,
  filters: Record<string, string> = {},
) {
  const params = new URLSearchParams({
    accountId: scope.accountId,
    platform: scope.platform,
    ...filters,
  });
  return (area === "todo" ? "/leads" : "/leads/" + area) + "?" + params;
}

export function localTime(value?: string | number | null) {
  return value
    ? new Date(value).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
}
