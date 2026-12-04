import diagnosticCatalog from "../../../services/cloud/diagnostic_catalog.json";
import { useState } from "react";
import DiagnosticTimeline from "./DiagnosticTimeline";
import {
  Alert,
  App,
  Button,
  DatePicker,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";

const services: Record<string, string> = {
  script: "文案",
  tts: "配音",
  "opening-asr": "开场字幕",
  "opening-query": "旧版开场查询",
  "beike-cli": "贝壳找房",
  "beike-import": "贝壳档案",
  create_voice: "音色创建",
  list_voice: "音色列表",
  query_voice: "音色查询",
  delete_voice: "音色删除",
};
function serviceName(key: string): string {
  return key.startsWith("probe.")
    ? "配置测试 · " + serviceName(key.slice(6))
    : services[key] || key;
}
const states: Record<string, string> = {
  queued: "待执行",
  running: "执行中",
  review: "待审核",
  succeeded: "成功",
  failed: "失败",
  canceled: "已取消",
  timeout: "超时",
  pending: "待确认",
  unknown: "结果未知",
};
const reasons: Record<string, string> = {
  media_format: "素材格式或解码",
  transcode: "转码或渲染",
  ai_timeout: "AI 接口超时",
  ai_service: "AI 服务异常",
  asset_source: "素材缺失或读取失败",
  network: "网络连接",
  archive: "成片归档",
  interrupted: "客户端中断",
  unknown: "其他或未知",
};
const stages: Record<string, string> = {
  pending: "待准备",
  queued: "待执行",
  preparing: "准备素材与文案",
  review: "审核",
  running: "制作",
  tts: "配音",
  script: "文案",
  opening: "开场",
  render: "渲染",
  archive: "归档",
  finished: "成片完成",
  canceled: "已取消",
};
const archives: Record<string, string> = {
  none: "—",
  pending: "待归档",
  succeeded: "已归档",
  failed: "归档失败",
};
const version = (n: number | null) =>
  n == null ? "未知" : n === 0 ? "环境配置" : "v" + n;
const ratio = (count: number, total: number) =>
  total ? ((100 * count) / total).toFixed(1) + "%" : "—";
const stamp = (iso: string) =>
  new Date(iso).toLocaleString("zh-CN", { hour12: false });
const outcome = (s: string) => (
  <Tag
    color={
      s === "succeeded"
        ? "green"
        : ["failed", "timeout"].includes(s)
          ? "red"
          : undefined
    }
  >
    {states[s] || s}
  </Tag>
);
const idCell = (v: string) =>
  v ? (
    <Typography.Text copyable style={{ fontFamily: "monospace" }}>
      {v}
    </Typography.Text>
  ) : (
    "—"
  );
type Counters = {
  calls: number;
  successes: number;
  failures: number;
  timeouts: number;
  unknown: number;
  p95Ms: number | null;
};
type CallGroup = Counters & {
  service: string;
  model: string;
  provider: string;
  version: number | null;
};
type Call = {
  id: string;
  requestId: string;
  taskId: string;
  service: string;
  model: string;
  version: number | null;
  outcome: string;
  durationMs: number | null;
  createdAt: string;
};
type TaskGroup = { state: string; archive: string; tasks: number };
type Task = {
  taskId: string;
  state: string;
  stage: string;
  archive: string;
  firstFailure: string;
  failure: string;
  createdAt: string;
  changedAt: string;
};
type TrendPoint = {
  at: string;
  calls: number;
  successes: number;
  failures: number;
};
type Calls = {
  trend: TrendPoint[];
  minutes: number;
  groups: CallGroup[];
  totals: Counters[];
  details: Call[];
};
type Tasks = {
  groups: TaskGroup[];
  reasons: { reason: string; tasks: number }[];
  details: Task[];
};
function Metrics({ values }: { values: [string, string | number][] }) {
  return (
    <div className="governance-metrics">
      {values.map(([label, value]) => (
        <div key={label}>
          <span>{label}</span>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}
const pagination = (
  total: number,
  current: number,
  onChange: (n: number) => void,
) => ({
  total,
  current,
  pageSize: 30,
  showSizeChanger: false,
  onChange,
  showTotal: (n: number) => "共 " + n + " 条",
});

function CallTrend({ points }: { points: TrendPoint[] }) {
  if (!points.length) return null;
  const max = Math.max(1, ...points.map((p) => p.calls));
  return (
    <figure className="runtime-trend">
      <figcaption>
        调用量趋势{" "}
        <span className="runtime-legend">
          <i className="runtime-success" />
          成功 <i className="runtime-failure" />
          失败 <i className="runtime-unknown" />
          结果未知
        </span>
      </figcaption>
      <div className="runtime-bars">
        {points.map((p) => {
          const label =
            stamp(p.at) +
            " 起，" +
            p.calls +
            " 次调用，成功 " +
            p.successes +
            " 次，失败 " +
            p.failures +
            " 次";
          return (
            <div
              key={p.at}
              tabIndex={0}
              title={label}
              aria-label={label}
              className="runtime-bucket"
            >
              <div
                className="runtime-stack"
                style={{ height: (100 * p.calls) / max + "%" }}
              >
                {[
                  [p.successes, "success"],
                  [p.failures, "failure"],
                  [p.calls - p.successes - p.failures, "unknown"],
                ].map(([n, kind]) => (
                  <i
                    key={kind}
                    className={"runtime-" + kind}
                    style={{ flexGrow: Number(n) }}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="runtime-axis">
        <span>{stamp(points[0].at)}</span>
        <span>{stamp(points[points.length - 1].at)}</span>
      </div>
    </figure>
  );
}
export function RuntimeMonitor() {
  const [view, setView] = useState<"calls" | "tasks">("calls"),
    [windowSize, setWindow] = useState("24h"),
    [service, setService] = useState(""),
    [id, setId] = useState(""),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(1);
  const query = new URLSearchParams({
    window: windowSize,
    view,
    service,
    id,
    page: String(page),
  });
  const load = useQuery({
    queryKey: ["admin", "runtime", query.toString()],
    queryFn: () => serviceRequest<Calls | Tasks>("/v1/admin/runtime?" + query),
    refetchInterval: 30000,
  });
  const calls = view === "calls" ? (load.data as Calls | undefined) : undefined,
    tasks = view === "tasks" ? (load.data as Tasks | undefined) : undefined;
  const sums = calls?.totals[0],
    total = (tasks?.groups || []).reduce((sum, g) => sum + g.tasks, 0);
  const by = (state: string) =>
    (tasks?.groups || [])
      .filter((g) => g.state === state)
      .reduce((sum, g) => sum + g.tasks, 0);
  const archivedFailed = (tasks?.groups || [])
    .filter((g) => g.archive === "failed")
    .reduce((sum, g) => sum + g.tasks, 0);
  const drill = (taskId: string, target: "calls" | "tasks") => {
    setView(target);
    setId(taskId);
    setSearch(taskId);
    setService("");
    setPage(1);
  };
  return (
    <section className="admin-panel">
      <div className="admin-section-heading">
        <h2>运行监控</h2>
        <Button loading={load.isFetching} onClick={() => void load.refetch()}>
          刷新
        </Button>
      </div>
      <Space wrap className="admin-filters">
        <Segmented
          value={view}
          options={[
            { label: "服务调用", value: "calls" },
            { label: "成片任务", value: "tasks" },
          ]}
          onChange={(v) => drill("", v as "calls" | "tasks")}
        />
        <Select
          aria-label="统计时段"
          value={windowSize}
          onChange={(v) => {
            setWindow(v);
            setPage(1);
          }}
          options={Object.entries({
            "1h": "近 1 小时",
            "24h": "近 24 小时",
            "7d": "近 7 天",
            "30d": "近 30 天",
          }).map(([value, label]) => ({ value, label }))}
        />
        {view === "calls" && (
          <Select
            aria-label="服务筛选"
            value={service}
            onChange={(v) => {
              setService(v);
              setPage(1);
            }}
            options={[
              { value: "", label: "全部服务" },
              ...Object.entries(services).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
          />
        )}
        <Input.Search
          allowClear
          value={search}
          placeholder={view === "calls" ? "任务 ID 或请求 ID" : "任务 ID"}
          onChange={(e) => setSearch(e.target.value)}
          onSearch={(v) => {
            setId(v.trim());
            setPage(1);
          }}
        />
      </Space>
      {load.error && (
        <Alert
          type="error"
          showIcon
          title="监控数据读取失败"
          description={load.error.message}
        />
      )}
      {view === "calls" ? (
        <>
          <Metrics
            values={[
              ["实际调用", sums?.calls ?? 0],
              [
                "平均每分钟调用",
                calls && sums ? (sums.calls / calls.minutes).toFixed(3) : "—",
              ],
              ["成功率", sums ? ratio(sums.successes, sums.calls) : "—"],
              ["失败（含超时）", sums?.failures ?? 0],
              ["超时", sums?.timeouts ?? 0],
              ["结果未知", sums?.unknown ?? 0],
              ["P95 响应时间", sums?.p95Ms == null ? "—" : sums.p95Ms + " ms"],
            ]}
          />
          <CallTrend points={calls?.trend || []} />
          <h3>按服务与配置版本</h3>
          <Table<CallGroup>
            size="small"
            scroll={{ x: 850 }}
            loading={load.isPending}
            pagination={false}
            rowKey={(g) =>
              JSON.stringify([g.service, g.provider, g.model, g.version])
            }
            dataSource={calls?.groups}
            columns={[
              {
                title: "服务",
                dataIndex: "service",
                render: (s) => serviceName(s),
              },
              { title: "供应商", dataIndex: "provider" },
              { title: "模型", dataIndex: "model" },
              { title: "配置版本", dataIndex: "version", render: version },
              { title: "调用", dataIndex: "calls" },
              {
                title: "调用/分钟",
                render: (_, g) =>
                  calls ? (g.calls / calls.minutes).toFixed(3) : "—",
              },
              {
                title: "成功率",
                render: (_, g) => ratio(g.successes, g.calls),
              },
              { title: "超时", dataIndex: "timeouts" },
              {
                title: "P95",
                dataIndex: "p95Ms",
                render: (n) => (n == null ? "—" : n + " ms"),
              },
            ]}
          />
          <h3>调用明细</h3>
          <Table<Call>
            size="small"
            scroll={{ x: 1050 }}
            loading={load.isPending}
            dataSource={calls?.details}
            rowKey="id"
            pagination={pagination(sums?.calls ?? 0, page, setPage)}
            columns={[
              { title: "调用时间", dataIndex: "createdAt", render: stamp },
              {
                title: "服务",
                dataIndex: "service",
                render: (s) => serviceName(s),
              },
              { title: "模型", dataIndex: "model" },
              { title: "配置版本", dataIndex: "version", render: version },
              { title: "结果", dataIndex: "outcome", render: outcome },
              {
                title: "耗时",
                dataIndex: "durationMs",
                render: (n) => (n == null ? "—" : n + " ms"),
              },
              { title: "请求 ID", dataIndex: "requestId", render: idCell },
              {
                title: "任务 ID",
                dataIndex: "taskId",
                render: (v) =>
                  v ? (
                    <Button type="link" onClick={() => drill(v, "tasks")}>
                      {v}
                    </Button>
                  ) : (
                    "—"
                  ),
              },
            ]}
          />
        </>
      ) : (
        <>
          <Metrics
            values={[
              ["逻辑任务", total],
              [
                "成片成功率",
                ratio(by("succeeded"), by("succeeded") + by("failed")),
              ],
              ["已成片", by("succeeded")],
              ["制作失败", by("failed")],
              ["待执行", by("queued")],
              ["执行中", by("running")],
              ["待审核", by("review")],
              ["已取消", by("canceled")],
              ["归档失败", archivedFailed],
            ]}
          />
          <p className="admin-secondary">
            按创建时间统计，每个任务只计一次。成片成功率为已成片占已成片与制作失败的比例。归档失败的成片仍计入已成片。
          </p>
          <h3>首次失败原因</h3>
          <Space wrap>
            {tasks?.reasons.length
              ? tasks.reasons.map((r) => (
                  <Tag key={r.reason}>
                    {reasons[r.reason] || r.reason} · {r.tasks}
                  </Tag>
                ))
              : "暂无失败记录"}
          </Space>
          <h3>任务明细</h3>
          <Table<Task>
            size="small"
            scroll={{ x: 1000 }}
            rowKey="taskId"
            dataSource={tasks?.details}
            loading={load.isPending}
            pagination={pagination(total, page, setPage)}
            columns={[
              { title: "任务 ID", dataIndex: "taskId", render: idCell },
              { title: "制作状态", dataIndex: "state", render: outcome },
              {
                title: "阶段",
                dataIndex: "stage",
                render: (s) => stages[s] || s,
              },
              {
                title: "归档",
                dataIndex: "archive",
                render: (s) => archives[s] || s,
              },
              {
                title: "首次失败",
                dataIndex: "firstFailure",
                render: (s) => reasons[s] || "—",
              },
              {
                title: "当前失败",
                dataIndex: "failure",
                render: (s) => reasons[s] || "—",
              },
              { title: "最近进展", dataIndex: "changedAt", render: stamp },
              {
                title: "关联调用",
                render: (_, row) => (
                  <Button
                    type="link"
                    onClick={() => drill(row.taskId, "calls")}
                  >
                    查看调用
                  </Button>
                ),
              },
            ]}
          />
        </>
      )}
    </section>
  );
}

type Report = {
  action?: string;
  outcome?: string;
  id: string;
  userId: string;
  name: string;
  version: string;
  entries: number;
  bytes: number;
  windowEnd: string;
  createdAt: string;
  expiresAt: string;
};
export function DiagnosticReports() {
  const [selected, setSelected] = useState("");
  const { message } = App.useApp();
  const [search, setSearch] = useState(""),
    [range, setRange] = useState<string[]>([]),
    [page, setPage] = useState(1),
    [busy, setBusy] = useState("");
  const query = new URLSearchParams({
    search,
    page: String(page),
    from: range[0] || "",
    to: range[1] || "",
  });
  const load = useQuery({
    queryKey: ["admin", "diagnostics", query.toString()],
    queryFn: () =>
      serviceRequest<{ items: Report[]; total: number }>(
        "/v1/admin/diagnostics?" + query,
      ),
  });
  const download = async (id: string) => {
    setBusy(id);
    try {
      const r = await serviceRequest<{ url: string }>(
        "/v1/admin/diagnostics/download",
        { id },
      );
      const a = document.createElement("a");
      a.href = r.url;
      a.rel = "noreferrer";
      a.referrerPolicy = "no-referrer";
      a.download = "diagnostic-" + id + ".jsonl.gz";
      a.click();
    } catch (e) {
      void message.error(e instanceof Error ? e.message : "下载日志失败");
    } finally {
      setBusy("");
    }
  };
  return (
    <section className="admin-panel">
      <div className="admin-section-heading">
        <h2>诊断日志</h2>
        <Button loading={load.isFetching} onClick={() => void load.refetch()}>
          刷新
        </Button>
      </div>
      <p className="admin-secondary">
        用户主动上传的诊断日志保留 30 天。查看时间线和下载日志都会记入审计日志。
      </p>
      <Space wrap className="admin-filters">
        <Input.Search
          allowClear
          placeholder="用户、邮箱或反馈编号"
          onSearch={(v) => {
            setPage(1);
            setSearch(v.trim());
          }}
        />
        <DatePicker.RangePicker
          showTime
          placeholder={["上传开始时间", "上传结束时间"]}
          onChange={(v) => {
            setRange(
              v?.[0] && v[1] ? [v[0].toISOString(), v[1].toISOString()] : [],
            );
            setPage(1);
          }}
        />
      </Space>
      {load.error && (
        <Alert
          showIcon
          type="error"
          title="诊断记录读取失败"
          description={load.error.message}
        />
      )}
      <Table<Report>
        rowKey="id"
        size="small"
        scroll={{ x: 1000 }}
        loading={load.isPending}
        dataSource={load.data?.items}
        pagination={pagination(load.data?.total || 0, page, setPage)}
        columns={[
          {
            title: "反馈编号",
            dataIndex: "id",
            render: (id) => (
              <Button type="link" onClick={() => setSelected(id)}>
                {id}
              </Button>
            ),
          },
          { title: "用户", render: (_, v) => v.name || v.userId },
          { title: "客户端", dataIndex: "version" },
          {
            title: "结果",
            render: (_, r) =>
              (
                ({
                  running: "进行中",
                  ok: "成功",
                  failed: "失败",
                  observed: "已记录",
                  blocked: "被拦截",
                  partial: "部分完成",
                  canceled: "已取消",
                  queued: "排队",
                  pending: "等待",
                  unknown: "结果未知",
                }) as Record<string, string>
              )[r.outcome || ""] ||
              r.outcome ||
              "—",
          },
          {
            title: "反馈步骤",
            render: (_, r) =>
              diagnosticCatalog.actions[
                r.action as keyof typeof diagnosticCatalog.actions
              ] || "旧版或仅请求",
          },
          { title: "日志截止时间", dataIndex: "windowEnd", render: stamp },
          { title: "上传时间", dataIndex: "createdAt", render: stamp },
          { title: "事件数", dataIndex: "entries" },
          { title: "到期时间", dataIndex: "expiresAt", render: stamp },
          {
            title: "操作",
            render: (_, v) => (
              <Space>
                <Button onClick={() => setSelected(v.id)}>查看时间线</Button>
                <Button
                  loading={busy === v.id}
                  onClick={() => void download(v.id)}
                >
                  下载日志
                </Button>
              </Space>
            ),
          },
        ]}
      />
      <DiagnosticTimeline id={selected} onClose={() => setSelected("")} />
    </section>
  );
}
