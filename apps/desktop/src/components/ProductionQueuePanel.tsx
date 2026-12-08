import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Select,
  Space,
  Table,
  type TableProps,
  type TableColumnsType,
  Tooltip,
} from "antd";
import { ArrowUpRight, CheckCircle2, Play, Plus, Search } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { isLive } from "@keagent/api-client";
import { formatDate } from "./common";
import { FactoryPhaseTag } from "./FactoryResult";
import { theaterProgress } from "../lib/productionResults";
import {
  factoryRequest,
  type FactoryAction,
  type FactoryActionResult,
  type FactoryList,
  type FactoryPhase,
  type FactoryRow,
} from "./factoryClient";
import { creditPricingQuery, creditSummaryQuery } from "../lib/creditSummary";
import { hasDesktopPush } from "../lib/desktopEvents";
import { estimateBatchCost } from "../lib/creditEstimate";
import { stageNames } from "./panoramaClient";

export type ProductionViewKey =
  | "actionable"
  | "review"
  | "failed"
  | "active_running"
  | "done"
  | "canceled"
  | "all";

const primaryTabs: {
  id: ProductionViewKey;
  label: string;
  urgent?: boolean;
}[] = [
  { id: "actionable", label: "待处理与进行中" },
  { id: "review", label: "待核对", urgent: true },
  { id: "failed", label: "失败需重试", urgent: true },
  { id: "active_running", label: "制作与排队" },
];

const archiveTabs: { id: ProductionViewKey; label: string }[] = [
  { id: "done", label: "已完成" },
  { id: "canceled", label: "已取消" },
  { id: "all", label: "全部历史" },
];

const emptyRows: FactoryRow[] = [];

const validViewKeys = new Set<string>([
  ...primaryTabs.map((t) => t.id),
  ...archiveTabs.map((t) => t.id),
]);

function normalizeInitialView(raw?: string): ProductionViewKey {
  if (!raw) return "actionable";
  if (raw === "running" || raw === "preparing" || raw === "queued")
    return "active_running";
  if (validViewKeys.has(raw)) return raw as ProductionViewKey;
  return "actionable";
}

const isFailedPhase = (phase: FactoryPhase) =>
  phase === "failed" || phase === "archiveFailed";

const bulkActions: {
  key: string;
  action: FactoryAction;
  label: string;
  danger?: boolean;
  matches: (row: FactoryRow) => boolean;
}[] = [
  {
    key: "confirm",
    action: "confirm",
    label: "确认文案并入队",
    matches: (row) => row.phase === "review",
  },
  {
    key: "withdraw",
    action: "withdraw",
    label: "撤回",
    matches: (row) => row.phase === "queued" && !row.started,
  },
  {
    key: "retry",
    action: "retry",
    label: "重试",
    matches: (row) =>
      ["failed", "archiveFailed", "canceled"].includes(row.phase),
  },
  {
    key: "abandon",
    action: "cancel",
    label: "放弃任务",
    danger: true,
    matches: (row) => isFailedPhase(row.phase),
  },
  {
    key: "cancel",
    action: "cancel",
    label: "取消任务",
    matches: (row) =>
      ["pending", "preparing", "review", "queued", "running"].includes(
        row.phase,
      ),
  },
];

function TaskStep({ row }: { row: FactoryRow }) {
  if (row.phase !== "running") {
    return row.error ? (
      <Tooltip title={row.error}>
        <span style={{ color: "var(--rose)" }}>{row.error}</span>
      </Tooltip>
    ) : (
      "—"
    );
  }
  const stage = (row.stage && stageNames[row.stage]) || "检查配置";
  const progress = theaterProgress(row);
  return (
    <div className="factory-task-step">
      <span>
        {stage}
        {progress !== undefined && ` ${progress}%`}
      </span>
      <progress
        className="factory-task-progress"
        aria-label={`${row.propertyTitle}的制作进度`}
        max={100}
        value={progress}
      />
    </div>
  );
}

