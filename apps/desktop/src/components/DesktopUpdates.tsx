import { useEffect } from "react";
import { Alert, App, Button, Progress, Space } from "antd";
import { useQuery } from "@tanstack/react-query";

declare const __DESKTOP_RELEASE_NOTES__: string;

export function useDesktopUpdateState(watch = false) {
  const api = window.desktop?.updates;
  const query = useQuery({
    queryKey: ["desktop-update"],
    queryFn: () => api!.request("state"),
    enabled: !!api,
    refetchInterval: (query) =>
      watch &&
      (query.state.data?.phase === "ready" ||
        query.state.data?.phase === "downloading")
        ? 2000
        : false,
  });
  const { refetch } = query;
  useEffect(() => {
    if (!watch || !api) return;
    return api.subscribe(() => void refetch());
  }, [api, watch, refetch]);
  return query;
}

export function DesktopUpdates() {
  const api = window.desktop?.updates;
  const { message } = App.useApp();
  const { data, refetch, isError } = useDesktopUpdateState();
  if (!api) return <p>请在 温度家 桌面端检查版本更新。</p>;
  if (!data) return <p>{isError ? "无法读取桌面更新状态" : "正在读取版本…"}</p>;
  const { phase, nextVersion, percent, busy } = data;
  const notes = nextVersion ? data.releaseNotes : __DESKTOP_RELEASE_NOTES__;
  const labels = {
    unavailable: "当前版本暂不支持在线自动更新，请联系管理员获取新安装包",
    idle: "可检查是否有新版本",
    checking: "正在检查更新…",
    current: "已是最新版本",
    downloading: `正在下载 v${nextVersion}`,
    ready: busy
      ? "当前有制作或发布任务进行中，完成后可重启安装更新"
      : `v${nextVersion} 已下载完成，可以重启安装`,
    closing: "正在重启并安装更新…",
    error: data.failureReason || "检查或下载更新失败，请稍后重试",
  };
  return (
    <Space direction="vertical">
      <strong>当前版本 v{data.version}</strong>
      <span role="status">{labels[phase]}</span>
      <section aria-label="版本更新内容">
        <strong>v{nextVersion ?? data.version} 更新内容</strong>
        <p style={{ whiteSpace: "pre-line" }}>
          {notes?.trim() || "此版本未提供更新说明。"}
        </p>
      </section>
      {phase === "downloading" && <Progress percent={percent} />}
      {phase !== "unavailable" && (
        <Button
          disabled={
            busy || ["checking", "downloading", "closing"].includes(phase)
          }
          onClick={() => {
            void api
              .request(phase === "ready" ? "install" : "check")
              .then((result) => {
                if (result.busy && phase === "ready")
                  message.info(
                    "当前有制作或发布任务正在进行，完成后可重启更新",
                  );
              })
              .finally(() => refetch())
              .catch(() => message.error("暂时无法操作更新，请重试"));
          }}
        >
          {phase === "ready"
            ? "重启并更新"
            : phase === "error"
              ? "重新检查"
              : "检查更新"}
        </Button>
      )}
      {isError && <Alert type="error" title="暂时无法读取更新状态" />}
    </Space>
  );
}
