import {
  Alert,
  Button,
  Drawer,
  Empty,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";
import { useState } from "react";
import catalog from "../../../services/cloud/diagnostic_catalog.json";

type Event = {
  eventId?: string;
  count?: number;
  at: string;
  kind: string;
  stage: string;
  code: string;
  action?: string;
  detail?: string;
  taskId?: string;
  requestId?: string;
  assetId?: string;
  operationId?: string;
  retryOf?: string;
  status?: number;
  durationMs?: number;
  exitCode?: number;
  audioCodec?: string;
  videoCodec?: string;
};
type Call = {
  id: string;
  requestId: string;
  taskId: string;
  service: string;
  provider: string;
  model: string;
  outcome: string;
  durationMs: number;
  createdAt: string;
};
type Timeline = {
  snapshot: {
    entries: Event[];
    selectedOperationId?: string;
    incident?: boolean;
    omitted?: number;
    triggerAt?: string;
    triggerEventId?: string;
    version: string;
    windowEnd: string;
  };
  calls: Call[];
};

const stages: Record<string, string> = {
  session: "账号连接",
  service: "服务请求",
  assets: "素材",
  script: "文案",
  tts: "配音",
  voice: "声音",
  opening: "开场",
  render: "渲染",
  archive: "成片归档",
  credits: "积分",
  beike: "贝壳",
  publish: "发布",
  review: "审核",
  preparing: "准备素材",
  running: "制作",
  finished: "制作完成",
  catalog: "资源目录",
};
const results: Record<string, string> = {
  blocked: "已被校验拦截",
  observed: "已记录",
  partial: "部分完成",
  ok: "成功",
  retrying: "刷新登录后重试",
  succeeded: "成功",
  running: "进行中",
  failed: "失败",
  queued: "排队",
  review: "待审核",
  pending: "待处理",
  canceled: "已取消",
  http_error: "服务请求失败",
  network: "网络异常",
  timeout: "超时",
  ai_timeout: "AI 服务超时",
  ai_service: "AI 服务异常",
  asset_source: "素材读取失败",
  media_format: "媒体格式或解码异常",
  transcode: "转码失败",
  interrupted: "任务中断",
  archive: "归档失败",
  unknown: "结果未知",
};
const detailLabels: Record<string, string> = {
  ...catalog.openingDetails,
  MODULE_NOT_FOUND: "运行组件加载失败",
  cause_unknown: "未取得明确原因",
  browser_exited: "浏览器进程在启动时已退出",
  profile_busy: "浏览器报告资料目录被占用",
  operation_busy: "已有贝壳操作正在运行",
  EACCES: "系统拒绝访问",
  EPERM: "系统禁止该操作",
  no_video_frame: "播放时间已前进，仍未显示首帧",
  unsupported_source: "播放器不支持该视频源",
  codec_error: "解码失败",
  missing_video: "缺少视频轨",
  probe_failed: "媒体探测失败",
  encoder_failed: "编码失败",
  invalid_container: "视频容器无效",
  ENOENT: "文件不存在",
  ENOSPC: "磁盘空间不足",
  PROVIDER_TIMEOUT: "供应商响应超时",
  CREDITS_INSUFFICIENT: "积分不足",
};
const stamp = (at: string) =>
  new Date(at).toLocaleString("zh-CN", { hour12: false });
const name = (e: Event) =>
  catalog.actions[e.action as keyof typeof catalog.actions] ||
  stages[e.stage] ||
  e.stage;
const failed = (e: Event) => catalog.failures.includes(e.code);
function related(a: Event, b: Event) {
  return !!(
    (a.operationId && a.operationId === b.operationId) ||
    (a.taskId && a.taskId === b.taskId) ||
    (a.assetId && a.assetId === b.assetId) ||
    (a.requestId && a.requestId === b.requestId)
  );
}
function details(e: Event) {
  return [
    e.detail &&
      (detailLabels[e.detail]
        ? detailLabels[e.detail] + " (" + e.detail + ")"
        : e.detail),
    e.count !== undefined && e.kind === "desktop" && "数量 " + e.count,
    e.status ? "HTTP " + e.status : undefined,
    e.durationMs !== undefined && e.durationMs + " ms",
    e.videoCodec && "视频轨 " + (e.videoCodec === "none" ? "无" : e.videoCodec),
    e.audioCodec && "音轨 " + (e.audioCodec === "none" ? "无" : e.audioCodec),
    e.exitCode !== undefined && "退出码 " + e.exitCode,
  ]
    .filter(Boolean)
    .join(" · ");
}
function summarize(data: Timeline) {
  const events = [...data.snapshot.entries].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at),
  );
  const trigger = data.snapshot.incident
    ? data.snapshot.triggerEventId
      ? events.find((e) => e.eventId === data.snapshot.triggerEventId)
      : data.snapshot.triggerAt
        ? events.find((e) => failed(e) && e.at === data.snapshot.triggerAt)
        : data.snapshot.entries.at(-1)
    : undefined;
  const first = events.find(
    (e) =>
      failed(e) &&
      (!data.snapshot.selectedOperationId ||
        e.operationId === data.snapshot.selectedOperationId) &&
      (!trigger || e === trigger || related(e, trigger)),
  );
  const previous =
    first &&
    events
      .slice(0, events.indexOf(first))
      .reverse()
      .find(
        (e) =>
          (e.code === "ok" || e.code === "succeeded") &&
          (related(first, e) ||
            (!first.operationId &&
              !first.taskId &&
              !first.assetId &&
              first.stage === e.stage)),
      );
  const rows = events.map((e, i) => ({
    ...e,
    key: i,
    repeats: e.action === "poll_summary" ? e.count || 1 : 1,
    lastAt: e.at,
  }));
  const sessions = rows.filter(
    (e) =>
      e.kind === "request" &&
      !e.operationId &&
      !e.taskId &&
      e.stage === "session" &&
      e.code === "ok",
  );
  if (sessions.length > 1) {
    sessions[0].repeats = sessions.reduce((sum, e) => sum + (e.count || 1), 0);
    sessions[0].lastAt = sessions[sessions.length - 1].at;
  }
  const grouped = rows.filter(
    (e) =>
      !(
        e.kind === "request" &&
        !e.operationId &&
        !e.taskId &&
        e.stage === "session" &&
        e.code === "ok"
      ) || e === sessions[0],
  );
  return { first, previous, grouped };
}
function eventsForOperation(data: Timeline, id: string) {
  return data.snapshot.entries.filter(
    (e) => e.kind === "desktop" && e.operationId === id,
  );
}
function Contents({ data }: { data: Timeline }) {
  const { first, previous, grouped } = summarize(data);
  const [showPolls, setShowPolls] = useState(false);
  const background = (e: Event) =>
    e.kind === "request" && e.code === "ok" && !e.operationId && !e.taskId;
  const [scope, setScope] = useState(data.snapshot.selectedOperationId || "");
  const operationRows = scope
    ? grouped.filter((e) => e.operationId === scope)
    : grouped;
  const polls = data.snapshot.entries
    .filter(background)
    .reduce((sum, e) => sum + (e.count || 1), 0);
  return (
    <Space orientation="vertical" style={{ width: "100%" }} size="middle">
      <span>
        客户端 {data.snapshot.version} · 截止 {stamp(data.snapshot.windowEnd)} ·{" "}
        {data.snapshot.entries.length} 条原始事件
      </span>
      {!!data.snapshot.omitted && (
        <Alert
          type="warning"
          title={`容量限制，省略了 ${data.snapshot.omitted} 条中间事件`}
        />
      )}
      {first?.operationId && (
        <strong>
          {name(eventsForOperation(data, first.operationId)[0] || first)}
        </strong>
      )}
      {first ? (
        <Alert
          showIcon
          type="error"
          title={"首次失败 · " + name(first)}
          description={
            <>
              <div>
                {stamp(first.at)} · {results[first.code] || first.code}{" "}
                {details(first)}
              </div>
              <div>
                {previous
                  ? "上一个成功步骤 · " +
                    name(previous) +
                    " · " +
                    stamp(previous.at)
                  : "窗口内没有记录到该操作之前的成功步骤"}
              </div>
            </>
          }
        />
      ) : (
        <Alert
          type="info"
          showIcon
          title={
            data.snapshot.entries.every(background)
              ? "此报告仅有后台请求，缺少用户操作证据"
              : data.snapshot.selectedOperationId
                ? "所选操作没有记录到失败事件"
                : "这段日志里没有记录到失败事件"
          }
        />
      )}
      {scope && <Button onClick={() => setScope("")}>返回全部操作</Button>}
      {polls > 0 && (
        <Button onClick={() => setShowPolls(!showPolls)}>
          {showPolls ? "收起" : "展开"}后台成功请求（{polls} 条）
        </Button>
      )}
      <Table
        rowKey="key"
        size="small"
        pagination={{ pageSize: 12, hideOnSinglePage: true }}
        dataSource={
          showPolls
            ? operationRows
            : operationRows.filter((e) => !background(e))
        }
        scroll={{ x: 630 }}
        expandable={{
          rowExpandable: (e) =>
            e.repeats === 1 &&
            !!(e.taskId || e.operationId || e.assetId || e.requestId),
          expandedRowRender: (e) => (
            <Space orientation="vertical">
              {Object.entries({
                任务编号: e.taskId,
                操作编号: e.operationId,
                重试来源: e.retryOf,
                素材编号: e.assetId,
                请求编号: e.requestId,
              })
                .filter(([, v]) => v)
                .map(([label, v]) => (
                  <span key={label}>
                    {label} <Typography.Text copyable>{v}</Typography.Text>
                  </span>
                ))}
            </Space>
          ),
        }}
        columns={[
          {
            title: "时间",
            dataIndex: "at",
            render: (_, e) =>
              e.repeats > 1
                ? stamp(e.at) + " 至 " + stamp(e.lastAt)
                : stamp(e.at),
          },
          {
            title: "步骤",
            render: (_, e) =>
              e.operationId && !scope ? (
                <Button
                  size="small"
                  type="link"
                  onClick={() => setScope(e.operationId!)}
                >
                  {name(e)}
                </Button>
              ) : (
                name(e)
              ),
          },
          {
            title: "结果",
            render: (_, e) => (
              <Tag color={failed(e) ? "red" : undefined}>
                {results[e.code] || e.code}
                {e.repeats > 1 && " × " + e.repeats}
              </Tag>
            ),
          },
          {
            title: "技术详情",
            render: (_, e) =>
              e.repeats > 1 ? "后台成功请求汇总" : details(e) || "—",
          },
        ]}
      />
      <h3>关联云端调用</h3>
      {data.calls.length ? (
        <Table
          rowKey={(r) => r.id}
          size="small"
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          dataSource={data.calls}
          columns={[
            { title: "时间", dataIndex: "createdAt", render: stamp },
            {
              title: "服务 / 模型",
              render: (_, c) =>
                [c.service, c.provider, c.model].filter(Boolean).join(" · "),
            },
            {
              title: "结果",
              render: (_, c) =>
                (results[c.outcome] || c.outcome) +
                " · " +
                c.durationMs +
                " ms",
            },
            {
              title: "请求编号",
              dataIndex: "requestId",
              render: (id) => <Typography.Text copyable>{id}</Typography.Text>,
            },
          ]}
        />
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="没有匹配的云端调用"
        />
      )}
    </Space>
  );
}
export default function DiagnosticTimeline({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: ["admin", "diagnostic-timeline", id],
    enabled: !!id,
    retry: false,
    queryFn: () =>
      serviceRequest<Timeline>(
        "/v1/admin/diagnostics/timeline?id=" + encodeURIComponent(id),
      ),
  });
  return (
    <Drawer title="故障时间线" open={!!id} onClose={onClose} size={920}>
      <p>
        反馈编号 <Typography.Text copyable>{id}</Typography.Text>
      </p>
      {query.isLoading && <Spin />}
      {query.error && (
        <Alert
          type="error"
          showIcon
          title="时间线读取失败"
          description={query.error.message}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      {query.data && <Contents data={query.data} />}
    </Drawer>
  );
}
