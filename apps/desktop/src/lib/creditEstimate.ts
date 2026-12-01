export interface CreditPricing {
  prices: Record<string, number>;
  version: string;
  planType?: "enterprise" | "personal";
  creditsPerYuan?: number;
}

export interface BatchCostEstimate {
  perTask: number;
  total: number;
  items: { label: string; amount: number }[];
}

export function estimateBatchCost(
  pricing: CreditPricing | undefined,
  tasks: number,
): BatchCostEstimate | undefined {
  const perTask = pricing?.prices.video_produce;
  if (perTask === undefined || tasks <= 0) return undefined;
  return {
    perTask,
    total: perTask * tasks,
    items: [{ label: "视频制作", amount: perTask }],
  };
}

export function estimateBreakdownText(estimate: BatchCostEstimate) {
  return estimate.items
    .map((item) => `${item.label} ${item.amount}`)
    .join(" + ");
}

export function estimateSummaryText(estimate: BatchCostEstimate) {
  return `预计消耗约 ${estimate.total} 积分（每条 ${estimate.perTask}：${estimateBreakdownText(estimate)}）`;
}
