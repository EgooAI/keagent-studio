import { recordAction } from "../lib/operationLog";
import { HashtagInput } from "./HashtagInput";
import { rememberHashtags } from "../lib/hashtagHistory";
import { OwnerContext } from "../lib/owner";
import { useContext } from "react";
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
  Switch,
  Table,
  Tag,
} from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  Film,
  ListChecks,
  Plus,
  RefreshCw,
  Search,
  Send,
  Users,
  X,
} from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { creditPricingQuery } from "../lib/creditSummary";
import { useExperimentalFeatures } from "../lib/experimentalFeatures";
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

type ArtifactViewKey =
  | "todo"
  | "pending_review"
  | "ready_publish"
  | "issues"
  | "unknown"
  | "scheduled"
  | "accepted"
  | "all";

const artifactPrimaryTabs: {
  id: ArtifactViewKey;
  label: string;
  urgent?: boolean;
}[] = [
  { id: "todo", label: "待处理成片" },
  { id: "ready_publish", label: "可立即发布" },
  { id: "pending_review", label: "待验收" },
  { id: "issues", label: "发布失败", urgent: true },
  { id: "unknown", label: "结果待核对", urgent: true },
];

const artifactArchiveTabs: { id: ArtifactViewKey; label: string }[] = [
  { id: "scheduled", label: "已排期" },
  { id: "accepted", label: "已发布" },
  { id: "all", label: "全部历史" },
];

const needsResultReview = (row: DouyinQueueRow) =>
  !row.reviewDeferred &&
  (row.state === "unknown" || row.state === "interrupted");

async function fetchArtifactView(
  view: ArtifactViewKey,
  platform: PublishPlatform,
  search: string,
  reviewOverride: ArtifactReviewState | undefined,
  page: number,
  hidden: Set<string>,
  returned: Set<string>,
  client: ReturnType<typeof useQueryClient>,
) {
  if (
    view === "todo" ||
    view === "ready_publish" ||
    view === "pending_review"
  ) {
    const reviews =
      view === "todo"
        ? reviewOverride
          ? [reviewOverride]
          : (["approved", "pending"] as const)
        : [
            view === "ready_publish"
              ? ("approved" as const)
              : ("pending" as const),
          ];
    const groups = await Promise.all(
      reviews.map(async (review) => {
        const request = (offset: number) =>
          client.fetchQuery({
            queryKey: [
              "douyin",
              "unpublished-page",
              platform,
              search,
              review,
              offset,
            ],
            queryFn: () =>
              douyinApi.workspace({
                platform,
                search,
                review,
                status: "unpublished",
                limit: 100,
                offset,
              }),
            staleTime: 9000,
          });
        const first = await request(0);
        const items = [...first.items];
        // Local attempts can fail before a cloud publish record exists.
        // Only scan beyond the requested page when those rows must be excluded from the total.
        const needed = hidden.size
          ? first.total
          : Math.min(first.total, page * 50);
        for (let offset = 100; offset < needed; offset += 100) {
          const more = await request(offset);
          items.push(...more.items);
          if (more.items.length < 100) break;
        }
        const visible = items.filter((row) => !hidden.has(row.id));
        return {
          ...first,
          items: visible,
          total: first.total - (items.length - visible.length),
        };
      }),
    );
    if (returned.size) {
      const allowedReviews = new Set<ArtifactReviewState>(reviews);
      const getFailed = (offset: number) =>
        client.fetchQuery({
          queryKey: ["douyin", "failed-page", platform, search, offset],
          queryFn: () =>
            douyinApi.workspace({
              platform,
              search,
              status: "failed",
              limit: 100,
              offset,
            }),
          staleTime: 9000,
        });
      let offset = 0;
      for (;;) {
        const result = await getFailed(offset);
        const restored = result.items.filter(
          (r) =>
            returned.has(r.id) &&
            allowedReviews.has(r.review.state) &&
            !hidden.has(r.id),
        );
        groups[0].items.push(...restored);
        groups[0].total += restored.length;
        offset += 100;
        if (offset >= result.total || result.items.length < 100) break;
      }
    }
    const sorted = groups
      .flatMap((g) => g.items)
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      );
    return {
      ...groups[0],
      items: sorted.slice((page - 1) * 50, page * 50),
      total: groups.reduce((sum, g) => sum + g.total, 0),
    };
  }
  if (view === "issues") {
    return douyinApi.workspace({
      platform,
      search,
      review: reviewOverride,
      status: "failed",
      limit: 50,
      offset: (page - 1) * 50,
    });
  }
  return douyinApi.workspace({
    platform,
    search,
    review: reviewOverride,
    status: view === "all" ? undefined : view,
    limit: 50,
    offset: (page - 1) * 50,
  });
}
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
      ? row.kind === "message"
        ? "等候私信间隔"
        : ["LOGIN_REQUIRED", "VERIFICATION_REQUIRED", "ACCOUNT_BUSY"].includes(
              row.errorCode ?? "",
            )
          ? "等待账号就绪"
          : "等待重试"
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

