import {
  Alert,
  Button,
  Drawer,
  Empty,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { UploadCloud } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  actionLabel,
  formatDateTime,
  formatEventDetails,
  formatShortDateTime,
  isBackgroundEvent,
  isFailureCode,
  resultLabel,
  resultTagColor,
  stageLabel,
  summarizeTimeline,
  type DiagnosticDetailResponse,
  type TimelineRow,
} from "../lib/diagnosticsFormat";

export type DetailTarget =
  | { kind: "incident"; incidentId: string; title: string }
  | {
      kind: "operation";
      operationId?: string;
      taskId?: string;
      at?: string;
      title: string;
    };

export function DiagnosticDetailDrawer({
  target,
  onClose,
  pendingBlocked,
  onUploaded,
}: {
  target: DetailTarget | null;
  onClose: () => void;
  pendingBlocked?: boolean;
  onUploaded?: () => void;
}) {
  const [showPolls, setShowPolls] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [receipt, setReceipt] = useState("");

  const query = useQuery({
    queryKey: [
      "desktop-diagnostic-detail",
      target?.kind === "incident"
        ? target.incidentId
        : target?.operationId || target?.taskId || target?.at || "",
    ],
    enabled: !!target && !!window.desktop,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      if (!target) return null;
      const payload =
        target.kind === "incident"
          ? { incidentId: target.incidentId }
          : {
              operationId: target.operationId,
              taskId: target.taskId,
              at: target.at,
            };
      return (await window.desktop!.request("diagnostics.detail", [
        payload,
      ])) as DiagnosticDetailResponse;
    },
  });

  const data = query.data;
  const summary = data
    ? summarizeTimeline(data.entries || [], {
        incident: data.incident,
        triggerEventId: data.triggerEventId,
        triggerAt: data.triggerAt,
      })
    : null;

  const canUploadDirectly =
    target?.kind === "incident" ||
    (target?.kind === "operation" && !!target.operationId);

  async function handleUpload() {
    if (!target || !window.desktop || uploading) return;
    setUploading(true);
    setUploadError("");
    try {
      let result: { id: string };
      if (target.kind === "incident") {
        result = (await window.desktop.request("diagnostics.upload", [
          { incidentId: target.incidentId },
        ])) as { id: string };
      } else if (target.operationId) {
        const now = Date.now();
        result = (await window.desktop.request("diagnostics.upload", [
          {
            selection: {
              operationId: target.operationId,
              start: now - 7 * 86400000,
              end: now,
            },
            includeLogin: false,
          },
        ])) as { id: string };
      } else {
        return;
      }
      setReceipt(result.id);
      onUploaded?.();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "上传失败，请重试");
    } finally {
      setUploading(false);
    }
  }

  function handleClose() {
    setShowPolls(false);
    setUploadError("");
    setReceipt("");
    onClose();
  }

  const visibleRows = summary
    ? showPolls
      ? summary.rows
      : summary.rows.filter((row) => !isBackgroundEvent(row))
    : [];

  return (
    <Drawer
      title={target ? `日志详情 · ${target.title}` : "日志详情"}
      open={!!target}
      onClose={handleClose}
      size="large"
      styles={{ wrapper: { width: "min(780px, 94vw)" } }}
      extra={
        canUploadDirectly &&
        !receipt && (
          <Button
            type="primary"
            size="small"
            icon={<UploadCloud size={14} />}
            loading={uploading}
            disabled={target?.kind !== "incident" && pendingBlocked}
            title={
              target?.kind !== "incident" && pendingBlocked
                ? "请先重试或放弃待重传日志"
                : undefined
            }
            onClick={() => void handleUpload()}
          >
            {target?.kind === "incident" ? "上传本次故障" : "上传本次操作"}
          </Button>
        )
      }
    >
      <div className="diagnostics-drawer-body">
        {receipt && (
          <Alert
            type="success"
            showIcon
            title="诊断日志已上传"
            description={
              <span>
                反馈编号{" "}
                <Typography.Text copyable className="diagnostics-mono">
                  {receipt}
                </Typography.Text>
                ，请将此编号提供给技术支持。
              </span>
            }
          />
        )}
        {uploadError && (
          <Alert
            type="error"
            showIcon
            title="日志上传失败"
            description={uploadError}
          />
        )}
        {query.isLoading && (
          <div style={{ padding: "32px 0", textAlign: "center" }}>
            <Spin />
          </div>
        )}
        {query.error && (
          <Alert
            type="error"
            showIcon
            title="无法读取日志详情"
            description={
              query.error instanceof Error
                ? query.error.message
                : "读取失败，请重试"
            }
            action={
              <Button size="small" onClick={() => void query.refetch()}>
                重试
              </Button>
            }
          />
        )}
        {data && summary && (
          <>
            <div className="diagnostics-drawer-meta">
              <span>
                时间范围{" "}
                <strong>
                  {formatDateTime(data.windowStart)} 至{" "}
                  {formatDateTime(data.windowEnd)}
                </strong>
              </span>
              <span>
                事件数 <strong>{data.entries.length}</strong> 条
              </span>
              {data.operationId && (
                <span>
                  操作编号{" "}
                  <Typography.Text copyable className="diagnostics-mono">
                    {data.operationId}
                  </Typography.Text>
                </span>
              )}
              {data.taskId && (
                <span>
                  任务编号{" "}
                  <Typography.Text copyable className="diagnostics-mono">
                    {data.taskId}
                  </Typography.Text>
                </span>
              )}
            </div>

            {summary.firstFailure ? (
              <Alert
                type="error"
                showIcon
                title={`首次失败 · ${actionLabel(summary.firstFailure.action, summary.firstFailure.stage)}`}
                description={
                  <div>
                    <div>
                      {formatDateTime(summary.firstFailure.at)} ·{" "}
                      {resultLabel(summary.firstFailure.code)}
                      {formatEventDetails(summary.firstFailure)
                        ? ` · ${formatEventDetails(summary.firstFailure)}`
                        : ""}
                    </div>
                    <div>
                      {summary.previousSuccess
                        ? `上一个成功步骤 · ${actionLabel(summary.previousSuccess.action, summary.previousSuccess.stage)} · ${formatDateTime(summary.previousSuccess.at)}`
                        : "当前范围内未记录到此前成功步骤"}
                    </div>
                  </div>
                }
              />
            ) : (
              <Alert
                type="info"
                showIcon
                title="这条记录未包含失败事件"
                description="如需排查无报错的异常现象，也可以点击右上角将完整步骤上传给技术支持。"
              />
            )}

            <div className="diagnostics-drawer-toolbar">
              <span className="diagnostics-detail-summary">
                按时间先后展示本机已记录的结构化步骤（共 {visibleRows.length}{" "}
                条）
              </span>
              {summary.backgroundCount > 0 && (
                <Space size={8}>
                  <Switch
                    size="small"
                    checked={showPolls}
                    onChange={setShowPolls}
                    aria-label="显示后台成功请求"
                  />
                  <span className="diagnostics-detail-summary">
                    显示后台请求（{summary.backgroundCount} 条）
                  </span>
                </Space>
              )}
            </div>

            {visibleRows.length ? (
              <div className="diagnostics-table-wrap">
                <Table<TimelineRow>
                  rowKey="rowKey"
                  size="small"
                  tableLayout="fixed"
                  pagination={{ pageSize: 15, hideOnSinglePage: true }}
                  dataSource={visibleRows}
                  scroll={{ x: 540 }}
                  expandable={{
                    rowExpandable: (row) =>
                      row.repeats === 1 &&
                      !!(
                        row.taskId ||
                        row.operationId ||
                        row.assetId ||
                        row.requestId ||
                        row.retryOf
                      ),
                    expandedRowRender: (row) => (
                      <Space orientation="vertical" size={4}>
                        {[
                          ["操作编号", row.operationId],
                          ["任务编号", row.taskId],
                          ["重试来源", row.retryOf],
                          ["素材编号", row.assetId],
                          ["请求编号", row.requestId],
                        ]
                          .filter(([, value]) => !!value)
                          .map(([label, value]) => (
                            <span key={label}>
                              {label}{" "}
                              <Typography.Text
                                copyable
                                className="diagnostics-mono"
                              >
                                {value}
                              </Typography.Text>
                            </span>
                          ))}
                      </Space>
                    ),
                  }}
                  columns={[
                    {
                      title: "时间",
                      dataIndex: "at",
                      width: 118,
                      render: (_, row) => (
                        <span className="diagnostics-time">
                          {formatShortDateTime(row.at)}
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
                      width: 130,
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
                      width: 88,
                      render: (_, row) => (
                        <Tag color={resultTagColor(row.code)}>
                          {resultLabel(row.code)}
                          {row.repeats > 1 ? ` × ${row.repeats}` : ""}
                        </Tag>
                      ),
                    },
                    {
                      title: "技术详情",
                      render: (_, row) =>
                        row.repeats > 1 ? (
                          <span className="diagnostics-detail-summary">
                            后台成功请求汇总
                          </span>
                        ) : (
                          <span
                            className={
                              isFailureCode(row.code)
                                ? "diagnostics-detail-summary is-error"
                                : "diagnostics-detail-summary"
                            }
                          >
                            {formatEventDetails(row) || "—"}
                          </span>
                        ),
                    },
                  ]}
                />
              </div>
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无可展示的步骤记录"
              />
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
