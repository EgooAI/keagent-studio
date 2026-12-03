import { Alert, Button, Space, Typography } from "antd";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

export function DiagnosticUpload() {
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
    </section>
  );
}
