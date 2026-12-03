import { Alert, Button, Space, Typography } from "antd";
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
  async function upload() {
    setBusy(true);
    setError("");
    setReceipt(null);
    try {
      setReceipt(
        (await window.desktop!.request("diagnostics.upload", [])) as {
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
        遇到制作问题时，可向管理员发送点击前五分钟的服务请求、制作阶段和错误记录。每份最多包含最近
        1,500 条，保留 30 天。
      </p>
      <Space orientation="vertical">
        <Button onClick={() => void upload()} loading={busy}>
          {pending.data ? "重试上传原日志" : "上传最近 5 分钟日志"}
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