export type PublishDetailIntent = "preview" | "configure" | "records";

export interface PublishDetailOpenRequest {
  intent: PublishDetailIntent;
  nonce: number;
}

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
    openRequest?: PublishDetailOpenRequest,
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
  const { enableDouyin } = useExperimentalFeatures();
  const [platform, setPlatform] = useState<PublishPlatform>("channels");
  useEffect(() => {
    if (!enableDouyin && platform !== "channels") {
      setPlatform("channels");
    }
  }, [enableDouyin, platform]);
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
  const [artifactView, setArtifactView] = useState<ArtifactViewKey>("todo");
  const [queueView, setQueueView] = useState<
    "active" | "history" | "failed" | "review"
  >("active");
  const [historyPage, setHistoryPage] = useState(1);
  const [onlyLocalReady, setOnlyLocalReady] = useState(false);
  const [review, setReview] = useState<ArtifactReviewState>();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<DouyinWorkspaceRow[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detailPlatform, setDetailPlatform] =
    useState<PublishPlatform>("channels");
  const [detailOpenRequest, setDetailOpenRequest] =
    useState<PublishDetailOpenRequest>({ intent: "preview", nonce: 0 });
  const openNonceRef = useRef(0);
  const [batchRows, setBatchRows] = useState<DouyinWorkspaceRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [wide, setWide] = useState(
    () => window.matchMedia("(min-width: 1400px)").matches,
  );
  const focus = useRef<HTMLElement>(null);
  const detailTrigger = useRef<HTMLElement>(null);
  const queue = desktop.data?.queue || emptyQueue;
  const hidden = new Set([
    ...(queue.localFailedArtifacts ?? [])
      .filter((r) => r.platform === platform)
      .map((r) => r.id),
    ...queue.rows
      .filter(
        (r) =>
          r.artifactId &&
          (r.platform ?? "douyin") === platform &&
          (pending(r) ||
            r.state === "unknown" ||
            r.state === "interrupted" ||
            (queue.localFailedArtifacts === undefined &&
              r.state === "failed" &&
              !r.returnedToTodo &&
              !r.recordId)),
      )
      .map((r) => r.artifactId!),
  ]);
  const returned = new Set(
    (queue.returnedArtifacts ?? [])
      .filter((r) => r.platform === platform)
      .map((r) => r.id),
  );
  const hiddenKey = [[...hidden].sort(), [...returned].sort()];
  const history = useQuery({
    queryKey: ["douyin", "queue-history", queueView, historyPage],
    enabled:
      mode === "queue" &&
      !!desktop.data?.queue &&
      (queueView === "history" || queueView === "failed"),
    queryFn: () =>
      douyinDesktop<{ rows: DouyinQueueRow[]; total: number }>(
        "publish.history",
        { view: queueView, page: historyPage },
      ),
    retry: false,
    refetchInterval: 10000,
  });
  const query = useQuery({
    queryKey: [
      "douyin",
      "workbench",
      platform,
      artifactView,
      hiddenKey,
      search,
      review,
      page,
    ],
    queryFn: () =>
      fetchArtifactView(
        artifactView,
        platform,
        search,
        review,
        page,
        hidden,
        returned,
        client,
      ),
    retry: false,
    refetchInterval: 10_000,
  });
  const platformCountsQuery = useQuery({
    queryKey: ["douyin", "workbench-count", platform, "all"],
    queryFn: () =>
      douyinApi.workspace({
        platform,
        limit: 1,
        offset: 0,
      }),
    retry: false,
    refetchInterval: 15_000,
  });
  const pendingReviewSummary = useQuery({
    queryKey: ["douyin", "workbench-count", platform, "pending", hiddenKey],
    queryFn: () =>
      hidden.size || returned.size
        ? fetchArtifactView(
            "todo",
            platform,
            "",
            "pending",
            1,
            hidden,
            returned,
            client,
          )
        : douyinApi.workspace({
            platform,
            status: "unpublished",
            review: "pending",
            limit: 1,
            offset: 0,
          }),
    retry: false,
    refetchInterval: 15_000,
  });
  const readyPublishSummary = useQuery({
    queryKey: ["douyin", "workbench-count", platform, "approved", hiddenKey],
    queryFn: () =>
      hidden.size || returned.size
        ? fetchArtifactView(
            "todo",
            platform,
            "",
            "approved",
            1,
            hidden,
            returned,
            client,
          )
        : douyinApi.workspace({
            platform,
            status: "unpublished",
            review: "approved",
            limit: 1,
            offset: 0,
          }),
    retry: false,
    refetchInterval: 15_000,
  });

  function switchMode(
    next: "production" | "artifacts" | "queue",
    options?: { prodStatus?: string; artifactSubView?: ArtifactViewKey },
  ) {
    userPickedTab.current = true;
    setMode(next);
    if (next === "production") setSelectedId("");
    if (options?.artifactSubView) {
      setArtifactView(options.artifactSubView);
      setReview(undefined);
      resetPage();
    }
    if (next === "queue") setQueueView("active");
    setSearchParams(
      (current) => {
        const updated = new URLSearchParams(current);
        updated.set("tab", next);
        if (next === "production" && options?.prodStatus) {
          updated.set("status", options.prodStatus);
        } else if (next !== "production") {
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
    setArtifactView("todo");
    setReview(undefined);
    setOnlyLocalReady(false);
    setSearchInput("");
    setSearch("");
    setDetailPlatform(platform);
    setDetailOpenRequest({ intent: "preview", nonce: ++openNonceRef.current });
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
  const baseCounts =
    platformCountsQuery.data?.counts || query.data?.counts || {};
  const statusTotal = Object.values(baseCounts).reduce(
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

  function openDetail(
    id: string,
    trigger?: HTMLElement,
    row?: DouyinQueueRow,
    intent: PublishDetailIntent = "preview",
  ) {
    if (row && row.kind !== "message") {
      const rowPlat: PublishPlatform =
        row.platform === "channels" ? "channels" : "douyin";
      setDetailPlatform(rowPlat);
      if (enableDouyin) setPlatform(rowPlat);
    } else if (id) {
      setDetailPlatform(platform);
    }
    if (id) {
      setDetailOpenRequest({ intent, nonce: ++openNonceRef.current });
    }
    if (trigger) detailTrigger.current = trigger;
    setSelectedId(id);
    if (!id)
      requestAnimationFrame(() =>
        detailTrigger.current?.focus({ preventScroll: true }),
      );
  }
  async function queueAction(
    action:
      | "repair"
      | "return-to-todo"
      | "defer-review"
      | "defer-all-review"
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
      if (queueView === "review" && !updated.rows.some(needsResultReview))
        setQueueView("active");
      if (action === "return-to-todo") void message.success("已放回待处理成片");
      if (action === "defer-all-review")
        void message.success("已暂时跳过全部待核对提醒");
      void client.invalidateQueries({ queryKey: ["douyin", "queue-history"] });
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
  async function returnAllFailedToTodo(rows: DouyinQueueRow[]) {
    if (busy || !rows.length) return;
    setBusy(true);
    let updated: DouyinQueue | undefined;
    let succeeded = 0;
    let firstError: unknown;
    try {
      for (const row of rows) {
        try {
          updated = await douyinApi.queue("return-to-todo", row.id);
          succeeded++;
        } catch (error) {
          firstError ??= error;
        }
      }
      if (updated) {
        client.setQueryData(["douyin", "desktop"], {
          ...desktop.data,
          queue: updated,
        });
      }
      void client.invalidateQueries({ queryKey: ["douyin", "queue-history"] });
      if (firstError) {
        void message.warning(
          succeeded > 0
            ? `已放回 ${succeeded} 条，其余失败：${publishingMessage(firstError)}`
            : publishingMessage(firstError),
        );
      } else {
        void message.success(`已将 ${succeeded} 条失败成片放回待处理`);
      }
    } finally {
      setBusy(false);
    }
  }
  const inlineDetail = mode !== "production" && wide && !!selectedId;
  const layout = `publish-bench-split${inlineDetail ? " with-detail" : ""}`;
  const reviewRows = queue.rows.filter(needsResultReview);
  const videoReviewRows = reviewRows.filter((row) => row.kind !== "message");
  const messageHold =
    queue.paused &&
    !queue.pauseReason &&
    reviewRows.some((row) => row.kind === "message");
  const queueAttentionCount = reviewRows.length;
  const blockedAccounts = [
    ...new Set(
      queue.rows
        .filter(
          (row) =>
            row.kind !== "message" &&
            row.state === "queued" &&
            [
              "LOGIN_REQUIRED",
              "ACCOUNT_BUSY",
              "VERIFICATION_REQUIRED",
            ].includes(row.errorCode ?? ""),
        )
        .map((row) => row.accountId),
    ),
  ];
  const queueNeedsAttention =
    queueAttentionCount > 0 || blockedAccounts.length > 0;
  const activeQueueRows = queue.rows.filter(pending);
  const displayedQueueRows =
    queueView === "active"
      ? activeQueueRows
      : queueView === "review"
        ? reviewRows
        : (history.data?.rows ??
          (queueView === "failed"
            ? queue.rows.filter((r) => r.state === "failed")
            : queue.rows));
  const counts = baseCounts;
  const artifactIssueCount = counts.failed || 0;
  const pendingReviewArtifactCount = pendingReviewSummary.data?.total ?? 0;
  const readyPublishArtifactCount = readyPublishSummary.data?.total ?? 0;
  const artifactTodoCount =
    pendingReviewArtifactCount + readyPublishArtifactCount;
  const artifactTabCount = (id: ArtifactViewKey): number => {
    if (id === "todo") return artifactTodoCount;
    if (id === "pending_review") return pendingReviewArtifactCount;
    if (id === "ready_publish") return readyPublishArtifactCount;
    if (id === "issues") return artifactIssueCount;
    if (id === "unknown") return counts.unknown || 0;
    if (id === "scheduled") return counts.scheduled || 0;
    if (id === "accepted") return counts.accepted || 0;
    return statusTotal;
  };

  const rawArtifactItems = query.data?.items || [];
  const displayedArtifacts = onlyLocalReady
    ? rawArtifactItems.filter((item) => item.deviceReady)
    : rawArtifactItems;
  const hiddenRemoteCount = onlyLocalReady
    ? rawArtifactItems.length - displayedArtifacts.length
    : 0;

  // 跨三段全链路「此刻待你处理」聚焦胶囊
  const urgentActions: {
    key: string;
    label: string;
    tone: "danger" | "warning" | "success" | "accent";
    onClick: () => void;
  }[] = [];
  if (production.desktop && production.failedCount > 0) {
    urgentActions.push({
      key: "prod-failed",
      label: `${production.failedCount} 条生产失败需重试`,
      tone: "danger",
      onClick: () => switchMode("production", { prodStatus: "failed" }),
    });
  }
  if (production.desktop && production.reviewCount > 0) {
    urgentActions.push({
      key: "prod-review",
      label: `${production.reviewCount} 条封面文案待核对`,
      tone: "warning",
      onClick: () => switchMode("production", { prodStatus: "review" }),
    });
  }
  if (queueAttentionCount > 0) {
    urgentActions.push({
      key: "queue-attention",
      label: `${queueAttentionCount} 条发布结果待核对 · 查看`,
      tone: "warning",
      onClick: () => {
        switchMode("queue");
        setQueueView("review");
      },
    });
  }
  if (blockedAccounts.length)
    urgentActions.push({
      key: "account-block",
      label: `${blockedAccounts.length} 个发布账号待登录或验证`,
      tone: "warning",
      onClick: () => switchMode("queue"),
    });
  if (readyPublishArtifactCount > 0) {
    urgentActions.push({
      key: "artifact-ready",
      label: `${readyPublishArtifactCount} 条已验收可立即发布`,
      tone: "success",
      onClick: () =>
        switchMode("artifacts", { artifactSubView: "ready_publish" }),
    });
  }
  if (pendingReviewArtifactCount > 0) {
    urgentActions.push({
      key: "artifact-pending",
      label: `${pendingReviewArtifactCount} 条成片待验收`,
      tone: "accent",
      onClick: () =>
        switchMode("artifacts", { artifactSubView: "pending_review" }),
    });
  }

  return (
    <div className="publish-bench">
      <PageHeader
        title="作品与发布"
        description="审阅合成好的讲房短片并一键发至微信视频号；制作进度与历史投递记录可随时切换查看。"
        actions={
          <Space>
            <Button
              data-diag="ui.PublishWorkbench.新建 AI 视频"
              type="primary"
              icon={<Plus size={15} />}
              onClick={() => navigate("/studio")}
            >
              拍新房源短片
            </Button>
            <Link className="publish-account-link" to="/settings/platforms">
              <Users size={16} aria-hidden="true" /> 平台账号连接
            </Link>
            <Button
              data-diag="ui.PublishWorkbench.刷新"
              icon={<RefreshCw size={15} />}
              onClick={() => {
                void query.refetch();
                void platformCountsQuery.refetch();
                void pendingReviewSummary.refetch();
                void readyPublishSummary.refetch();
                void desktop.refetch();
                void client.invalidateQueries({ queryKey: ["factory-list"] });
              }}
            >
              刷新
            </Button>
          </Space>
        }
      />

      {/* 精简旗舰三视图切换栏（去除原 01/02/03 工业大盒子，默认聚焦待发作品） */}
      <nav
        className="publish-stage-switcher flagship-glass"
        aria-label="作品与发布视图切换"
      >
        <button
          type="button"
          className={`publish-stage-tab${mode === "artifacts" ? " is-active" : ""}`}
          aria-pressed={mode === "artifacts"}
          onClick={() => switchMode("artifacts")}
        >
          <Film size={16} aria-hidden="true" />
          <span>待发作品与片库</span>
          <em className={artifactTodoCount > 0 ? "is-accent" : ""}>
            {artifactTodoCount > 0
              ? `${artifactTodoCount} 待发`
              : `共 ${statusTotal}`}
          </em>
        </button>

        <button
          type="button"
          className={`publish-stage-tab${mode === "production" ? " is-active" : ""}${production.reviewCount > 0 || production.failedCount > 0 ? " has-warn" : ""}`}
          aria-pressed={mode === "production"}
          onClick={() => switchMode("production")}
        >
          <Clapperboard size={16} aria-hidden="true" />
          <span>制作与合成进度</span>
          <em
            className={
              production.failedCount > 0
                ? "is-warn"
                : production.runningCount > 0 || production.reviewCount > 0
                  ? "is-accent"
                  : ""
            }
          >
            {production.failedCount > 0
              ? `失败 ${production.failedCount}`
              : production.runningCount > 0
                ? `合成中 ${production.runningCount}`
                : production.reviewCount > 0
                  ? `待审稿 ${production.reviewCount}`
                  : `历史 ${production.totalCount}`}
          </em>
        </button>

        <button
          type="button"
          className={`publish-stage-tab${mode === "queue" ? " is-active" : ""}${queueNeedsAttention ? " has-warn" : ""}`}
          aria-pressed={mode === "queue"}
          onClick={() => switchMode("queue")}
        >
          <Send size={16} aria-hidden="true" />
          <span>投递队列与记录</span>
          <em
            className={
              queueNeedsAttention
                ? "is-warn"
                : pendingCount > 0
                  ? "is-accent"
                  : ""
            }
          >
            {queueNeedsAttention
              ? `需处理 ${queueAttentionCount + blockedAccounts.length}`
              : pendingCount > 0
                ? `发送中 ${pendingCount}`
                : `记录 ${queue.historyCount ?? queue.rows.length}`}
          </em>
        </button>
      </nav>

      {/* 跨阶段「此刻待你处理」行动聚焦条 */}
      <section className="publish-action-bar" aria-label="此刻待你处理">
        {urgentActions.length > 0 ? (
          <>
            <span className="action-bar-lead">
              <AlertTriangle size={14} aria-hidden="true" />
              此刻待你处理
            </span>
            <div className="action-bar-pills">
              {urgentActions.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`action-pill is-${item.tone}`}
                  onClick={item.onClick}
                >
                  <span>{item.label}</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
              ))}
            </div>
          </>
        ) : (
          <div className="action-bar-clear">
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>此刻没有需要立即处理的待办事项，全部作品运转顺畅。</span>
          </div>
        )}
      </section>

      {mode !== "production" && (
        <section className="publish-bench-controls" aria-label="发布工作区控制">
          <Space wrap>
            {mode === "artifacts" &&
              (enableDouyin ? (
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
              ) : (
                <span className="channels-focus-pill">
                  默认发布通道：微信视频号
                </span>
              ))}
            {mode === "queue" && (
              <>
                <div
                  className="publish-bench-status is-grouped"
                  style={{ borderBottom: 0, paddingBottom: 0 }}
                  role="group"
                  aria-label="按队列活跃与历史筛选"
                >
                  <div className="status-filter-group">
                    <button
                      data-diag="ui.PublishWorkbench.当前队列"
                      type="button"
                      aria-pressed={queueView === "active"}
                      onClick={() => setQueueView("active")}
                    >
                      当前队列
                      <span>{activeQueueRows.length}</span>
                    </button>
                    <button
                      data-diag="ui.PublishWorkbench.全部执行历史"
                      type="button"
                      aria-pressed={queueView === "history"}
                      onClick={() => {
                        setHistoryPage(1);
                        setQueueView("history");
                      }}
                    >
                      全部执行历史
                      <span>{queue.historyCount ?? queue.rows.length}</span>
                    </button>
                    <button
                      data-diag="ui.PublishWorkbench.发布失败"
                      type="button"
                      aria-pressed={queueView === "failed"}
                      onClick={() => {
                        setHistoryPage(1);
                        setQueueView("failed");
                      }}
                    >
                      发布失败
                    </button>
                    {reviewRows.length > 0 && (
                      <button
                        data-diag="ui.PublishWorkbench.待核对"
                        type="button"
                        aria-pressed={queueView === "review"}
                        onClick={() => setQueueView("review")}
                      >
                        待核对 {reviewRows.length}
                      </button>
                    )}
                  </div>
                </div>
                {videoReviewRows.length > 0 && (
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      modal.confirm({
                        title: `暂时跳过这 ${videoReviewRows.length} 条待核对提醒？`,
                        content:
                          "跳过后将清除待核对红标与提醒，记录仍保留在「全部执行历史」中，后续可随时核对。",
                        okText: "全部跳过",
                        cancelText: "返回",
                        onOk: () => queueAction("defer-all-review"),
                      })
                    }
                  >
                    全部跳过待核对 ({videoReviewRows.length})
                  </Button>
                )}
                {queueView === "failed" &&
                  (() => {
                    const returnable = displayedQueueRows.filter(
                      (row) => row.canReturnToTodo,
                    );
                    if (returnable.length < 2) return null;
                    return (
                      <Button
                        size="small"
                        disabled={busy}
                        onClick={() =>
                          modal.confirm({
                            title: `将这 ${returnable.length} 条失败成片放回待处理？`,
                            content:
                              "放回后可在「02 · 成片与分发」重新编辑并提交发布。",
                            okText: "全部放回",
                            cancelText: "返回",
                            onOk: () => returnAllFailedToTodo(returnable),
                          })
                        }
                      >
                        全部放回待处理 ({returnable.length})
                      </Button>
                    );
                  })()}
              </>
            )}
          </Space>
        </section>
      )}
      {mode !== "production" &&
        ((queue.paused &&
          !messageHold &&
          (pendingCount > 0 || queue.pauseReason === "storage")) ||
          queue.stalled) && (
          <Alert
            type="warning"
            showIcon
            title={
              queue.stalled
                ? "当前发布长时间没有进展"
                : queue.pauseReason === "storage"
                  ? "本机队列记录无法保存，请检查存储空间"
                  : "本机队列有待处理的暂停"
            }
            action={
              <Button
                disabled={busy}
                onClick={() =>
                  void queueAction(
                    queue.stalled || queue.pauseReason === "storage"
                      ? "repair"
                      : "resume",
                  )
                }
              >
                {queue.stalled || queue.pauseReason === "storage"
                  ? "修复发布队列"
                  : "继续处理"}
              </Button>
            }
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
                  className="publish-bench-status is-grouped"
                  role="group"
                  aria-label="按成片待办与历史筛选"
                >
                  <div className="status-filter-group">
                    <span className="status-group-label">待处理</span>
                    {artifactPrimaryTabs.map(({ id, label, urgent }) => {
                      const n = artifactTabCount(id);
                      return (
                        <button
                          type="button"
                          key={id}
                          className={
                            urgent && n > 0 ? "is-attention-chip" : undefined
                          }
                          aria-pressed={artifactView === id}
                          onClick={() => {
                            setArtifactView(id);
                            if (
                              id === "pending_review" ||
                              id === "ready_publish"
                            )
                              setReview(undefined);
                            resetPage();
                          }}
                        >
                          {label}
                          <span>{n}</span>
                        </button>
                      );
                    })}
                  </div>
                  <span className="status-group-divider" aria-hidden="true" />
                  <div className="status-filter-group is-archive">
                    <span className="status-group-label">状态与历史</span>
                    {artifactArchiveTabs.map(({ id, label }) => (
                      <button
                        type="button"
                        key={id}
                        aria-pressed={artifactView === id}
                        onClick={() => {
                          setArtifactView(id);
                          resetPage();
                        }}
                      >
                        {label}
                        <span>{artifactTabCount(id)}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="publish-bench-toolbar">
                  <Space wrap>
                    <Input
                      data-diag-change="edit.PublishWorkbench.搜索成片"
                      aria-label="搜索成片"
                      placeholder="搜索成片标题或房源"
                      allowClear
                      prefix={<Search size={15} />}
                      value={searchInput}
                      maxLength={120}
                      onChange={(event) => setSearchInput(event.target.value)}
                    />
                    {artifactView !== "pending_review" &&
                      artifactView !== "ready_publish" && (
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
                      )}
                    <label className="publish-local-toggle">
                      <Switch
                        size="small"
                        checked={onlyLocalReady}
                        onChange={(checked) => {
                          setOnlyLocalReady(checked);
                          setSelected([]);
                        }}
                      />
                      <span>
                        仅看本机可发
                        {hiddenRemoteCount > 0 && (
                          <small>
                            （已隐藏 {hiddenRemoteCount} 条本机未就绪）
                          </small>
                        )}
                      </span>
                    </label>
                  </Space>
                  {batchAvailable && !!selected.length && (
                    <Space>
                      {!!selected.length && (
                        <Button
                          data-diag="ui.PublishWorkbench.清空已选"
                          type="text"
                          size="small"
                          onClick={() => setSelected([])}
                        >
                          清空已选 {selected.length}
                        </Button>
                      )}
                      <Button
                        data-diag="ui.PublishWorkbench.配置批量发布"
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
                  dataSource={displayedArtifacts}
                  scroll={{
                    x: compact ? undefined : inlineDetail ? 680 : 720,
                    y: "max(260px, calc(100vh - 360px))",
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
                    [
                      row.id === selectedId ? "publish-row-active" : "",
                      !row.deviceReady ? "publish-row-remote" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")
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
                    emptyText:
                      (artifactView === "todo" ||
                        artifactView === "ready_publish" ||
                        artifactView === "pending_review") &&
                      !search &&
                      !review ? (
                        <div className="inbox-zero-state">
                          <CheckCircle2 size={32} aria-hidden="true" />
                          <strong>
                            {onlyLocalReady && hiddenRemoteCount > 0
                              ? "当前电脑没有待发的本地成片"
                              : `当前${publishPlatformLabels[platform]}待处理成片已清空`}
                          </strong>
                          <p>
                            {onlyLocalReady && hiddenRemoteCount > 0
                              ? `另有 ${hiddenRemoteCount} 条成片可能在其他电脑制作或本机文件已移动，关闭「仅看本机可发」即可查看。`
                              : "可以去 AI 视频工厂创作新视频，或切到右侧「已发布 / 全部历史」查阅过往作品。"}
                          </p>
                          <Space wrap>
                            {onlyLocalReady && hiddenRemoteCount > 0 ? (
                              <Button
                                data-diag="ui.PublishWorkbench.显示全部设备成片"
                                type="primary"
                                onClick={() => setOnlyLocalReady(false)}
                              >
                                显示全部成片
                              </Button>
                            ) : (
                              <Button
                                data-diag="ui.PublishWorkbench.新建 AI 视频"
                                type="primary"
                                icon={<Plus size={15} />}
                                onClick={() => navigate("/studio")}
                              >
                                新建 AI 视频
                              </Button>
                            )}
                            {statusTotal > 0 && (
                              <Button
                                onClick={() => {
                                  setArtifactView("all");
                                  resetPage();
                                }}
                              >
                                查看全部历史 ({statusTotal})
                              </Button>
                            )}
                          </Space>
                        </div>
                      ) : (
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
                                {row.deviceReady ? "本机就绪" : "本机尚无文件"}{" "}
                                · {formatDate(row.createdAt)}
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
                      width: inlineDetail ? 96 : 104,
                      render: (_, row) =>
                        row.deviceReady ? (
                          <span
                            style={{ color: "var(--emerald)", fontWeight: 560 }}
                          >
                            本机就绪
                          </span>
                        ) : (
                          <span className="muted">本机尚无文件</span>
                        ),
                    },
                    {
                      title: "登记时间",
                      responsive: ["md"],
                      width: inlineDetail ? 104 : 118,
                      render: (_, row) => formatDate(row.createdAt),
                    },
                    {
                      title: "操作",
                      width: inlineDetail ? 108 : 122,
                      fixed: compact ? undefined : "right",
                      render: (_, row) => {
                        const needsRecordCheck =
                          row.status === "unknown" || row.status === "failed";
                        const readyToConfigure =
                          row.review.state === "approved" &&
                          row.status === "unpublished";
                        const intent: PublishDetailIntent = needsRecordCheck
                          ? "records"
                          : readyToConfigure
                            ? "configure"
                            : "preview";
                        return (
                          <Button
                            size="small"
                            type="link"
                            onClick={(event) =>
                              openDetail(
                                row.id,
                                event.currentTarget,
                                undefined,
                                intent,
                              )
                            }
                          >
                            {needsRecordCheck
                              ? "去核对"
                              : readyToConfigure
                                ? "配置发布"
                                : row.review.state === "pending"
                                  ? platform === "channels"
                                    ? "试映并发视频号"
                                    : "试映验收"
                                  : "详情"}
                          </Button>
                        );
                      },
                    },
                  ]}
                />
              ) : (
                <Table<DouyinQueueRow>
                  size="small"
                  rowKey="id"
                  dataSource={displayedQueueRows}
                  scroll={{
                    x: compact ? undefined : inlineDetail ? 680 : 720,
                    y: "max(260px, calc(100vh - 300px))",
                  }}
                  pagination={{
                    ...(queueView === "history" || queueView === "failed"
                      ? {
                          current: historyPage,
                          total: history.data?.total,
                          onChange: setHistoryPage,
                        }
                      : {}),
                    pageSize: 30,
                    hideOnSinglePage: true,
                    showSizeChanger: false,
                  }}
                  rowClassName={(row) =>
                    row.artifactId === selectedId ? "publish-row-active" : ""
                  }
                  locale={{
                    emptyText:
                      queueView === "active" ? (
                        <div className="inbox-zero-state">
                          <CheckCircle2 size={32} aria-hidden="true" />
                          <strong>当前发布执行队列空闲</strong>
                          <p>当前没有排队或执行中的发布任务。</p>
                          <Space wrap>
                            <Button
                              data-diag="ui.PublishWorkbench.去挑成片发布"
                              type="primary"
                              onClick={() =>
                                switchMode("artifacts", {
                                  artifactSubView:
                                    readyPublishArtifactCount > 0
                                      ? "ready_publish"
                                      : "todo",
                                })
                              }
                            >
                              去挑成片发布
                            </Button>
                            {queue.rows.length > 0 && (
                              <Button
                                onClick={() => {
                                  setHistoryPage(1);
                                  setQueueView("history");
                                }}
                              >
                                查看历史记录 (
                                {queue.historyCount ?? queue.rows.length})
                              </Button>
                            )}
                          </Space>
                        </div>
                      ) : (
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description="暂无执行历史记录"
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
                      width: 118,
                      ellipsis: true,
                      render: (_, row) => accountName(row),
                    },
                    {
                      title: "状态",
                      responsive: ["md"],
                      width: 112,
                      render: (_, row) => queueTag(row),
                    },
                    {
                      title: "处理结果",
                      responsive: ["md"],
                      width: 158,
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
                      width: compact ? 92 : 188,
                      fixed: compact ? undefined : "right",
                      render: (_, row) => (
                        <Space size={2} wrap className="publish-queue-actions">
                          {row.state !== "queued" &&
                            needsPublishVerification(row) &&
                            row.platform !== "channels" && (
                              <Button
                                data-diag="ui.PublishWorkbench.输入验证码"
                                size="small"
                                type="link"
                                aria-label={`完成验证，打开${socialPlatformLabel(row.platform)}账号浏览器`}
                                disabled={busy}
                                onClick={() => {
                                  void douyinDesktop("account.open", {
                                    purpose: "verification",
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
                                  row.state === "failed"
                                    ? "configure"
                                    : row.state === "unknown" ||
                                        row.state === "interrupted"
                                      ? "records"
                                      : "preview",
                                )
                              }
                            >
                              {row.state === "failed"
                                ? "重新发布"
                                : row.state === "unknown" ||
                                    row.state === "interrupted"
                                  ? "核对结果"
                                  : "详情"}
                            </Button>
                          )}
                          {row.canReturnToTodo && (
                            <Button
                              data-diag="ui.PublishWorkbench.放回待处理"
                              size="small"
                              type="link"
                              disabled={busy}
                              onClick={() =>
                                void queueAction("return-to-todo", row.id)
                              }
                            >
                              放回待处理
                            </Button>
                          )}
                          {row.kind !== "message" && needsResultReview(row) && (
                            <Button
                              data-diag="ui.PublishWorkbench.暂时跳过"
                              size="small"
                              type="link"
                              disabled={busy}
                              onClick={() =>
                                void queueAction("defer-review", row.id)
                              }
                            >
                              暂时跳过
                            </Button>
                          )}
                          {row.state === "queued" &&
                            [
                              "LOGIN_REQUIRED",
                              "ACCOUNT_BUSY",
                              "VERIFICATION_REQUIRED",
                            ].includes(row.errorCode ?? "") && (
                              <Button
                                size="small"
                                type="link"
                                onClick={() =>
                                  void douyinDesktop("account.open", {
                                    accountId: row.accountId,
                                  })
                                    .then(() =>
                                      client.invalidateQueries({
                                        queryKey: ["douyin", "desktop"],
                                      }),
                                    )
                                    .catch((e) =>
                                      message.error(publishingMessage(e)),
                                    )
                                }
                              >
                                {row.errorCode === "VERIFICATION_REQUIRED"
                                  ? "去验证"
                                  : row.errorCode === "LOGIN_REQUIRED"
                                    ? "登录账号"
                                    : "查看账号"}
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
                              data-diag="ui.PublishWorkbench.取消"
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
                            row.state === "interrupted" &&
                            !row.recordId && (
                              <Button
                                data-diag="ui.PublishWorkbench.清除"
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
                detail(
                  selectedId,
                  detailPlatform,
                  (content, suspended) =>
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
                  detailOpenRequest,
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
  const owner = useContext(OwnerContext);
  const pricing = useQuery(creditPricingQuery);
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
      hashtags: edits[artifact.id]?.hashtags,
      ...(channels && {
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
      recordAction("publish_batch_confirm", entries.length);
      const queue = await douyinApi.batch(input);
      recordAction("publish_batch_queued", entries.length);
      rememberHashtags(
        owner,
        entries.flatMap((entry) => entry.hashtags ?? []),
      );
      onQueued(queue);
    } catch (error) {
      recordAction("publish_batch_failed");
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
            ? "轮到每条成片时会打开抖音浏览器，如需验证，请在窗口内完成。可见范围、下载权限和同步选项沿用页面当前设置。每条成片的封面将上传为抖音竖封面。标题和正文可逐条修改，成片验收版本会在执行时重新核对。"
            : "逐条确认视频描述和短标题后，成片将按顺序在后台发布。"
        }
      />
      <p>
        每成功发布一个平台消耗 {pricing.data?.prices.video_publish ?? "…"}{" "}
        积分，本批预计{" "}
        {pricing.data ? pricing.data.prices.video_publish * rows.length : "…"}{" "}
        积分。
      </p>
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
              <Button
                data-diag="ui.PublishWorkbench.重试"
                onClick={() => void query.refetch()}
              >
                重试
              </Button>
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
            <div>
              话题
              <HashtagInput
                label={`第 ${index + 1} 条话题`}
                value={entry.hashtags ?? []}
                disabled={busy}
                onChange={(hashtags) =>
                  editCopy(entry.artifactId, { hashtags })
                }
              />
            </div>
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