export function useProductionSummary(enabled = true) {
  const desktop = !!window.desktop;
  const query = useQuery({
    queryKey: ["factory-list", "actionable", "", undefined, 1],
    queryFn: () => fetchProductionView("actionable", "", undefined, 1),
    enabled: desktop && enabled,
    retry: false,
    refetchInterval: (q) => {
      if (hasDesktopPush()) return false;
      const counts = q.state.data?.counts;
      const busy =
        (counts?.preparing || 0) +
        (counts?.running || 0) +
        (counts?.queued || 0);
      return busy > 0 ? 1500 : 10_000;
    },
  });
  const counts = query.data?.counts || {};
  const reviewCount = counts.review || 0;
  const runningCount =
    (counts.preparing || 0) + (counts.queued || 0) + (counts.running || 0);
  const failedCount = counts.failed || 0;
  const totalCount = counts.all || 0;
  return {
    ...query,
    desktop,
    reviewCount,
    runningCount,
    failedCount,
    actionableCount: reviewCount + failedCount + runningCount,
    activeCount: reviewCount + runningCount,
    totalCount,
    paused: !!query.data?.paused,
    interrupted: query.data?.interrupted || 0,
    storageError: query.data?.storageError,
  };
}

async function fetchProductionView(
  view: ProductionViewKey,
  search: string,
  batchId: string | undefined,
  page: number,
): Promise<FactoryList> {
  return factoryRequest<FactoryList>("list", {
    status: view === "all" ? undefined : view,
    search,
    batchId,
    page,
  });
}

