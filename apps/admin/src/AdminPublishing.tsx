import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
  Timeline,
} from "antd";
import { Link } from "react-router-dom";
import { Mail, RefreshCw } from "lucide-react";
import { serviceRequest } from "@keagent/api-client";
import {
  formatDouyinSchedule,
  publishPlatformLabels,
  type PublishPlatform,
  type DouyinPublishRecord,
} from "@keagent/shared-types";
import { dateTime } from "./admin-api";
import AdminUserSelect from "./AdminUserSelect";

const states = {
  accepted: "已提交",
  scheduled: "已排期",
  running: "执行中",
  unknown: "待核对",
  failed: "失败",
  canceled: "已取消",
} as const;
type ReportState = keyof typeof states;
type Counts = Partial<Record<ReportState, number>>;
type ReportRecord = Pick<
  DouyinPublishRecord,
  | "id"
  | "ownerId"
  | "accountId"
  | "deviceId"
  | "artifactId"
  | "handoffId"
  | "state"
  | "logs"
  | "createdAt"
  | "scheduledAt"
  | "resultSource"
  | "errorCode"
  | "url"
> & { platform: PublishPlatform; reportState: ReportState };
type Summary = {
  total: number;
  states: Counts;
  platforms: Record<PublishPlatform, Counts>;
};
const platforms: PublishPlatform[] = ["douyin", "channels"];
const metrics = ["total", ...Object.keys(states)] as ("total" | ReportState)[];
const labels = { total: "发布尝试", ...states };
const failureReasons: Record<string, string> = {
  EXECUTION_FAILED: "发布执行失败，请查看执行日志",
  LOGIN_REQUIRED: "平台登录已失效",
  ASSET_UNAVAILABLE: "本机成片不可用",
  ASSET_CHANGED: "成片与验收版本不一致",
  VERIFICATION_REQUIRED: "平台要求安全验证",
  VIDEO_UPLOAD_FAILED: "视频上传失败",
  VIDEO_UPLOAD_TIMEOUT: "视频上传超时",
  CONTENT_REJECTED: "内容预检未通过",
  PLATFORM_REJECTED: "平台拒绝提交",
  PUBLISH_OUTCOME_UNKNOWN: "尚未确认提交结果",
  USER_CONFIRMED_NOT_PUBLISHED: "用户已核对并确认未发布",
};
function stateLabel(row: ReportRecord) {
  return row.reportState === "accepted" && row.resultSource === "manual"
    ? "已发布（人工核对）"
    : states[row.reportState];
}
function sourceLabel(row: ReportRecord) {
  return row.resultSource === "manual"
    ? "用户人工核对"
    : row.resultSource === "platform"
      ? "平台回报"
      : "暂无回执";
}
function modeLabel(row: ReportRecord) {
  return row.scheduledAt
    ? "定时 · " + formatDouyinSchedule(row.scheduledAt)
    : "立即发布";
}
// The date picker selects inclusive calendar days. Send an exclusive upper bound.
function calendarRange(days: number) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  start.setDate(start.getDate() - days + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

export default function AdminPublishing() {
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [pickerVersion, setPickerVersion] = useState(0);
  const [days, setDays] = useState(7);
  const [custom, setCustom] = useState<{ from: string; to: string }>();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState("");
  const [recordPlatform, setRecordPlatform] = useState<PublishPlatform>();
  const [state, setState] = useState<ReportState>();
  const client = useQueryClient();
  function drill(platform?: PublishPlatform, next?: ReportState) {
    setRecordPlatform(platform);
    setState(next);
    setPage(1);
  }
  const scope = new URLSearchParams({
    ...filters,
    ...(custom ?? calendarRange(days)),
  });
  const params = new URLSearchParams(scope);
  if (recordPlatform) params.set("platform", recordPlatform);
  if (state) params.set("state", state);
  params.set("limit", "20");
  params.set("offset", String((page - 1) * 20));
  const records = useQuery({
    queryKey: ["admin", "publishing", "records", params.toString()],
    queryFn: () =>
      serviceRequest<{ items: ReportRecord[]; total: number }>(
        `/v1/admin/publishing/records?${params}`,
      ),
    refetchInterval: 10000,
  });
  const summary = useQuery({
    queryKey: ["admin", "publishing", "summary", scope.toString()],
    queryFn: () =>
      serviceRequest<Summary>(`/v1/admin/publishing/summary?${scope}`),
    refetchInterval: 10000,
  });
  const health = useQuery({
    queryKey: ["admin", "douyin", "health"],
    queryFn: () =>
      serviceRequest<{
        failures: number;
        incident: boolean;
        pendingEmails: number;
      }>("/v1/admin/douyin/health"),
    refetchInterval: 10000,
  });
  const detail = useQuery({
    queryKey: ["admin", "publishing", "detail", selected],
    enabled: !!selected,
    refetchInterval: 10000,
    queryFn: () =>
      serviceRequest<ReportRecord>(
        `/v1/admin/publishing/detail?id=${encodeURIComponent(selected)}`,
      ),
  });
  function filter(key: string, value?: string) {
    setFilters((current) => {
      const next = { ...current };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
    drill();
  }

  const rows = platforms
    .filter((p) => !filters.platform || p === filters.platform)
    .map((platform) => {
      const counts = summary.data?.platforms[platform] ?? {};
      return {
        platform: platform as PublishPlatform | undefined,
        label: publishPlatformLabels[platform],
        ...counts,
        total: Object.values(counts).reduce((sum, n) => sum + n, 0),
      };
    });
  rows.push({
    platform: undefined,
    label: "合计",
    ...summary.data?.states,
    total: summary.data?.total ?? 0,
  });
  return (
    <div className="admin-stack">
      {[records.error, summary.error, health.error]
        .filter(Boolean)
        .map((error, i) => (
          <Alert key={i} type="error" showIcon title={error!.message} />
        ))}
      <section
        className="admin-panel admin-panel-compact"
        aria-label="统计范围"
      >
        <Space wrap>
          <Select
            aria-label="统计平台"
            value={filters.platform || ""}
            style={{ width: 140 }}
            options={[
              { value: "", label: "全部平台" },
              ...platforms.map((value) => ({
                value,
                label: publishPlatformLabels[value],
              })),
            ]}
            onChange={(value) => filter("platform", value)}
          />
          <Select
            aria-label="统计周期"
            value={custom ? 0 : days}
            style={{ width: 120 }}
            options={[
              { value: 1, label: "今天" },
              { value: 7, label: "近 7 天" },
              { value: 30, label: "近 30 天" },
              ...(custom ? [{ value: 0, label: "自定义日期" }] : []),
            ]}
            onChange={(value) => {
              setCustom(undefined);
              setPickerVersion((n) => n + 1);
              setDays(value);
              drill();
            }}
          />
          <DatePicker.RangePicker
            key={pickerVersion}
            placeholder={["自定义开始日期", "结束日期"]}
            onChange={(range) => {
              if (range?.[0] && range[1])
                setCustom({
                  from: range[0].startOf("day").toISOString(),
                  to: range[1].add(1, "day").startOf("day").toISOString(),
                });
              else {
                setCustom(undefined);
                setDays(7);
              }
              drill();
            }}
          />
          <AdminUserSelect
            label="所属用户"
            value={filters.ownerId}
            onChange={(value) => filter("ownerId", value)}
          />
          <Input.Search
            aria-label="设备ID"
            placeholder="完整设备ID"
            style={{ width: 190 }}
            onSearch={(value) => filter("deviceId", value)}
            allowClear
          />
          <Input.Search
            aria-label="错误类别"
            placeholder="错误码，如 EXECUTION_FAILED"
            style={{ width: 220 }}
            onSearch={(value) => filter("errorCode", value)}
            allowClear
          />
        </Space>
      </section>
      <section
        className="admin-kpi-grid admin-publish-kpis"
        aria-label="发布指标"
      >
        {metrics.map((key) => (
          <button
            type="button"
            key={key}
            className="admin-kpi-card"
            onClick={() => drill(undefined, key === "total" ? undefined : key)}
          >
            <span className="admin-kpi-label">{labels[key]}</span>
            <strong className="admin-kpi-value">
              {summary.data
                ? key === "total"
                  ? summary.data.total
                  : (summary.data.states[key] ?? 0)
                : "—"}
            </strong>
          </button>
        ))}
      </section>
      <section className="admin-panel admin-table-panel" aria-label="平台对比">
        <div className="admin-section-heading">
          <h2>平台对比</h2>
        </div>
        <Table
          rowKey="label"
          size="small"
          dataSource={summary.data ? rows : []}
          loading={summary.isPending}
          pagination={false}
          scroll={{ x: 700 }}
          columns={[
            { title: "平台", dataIndex: "label" },
            ...metrics.map((key) => ({
              title: labels[key],
              key,
              render: (_: unknown, row: (typeof rows)[number]) => (
                <Button
                  type="link"
                  aria-label={row.label + " · " + labels[key]}
                  onClick={() =>
                    drill(row.platform, key === "total" ? undefined : key)
                  }
                >
                  {row[key] ?? 0}
                </Button>
              ),
            })),
          ]}
        />
      </section>
      <section className="admin-panel admin-table-panel" aria-label="发布记录">
        <div className="admin-section-heading">
          <div>
            <h2>发布记录</h2>
            <p className="admin-secondary">
              <strong>发布记录与步骤只读</strong>
              。按云端发布尝试计数，作品审核结果以各平台为准。
            </p>
          </div>
          <Button
            icon={<RefreshCw size={14} />}
            loading={records.isFetching}
            onClick={() => {
              void client.invalidateQueries({
                queryKey: ["admin", "publishing"],
              });
              void health.refetch();
            }}
          >
            刷新
          </Button>
        </div>
        <Space className="admin-filter-strip" wrap>
          {recordPlatform && (
            <Tag closable onClose={() => drill(undefined, state)}>
              {publishPlatformLabels[recordPlatform]}
            </Tag>
          )}
          <Select
            aria-label="明细发布状态"
            value={state}
            placeholder="全部状态"
            allowClear
            style={{ width: 140 }}
            options={Object.entries(states).map(([value, label]) => ({
              value,
              label,
            }))}
            onChange={(value) => drill(recordPlatform, value)}
          />
          {(state || recordPlatform) && (
            <Button type="link" onClick={() => drill()}>
              清除明细筛选
            </Button>
          )}
        </Space>
        <Table<ReportRecord>
          rowKey="id"
          loading={records.isPending}
          dataSource={records.data?.items ?? []}
          scroll={{ x: 1210 }}
          locale={{ emptyText: <Empty description="没有符合条件的发布记录" /> }}
          pagination={{
            current: page,
            pageSize: 20,
            total: records.data?.total ?? 0,
            showSizeChanger: false,
            onChange: setPage,
          }}
          columns={[
            {
              title: "发布记录",
              dataIndex: "id",
              render: (id) => (
                <Button
                  type="link"
                  className="admin-cell-link"
                  onClick={() => setSelected(id)}
                >
                  {id}
                </Button>
              ),
            },
            {
              title: "平台",
              render: (_, row) => publishPlatformLabels[row.platform],
            },
            {
              title: "所属用户 / 设备",
              render: (_, row) => (
                <div className="admin-user-cell">
                  <span>{row.ownerId}</span>
                  <span className="admin-secondary">{row.deviceId}</span>
                </div>
              ),
            },
            {
              title: "成片 / 账号",
              render: (_, row) => (
                <div className="admin-user-cell">
                  <span>{row.artifactId}</span>
                  <span className="admin-secondary">{row.accountId}</span>
                </div>
              ),
            },
            { title: "发布方式", render: (_, row) => modeLabel(row) },
            {
              title: "状态",
              render: (_, row) => (
                <Tag
                  color={
                    {
                      accepted: "green",
                      scheduled: "blue",
                      failed: "red",
                      unknown: "orange",
                      running: "processing",
                      canceled: "default",
                    }[row.reportState]
                  }
                >
                  {stateLabel(row)}
                </Tag>
              ),
            },
            {
              title: "错误码",
              dataIndex: "errorCode",
              render: (value) => value || "—",
            },
            { title: "创建时间", dataIndex: "createdAt", render: dateTime },
          ]}
        />
      </section>
      <section
        className="admin-panel admin-panel-compact"
        aria-labelledby="admin-publish-alerts"
      >
        <div className="admin-alert-banner">
          <div className="admin-alert-banner-main">
            <Space wrap size={10} style={{ marginBottom: 4 }}>
              <h2 id="admin-publish-alerts" style={{ margin: 0, fontSize: 15 }}>
                抖音流程告警
              </h2>
              <Tag
                color={
                  health.data?.incident
                    ? "red"
                    : health.data
                      ? "green"
                      : "default"
                }
              >
                {health.data?.incident
                  ? "发布流程异常"
                  : health.data
                    ? "暂无流程告警"
                    : "状态待获取"}
              </Tag>
            </Space>
            <p className="admin-secondary">
              当前连续失败 {health.data?.failures ?? "—"} 次。24 小时内连续 3
              次执行失败时发送告警，之后首次自动成功时发送恢复通知。登录、文件、验收、未知结果和人工核对不计入。
            </p>
          </div>
          <div className="admin-alert-banner-meta">
            <span className="admin-alert-pending">
              <Mail
                size={13}
                style={{ verticalAlign: -2, marginRight: 6 }}
                aria-hidden="true"
              />
              待投递邮件：{health.data?.pendingEmails ?? "—"}（每 5 分钟重试）
            </span>
            <Link to="/admin/settings?tab=mail">
              <Button>管理邮件通知</Button>
            </Link>
          </div>
        </div>
      </section>

      <Drawer
        rootClassName="admin-detail-drawer"
        title="发布详情"
        open={!!selected}
        onClose={() => setSelected("")}
        width={640}
      >
        {detail.isPending && <Skeleton active />}
        {detail.error && (
          <Alert
            type="error"
            showIcon
            title={detail.error.message}
            action={<Button onClick={() => void detail.refetch()}>重试</Button>}
          />
        )}
        {detail.data && (
          <>
            <div className="admin-detail-summary">
              <Tag
                color={
                  detail.data.state === "accepted"
                    ? "green"
                    : detail.data.state === "failed"
                      ? "red"
                      : detail.data.state === "unknown"
                        ? "orange"
                        : "default"
                }
              >
                {stateLabel(detail.data)}
              </Tag>
              <span>{sourceLabel(detail.data)}</span>
              {detail.data.errorCode && (
                <Tag color="red">{detail.data.errorCode}</Tag>
              )}
            </div>
            <Descriptions
              bordered
              size="small"
              column={1}
              items={[
                {
                  key: "platform",
                  label: "平台",
                  children: publishPlatformLabels[detail.data.platform],
                },
                { key: "id", label: "记录", children: detail.data.id },
                {
                  key: "mode",
                  label: "发布方式",
                  children: modeLabel(detail.data),
                },
                {
                  key: "created",
                  label: "创建时间",
                  children: dateTime(detail.data.createdAt),
                },
                {
                  key: "handoff",
                  label: "固定交接",
                  children: detail.data.handoffId,
                },
                {
                  key: "state",
                  label: "结果",
                  children: stateLabel(detail.data),
                },
                {
                  key: "result",
                  label: "结果来源",
                  children: sourceLabel(detail.data),
                },
                {
                  key: "url",
                  label: "作品引用",
                  children: detail.data.url || "尚无",
                },
                {
                  key: "error",
                  label: "错误原因",
                  children: detail.data.errorCode
                    ? [
                        failureReasons[detail.data.errorCode],
                        detail.data.errorCode,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "无",
                },
              ]}
            />
            <h3 className="admin-detail-heading">安全执行日志</h3>
            <Timeline
              items={detail.data.logs?.map((log, index) => ({
                key: index,
                content: (
                  <div>
                    <strong>{log.step}</strong>
                    <p className="admin-secondary">
                      {
                        { started: "开始", completed: "完成", failed: "失败" }[
                          log.status
                        ]
                      }{" "}
                      · {dateTime(log.timestamp)}
                      {log.durationMs === undefined
                        ? ""
                        : ` · ${log.durationMs}ms`}
                      {log.errorCode ? ` · ${log.errorCode}` : ""}
                    </p>
                  </div>
                ),
              }))}
            />
          </>
        )}
      </Drawer>
    </div>
  );
}
