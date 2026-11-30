import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Grid,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
} from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  Clapperboard,
  Film,
  ListChecks,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Users,
  X,
} from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { artifactExchange } from "@keagent/api-client";
import {
  douyinStateLabels,
  douyinRecordLabel,
  publishPlatformLabels,
  type PublishPlatform,
  formatDouyinSchedule,
  validateDouyinInput,
  type ArtifactReviewState,
  type DouyinAccount,
  type DouyinBatchInput,
  type DouyinQueue,
  type DouyinQueueEntry,
  type DouyinQueueRow,
  type DouyinWorkspaceRow,
  type DouyinWorkspaceStatus,
} from "@keagent/shared-types";
import {
  publishPlatformOptions,
  socialPlatformLabel,
  douyinApi,
  douyinDesktop,
  publishingFailureText,
  publishingMessage,
  publishVerificationCode,
  publishVerificationLabel,
  useDouyinDesktop,
} from "../lib/douyin";
import { PageHeader, formatDate } from "./common";
import { ChannelsCopyFields } from "./ChannelsCopyFields";
import {
  ProductionQueuePanel,
  useProductionSummary,
} from "./ProductionQueuePanel";
import "./publish-workbench.css";

export const reviewLabels: Record<ArtifactReviewState, string> = {
  pending: "待验收",
  approved: "验收通过",
  rejected: "验收未通过",
};
const statusLabels: Record<DouyinWorkspaceStatus, string> = {
  unpublished: "未发布",
  running: "执行中",
  accepted: "已提交",
  scheduled: "已排期",
  unknown: "待核对",
  failed: "失败或取消",
};
const colors: Record<string, string> = {
  running: "processing",
  submitting: "processing",
  accepted: "success",
  scheduled: "blue",
  failed: "error",
  unknown: "warning",
  interrupted: "warning",
};
const emptyQueue: DouyinQueue = { paused: false, rows: [] };
const pending = (row: DouyinQueueRow) =>
  ["queued", "running", "submitting"].includes(row.state);
const selectable = (row: DouyinWorkspaceRow) =>
  row.review.state === "approved" &&
  row.deviceReady &&
  (row.status === "unpublished" || row.status === "failed");
const needsPublishVerification = (row: DouyinQueueRow) =>
  row.kind !== "message" && row.errorCode === publishVerificationCode;
const queueFailureText = (row: DouyinQueueRow) =>
  row.errorMessage ||
  publishingFailureText(
    row.errorCode || "",
    row.kind === "message" ? undefined : row.state,
    row.platform,
  );
const queueStatus = (row: DouyinQueueRow) =>
  row.state === "queued"
    ? row.eligibleAt
      ? "等候私信间隔"
      : "排队中"
    : row.state === "interrupted"
      ? "已中断"
      : row.kind === "message"
        ? {
            running: "准备私信",
            submitting: "正在发送",
            accepted:
              row.resultSource === "manual" ? "人工确认已发送" : "发送成功",
            failed: "发送失败",
            unknown: "结果待核对",
            canceled: "已取消",
          }[row.state]
        : douyinRecordLabel({
            state: row.state,
            platform: row.platform === "channels" ? "channels" : "douyin",
            resultSource: row.resultSource,
          });

export type PublishDetailSurface = (
  content: ReactNode,
  suspended: boolean,
) => ReactNode;

