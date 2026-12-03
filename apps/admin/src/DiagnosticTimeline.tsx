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
import catalog from "../../../services/cloud/diagnostic_catalog.json";

type Event = {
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
    incident?: boolean;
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
    ? data.snapshot.entries.at(-1)
    : undefined;
  const first = events.find(
    (e) => failed(e) && (!trigger || e === trigger || related(e, trigger)),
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
  const rows = events.map((e, i) => ({ ...e, key: i, count: 1, lastAt: e.at }));
  const sessions = rows.filter(
    (e) => e.kind === "request" && e.stage === "session" && e.code === "ok",
  );
  if (sessions.length > 1) {
    sessions[0].count = sessions.length;
    sessions[0].lastAt = sessions[sessions.length - 1].at;
  }
  const grouped = rows.filter(
    (e) =>
      !(e.kind === "request" && e.stage === "session" && e.code === "ok") ||
      e === sessions[0],
  );
  return { first, previous, grouped };
}
function Contents({ data }: { data: Timeline }) {
  const { first, previous, grouped } = summarize(data);
  return (
    <Space orientation="vertical" style={{ width: "100%" }} size="middle">
      <span>
        客户端 {data.snapshot.version} · 截止 {stamp(data.snapshot.windowEnd)} ·{" "}
        {data.snapshot.entries.length} 条原始事件
      </span>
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
        <Alert type="info" showIcon title="这段日志里没有记录到失败事件" />
      )}
      <Table
        rowKey="key"
        size="small"
        pagination={{ pageSize: 12, hideOnSinglePage: true }}
        dataSource={grouped}
        scroll={{ x: 630 }}
        expandable={{
          rowExpandable: (e) =>
            e.count === 1 &&
            !!(e.taskId || e.operationId || e.assetId || e.requestId),
          expandedRowRender: (e) => (
            <Space orientation="vertical">
              {Object.entries({
                任务编号: e.taskId,
                操作编号: e.operationId,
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
              e.count > 1
                ? stamp(e.at) + " 至 " + stamp(e.lastAt)
                : stamp(e.at),
          },
          { title: "步骤", render: (_, e) => name(e) },
          {
            title: "结果",
            render: (_, e) => (
              <Tag color={failed(e) ? "red" : undefined}>
                {results[e.code] || e.code}
                {e.count > 1 && " × " + e.count}
              </Tag>
            ),
          },
          {
            title: "技术详情",
            render: (_, e) =>
              e.count > 1 ? "重复的成功会话请求" : details(e) || "—",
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
