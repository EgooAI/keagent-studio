import { useQuery } from "@tanstack/react-query";
import { creatorHubApi, leadWorkspaceApi } from "@keagent/api-client";
import type { DouyinQueueRow } from "@keagent/shared-types";
import { useDouyinDesktop } from "../../lib/douyin";
type Receipt = Awaited<
  ReturnType<typeof leadWorkspaceApi.outreach>
>["items"][number];
type Stage =
  "waiting" | "running" | "uncertain" | "done" | "failed" | "canceled";
export interface AccountTask {
  id: string;
  title: string;
  stage: Stage;
  label: string;
  detail: string;
  createdAt?: string;
  checkedAt?: string;
  local?: DouyinQueueRow;
  receipt?: Receipt;
}

const messageCodeLabels: Record<string, string> = {
  DM_RECIPIENT_UNVERIFIED: "无法核实接收人账号，为避免发错已停止发送",
  DM_OUTCOME_UNKNOWN: "无法确认是否已发出，请打开抖音聊天记录核对",
  DM_NOT_DISPATCHED: "私信未能发出，请检查账号状态后重试",
  LOGIN_REQUIRED: "抖音登录状态已失效，请重新登录后重试",
  EXECUTION_FAILED: "发送未能完成，请检查网络和抖音账号状态后重试",
};

function messageFailureDetail(message?: string, code?: string) {
  if (message && /[\u4e00-\u9fff]/.test(message)) return message;
  if (code && messageCodeLabels[code]) return messageCodeLabels[code];
  return code ? "发送未能完成，请检查抖音账号状态后重试" : "";
}

export function accountTasks(
  rows: DouyinQueueRow[],
  receipts: Receipt[],
): AccountTask[] {
  const byLocalId = new Map(
    receipts
      .filter((r) => r.method === "electron" && r.creatorhubTaskId)
      .map((r) => [r.creatorhubTaskId, r]),
  );
  const messages = rows.filter((row) => row.kind === "message");
  const localIds = new Set(messages.map((r) => r.id));
  const tasks: AccountTask[] = messages.map((local) => {
    const receipt = byLocalId.get(local.id);
    const stage: Stage = (
      {
        queued: "waiting",
        running: "running",
        submitting: "running",
        unknown: "uncertain",
        interrupted: "uncertain",
        accepted: "done",
        failed: "failed",
        canceled: "canceled",
      } as const
    )[local.state];
    const labels: Record<Stage, string> = {
      waiting: local.eligibleAt ? "等待发送间隔" : "排队中",
      running: "发送中",
      uncertain: "待核实",
      done: local.resultSource === "manual" ? "人工确认已发送" : "发送成功",
      failed: local.resultSource === "manual" ? "人工确认未发送" : "执行失败",
      canceled: "已取消",
    };
    return {
      id: local.id,
      stage,
      label: labels[stage],
      title: local.title,
      createdAt: local.createdAt ?? receipt?.createdAt,
      checkedAt: local.checkedAt,
      detail: messageFailureDetail(local.errorMessage, local.errorCode),
      local,
      receipt,
    };
  });
  for (const receipt of receipts) {
    if (receipt.method === "electron" && localIds.has(receipt.creatorhubTaskId))
      continue;
    const legacy =
      receipt.method !== "electron" &&
      ["sent", "submitted", "sending"].includes(receipt.status);
    const stage: Stage = legacy
      ? "uncertain"
      : (
          {
            approved: "waiting",
            submitted: "waiting",
            sending: "running",
            sent: "done",
            uncertain: "uncertain",
            failed: "failed",
            canceled: "canceled",
          } as const
        )[receipt.status];
    const label = {
      waiting: "待执行",
      running: "发送中",
      done: "已记录发送",
      uncertain: "待核实",
      failed: "执行失败",
      canceled: "已取消",
    }[stage];
    tasks.push({
      id: receipt.id,
      stage,
      label,
      title: "私信 · " + (receipt.commenterName || "评论者"),
      createdAt: receipt.createdAt,
      detail: legacy ? "历史任务缺少平台会话凭据" : receipt.error,
      receipt,
    });
  }
  return tasks.sort((a, b) =>
    (b.createdAt || "").localeCompare(a.createdAt || ""),
  );
}

export function needsOutreachRefresh({ local, receipt, stage }: AccountTask) {
  if (!local || receipt?.method !== "electron") return false;
  const pending =
    receipt.status === "submitted" || receipt.status === "sending";
  const uncertain = receipt.status === "uncertain";
  return (
    (["uncertain", "done", "failed", "canceled"].includes(stage) && pending) ||
    (uncertain &&
      (stage === "done" ||
        (stage === "failed" && local.resultSource === "manual")))
  );
}

export function useAccountTasks(accountId: string) {
  const desktop = useDouyinDesktop();
  const history = useQuery({
    queryKey: ["lead-workspace", "queue", accountId],
    queryFn: async ({ signal }) => {
      const receipts: Receipt[] = [];
      let cursor: string | undefined;
      do {
        signal.throwIfAborted();
        const page = await leadWorkspaceApi.outreach({
          accountId,
          cursor,
          limit: 100,
        });
        receipts.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return receipts;
    },
    refetchInterval: 15000,
  });
  const rows = (desktop.data?.queue?.rows ?? []).filter(
    (r) => r.accountId === accountId,
  );
  const tasks = accountTasks(rows, history.data ?? []);
  return {
    tasks,
    messageResumeAvailable: desktop.data?.queue?.messageResumeAvailable,
    paused:
      desktop.data?.queue?.paused &&
      tasks.some(
        (task) =>
          task.local &&
          (task.stage === "waiting" || task.stage === "uncertain"),
      ),
    loading: desktop.isPending || history.isPending,
    error: history.error ?? desktop.error,
    refresh: async () => {
      await Promise.allSettled(
        tasks.flatMap((task) =>
          task.receipt && needsOutreachRefresh(task)
            ? [
                creatorHubApi.refreshOutreach(
                  task.receipt.id,
                  task.receipt.attempt,
                ),
              ]
            : [],
        ),
      );
      return Promise.all([desktop.refetch(), history.refetch()]);
    },
  };
}