export function PublishWorkbench({
  detail,
}: {
  detail: (
    artifactId: string,
    platform: PublishPlatform,
    surface: PublishDetailSurface,
  ) => ReactNode;
}) {
  const { message, modal } = App.useApp();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const desktop = useDouyinDesktop();
  const production = useProductionSummary(true);
  const compact = Grid.useBreakpoint().md === false;
  const accounts = useQuery({
    queryKey: ["douyin", "accounts"],
    queryFn: douyinApi.accounts,
  });
  const tabParam = searchParams.get("tab");
  const batchParam = searchParams.get("batchId") || undefined;
  const prodStatusParam = searchParams.get("status") || undefined;
  const [platform, setPlatform] = useState<PublishPlatform>("channels");
  const [mode, setMode] = useState<"production" | "artifacts" | "queue">(() => {
    if (
      tabParam === "production" ||
      tabParam === "artifacts" ||
      tabParam === "queue"
    )
      return tabParam;
    if (batchParam) return "production";
    return "artifacts";
  });
  const userPickedTab = useRef(!!tabParam || !!batchParam);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [review, setReview] = useState<ArtifactReviewState>();
  const [status, setStatus] = useState<DouyinWorkspaceStatus>();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<DouyinWorkspaceRow[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [batchRows, setBatchRows] = useState<DouyinWorkspaceRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [wide, setWide] = useState(
    () => window.matchMedia("(min-width: 1400px)").matches,
  );
  const focus = useRef<HTMLElement>(null);
  const detailTrigger = useRef<HTMLElement>(null);
  const query = useQuery({
    queryKey: ["douyin", "workbench", platform, search, review, status, page],
    queryFn: () =>
      douyinApi.workspace({
        platform,
        search,
        review,
        status,
        limit: 50,
        offset: (page - 1) * 50,
      }),

    retry: false,
    refetchInterval: 10_000,
  });

  function switchMode(next: "production" | "artifacts" | "queue") {
    userPickedTab.current = true;
    setMode(next);
    if (next === "production") setSelectedId("");
    setSearchParams(
      (current) => {
        const updated = new URLSearchParams(current);
        updated.set("tab", next);
        if (next !== "production") {
          updated.delete("batchId");
          updated.delete("status");
        }
        return updated;
      },
      { replace: true },
    );
  }

  function openArtifactFromProduction(artifactId: string) {
    userPickedTab.current = true;
    setMode("artifacts");
    setStatus(undefined);
    setReview(undefined);
    setSearchInput("");
    setSearch("");
    setSelectedId(artifactId);
    setSearchParams(
      (current) => {
        const updated = new URLSearchParams(current);
        updated.set("tab", "artifacts");
        updated.delete("batchId");
        updated.delete("status");
        return updated;
      },
      { replace: true },
    );
  }

  useEffect(() => {
    if (
      tabParam === "production" ||
      tabParam === "artifacts" ||
      tabParam === "queue"
    ) {
      userPickedTab.current = true;
      setMode(tabParam);
      if (tabParam === "production") setSelectedId("");
    } else if (batchParam) {
      userPickedTab.current = true;
      setMode("production");
      setSelectedId("");
    }
  }, [tabParam, batchParam]);
  const queue = desktop.data?.queue || emptyQueue;
  const active = desktop.data?.activeRecord;
  const localAccounts = (accounts.data?.items || []).filter(
    (account) =>
      account.deviceId === desktop.data?.deviceId && !account.unboundAt,
  );
  const accountName = (row: DouyinQueueRow) => {
    const account = localAccounts.find((a) => a.id === row.accountId);
    return (
      socialPlatformLabel(row.platform ?? account?.platform) +
      " · " +
      (account?.name || "原发布账号")
    );
  };
  const outstanding = new Map(
    queue.rows
      .filter(
        (row) =>
          row.kind !== "message" &&
          (row.platform ?? "douyin") === platform &&
          (pending(row) || ["unknown", "interrupted"].includes(row.state)),
      )
      .map((row) => [row.artifactId, row]),
  );
  const statusTotal = Object.values(query.data?.counts || {}).reduce(
    (sum, n) => sum + (n || 0),
    0,
  );
  const pendingCount = queue.rows.filter(pending).length;
  useEffect(() => {
    if (userPickedTab.current) return;
    if (
      production.desktop &&
      query.isSuccess &&
      production.isSuccess &&
      statusTotal === 0 &&
      production.totalCount > 0
    ) {
      userPickedTab.current = true;
      setMode("production");
    }
  }, [
    production.desktop,
    production.isSuccess,
    production.totalCount,
    query.isSuccess,
    statusTotal,
  ]);
  const current = new Map(query.data?.items.map((row) => [row.id, row]));
  const canQueue = (row: DouyinWorkspaceRow) =>
    selectable(row) && !outstanding.has(row.id);
  function artifactStatus(row: DouyinWorkspaceRow) {
    const task = outstanding.get(row.id);
    if (!task && row.status === "scheduled" && row.scheduledAt)
      return (
        <Tag color={colors.scheduled}>
          已排期 · {formatDouyinSchedule(row.scheduledAt).slice(5)}
        </Tag>
      );
    return (
      <Tag color={colors[task?.state || row.status]}>
        {task
          ? queueStatus(task)
          : row.recordState
            ? douyinRecordLabel({
                state: row.recordState,
                platform,
                scheduledAt: row.scheduledAt,
                resultSource: row.resultSource ?? undefined,
              })
            : "未发布"}
      </Tag>
    );
  }
  function queueTag(row: DouyinQueueRow) {
    const record =
      pending(row) && active?.requestKey === row.id ? active : undefined;
    if (needsPublishVerification(row))
      return (
        <Tag color="warning">{publishVerificationLabel(row.platform)}</Tag>
      );
    return (
      <Tag color={colors[record?.state || row.state]}>
        {record && ["running", "submitting"].includes(record.state)
          ? douyinStateLabels[record.state] + " " + record.progress + "%"
          : queueStatus(row)}
      </Tag>
    );
  }
  const selectedReady = selected
    .map((row) => current.get(row.id) || row)
    .filter(canQueue);
  const batchAvailable =
    !!desktop.data?.queue && !!desktop.data.resolverAvailable;
  function resetPage() {
    setPage(1);
    setSelected([]);
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      resetPage();
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1400px)");
    const update = () => setWide(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (wide && selectedId) focus.current?.focus({ preventScroll: true });
  }, [wide, selectedId]);

  function openDetail(id: string, trigger?: HTMLElement, row?: DouyinQueueRow) {
    if (row && row.kind !== "message")
      setPlatform(row.platform === "channels" ? "channels" : "douyin");
    if (trigger) detailTrigger.current = trigger;
    setSelectedId(id);
    if (!id)
      requestAnimationFrame(() =>
        detailTrigger.current?.focus({ preventScroll: true }),
      );
  }
  async function queueAction(
    action:
      | "pause"
      | "resume"
      | "cancel"
      | "clear-interrupted"
      | "confirm-sent"
      | "confirm-failed",
    id?: string,
  ) {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await douyinApi.queue(action, id);
      client.setQueryData(["douyin", "desktop"], {
        ...desktop.data,
        queue: updated,
      });
    } catch (error) {
      void message.error(publishingMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const inlineDetail = mode !== "production" && wide && !!selectedId;
  const layout = `publish-bench-split${inlineDetail ? " with-detail" : ""}`;
  const queueNeedsAttention = queue.rows.some(
    (row) => row.state === "unknown" || row.state === "interrupted",
  );
  return (
    <div className="publish-bench">
      <PageHeader
        title="作品与发布"
        description="从视频生产进度、成片预览验收，到多平台自动投稿，全链路一站闭环管理。"
        actions={
          <Space>
            <Button
              type="primary"
              icon={<Plus size={15} />}
              onClick={() => navigate("/studio")}
            >
              新建 AI 视频
            </Button>
            <Link className="publish-account-link" to="/settings/platforms">
              <Users size={16} aria-hidden="true" /> 管理平台账号
            </Link>
            <Button
              icon={<RefreshCw size={15} />}
              onClick={() => {
                void query.refetch();
                void desktop.refetch();
                void client.invalidateQueries({ queryKey: ["factory-list"] });
              }}
            >
              刷新
            </Button>
          </Space>
        }
      />

      {/* 三段式全链路流水线切换卡：01 生产进度 ➜ 02 成片与分发 ➜ 03 发布执行队列 */}
      <nav className="publish-pipeline-strip" aria-label="作品与发布全链路流程">
        <button
          type="button"
          className={`pipeline-stage-card${mode === "production" ? " is-active" : ""}${production.reviewCount > 0 || production.interrupted > 0 ? " has-attention" : ""}`}
          aria-pressed={mode === "production"}
          onClick={() => switchMode("production")}
        >
          <div className="pipeline-stage-top">
            <span className="pipeline-stage-step">
              <Clapperboard size={15} aria-hidden="true" />
              01 · 生产进度
            </span>
            {production.runningCount > 0 ? (
              <span className="pipeline-live-pill is-running">
                <span className="pipeline-pulse-dot" aria-hidden="true" />
                渲染中 {production.runningCount}
              </span>
            ) : production.reviewCount > 0 ? (
              <span className="pipeline-live-pill is-review">
                待核对 {production.reviewCount}
              </span>
            ) : production.paused ? (
              <span className="pipeline-live-pill is-warn">引擎已暂停</span>
            ) : (
              <span className="pipeline-live-pill is-neutral">本地生产</span>
            )}
          </div>
          <div className="pipeline-stage-body">
            <strong>
              {production.desktop
                ? production.activeCount > 0
                  ? `${production.activeCount} 条进行中`
                  : `${production.totalCount} 条生产记录`
                : "桌面客户端可用"}
            </strong>
            <small>
              {production.desktop
                ? `待核对 ${production.reviewCount} · 制作中 ${production.runningCount}${production.failedCount ? ` · 失败 ${production.failedCount}` : ""}`
                : "管理文案核对与本地渲染任务"}
            </small>
          </div>
        </button>

        <span className="pipeline-stage-arrow" aria-hidden="true">
          <ChevronRight size={18} />
        </span>

        <button
          type="button"
          className={`pipeline-stage-card${mode === "artifacts" ? " is-active" : ""}`}
          aria-pressed={mode === "artifacts"}
          onClick={() => switchMode("artifacts")}
        >
          <div className="pipeline-stage-top">
            <span className="pipeline-stage-step">
              <Film size={15} aria-hidden="true" />
              02 · 成片与分发
            </span>
            <span className="pipeline-live-pill is-neutral">
              {publishPlatformLabels[platform]}
            </span>
          </div>
          <div className="pipeline-stage-body">
            <strong>{statusTotal} 条成片</strong>
            <small>
              未发布 {query.data?.counts.unpublished || 0} · 已排期{" "}
              {query.data?.counts.scheduled || 0} · 已提交{" "}
              {query.data?.counts.accepted || 0}
            </small>
          </div>
        </button>

        <span className="pipeline-stage-arrow" aria-hidden="true">
          <ChevronRight size={18} />
        </span>

        <button
          type="button"
          className={`pipeline-stage-card${mode === "queue" ? " is-active" : ""}${queueNeedsAttention ? " has-attention" : ""}`}
          aria-pressed={mode === "queue"}
          onClick={() => switchMode("queue")}
        >
          <div className="pipeline-stage-top">
            <span className="pipeline-stage-step">
              <Send size={15} aria-hidden="true" />
              03 · 发布执行队列
            </span>
            {pendingCount > 0 ? (
              <span className="pipeline-live-pill is-running">
                <span className="pipeline-pulse-dot" aria-hidden="true" />
                执行中 {pendingCount}
              </span>
            ) : queue.paused ? (
              <span className="pipeline-live-pill is-warn">队列已暂停</span>
            ) : (
              <span className="pipeline-live-pill is-neutral">本机队列</span>
            )}
          </div>
          <div className="pipeline-stage-body">
            <strong>
              {pendingCount > 0
                ? `${pendingCount} 条待发布`
                : `${queue.rows.length} 条执行记录`}
            </strong>
            <small>
              {queueNeedsAttention
                ? "有任务待人工核对或已中断"
                : pendingCount > 0
                  ? "本机正在按序自动投稿到平台"
                  : "自动投稿进度与人工验证提醒"}
            </small>
          </div>
        </button>
      </nav>

      {mode !== "production" && (
        <section className="publish-bench-controls" aria-label="发布工作区控制">
          <Space wrap>
            {mode === "artifacts" && (
              <Segmented<PublishPlatform>
                aria-label="发布平台"
                value={platform}
                options={publishPlatformOptions}
                onChange={(value) => {
                  setPlatform(value);
                  resetPage();
                  setSelectedId("");
                }}
              />
            )}
            {mode === "queue" && (
              <div className="publish-queue-heading" style={{ padding: 0 }}>
                <h2 style={{ fontSize: 16 }}>本机发布队列</h2>
                <span>共 {queue.rows.length} 条任务</span>
              </div>
            )}
          </Space>
          <Space wrap>
            {desktop.data?.queue && (
              <Button
                loading={busy}
                icon={queue.paused ? <Play size={15} /> : <Pause size={15} />}
                disabled={!queue.paused && !pendingCount}
                onClick={() =>
                  void queueAction(queue.paused ? "resume" : "pause")
                }
              >
                {queue.paused ? "恢复发布队列" : "暂停发布队列"}
              </Button>
            )}
          </Space>
        </section>
      )}
      {mode !== "production" &&
        queue.rows.some((row) => row.state === "unknown") && (
          <Alert
            showIcon
            type="warning"
            title="有发布任务的结果待核对，发布队列已暂停"
            description="视频请在成片详情核对，私信请在平台会话核对后确认，再恢复队列。"
          />
        )}
      {mode !== "production" &&
        queue.rows.some((row) => row.state === "interrupted") && (
          <Alert
            showIcon
            type="info"
            title="上次退出时有发布任务中断"
            description="请打开成片记录核对中断任务。恢复队列只会执行还在排队的条目。"
          />
        )}
      {query.error && mode === "artifacts" && (
        <Alert
          showIcon
          type="error"
          title="成片加载失败"
          description={publishingMessage(query.error)}
        />
      )}
      {desktop.error && mode !== "production" && (
        <Alert showIcon type="error" title={publishingMessage(desktop.error)} />
      )}
      <section
        className="panel publish-bench-table"
        aria-label={
          mode === "production"
            ? "视频生产进度队列"
            : mode === "artifacts"
              ? "成片与分发列表"
              : "本机发布执行队列"
        }
      >
        {mode === "production" ? (
          <ProductionQueuePanel
            initialBatchId={batchParam}
            initialStatus={prodStatusParam}
            onOpenArtifact={openArtifactFromProduction}
          />
        ) : (
          <>
            {mode === "artifacts" && (
              <>
                <div
                  className="publish-bench-status"
                  aria-label="按发布状态筛选"
                >
                  {(
                    [["", "全部"], ...Object.entries(statusLabels)] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      aria-pressed={(status || "") === key}
                      onClick={() => {
                        setStatus(
                          key ? (key as DouyinWorkspaceStatus) : undefined,
                        );
                        resetPage();
                      }}
                    >
                      {label}
                      <span>
                        {key
                          ? query.data?.counts[key as DouyinWorkspaceStatus] ||
                            0
                          : statusTotal}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="publish-bench-toolbar">
                  <Space wrap>
                    <Input
                      aria-label="搜索成片"
                      placeholder="搜索成片标题或房源"
                      allowClear
                      prefix={<Search size={15} />}
                      value={searchInput}
                      maxLength={120}
                      onChange={(event) => setSearchInput(event.target.value)}
                    />
                    <Select
                      aria-label="验收状态"
                      placeholder="全部验收状态"
                      allowClear
                      className="publish-review-filter"
                      value={review}
                      onChange={(value) => {
                        setReview(value);
                        resetPage();
                      }}
                      options={Object.entries(reviewLabels).map(
                        ([value, label]) => ({ value, label }),
                      )}
                    />
                  </Space>
                  {batchAvailable && !!selected.length && (
                    <Space>
                      {!!selected.length && (
                        <Button
                          type="text"
                          size="small"
                          onClick={() => setSelected([])}
                        >
                          清空已选 {selected.length}
                        </Button>
                      )}
                      <Button
                        type="primary"
                        icon={<ListChecks size={15} />}
                        disabled={
                          !selectedReady.length ||
                          selectedReady.length > 20 ||
                          query.isPlaceholderData
                        }
                        onClick={() => setBatchRows(selectedReady)}
                      >
                        配置批量发布
                        {selectedReady.length
                          ? " " + selectedReady.length + " 条"
                          : ""}
                      </Button>
                    </Space>
                  )}
                </div>
                {selectedReady.length > 20 && (
                  <Alert
                    showIcon
                    type="warning"
                    title="每批最多发布 20 条，请减少选择。"
                  />
                )}
              </>
            )}
            <div className={layout}>
              {mode === "artifacts" ? (
                <Table<DouyinWorkspaceRow>
                  size="small"
                  rowKey="id"
                  loading={query.isPending}
                  dataSource={query.data?.items}
                  scroll={{
                    x: compact ? undefined : inlineDetail ? 630 : 700,
                    y: "max(260px, calc(100vh - 335px))",
                  }}
                  pagination={{
                    current: page,
                    pageSize: 50,
                    total: query.data?.total || 0,
                    showTotal: (total) => "共 " + total + " 条",
                    showSizeChanger: false,
                    onChange: setPage,
                  }}
                  rowClassName={(row) =>
                    row.id === selectedId ? "publish-row-active" : ""
                  }
                  rowSelection={
                    batchAvailable
                      ? {
                          preserveSelectedRowKeys: true,
                          selectedRowKeys: selected.map((row) => row.id),
                          onChange: (_, rows) => setSelected(rows),
                          getCheckboxProps: (row) => ({
                            disabled: !canQueue(row) || query.isPlaceholderData,
                            "aria-label": "选择 " + row.title,
                          }),
                        }
                      : undefined
                  }
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="暂无符合条件的成片"
                      />
                    ),
                  }}
                  columns={[
                    {
                      title: "成片",
                      ellipsis: true,
                      render: (_, row) => (
                        <div className="publish-title-cell">
                          <button
                            className="publish-row-title"
                            onClick={(event) =>
                              openDetail(row.id, event.currentTarget)
                            }
                            title={row.title}
                          >
                            {row.title}
                          </button>
                          <small title={row.propertyTitle || undefined}>
                            {row.propertyTitle || "版本 " + row.sourceRevision}
                          </small>
                          {compact && (
                            <div className="publish-mobile-facts">
                              <span>{reviewLabels[row.review.state]}</span>
                              {artifactStatus(row)}
                              <small>
                                {row.deviceReady ? "本机就绪" : "需原设备"} ·{" "}
                                {formatDate(row.createdAt)}
                              </small>
                            </div>
                          )}
                        </div>
                      ),
                    },
                    {
                      title: "验收",
                      responsive: ["md"],
                      width: inlineDetail ? 88 : 102,
                      render: (_, row) => (
                        <Tag
                          color={
                            row.review.state === "approved"
                              ? "success"
                              : row.review.state === "pending"
                                ? "warning"
                                : "error"
                          }
                        >
                          {reviewLabels[row.review.state]}
                        </Tag>
                      ),
                    },
                    {
                      title: "发布",
                      responsive: ["md"],
                      width: inlineDetail ? 98 : 122,
                      render: (_, row) => artifactStatus(row),
                    },
                    {
                      title: "文件",
                      responsive: ["md"],
                      width: inlineDetail ? 76 : 84,
                      render: (_, row) =>
                        row.deviceReady ? "本机就绪" : "需原设备",
                    },
                    {
                      title: "登记时间",
                      responsive: ["md"],
                      width: inlineDetail ? 98 : 114,
                      render: (_, row) => formatDate(row.createdAt),
                    },
                    {
                      title: "操作",
                      width: inlineDetail ? 58 : 66,
                      render: (_, row) => (
                        <Button
                          size="small"
                          type="link"
                          onClick={(event) =>
                            openDetail(row.id, event.currentTarget)
                          }
                        >
                          {row.review.state === "pending" ? "验收" : "详情"}
                        </Button>
                      ),
                    },
                  ]}
                />
              ) : (
                <Table<DouyinQueueRow>
                  size="small"
                  rowKey="id"
                  dataSource={queue.rows}
                  scroll={{
                    x: compact ? undefined : 700,
                    y: "max(260px, calc(100vh - 280px))",
                  }}
                  pagination={{ pageSize: 30, showSizeChanger: false }}
                  rowClassName={(row) =>
                    row.artifactId === selectedId ? "publish-row-active" : ""
                  }
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="本机队列为空"
                      />
                    ),
                  }}
                  columns={[
                    {
                      title: "任务内容",
                      ellipsis: true,
                      render: (_, row) => (
                        <div className="publish-title-cell">
                          {!row.artifactId ? (
                            row.title
                          ) : (
                            <button
                              className="publish-row-title"
                              onClick={(event) =>
                                openDetail(
                                  row.artifactId!,
                                  event.currentTarget,
                                  row,
                                )
                              }
                              title={row.title}
                            >
                              {row.title}
                            </button>
                          )}
                          {compact && (
                            <div className="publish-mobile-facts">
                              {queueTag(row)}
                              <small>{accountName(row)}</small>
                              {row.errorCode && (
                                <small>{queueFailureText(row)}</small>
                              )}
                            </div>
                          )}
                        </div>
                      ),
                    },
                    {
                      title: "账号",
                      responsive: ["md"],
                      width: 120,
                      ellipsis: true,
                      render: (_, row) => accountName(row),
                    },
                    {
                      title: "状态",
                      responsive: ["md"],
                      width: 120,
                      render: (_, row) => queueTag(row),
                    },
                    {
                      title: "处理结果",
                      responsive: ["md"],
                      width: 162,
                      ellipsis: true,
                      render: (_, row) =>
                        row.errorCode ? (
                          <span title={queueFailureText(row)}>
                            {queueFailureText(row)}
                          </span>
                        ) : (
                          "—"
                        ),
                    },
                    {
                      title: "操作",
                      width: compact ? 82 : 120,
                      render: (_, row) => (
                        <Space size={4} wrap={needsPublishVerification(row)}>
                          {needsPublishVerification(row) &&
                            row.platform !== "channels" && (
                              <Button
                                size="small"
                                type="link"
                                aria-label={`完成验证，打开${socialPlatformLabel(row.platform)}账号浏览器`}
                                disabled={busy}
                                onClick={() => {
                                  void douyinDesktop("account.open", {
                                    accountId: row.accountId,
                                  }).catch((error: unknown) =>
                                    message.error(publishingMessage(error)),
                                  );
                                }}
                              >
                                输入验证码
                              </Button>
                            )}
                          {row.artifactId && (
                            <Button
                              size="small"
                              type="link"
                              onClick={(event) =>
                                openDetail(
                                  row.artifactId!,
                                  event.currentTarget,
                                  row,
                                )
                              }
                            >
                              详情
                            </Button>
                          )}
                          {row.kind === "message" &&
                            ["interrupted", "unknown"].includes(row.state) && (
                              <Space size={0}>
                                {(["sent", "failed"] as const).map((result) => (
                                  <Button
                                    key={result}
                                    type="link"
                                    size="small"
                                    onClick={() =>
                                      modal.confirm({
                                        className:
                                          "publish-dialog publish-confirm-dialog",
                                        title:
                                          result === "sent"
                                            ? "确认在平台会话看到了这条私信？"
                                            : "确认平台未发出这条私信？",
                                        okText: "保存核对结果",
                                        cancelText: "返回",
                                        onOk: () =>
                                          queueAction(
                                            result === "sent"
                                              ? "confirm-sent"
                                              : "confirm-failed",
                                            row.id,
                                          ),
                                      })
                                    }
                                  >
                                    {result === "sent" ? "已发出" : "未发出"}
                                  </Button>
                                ))}
                              </Space>
                            )}
                          {row.state === "queued" && (
                            <Button
                              size="small"
                              type="link"
                              danger
                              disabled={busy}
                              onClick={() => void queueAction("cancel", row.id)}
                            >
                              取消
                            </Button>
                          )}
                          {row.kind !== "message" &&
                            row.state === "interrupted" && (
                              <Button
                                size="small"
                                type="link"
                                disabled={busy}
                                onClick={() =>
                                  modal.confirm({
                                    className:
                                      "publish-dialog publish-confirm-dialog",
                                    title: "清除这条中断记录？",
                                    content:
                                      "清除本机队列标记，发布记录仍可在成片详情核对。",
                                    onOk: () =>
                                      queueAction("clear-interrupted", row.id),
                                  })
                                }
                              >
                                清除
                              </Button>
                            )}
                        </Space>
                      ),
                    },
                  ]}
                />
              )}
              {selectedId &&
                detail(selectedId, platform, (content, suspended) =>
                  wide ? (
                    <aside
                      ref={focus}
                      tabIndex={-1}
                      className="publish-bench-detail"
                      aria-label="成片详情"
                    >
                      <Button
                        className="publish-close"
                        type="text"
                        size="small"
                        aria-label="关闭成片详情"
                        icon={<X size={16} />}
                        onClick={() => openDetail("")}
                      />
                      {content}
                    </aside>
                  ) : (
                    <Drawer
                      title="成片详情"
                      size={520}
                      open={!suspended}
                      onClose={() => openDetail("")}
                    >
                      {content}
                    </Drawer>
                  ),
                )}
            </div>
          </>
        )}
      </section>
      {!!batchRows.length && (
        <PublishBatch
          rows={batchRows}
          accounts={localAccounts.filter(
            (a) => (a.platform ?? "douyin") === platform,
          )}
          platform={platform}
          onClose={() => setBatchRows([])}
          onQueued={(updated) => {
            client.setQueryData(["douyin", "desktop"], {
              ...desktop.data,
              queue: updated,
            });
            setBatchRows([]);
            setSelected([]);
            switchMode("queue");
            void client.invalidateQueries({ queryKey: ["douyin"] });
          }}
        />
      )}
    </div>
  );
}

