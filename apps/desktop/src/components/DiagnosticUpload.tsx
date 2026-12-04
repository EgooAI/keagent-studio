import { Alert, Button, Checkbox, Select, Space, Typography } from "antd";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import catalog from "../../../../services/cloud/diagnostic_catalog.json";

type Incident = {
  id: string;
  at: string;
  stage: string;
  action?: string;
  taskId?: string;
  operationId?: string;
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
  archive: "归档",
  credits: "积分",
  beike: "贝壳",
  publish: "抖音发布",
  running: "制作",
  preparing: "制作准备",
};
function useIncidents(enabled: boolean, key = "") {
  return useQuery({
    queryKey: ["desktop-diagnostic-incidents", key],
    enabled: enabled && !!window.desktop,
    queryFn: async () => {
      const rows = await window.desktop!.request("diagnostics.incidents", []);
      return Array.isArray(rows) ? (rows as Incident[]) : [];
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
}: {
  id?: string;
  taskId?: string;
  operationId?: string;
}) {
  const list = useIncidents(
    !id && !!(taskId || operationId),
    operationId || taskId,
  );
  const selected =
    id ||
    list.data?.find((r) =>
      operationId ? r.operationId === operationId : r.taskId === taskId,
    )?.id;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [receipt, setReceipt] = useState("");
  if (!window.desktop || (!selected && !receipt)) return null;
  async function upload() {
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      const result = (await window.desktop!.request("diagnostics.upload", [
        { incidentId: selected },
      ])) as { id: string };
      setReceipt(result.id);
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
          反馈编号 <Typography.Text copyable>{receipt}</Typography.Text>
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

export function DiagnosticUpload() {
  const incidents = useIncidents(true);
  const [choice, setChoice] = useState("recent");
  const [minutes, setMinutes] = useState(15);
  const [includeLogin, setIncludeLogin] = useState(false);
  const loginSteps = useQuery({
    queryKey: ["diagnostic-login-available"],
    gcTime: 0,
    queryFn: async () =>
      (await window.desktop!.request("diagnostics.login-available", [])) ===
      true,
    retry: false,
  });
  const [until, setUntil] = useState("");
  const [asOf, setAsOf] = useState(Date.now);
  const history = useQuery({
    queryKey: ["desktop-operation-history"],
    gcTime: 0,
    queryFn: async () => {
      const rows = await window.desktop!.request("diagnostics.history", []);
      return Array.isArray(rows) ? (rows as Incident[]) : [];
    },
    retry: false,
  });
  const [receipt, setReceipt] = useState<{
    id: string;
    entries: number;
  } | null>(null);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const pending = useQuery({
    queryKey: ["desktop-diagnostic-pending"],
    queryFn: async () =>
      Boolean(await window.desktop!.request("diagnostics.pending", [])),
    retry: false,
    staleTime: 0,
  });
  const selected = history.data?.find((row) => row.operationId === choice);
  const stop = until ? new Date(until).getTime() : asOf;
  const selection = selected
    ? {
        operationId: selected.operationId,
        start: asOf - 7 * 86400000,
        end: asOf,
      }
    : { start: stop - minutes * 60000, end: stop };
  const preview = useQuery({
    queryKey: ["diagnostic-scope", choice, minutes, until, asOf, includeLogin],
    queryFn: async () =>
      (await window.desktop!.request("diagnostics.selection", [
        { ...selection, includeLogin },
      ])) as {
        count: number;
        omitted: number;
        start: string;
        end: string;
      } | null,
    retry: false,
    gcTime: 0,
    enabled: !pending.data && (choice === "recent" || !!selected),
  });
  async function upload() {
    setBusy(true);
    setError("");
    setReceipt(null);
    try {
      if (choice !== "recent" && !selected && !pending.data)
        throw Error("该操作已过期，请重新选择");
      setReceipt(
        (await window.desktop!.request(
          "diagnostics.upload",
          pending.data ? [] : [{ selection, includeLogin }],
        )) as {
          id: string;
          entries: number;
        },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败");
    } finally {
      await pending.refetch();
      setBusy(false);
    }
  }
  return (
    <section className="settings-diagnostic-upload">
      <h3>上传诊断日志</h3>
      <p className="muted">
        本机按账号保留最近七天的操作记录，上限 32
        MiB。选择操作或时段后点击上传，管理员即可查看步骤与技术详情。云端保留 30
        天。
      </p>
      <Space orientation="vertical">
        <Select
          aria-label="反馈范围"
          value={choice}
          disabled={busy || !!pending.data}
          style={{ minWidth: 300 }}
          onChange={(v) => {
            setAsOf(Date.now());
            setChoice(v);
          }}
          onOpenChange={(open) => {
            if (open) void history.refetch();
          }}
          options={[
            { value: "recent", label: "按时段反馈" },
            ...(history.data || []).map((row) => ({
              value: row.operationId!,
              label:
                new Date(row.at).toLocaleString("zh-CN") +
                " · " +
                (catalog.actions[row.action as keyof typeof catalog.actions] ||
                  "操作"),
            })),
          ]}
        />
        {choice === "recent" && !pending.data && (
          <Space wrap>
            <Select
              aria-label="时段长度"
              value={minutes}
              onChange={setMinutes}
              options={[5, 15, 30, 60].map((value) => ({
                value,
                label: value + " 分钟",
              }))}
            />
            <label>
              截止时间{" "}
              <input
                type="datetime-local"
                value={until}
                onChange={(e) => setUntil(e.target.value)}
              />
            </label>
            {!until && (
              <Button size="small" onClick={() => setAsOf(Date.now())}>
                更新至当前时间
              </Button>
            )}
          </Space>
        )}
        {loginSteps.data && !pending.data && (
          <Checkbox
            checked={includeLogin}
            disabled={busy}
            onChange={(e) => setIncludeLogin(e.target.checked)}
          >
            附上本次启动的登录前诊断步骤
          </Checkbox>
        )}
        {preview.data && !pending.data && (
          <span>
            {new Date(preview.data.start).toLocaleString("zh-CN")} 至{" "}
            {new Date(preview.data.end).toLocaleString("zh-CN")} ·{" "}
            {preview.data.count} 条
            {preview.data.omitted ? ` · 已省略 ${preview.data.omitted} 条` : ""}
          </span>
        )}
        {preview.error && !pending.data && (
          <span role="status">{preview.error.message}</span>
        )}
        <Button onClick={() => void upload()} loading={busy}>
          {pending.data ? "重试上传原日志" : "上传所选诊断日志"}
        </Button>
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
                <Typography.Text copyable>{receipt.id}</Typography.Text>
              </span>
            }
          />
        )}
      </Space>
      {!!incidents.data?.length && (
        <section aria-label="本机保留的故障现场">
          <h4>本机保留的故障现场</h4>
          <p className="muted">
            每份保留故障发生前五分钟的记录。本机最多保留 12 份、最长 30
            天，选择上传后管理员即可查看。
          </p>
          <ul>
            {incidents.data.map((row) => (
              <li key={row.id}>
                <Space wrap>
                  <time dateTime={row.at}>
                    {new Date(row.at).toLocaleString("zh-CN", {
                      hour12: false,
                    })}
                  </time>
                  <span>
                    {catalog.actions[
                      row.action as keyof typeof catalog.actions
                    ] ||
                      stages[row.stage] ||
                      "制作任务"}
                  </span>
                  <IncidentUpload id={row.id} />
                </Space>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
