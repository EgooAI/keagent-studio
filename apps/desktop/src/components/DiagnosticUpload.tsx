import {
  Alert,
  App as AntApp,
  Button,
  Checkbox,
  DatePicker,
  Empty,
  Input,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from "antd";
import {
  AlertTriangle,
  Clock,
  Eye,
  FileClock,
  HardDrive,
  History,
  RefreshCw,
  UploadCloud,
} from "lucide-react";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  actionLabel,
  detailLabel,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatEventDetails,
  formatShortDateTime,
  isFailureCode,
  MODULE_GROUPS,
  resultLabel,
  resultTagColor,
  stageLabel,
  UPLOAD_KIND_LABELS,
  type DiagnosticEvent,
  type DiagnosticIncident,
  type DiagnosticListResponse,
  type DiagnosticOperationRow,
  type DiagnosticStats,
  type DiagnosticUploadRecord,
} from "../lib/diagnosticsFormat";
import {
  DiagnosticDetailDrawer,
  type DetailTarget,
} from "./DiagnosticDetailDrawer";
import "./diagnostics.css";

function useIncidents(enabled: boolean, key = "") {
  return useQuery({
    queryKey: ["desktop-diagnostic-incidents", key],
    enabled: enabled && !!window.desktop,
    queryFn: async () => {
      const rows = await window.desktop!.request("diagnostics.incidents", []);
      return Array.isArray(rows) ? (rows as DiagnosticIncident[]) : [];
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function IncidentUpload({
  id,
  taskId,
  operationId,
  onUploaded,
}: {
  id?: string;
  taskId?: string;
  operationId?: string;
  onUploaded?: (result: { id: string; entries?: number }) => void;
}) {
  const queryClient = useQueryClient();
  const list = useIncidents(
    !id && !!(taskId || operationId),
    operationId || taskId,
  );
  const selected =
    id ||
    list.data?.find((r) =>
      operationId ? r.operationId === operationId : r.taskId === taskId,
    )?.id;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  if (!window.desktop || (!selected && !receipt)) return null;
  async function upload() {
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      const result = (await window.desktop!.request("diagnostics.upload", [
        { incidentId: selected },
      ])) as { id: string; entries?: number };
      setReceipt(result.id);
      onUploaded?.(result);
      void queryClient.invalidateQueries({
        queryKey: ["desktop-diagnostic-stats"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["desktop-diagnostic-uploads"],
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Space wrap>
      {receipt ? (
        <span>
          反馈编号{" "}
          <Typography.Text copyable className="diagnostics-mono">
            {receipt}
          </Typography.Text>
        </span>
      ) : (
        <Button size="small" loading={busy} onClick={() => void upload()}>
          {error ? "重试上传本次故障" : "上传本次故障"}
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
    </Space>
  );
}

const RANGE_OPTIONS = [
  { value: 1, label: "近 1 小时" },
  { value: 24, label: "近 24 小时" },
  { value: 72, label: "近 3 天" },
  { value: 168, label: "近 7 天" },
];

const STATUS_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "failed", label: "仅异常失败" },
  { value: "blocked", label: "校验拦截" },
  { value: "ok", label: "仅成功" },
];

export function DiagnosticUpload() {
  const { message } = AntApp.useApp();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState("logs");
  const [minutes, setMinutes] = useState(15);
  const [untilMs, setUntilMs] = useState<number | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const [asOf, setAsOf] = useState(Date.now);
  const [includeLogin, setIncludeLogin] = useState(false);

  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<{
    id: string;
    entries: number;
  } | null>(null);

  const [viewMode, setViewMode] = useState<"operations" | "events">(
    "operations",
  );
  const [statusFilter, setStatusFilter] = useState("all");
  const [moduleFilter, setModuleFilter] = useState("");
  const [rangeHours, setRangeHours] = useState(168);
  const [searchInput, setSearchInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [includePolls, setIncludePolls] = useState(false);
  const [page, setPage] = useState(1);

  const [rowUploadingId, setRowUploadingId] = useState("");
  const [rowReceipts, setRowReceipts] = useState<Record<string, string>>({});
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);

  const stats = useQuery({
    queryKey: ["desktop-diagnostic-stats"],
    enabled: !!window.desktop,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      try {
        const res = await window.desktop!.request("diagnostics.stats", []);
        return res && typeof res === "object" ? (res as DiagnosticStats) : null;
      } catch {
        return null;
      }
    },
  });

  const pendingFlag = useQuery({
    queryKey: ["desktop-diagnostic-pending"],
    enabled: !!window.desktop,
    staleTime: 0,
    retry: false,
    queryFn: async () =>
      Boolean(await window.desktop!.request("diagnostics.pending", [])),
  });

  const incidents = useIncidents(true);

  const uploads = useQuery({
    queryKey: ["desktop-diagnostic-uploads"],
    enabled: !!window.desktop,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      try {
        const rows = await window.desktop!.request("diagnostics.uploads", []);
        return Array.isArray(rows) ? (rows as DiagnosticUploadRecord[]) : [];
      } catch {
        return [];
      }
    },
  });

  const loginSteps = useQuery({
    queryKey: ["diagnostic-login-available"],
    enabled: !!window.desktop,
    gcTime: 0,
    retry: false,
    queryFn: async () =>
      (await window.desktop!.request("diagnostics.login-available", [])) ===
      true,
  });

  const hasPending = Boolean(stats.data?.pending || pendingFlag.data);
  const pendingSummary = stats.data?.pending || null;

  const stop = untilMs ?? asOf;
  const selection = { start: stop - minutes * 60000, end: stop };

  const preview = useQuery({
    queryKey: ["diagnostic-scope", minutes, untilMs, asOf, includeLogin],
    enabled: !!window.desktop && !hasPending,
    gcTime: 0,
    retry: false,
    queryFn: async () =>
      (await window.desktop!.request("diagnostics.selection", [
        { ...selection, includeLogin },
      ])) as {
        count: number;
        omitted: number;
        start: string;
        end: string;
      } | null,
  });

  const moduleStages =
    MODULE_GROUPS.find((group) => group.key === moduleFilter)?.stages ?? [];

  const logs = useQuery({
    queryKey: [
      "desktop-diagnostic-logs",
      viewMode,
      statusFilter,
      moduleFilter,
      rangeHours,
      keyword,
      includePolls,
      page,
      asOf,
    ],
    enabled: !!window.desktop,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      try {
        const res = await window.desktop!.request("diagnostics.list", [
          {
            mode: viewMode,
            start: asOf - rangeHours * 3600_000,
            end: asOf,
            status: statusFilter,
            stages: moduleStages.length ? moduleStages : undefined,
            keyword: keyword || undefined,
            includePolls,
            page,
            pageSize: 15,
          },
        ]);
        if (
          res &&
          typeof res === "object" &&
          Array.isArray((res as { items?: unknown }).items)
        ) {
          return res as DiagnosticListResponse<
            DiagnosticOperationRow | DiagnosticEvent
          >;
        }
        return {
          mode: viewMode,
          items: [],
          total: 0,
          page,
          pageSize: 15,
          failedCount: 0,
          hiddenPolls: 0,
        };
      } catch {
        return {
          mode: viewMode,
          items: [],
          total: 0,
          page,
          pageSize: 15,
          failedCount: 0,
          hiddenPolls: 0,
        };
      }
    },
  });

  function refreshAll() {
    setAsOf(Date.now());
    void queryClient.invalidateQueries({
      queryKey: ["desktop-diagnostic-stats"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["desktop-diagnostic-pending"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["desktop-diagnostic-incidents"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["desktop-diagnostic-uploads"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["desktop-diagnostic-logs"],
    });
  }

  async function uploadWindow() {
    setBusy(true);
    setError("");
    setReceipt(null);
    try {
      const result = (await window.desktop!.request(
        "diagnostics.upload",
        hasPending ? [] : [{ selection, includeLogin }],
      )) as { id: string; entries: number };
      setReceipt(result);
      refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败");
    } finally {
      await pendingFlag.refetch();
      await stats.refetch();
      setBusy(false);
    }
  }

  async function discardPending() {
    setDiscarding(true);
    setError("");
    try {
      await window.desktop!.request("diagnostics.discard-pending", []);
      message.success("已放弃待重传日志，可重新选择范围上传");
      refreshAll();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      setDiscarding(false);
    }
  }

  async function uploadOperationRow(row: DiagnosticOperationRow) {
    if (!window.desktop || rowUploadingId || hasPending) return;
    setRowUploadingId(row.id);
    setError("");
    try {
      const now = Date.now();
      const targetSelection = row.operationId
        ? {
            operationId: row.operationId,
            start: now - 7 * 86400000,
            end: now,
          }
        : {
            start: Math.max(
              now - 7 * 86400000,
              Date.parse(row.startedAt) - 5 * 60_000,
            ),
            end: Math.min(now, Date.parse(row.endedAt) + 60_000),
          };
      const result = (await window.desktop.request("diagnostics.upload", [
        { selection: targetSelection, includeLogin },
      ])) as { id: string; entries: number };
      setRowReceipts((prev) => ({ ...prev, [row.id]: result.id }));
      setReceipt(result);
      message.success(`日志已上传，反馈编号 ${result.id}`);
      refreshAll();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "上传失败，请重试";
      setError(msg);
      message.error(msg);
      await pendingFlag.refetch();
      await stats.refetch();
    } finally {
      setRowUploadingId("");
    }
  }

  const incidentCount =
    incidents.data?.length ?? stats.data?.incidentCount ?? 0;
  const uploadCount = uploads.data?.length ?? stats.data?.uploadCount ?? 0;

  return (
    <div className="diagnostics-page">
      <div className="diagnostics-head">
        <div>
          <h2>诊断与日志</h2>
          <p className="muted">
            本机按账号保留近 7 天结构化操作记录（上限 32
            MiB），不含密码、聊天原文或本地文件路径。你可以直接查看运行步骤，或按时段/单条上传给技术支持排查。
          </p>
        </div>
        <Button
          icon={<RefreshCw size={14} />}
          loading={stats.isFetching || logs.isFetching || incidents.isFetching}
          onClick={refreshAll}
        >
          刷新
        </Button>
      </div>

      <div className="diagnostics-stats" aria-label="本机诊断日志概览">
        <div className="diagnostics-stat-card">
          <span className="diagnostics-stat-label">
            <HardDrive size={15} aria-hidden="true" />
            本机操作记录
          </span>
          <span className="diagnostics-stat-value">
            {stats.data ? formatBytes(stats.data.usedBytes) : "—"}
          </span>
          <span className="diagnostics-stat-hint">
            上限 {formatBytes(stats.data?.limitBytes ?? 32 * 1024 * 1024)} ·
            保留 7 天
          </span>
        </div>
        <button
          type="button"
          className={`diagnostics-stat-card${incidentCount > 0 ? " is-attention" : ""}`}
          onClick={() => setActiveTab("incidents")}
        >
          <span className="diagnostics-stat-label">
            <AlertTriangle size={15} aria-hidden="true" />
            本机故障现场
          </span>
          <span className="diagnostics-stat-value">{incidentCount} 份</span>
          <span className="diagnostics-stat-hint">
            {incidentCount > 0
              ? "点击查看并上传给技术支持"
              : "最多保留 12 份 · 30 天"}
          </span>
        </button>
        <button
          type="button"
          className="diagnostics-stat-card"
          onClick={() => setActiveTab("uploads")}
        >
          <span className="diagnostics-stat-label">
            <History size={15} aria-hidden="true" />
            近期上传记录
          </span>
          <span className="diagnostics-stat-value">{uploadCount} 条</span>
          <span className="diagnostics-stat-hint">
            {uploadCount > 0 ? "可随时复制反馈编号" : "云端保留 30 天"}
          </span>
        </button>
      </div>

      {hasPending && (
        <Alert
          type="warning"
          showIcon
          title="有 1 份诊断日志等待重传"
          description={
            pendingSummary
              ? `原快照涵盖 ${formatShortDateTime(pendingSummary.windowStart)} 至 ${formatShortDateTime(pendingSummary.windowEnd)}，共 ${pendingSummary.count} 条记录。重试将发送原快照并保持同一反馈编号。`
              : "上次日志上传未完成，重试将继续发送原快照并保持同一反馈编号；若不再需要也可放弃后重新选择。"
          }
          action={
            <Space wrap>
              <Button
                type="primary"
                size="small"
                loading={busy}
                onClick={() => void uploadWindow()}
              >
                重试上传原日志
              </Button>
              <Popconfirm
                title="放弃这份待重传日志？"
                description="放弃后不会删除本机原始操作记录，你可以重新选择时段或操作上传。"
                okText="确认放弃"
                cancelText="保留"
                onConfirm={() => void discardPending()}
              >
                <Button size="small" loading={discarding}>
                  放弃重传
                </Button>
              </Popconfirm>
            </Space>
          }
        />
      )}

      <section
        className="diagnostics-card settings-diagnostic-upload"
        aria-labelledby="diagnostics-upload-heading"
      >
        <div className="diagnostics-card-head">
          <div className="diagnostics-card-title">
            <UploadCloud size={18} aria-hidden="true" />
            <h3 id="diagnostics-upload-heading">上传诊断日志</h3>
          </div>
          <Tag>云端保留 30 天</Tag>
        </div>

        <div className="diagnostics-upload-controls">
          <Segmented
            aria-label="时段长度"
            disabled={busy || hasPending}
            value={minutes}
            onChange={(value) => setMinutes(Number(value))}
            options={[
              { value: 5, label: "近 5 分钟" },
              { value: 15, label: "近 15 分钟" },
              { value: 30, label: "近 30 分钟" },
              { value: 60, label: "近 1 小时" },
            ]}
          />
          <DatePicker
            key={pickerKey}
            className="diagnostics-upload-picker"
            showTime
            allowClear
            disabled={busy || hasPending}
            placeholder="截止时间（默认当前）"
            aria-label="截止时间"
            disabledDate={(current) => {
              const now = Date.now();
              return (
                current.startOf("day").valueOf() > now ||
                current.endOf("day").valueOf() < now - 7 * 86400000
              );
            }}
            onChange={(value) => {
              setUntilMs(value ? value.valueOf() : null);
            }}
          />
          {untilMs === null ? (
            <Button
              size="small"
              icon={<Clock size={13} />}
              disabled={busy || hasPending}
              onClick={() => setAsOf(Date.now())}
            >
              更新至当前时间
            </Button>
          ) : (
            <Button
              size="small"
              disabled={busy || hasPending}
              onClick={() => {
                setUntilMs(null);
                setPickerKey((n) => n + 1);
                setAsOf(Date.now());
              }}
            >
              恢复当前时间
            </Button>
          )}
        </div>

        {loginSteps.data && !hasPending && (
          <Checkbox
            checked={includeLogin}
            disabled={busy}
            onChange={(e) => setIncludeLogin(e.target.checked)}
          >
            附上本次启动的登录前诊断步骤
          </Checkbox>
        )}

        <div className="diagnostics-upload-bar">
          <div className="diagnostics-upload-preview">
            {hasPending ? (
              <span className="diagnostics-muted">
                当前存在待重传快照，请先重试上传或放弃后再重新打包。
              </span>
            ) : preview.isPending ? (
              <span className="diagnostics-muted">正在统计所选时段日志…</span>
            ) : preview.data ? (
              <>
                <span className="diagnostics-time">
                  {formatShortDateTime(preview.data.start)} 至{" "}
                  {formatShortDateTime(preview.data.end)}
                </span>
                <Tag color="blue">{preview.data.count} 条记录</Tag>
                {preview.data.omitted > 0 && (
                  <Tag color="warning">已省略 {preview.data.omitted} 条</Tag>
                )}
              </>
            ) : preview.error ? (
              <span role="status" className="diagnostics-muted">
                {preview.error instanceof Error
                  ? preview.error.message
                  : "所选时段暂无可上传记录"}
              </span>
            ) : (
              <span className="diagnostics-muted">选择时段后即可打包上传</span>
            )}
          </div>
          <Button
            type="primary"
            icon={<UploadCloud size={15} />}
            loading={busy}
            disabled={hasPending}
            title={hasPending ? "请先重试或放弃上方的待重传日志" : undefined}
            onClick={() => void uploadWindow()}
          >
            上传所选诊断日志
          </Button>
        </div>

        {error && (
          <Alert
            showIcon
            type="error"
            title="日志上传失败"
            description={error}
          />
        )}
        {receipt && (
          <Alert
            showIcon
            type="success"
            title="诊断日志已上传"
            description={
              <span>
                共 {receipt.entries} 条记录，反馈编号{" "}
                <Typography.Text copyable className="diagnostics-mono">
                  {receipt.id}
                </Typography.Text>
                （已保存至下方「上传记录」）
              </span>
            }
          />
        )}
      </section>

      <section className="diagnostics-list-card" aria-label="日志查看与记录">
        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          items={[
            {
              key: "logs",
              label: (
                <span className="diagnostics-tab-label">
                  <FileClock size={14} aria-hidden="true" />
                  操作日志
                </span>
              ),
              children: (
                <div>
                  <div className="diagnostics-filters">
                    <Segmented
                      aria-label="日志视图模式"
                      value={viewMode}
                      onChange={(value) => {
                        setViewMode(value as "operations" | "events");
                        setPage(1);
                      }}
                      options={[
                        { value: "operations", label: "按操作" },
                        { value: "events", label: "按事件" },
                      ]}
                    />
                    <Select
                      aria-label="状态筛选"
                      className="diagnostics-filter-select"
                      value={statusFilter}
                      onChange={(value) => {
                        setStatusFilter(value);
                        setPage(1);
                      }}
                      options={STATUS_OPTIONS}
                    />
                    <Select
                      aria-label="模块筛选"
                      className="diagnostics-filter-select"
                      value={moduleFilter}
                      onChange={(value) => {
                        setModuleFilter(value);
                        setPage(1);
                      }}
                      options={MODULE_GROUPS.map((g) => ({
                        value: g.key,
                        label: g.label,
                      }))}
                    />
                    <Select
                      aria-label="时间范围"
                      className="diagnostics-filter-select"
                      value={rangeHours}
                      onChange={(value) => {
                        setRangeHours(value);
                        setPage(1);
                      }}
                      options={RANGE_OPTIONS}
                    />
                    <Input.Search
                      aria-label="搜索日志"
                      className="diagnostics-filter-search"
                      allowClear
                      placeholder="搜索操作、错误码或编号"
                      value={searchInput}
                      onChange={(e) => {
                        setSearchInput(e.target.value);
                        if (!e.target.value) {
                          setKeyword("");
                          setPage(1);
                        }
                      }}
                      onSearch={(value) => {
                        setKeyword(value.trim());
                        setPage(1);
                      }}
                    />
                    <Checkbox
                      checked={includePolls}
                      onChange={(e) => {
                        setIncludePolls(e.target.checked);
                        setPage(1);
                      }}
                    >
                      显示后台轮询
                      {!includePolls && (logs.data?.hiddenPolls ?? 0) > 0
                        ? `（已隐藏 ${logs.data!.hiddenPolls} 条）`
                        : ""}
                    </Checkbox>
                  </div>

                  {viewMode === "operations" ? (
                    <div className="diagnostics-table-wrap">
                      <Table<DiagnosticOperationRow>
                        rowKey="id"
                        size="small"
                        tableLayout="fixed"
                        loading={logs.isPending}
                        dataSource={
                          (logs.data?.items as DiagnosticOperationRow[]) || []
                        }
                        scroll={{ x: 640 }}
                        locale={{
                          emptyText: (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description="当前筛选条件下没有操作日志"
                            />
                          ),
                        }}
                        pagination={{
                          current: page,
                          pageSize: 15,
                          total: logs.data?.total ?? 0,
                          showSizeChanger: false,
                          hideOnSinglePage: true,
                          showTotal: (total) => `共 ${total} 条`,
                          onChange: (next) => setPage(next),
                        }}
                        columns={[
                          {
                            title: "时间",
                            dataIndex: "endedAt",
                            width: 118,
                            render: (iso) => (
                              <span className="diagnostics-time">
                                {formatShortDateTime(iso)}
                              </span>
                            ),
                          },
                          {
                            title: "模块",
                            dataIndex: "stage",
                            width: 84,
                            render: (stage) => <Tag>{stageLabel(stage)}</Tag>,
                          },
                          {
                            title: "操作内容",
                            render: (_, row) => {
                              const title = actionLabel(row.action, row.stage);
                              return (
                                <div className="diagnostics-op-title">
                                  <Button
                                    type="link"
                                    size="small"
                                    className="diagnostics-op-link"
                                    onClick={() =>
                                      setDetailTarget({
                                        kind: "operation",
                                        operationId: row.operationId,
                                        taskId: row.taskId,
                                        at: row.endedAt,
                                        title,
                                      })
                                    }
                                  >
                                    {title}
                                  </Button>
                                  {row.eventCount > 1 && (
                                    <span className="diagnostics-step-badge">
                                      {row.eventCount} 步
                                    </span>
                                  )}
                                </div>
                              );
                            },
                          },
                          {
                            title: "结果",
                            dataIndex: "outcome",
                            width: 78,
                            render: (code) => (
                              <Tag color={resultTagColor(code)}>
                                {resultLabel(code)}
                              </Tag>
                            ),
                          },
                          {
                            title: "耗时 / 摘要",
                            width: 140,
                            render: (_, row) => {
                              const parts = [
                                row.detail ? detailLabel(row.detail) : "",
                                row.status ? `HTTP ${row.status}` : "",
                                row.exitCode !== undefined
                                  ? `退出码 ${row.exitCode}`
                                  : "",
                                row.durationMs !== undefined &&
                                row.durationMs > 0
                                  ? formatDuration(row.durationMs)
                                  : "",
                              ].filter(Boolean);
                              return (
                                <span
                                  className={`diagnostics-detail-summary${row.hasFailure ? " is-error" : ""}`}
                                >
                                  {parts.join(" · ") || "—"}
                                </span>
                              );
                            },
                          },
                          {
                            title: "操作",
                            width: 124,
                            fixed: "right",
                            render: (_, row) => {
                              const title = actionLabel(row.action, row.stage);
                              const rowReceipt = rowReceipts[row.id];
                              return (
                                <Space size={4} wrap>
                                  <Button
                                    size="small"
                                    icon={<Eye size={13} />}
                                    onClick={() =>
                                      setDetailTarget({
                                        kind: "operation",
                                        operationId: row.operationId,
                                        taskId: row.taskId,
                                        at: row.endedAt,
                                        title,
                                      })
                                    }
                                  >
                                    查看
                                  </Button>
                                  {rowReceipt ? (
                                    <Typography.Text
                                      copyable={{ text: rowReceipt }}
                                      className="diagnostics-mono"
                                    >
                                      已上传
                                    </Typography.Text>
                                  ) : (
                                    <Button
                                      size="small"
                                      loading={rowUploadingId === row.id}
                                      disabled={
                                        hasPending ||
                                        (!!rowUploadingId &&
                                          rowUploadingId !== row.id)
                                      }
                                      title={
                                        hasPending
                                          ? "请先重试或放弃待重传日志"
                                          : "打包上传本次操作日志"
                                      }
                                      onClick={() =>
                                        void uploadOperationRow(row)
                                      }
                                    >
                                      上传
                                    </Button>
                                  )}
                                </Space>
                              );
                            },
                          },
                        ]}
                      />
                    </div>
                  ) : (
                    <div className="diagnostics-table-wrap">
                      <Table<DiagnosticEvent>
                        rowKey={(row) =>
                          row.id || row.eventId || `${row.at}-${row.action}`
                        }
                        size="small"
                        tableLayout="fixed"
                        loading={logs.isPending}
                        dataSource={
                          (logs.data?.items as DiagnosticEvent[]) || []
                        }
                        scroll={{ x: 640 }}
                        locale={{
                          emptyText: (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description="当前筛选条件下没有事件明细"
                            />
                          ),
                        }}
                        pagination={{
                          current: page,
                          pageSize: 15,
                          total: logs.data?.total ?? 0,
                          showSizeChanger: false,
                          hideOnSinglePage: true,
                          showTotal: (total) => `共 ${total} 条`,
                          onChange: (next) => setPage(next),
                        }}
                        columns={[
                          {
                            title: "时间",
                            dataIndex: "at",
                            width: 118,
                            render: (iso) => (
                              <span className="diagnostics-time">
                                {formatShortDateTime(iso)}
                              </span>
                            ),
                          },
                          {
                            title: "模块",
                            dataIndex: "stage",
                            width: 84,
                            render: (stage) => <Tag>{stageLabel(stage)}</Tag>,
                          },
                          {
                            title: "步骤",
                            render: (_, row) => (
                              <span
                                className={
                                  isFailureCode(row.code)
                                    ? "diagnostics-detail-summary is-error"
                                    : "diagnostics-op-name"
                                }
                              >
                                {actionLabel(row.action, row.stage)}
                              </span>
                            ),
                          },
                          {
                            title: "结果",
                            dataIndex: "code",
                            width: 88,
                            render: (code, row) => (
                              <Tag color={resultTagColor(code)}>
                                {resultLabel(code)}
                                {row.action === "poll_summary" &&
                                (row.count || 0) > 1
                                  ? ` × ${row.count}`
                                  : ""}
                              </Tag>
                            ),
                          },
                          {
                            title: "技术详情",
                            width: 160,
                            render: (_, row) => (
                              <span
                                className={`diagnostics-detail-summary${isFailureCode(row.code) ? " is-error" : ""}`}
                              >
                                {row.action === "poll_summary"
                                  ? "后台成功请求汇总"
                                  : formatEventDetails(row) || "—"}
                              </span>
                            ),
                          },
                          {
                            title: "关联",
                            width: 80,
                            fixed: "right",
                            render: (_, row) => (
                              <Button
                                size="small"
                                onClick={() =>
                                  setDetailTarget({
                                    kind: "operation",
                                    operationId: row.operationId,
                                    taskId: row.taskId,
                                    at: row.at,
                                    title: actionLabel(row.action, row.stage),
                                  })
                                }
                              >
                                {row.operationId || row.taskId
                                  ? "看链路"
                                  : "上下文"}
                              </Button>
                            ),
                          },
                        ]}
                      />
                    </div>
                  )}
                </div>
              ),
            },
            {
              key: "incidents",
              label: (
                <span className="diagnostics-tab-label">
                  <AlertTriangle size={14} aria-hidden="true" />
                  故障现场
                  {incidentCount > 0 && (
                    <span className="diagnostics-tab-count is-danger">
                      {incidentCount}
                    </span>
                  )}
                </span>
              ),
              children: (
                <section aria-label="本机保留的故障现场">
                  <p className="muted" style={{ marginBottom: 12 }}>
                    发生异常时自动冻结故障前 5 分钟现场。本机最多保留 12
                    份、最长 30 天，选择上传后技术支持即可查看完整时间线。
                  </p>
                  <div className="diagnostics-table-wrap">
                    <Table<DiagnosticIncident>
                      rowKey="id"
                      size="small"
                      tableLayout="fixed"
                      loading={incidents.isPending}
                      dataSource={incidents.data || []}
                      scroll={{ x: 660 }}
                      pagination={{ pageSize: 12, hideOnSinglePage: true }}
                      locale={{
                        emptyText: (
                          <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description="本机暂无未上传的故障现场"
                          />
                        ),
                      }}
                      columns={[
                        {
                          title: "发生时间",
                          dataIndex: "at",
                          width: 128,
                          render: (iso) => (
                            <time dateTime={iso} className="diagnostics-time">
                              {formatDateTime(iso)}
                            </time>
                          ),
                        },
                        {
                          title: "模块",
                          dataIndex: "stage",
                          width: 84,
                          render: (stage) => <Tag>{stageLabel(stage)}</Tag>,
                        },
                        {
                          title: "故障操作",
                          render: (_, row) => (
                            <span className="diagnostics-op-name">
                              {actionLabel(row.action, row.stage)}
                            </span>
                          ),
                        },
                        {
                          title: "异常摘要",
                          width: 136,
                          render: (_, row) => (
                            <Space size={6} wrap>
                              {row.code && (
                                <Tag color={resultTagColor(row.code)}>
                                  {resultLabel(row.code)}
                                </Tag>
                              )}
                              {row.detail && (
                                <span className="diagnostics-detail-summary is-error">
                                  {detailLabel(row.detail)}
                                </span>
                              )}
                            </Space>
                          ),
                        },
                        {
                          title: "事件数",
                          dataIndex: "entries",
                          width: 68,
                          render: (n) =>
                            typeof n === "number" ? `${n} 条` : "—",
                        },
                        {
                          title: "操作",
                          width: 168,
                          fixed: "right",
                          render: (_, row) => (
                            <Space size={6} wrap>
                              <Button
                                size="small"
                                icon={<Eye size={13} />}
                                onClick={() =>
                                  setDetailTarget({
                                    kind: "incident",
                                    incidentId: row.id,
                                    title: actionLabel(row.action, row.stage),
                                  })
                                }
                              >
                                查看现场
                              </Button>
                              <IncidentUpload
                                id={row.id}
                                onUploaded={(uploaded) => {
                                  setReceipt({
                                    id: uploaded.id,
                                    entries:
                                      uploaded.entries ?? row.entries ?? 0,
                                  });
                                  refreshAll();
                                }}
                              />
                            </Space>
                          ),
                        },
                      ]}
                    />
                  </div>
                </section>
              ),
            },
            {
              key: "uploads",
              label: (
                <span className="diagnostics-tab-label">
                  <History size={14} aria-hidden="true" />
                  上传记录
                  {uploadCount > 0 && (
                    <span className="diagnostics-tab-count">{uploadCount}</span>
                  )}
                </span>
              ),
              children: (
                <section aria-label="近期诊断日志上传记录">
                  <p className="muted" style={{ marginBottom: 12 }}>
                    记录本机当前账号近期上传的诊断反馈编号，方便随时复制给客服或技术支持。云端保留
                    30 天。
                  </p>
                  <div className="diagnostics-table-wrap">
                    <Table<DiagnosticUploadRecord>
                      rowKey="id"
                      size="small"
                      tableLayout="fixed"
                      loading={uploads.isPending}
                      dataSource={uploads.data || []}
                      scroll={{ x: 660 }}
                      pagination={{ pageSize: 12, hideOnSinglePage: true }}
                      locale={{
                        emptyText: (
                          <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description="暂无已上传的诊断日志记录"
                          />
                        ),
                      }}
                      columns={[
                        {
                          title: "上传时间",
                          dataIndex: "uploadedAt",
                          width: 118,
                          render: (iso) => (
                            <span className="diagnostics-time">
                              {formatShortDateTime(iso)}
                            </span>
                          ),
                        },
                        {
                          title: "反馈编号",
                          dataIndex: "id",
                          width: 170,
                          ellipsis: true,
                          render: (id) => (
                            <Typography.Text
                              copyable
                              ellipsis={{ tooltip: id }}
                              className="diagnostics-mono"
                            >
                              {id}
                            </Typography.Text>
                          ),
                        },
                        {
                          title: "类型",
                          dataIndex: "kind",
                          width: 84,
                          render: (kind: DiagnosticUploadRecord["kind"]) => (
                            <Tag
                              color={
                                kind === "incident"
                                  ? "error"
                                  : kind === "operation"
                                    ? "blue"
                                    : "default"
                              }
                            >
                              {UPLOAD_KIND_LABELS[kind] || "时段日志"}
                            </Tag>
                          ),
                        },
                        {
                          title: "内容摘要",
                          render: (_, row) => (
                            <div>
                              <div className="diagnostics-op-name">
                                {row.action || row.stage
                                  ? actionLabel(row.action, row.stage)
                                  : "按时段打包日志"}
                              </div>
                              {row.windowStart && row.windowEnd && (
                                <div className="diagnostics-time">
                                  {formatShortDateTime(row.windowStart)} ~{" "}
                                  {formatShortDateTime(row.windowEnd)}
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: "事件数",
                          dataIndex: "entries",
                          width: 68,
                          render: (n) => `${n} 条`,
                        },
                        {
                          title: "到期时间",
                          dataIndex: "expiresAt",
                          width: 118,
                          render: (iso) => (
                            <span className="diagnostics-time">
                              {formatShortDateTime(iso)}
                            </span>
                          ),
                        },
                      ]}
                    />
                  </div>
                </section>
              ),
            },
          ]}
        />
      </section>

      <DiagnosticDetailDrawer
        target={detailTarget}
        pendingBlocked={hasPending}
        onClose={() => setDetailTarget(null)}
        onUploaded={refreshAll}
      />
    </div>
  );
}