export function ProductionQueuePanel({
  initialBatchId,
  initialStatus,
  onOpenArtifact,
}: {
  initialBatchId?: string;
  initialStatus?: string;
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const desktop = !!window.desktop;
  const navigate = useNavigate();
  const client = useQueryClient();
  const { message, modal } = App.useApp();

  const [view, setView] = useState<ProductionViewKey>(() =>
    normalizeInitialView(initialStatus),
  );
  const [search, setSearch] = useState("");
  const [batchId, setBatchId] = useState<string | undefined>(initialBatchId);
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<FactoryRow[]>([]);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (initialBatchId !== undefined) {
      setBatchId(initialBatchId || undefined);
      setPage(1);
    }
  }, [initialBatchId]);

  useEffect(() => {
    if (initialStatus) {
      setView(normalizeInitialView(initialStatus));
      setPage(1);
    }
  }, [initialStatus]);

  const list = useQuery({
    queryKey: ["factory-list", view, search, batchId, page],
    queryFn: () => fetchProductionView(view, search, batchId, page),
    enabled: desktop,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => {
      if (hasDesktopPush()) return false;
      const counts = q.state.data?.counts;
      const active =
        (counts?.preparing || 0) +
        (counts?.running || 0) +
        (counts?.queued || 0);
      return active > 0 ? 1500 : 10_000;
    },
  });

  const counts = list.data?.counts || {};
  const runningGroupCount =
    (counts.preparing || 0) + (counts.queued || 0) + (counts.running || 0);
  const actionableCount =
    (counts.review || 0) + (counts.failed || 0) + runningGroupCount;

  const tabCount = (id: ProductionViewKey): number => {
    if (id === "actionable") return actionableCount;
    if (id === "active_running") return runningGroupCount;
    return counts[id] || 0;
  };

  const currentRows = list.data?.rows || emptyRows;
  const rowMap = useMemo(
    () => new Map(currentRows.map((item) => [item.id, item])),
    [currentRows],
  );
  const selectedRows = selection.map((item) => rowMap.get(item.id) || item);

  const refresh = useCallback(
    () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["factory-list"] }),
        client.invalidateQueries({ queryKey: ["factory-detail"] }),
        client.invalidateQueries({ queryKey: ["douyin", "workbench"] }),
      ]),
    [client],
  );

  const run = useCallback(
    async (action: () => Promise<void>) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      try {
        await action();
      } catch (error) {
        void message.error(
          error instanceof Error ? error.message : "操作失败，请重试",
        );
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [message],
  );

  const executeAct = useCallback(
    async (
      action: FactoryAction,
      rows: { id: string; revision?: number }[],
      billingEstimate?: FactoryRow["billingEstimate"],
    ) => {
      const results = await factoryRequest<FactoryActionResult[]>("act", {
        action,
        rows,
        billingEstimate,
      });
      const copied = results.find((result) => result.createdId);
      const failed = results.filter((result) => !result.ok);
      setSelection((selected) =>
        selected.filter(
          (item) =>
            !results.some((result) => result.id === item.id && result.ok),
        ),
      );
      void client.invalidateQueries({ queryKey: creditSummaryQuery.queryKey });
      await refresh();
      if (failed.length) {
        void message.warning(
          `${results.length - failed.length} 条成功，${failed.length} 条失败：${failed[0].error}`,
        );
      } else {
        void message.success("已更新 " + results.length + " 条任务");
      }
      if (copied?.createdId) {
        navigate(
          `/studio?taskId=${encodeURIComponent(copied.createdId)}&from=publish`,
        );
      }
    },
    [client, message, navigate, refresh],
  );

  const triggerBulk = useCallback(
    (action: FactoryAction, rows: FactoryRow[], label: string) => {
      if (!rows.length) return;
      const refs = rows.map((item) => ({
        id: item.id,
        revision: item.revision,
      }));
      if (action === "confirm") {
        void run(async () => {
          const paid = rows.filter((item) => !item.sample).length;
          const pricing = paid
            ? await client.fetchQuery({ ...creditPricingQuery, staleTime: 0 })
            : undefined;
          const amount = estimateBatchCost(pricing, 1)?.perTask;
          if (paid && amount === undefined)
            throw new Error("暂时无法获取视频制作价格，请重试");
          const confirmed = await modal.confirm({
            title: `确认制作 ${rows.length} 条视频？`,
            content: (
              <span className="review-credit-total">
                {paid} 条 × {amount ?? 0} 积分，预计共{" "}
                <strong>{paid * (amount ?? 0)}</strong> 积分
              </span>
            ),
            okText: "确认并开始渲染",
            cancelText: "返回",
          });
          if (confirmed)
            await executeAct(
              action,
              refs,
              pricing && amount !== undefined
                ? { estimatedCredits: amount, estimateVersion: pricing.version }
                : undefined,
            );
        });
        return;
      }
      if (action === "cancel") {
        const allFailed = rows.every((item) => isFailedPhase(item.phase));
        const hasArchiveFailed = rows.some(
          (item) => item.phase === "archiveFailed",
        );
        if (allFailed) {
          modal.confirm({
            title:
              rows.length === 1
                ? "放弃这条失败任务？"
                : `放弃这 ${rows.length} 条失败任务？`,
            content: hasArchiveFailed
              ? "其中包含本地已出片但归档失败的任务。放弃后将移入「已取消」历史并清除失败提醒，原报错记录会保留，后续仍可在历史中重试。"
              : "放弃后将移入「已取消」历史并清除失败提醒，原报错记录会保留，后续仍可在历史中重试。",
            okText: "确认放弃",
            cancelText: "返回",
            okButtonProps: { danger: true },
            onOk: () => run(() => executeAct(action, refs)),
          });
          return;
        }
        modal.confirm({
          title: `取消这 ${rows.length} 条视频任务？`,
          content: "取消后可稍后复制重试，已完成的结果会保留。",
          okText: "确认取消",
          cancelText: "返回",
          onOk: () => run(() => executeAct(action, refs)),
        });
        return;
      }
      if (rows.length > 1) {
        modal.confirm({
          title: `${label}（${rows.length} 条）`,
          okText: "确认",
          cancelText: "取消",
          onOk: () => run(() => executeAct(action, refs)),
        });
        return;
      }
      void run(() => executeAct(action, refs));
    },
    [client, modal, run, executeAct],
  );

  const openRow = useCallback(
    (row: FactoryRow) => {
      if (row.artifactId && row.phase === "archived" && onOpenArtifact) {
        onOpenArtifact(row.artifactId);
        return;
      }
      navigate(
        `/studio?taskId=${encodeURIComponent(row.id)}&from=publish${
          row.phase === "review" ? "&review=1" : ""
        }`,
      );
    },
    [navigate, onOpenArtifact],
  );

  const rowSelection = useMemo<TableProps<FactoryRow>["rowSelection"]>(
    () => ({
      preserveSelectedRowKeys: true,
      selectedRowKeys: selection.map((item) => item.id),
      onChange: (_, selected) => setSelection(selected),
      getCheckboxProps: (value) => ({
        "aria-label": "选择 " + value.propertyTitle,
      }),
    }),
    [selection],
  );
  const columns = useMemo<TableColumnsType<FactoryRow>>(
    () => [
      {
        title: "房源与任务",
        ellipsis: true,
        render: (_, value) => (
          <div className="publish-title-cell">
            <button
              type="button"
              className="publish-row-title"
              onClick={() => openRow(value)}
            >
              {value.propertyTitle}
            </button>
            <small>
              {value.propertyNumber ? `房源号 ${value.propertyNumber} · ` : ""}
              {formatDate(value.createdAt)}
            </small>
          </div>
        ),
      },
      {
        title: "视频搭配",
        ellipsis: true,
        width: 128,
        dataIndex: "templateName",
        shouldCellUpdate: (a, b) => a.templateName !== b.templateName,
      },
      {
        title: "状态",
        width: 108,
        shouldCellUpdate: (a, b) => a.phase !== b.phase,
        render: (_, value) => <FactoryPhaseTag phase={value.phase} />,
      },
      {
        title: "当前进度 / 说明",
        width: 164,
        ellipsis: true,
        shouldCellUpdate: (a, b) => a !== b,
        render: (_, value) => <TaskStep row={value} />,
      },
      {
        title: "操作",
        width: 156,
        fixed: "right",
        render: (_, value) => {
          const goArtifact =
            !!value.artifactId &&
            value.phase === "archived" &&
            !!onOpenArtifact;
          if (isFailedPhase(value.phase)) {
            return (
              <Space size={2} wrap className="publish-queue-actions">
                <Button type="link" size="small" onClick={() => openRow(value)}>
                  查看/重试
                  <ArrowUpRight size={13} aria-hidden="true" />
                </Button>
                <Button
                  type="link"
                  danger
                  size="small"
                  disabled={busy}
                  onClick={() => triggerBulk("cancel", [value], "放弃任务")}
                >
                  放弃
                </Button>
              </Space>
            );
          }
          return (
            <Button
              type={value.phase === "review" || goArtifact ? "link" : "text"}
              size="small"
              onClick={() => openRow(value)}
            >
              {value.phase === "review"
                ? "去核对并渲染"
                : goArtifact
                  ? "去发布成片"
                  : value.phase === "running" ||
                      value.phase === "preparing" ||
                      value.phase === "queued"
                    ? "查看渲染剧场"
                    : value.phase === "done" || value.phase === "archiving"
                      ? "成片放映"
                      : "查看详情"}
              <ArrowUpRight size={13} aria-hidden="true" />
            </Button>
          );
        },
      },
    ],
    [openRow, onOpenArtifact, busy, triggerBulk],
  );

  function applyFilter(fn: () => void) {
    fn();
    setPage(1);
    setSelection([]);
  }

  if (!desktop) {
    return (
      <Alert
        showIcon
        type="info"
        title="本地视频制作列表仅在桌面客户端可用"
        description="打开 温度家 桌面客户端后，可在此实时查看待核对文案、视频制作进度与保存状态。"
      />
    );
  }

  return (
    <div className="production-queue-embedded">
      {list.data?.paused && (
        <Alert
          showIcon
          type="warning"
          title={list.data.storageError || "视频制作任务之前已暂停"}
          description={
            list.data.storageError
              ? "电脑磁盘空间不足，请清理空间后点击「重新检查」即可继续制作。"
              : "可以继续处理已排队的制作任务。"
          }
          action={
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await factoryRequest("resume");
                  await refresh();
                })
              }
            >
              {list.data.storageError ? "重新检查" : "继续制作"}
            </Button>
          }
        />
      )}
      {list.error && (
        <Alert
          showIcon
          type="error"
          title={list.error.message || "生产队列加载失败"}
          style={{ marginBottom: 12 }}
          action={
            <Button
              data-diag="ui.ProductionQueuePanel.重试"
              size="small"
              onClick={() => void list.refetch()}
            >
              重试
            </Button>
          }
        />
      )}

      <div
        className="publish-bench-status is-grouped"
        role="group"
        aria-label="按生产待办与历史筛选"
      >
        <div className="status-filter-group">
          <span className="status-group-label">待处理</span>
          {primaryTabs.map(({ id, label, urgent }) => {
            const n = tabCount(id);
            return (
              <button
                type="button"
                key={id}
                className={urgent && n > 0 ? "is-attention-chip" : undefined}
                aria-pressed={view === id}
                onClick={() => applyFilter(() => setView(id))}
              >
                {label}
                <span>{n}</span>
              </button>
            );
          })}
        </div>
        <span className="status-group-divider" aria-hidden="true" />
        <div className="status-filter-group is-archive">
          <span className="status-group-label">历史</span>
          {archiveTabs.map(({ id, label }) => (
            <button
              type="button"
              key={id}
              aria-pressed={view === id}
              onClick={() => applyFilter(() => setView(id))}
            >
              {label}
              <span>{tabCount(id)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="publish-bench-toolbar">
        <Space wrap>
          <Input
            data-diag-change="edit.ProductionQueuePanel.搜索生产任务"
            aria-label="搜索生产任务"
            placeholder="搜索房源号、标题或模板"
            prefix={<Search size={15} />}
            value={search}
            allowClear
            maxLength={120}
            onChange={(e) => applyFilter(() => setSearch(e.target.value))}
          />
          <Select
            aria-label="筛选批次"
            placeholder="全部生产批次"
            allowClear
            showSearch
            optionFilterProp="label"
            style={{ minWidth: 200 }}
            value={batchId}
            onChange={(value) => applyFilter(() => setBatchId(value))}
            options={(list.data?.batches || []).map((batch) => ({
              value: batch.id,
              label: `${formatDate(batch.createdAt)} · ${batch.count} 条`,
            }))}
          />
          {isLive && batchId && (
            <Link
              to={`/settings/credits?${new URLSearchParams({ batchId })}`}
              className="text-link"
            >
              查看批次账单
            </Link>
          )}
        </Space>

        <Space wrap>
          {selection.length > 0 ? (
            <>
              <span className="muted" style={{ fontSize: 13 }}>
                已选 {selection.length} 条
              </span>
              {bulkActions.map(({ key, action, label, danger, matches }) => {
                const eligible = selectedRows.filter(matches);
                return (
                  eligible.length > 0 && (
                    <Button
                      data-diag="ui.ProductionQueuePanel.条"
                      key={key}
                      size="small"
                      type={action === "confirm" ? "primary" : "default"}
                      danger={danger}
                      disabled={busy}
                      onClick={() => triggerBulk(action, eligible, label)}
                    >
                      {label} {eligible.length} 条
                    </Button>
                  )
                );
              })}
              <Button
                data-diag="ui.ProductionQueuePanel.清空"
                size="small"
                type="text"
                onClick={() => setSelection([])}
              >
                清空
              </Button>
            </>
          ) : (
            (view === "failed" || view === "actionable") &&
            (() => {
              const visibleFailed = currentRows.filter((item) =>
                isFailedPhase(item.phase),
              );
              if (!visibleFailed.length) return null;
              const totalFailed = counts.failed || visibleFailed.length;
              return (
                <Button
                  size="small"
                  danger
                  disabled={busy}
                  onClick={() =>
                    triggerBulk("cancel", visibleFailed, "放弃任务")
                  }
                >
                  {totalFailed > visibleFailed.length
                    ? `放弃本页失败 (${visibleFailed.length})`
                    : `放弃全部失败 (${visibleFailed.length})`}
                </Button>
              );
            })()
          )}
        </Space>
      </div>

      <Table<FactoryRow>
        size="small"
        rowKey="id"
        tableLayout="fixed"
        dataSource={currentRows}
        loading={list.isPending}
        scroll={{ x: 720 }}
        rowSelection={rowSelection}
        pagination={{
          size: "small",
          pageSize: 50,
          showSizeChanger: false,
          current: list.data?.page || 1,
          total: list.data?.total || 0,
          onChange: setPage,
          showTotal: (total) => "共 " + total + " 条",
        }}
        locale={{
          emptyText:
            view === "actionable" && !search && !batchId ? (
              <div className="inbox-zero-state">
                <CheckCircle2 size={32} aria-hidden="true" />
                <strong>当前没有待核对或进行中的生产任务</strong>
                <p>所有已完成的成片均已自动流入「02 · 成片与分发」。</p>
                <Space wrap>
                  <Button
                    data-diag="ui.ProductionQueuePanel.去 AI 视频工厂新建视频"
                    type="primary"
                    icon={<Plus size={15} />}
                    onClick={() => navigate("/studio")}
                  >
                    去 AI 视频工厂新建视频
                  </Button>
                  {(counts.all || 0) > 0 && (
                    <Button onClick={() => applyFilter(() => setView("all"))}>
                      查看全部历史 ({counts.all})
                    </Button>
                  )}
                </Space>
              </div>
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无符合条件的生产任务"
              >
                <Button
                  data-diag="ui.ProductionQueuePanel.去 AI 视频工厂新建视频"
                  type="primary"
                  icon={<Plus size={15} />}
                  onClick={() => navigate("/studio")}
                >
                  去 AI 视频工厂新建视频
                </Button>
              </Empty>
            ),
        }}
        columns={columns}
      />
    </div>
  );
}
