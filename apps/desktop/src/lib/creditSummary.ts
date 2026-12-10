import { queryOptions } from "@tanstack/react-query";
import { authRequest } from "@keagent/api-client";
import type { CreditPricing } from "./creditEstimate";

export interface CreditSummary {
  purchased?: { available?: number; held?: number };
  granted?: { available?: number; held?: number; nextExpiry?: string };
  ledger?: {
    kind: string;
    amount: number;
    op: string;
    refId: string;
    metadata?: { source?: string; note?: string; spent?: number };
    createdAt: string;
  }[];
}

export const creditOpLabels: Record<string, string> = {
  opening: "AI 开场视频",
  voice_clone: "声音复刻",
  video_produce: "视频制作",
  video_publish: "平台发布",
  script: "AI 文案",
  tts: "云端配音",
};

export const creditStageLabels: Record<string, string> = {
  ...creditOpLabels,
  "script-narration": "房源资料整篇口播",
  "script-vision": "看图写文案",
  "opening-submit": "AI 开场视频",
};

export const creditSummaryQuery = queryOptions({
  queryKey: ["credits-summary"],
  queryFn: () => authRequest<CreditSummary>("credits.summary"),
  retry: false,
  staleTime: 15_000,
});

export const creditPricingQuery = queryOptions({
  queryKey: ["credit-pricing"],
  queryFn: async () => {
    const pricing = await authRequest<CreditPricing>("credits.pricing");
    if (
      !pricing?.prices ||
      typeof pricing.prices !== "object" ||
      Array.isArray(pricing.prices)
    )
      throw new Error("暂时无法读取积分价格，请稍后重试。");
    return pricing;
  },
  retry: false,
  staleTime: 60_000,
});