function BatchChannelsCover({ artifactId }: { artifactId: string }) {
  const preview = useQuery({
    queryKey: ["douyin-preview-cover", artifactId],
    queryFn: () =>
      douyinDesktop<{ cover?: string }>("preview", {
        artifactId,
        coverOnly: true,
      }),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  return (
    <figure className="channels-cover-preview">
      {preview.data?.cover && (
        <img src={preview.data.cover} alt="成片竖版封面" loading="lazy" />
      )}
      <figcaption>
        个人主页卡片 · 3:4
        {!preview.data?.cover &&
          (preview.isPending ? " · 正在读取封面" : " · 封面暂不可预览")}
      </figcaption>
    </figure>
  );
}

function PublishBatch({
  platform,
  rows,
  accounts,
  onClose,
  onQueued,
}: {
  platform: PublishPlatform;
  rows: DouyinWorkspaceRow[];
  accounts: DouyinAccount[];
  onClose: () => void;
  onQueued: (result: DouyinQueue) => void;
}) {
  const eligible = accounts.filter(
    (account) => account.loginStatus === "logged_in",
  );
  const [accountId, setAccount] = useState(
    eligible.length === 1 ? eligible[0].id : undefined,
  );
  type CopyEdit = Partial<
    Pick<DouyinQueueEntry, "title" | "description" | "hashtags" | "shortTitle">
  >;
  const [edits, setEdits] = useState<Record<string, CopyEdit>>({});
  function editCopy(artifactId: string, change: CopyEdit) {
    setEdits((previous) => ({
      ...previous,
      [artifactId]: { ...previous[artifactId], ...change },
    }));
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const attempt = useRef<{ fingerprint: string; key: string } | undefined>(
    undefined,
  );
  const query = useQuery({
    queryKey: [
      "douyin",
      "batch-preview",
      rows.map((row) => [row.id, row.review.revision]),
    ],
    queryFn: () =>
      Promise.all(rows.map((row) => artifactExchange.getArtifact(row.id))),
    retry: false,
  });
  const channels = platform === "channels";
  const entries =
    query.data?.map((artifact) => ({
      artifactId: artifact.id,
      expectedReviewRevision: artifact.review.revision,
      title: edits[artifact.id]?.title ?? artifact.content.title,
      description: edits[artifact.id]?.description ?? artifact.content.script,
      ...(channels && {
        hashtags: edits[artifact.id]?.hashtags,
        shortTitle: edits[artifact.id]?.shortTitle,
      }),
    })) || [];
  const issues = entries.map((entry, i) =>
    query.data?.[i].review.state !== "approved" ||
    entry.expectedReviewRevision !== rows[i].review.revision
      ? "验收已变化，请关闭后重新选择"
      : validateDouyinInput({
          ...entry,
          hashtags: entry.hashtags ?? [],
          platform,
        }),
  );
  async function enqueue() {
    if (
      !accountId ||
      !entries.length ||
      issues.some(Boolean) ||
      submitting.current
    )
      return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const fingerprint = JSON.stringify([accountId, entries]);
      if (attempt.current?.fingerprint !== fingerprint)
        attempt.current = { fingerprint, key: crypto.randomUUID() };
      const input: DouyinBatchInput = {
        requestKey: attempt.current.key,
        platform,
        accountId,
        entries,
      };
      onQueued(await douyinApi.batch(input));
    } catch (error) {
      setError(publishingMessage(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      className="publish-dialog publish-batch-dialog"
      centered
      title={"配置批量发布 · " + rows.length + " 条"}
      open
      width={760}
      onCancel={busy ? undefined : onClose}
      closable={!busy}
      mask={{ closable: false }}
      cancelText="返回"
      cancelButtonProps={{ disabled: busy }}
      okText={"确认发布 " + rows.length + " 条"}
      confirmLoading={busy}
      okButtonProps={{
        disabled:
          !eligible.some((account) => account.id === accountId) ||
          !entries.length ||
          issues.some(Boolean),
      }}
      onOk={() => void enqueue()}
      styles={{ body: { maxHeight: "63vh", overflowY: "auto" } }}
    >
      <Alert
        showIcon
        type="info"
        title={`确认后按列表顺序发布到同一${publishPlatformLabels[platform]}账号`}
        description={
          platform === "douyin"
            ? "可见范围、下载权限和同步选项沿用抖音页面当前设置。每条成片的封面将上传为抖音竖封面。标题和正文可逐条修改，成片验收版本会在执行时重新核对。"
            : "逐条确认视频描述和短标题后，成片将按顺序在后台发布。"
        }
      />
      <div className="publish-batch-account">
        <label htmlFor="publish-batch-account-id">发布账号</label>
        <Select
          id="publish-batch-account-id"
          aria-label="批次发布账号"
          placeholder={`选择已登录的本机${publishPlatformLabels[platform]}账号`}
          value={accountId}
          disabled={busy}
          onChange={setAccount}
          options={eligible.map((account) => ({
            value: account.id,
            label: account.name,
          }))}
        />
        {!eligible.length && (
          <Link to="/settings/platforms">
            登录{publishPlatformLabels[platform]}账号
          </Link>
        )}
      </div>
      {(error || query.error) && (
        <Alert
          showIcon
          type="error"
          title={error || publishingMessage(query.error)}
          action={
            query.error && (
              <Button onClick={() => void query.refetch()}>重试</Button>
            )
          }
        />
      )}
      {query.isPending && <p role="status">正在读取已选成片…</p>}
      <ol className="publish-batch-entries">
        {entries.map((entry, index) => (
          <li key={entry.artifactId}>
            <strong>{rows[index].title}</strong>
            <label>
              {channels ? "描述首行" : "发布标题"}
              <Input
                aria-label={`第 ${index + 1} 条${channels ? "描述首行" : "发布标题"}`}
                value={entry.title}
                disabled={busy}
                onChange={(e) =>
                  editCopy(entry.artifactId, { title: e.target.value })
                }
              />
            </label>
            {channels && (
              <label>
                话题
                <Select
                  aria-label={`第 ${index + 1} 条话题`}
                  mode="tags"
                  tokenSeparators={[" ", ","]}
                  placeholder="输入话题后按回车"
                  value={entry.hashtags ?? []}
                  disabled={busy}
                  onChange={(hashtags: string[]) =>
                    editCopy(entry.artifactId, {
                      hashtags: hashtags.length ? hashtags : undefined,
                    })
                  }
                />
              </label>
            )}
            <label>
              {channels ? "补充正文" : "发布正文"}
              <Input.TextArea
                aria-label={`第 ${index + 1} 条${channels ? "补充正文" : "发布正文"}`}
                value={entry.description}
                disabled={busy}
                autoSize={{ minRows: 2, maxRows: 4 }}
                onChange={(e) =>
                  editCopy(entry.artifactId, { description: e.target.value })
                }
              />
            </label>
            {channels && (
              <>
                <ChannelsCopyFields
                  title={entry.title}
                  description={entry.description}
                  hashtags={entry.hashtags ?? []}
                  shortTitle={entry.shortTitle}
                  onShortTitleChange={(shortTitle) =>
                    editCopy(entry.artifactId, { shortTitle })
                  }
                  labelPrefix={`第 ${index + 1} 条`}
                  disabled={busy}
                />
                <BatchChannelsCover artifactId={entry.artifactId} />
              </>
            )}
            {issues[index] && (
              <span className="error-text">{issues[index]}</span>
            )}
          </li>
        ))}
      </ol>
    </Modal>
  );
}
