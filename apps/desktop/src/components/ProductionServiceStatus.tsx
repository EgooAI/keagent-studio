import { Alert, Button, Descriptions, Space, Tag, Typography } from "antd";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { serviceRequest } from "@keagent/api-client";
import type { PanoramaCapabilities } from "@keagent/shared-types";
import { request } from "./panoramaClient";

function DiagnosticUpload() {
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
      <Space direction="vertical">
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
export function ProductionServiceStatus() {
  const catalog = useQuery({
    queryKey: ["panorama-capabilities"],
    queryFn: () =>
      window.desktop
        ? request<PanoramaCapabilities>("capabilities")
        : serviceRequest<PanoramaCapabilities>("/v1/panorama/capabilities", {}),
    retry: false,
  });
  return (
    <>
      <header className="settings-section-head">
        <h2>制作诊断</h2>
        <Button
          icon={<RefreshCw size={16} />}
          onClick={() => void catalog.refetch()}
          loading={catalog.isFetching}
        >
          刷新状态
        </Button>
      </header>
      <p className="muted">
        显示管理员当前的配置状态，实际可用性以服务请求结果为准。密钥与供应商配置由管理员维护。
      </p>
      {catalog.error && (
        <Alert
          type="error"
          showIcon
          title="无法读取制作服务状态"
          description={catalog.error.message}
          style={{ marginBottom: 20 }}
        />
      )}
      <Descriptions
        column={1}
        className="settings-status-grid"
        items={(
          [
            ["AI 文案", catalog.data?.ai],
            ["百炼配音", catalog.data?.bailianTts],
            ["贝壳房源接入", catalog.data?.beike],
          ] as [string, boolean | undefined][]
        ).map(([name, configured]) => ({
          key: name,
          label: name,
          children: catalog.data ? (
            <Tag color={configured ? "green" : "default"}>
              {configured ? "已配置" : "未配置"}
            </Tag>
          ) : (
            "待读取"
          ),
        }))}
      />
      {window.desktop && (
        <Alert
          showIcon
          type={
            !catalog.data
              ? "info"
              : catalog.data.ffmpeg && catalog.data.ffprobe
                ? "success"
                : "warning"
          }
          title={
            catalog.data
              ? catalog.data.ffmpeg && catalog.data.ffprobe
                ? "本机合成工具：已就绪"
                : "本机合成工具：未就绪，请联系管理员配置"
              : catalog.error
                ? "未能读取本机合成工具状态"
                : "正在检查本机合成工具"
          }
        />
      )}
      {window.desktop && <DiagnosticUpload />}
    </>
  );
}
