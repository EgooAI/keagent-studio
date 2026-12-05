import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Space } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import type { useDesktopUpdateState } from "./DesktopUpdates";

type State = ReturnType<typeof useDesktopUpdateState>["data"];
type Decision = "announced" | "later";
const key = (version: string) => "keagent.desktop-update.notice." + version;

export function DesktopUpdateNotice({ state }: { state: State }) {
  const { pathname } = useLocation();
  const onUpdatePage = pathname === "/settings/about";
  const client = useQueryClient();
  const { message } = App.useApp();
  const version = state?.nextVersion;
  const phase = state?.phase;
  const memory = useRef(new Map<string, Decision>());
  const [announcement, setAnnouncement] = useState<string>();
  const [later, setLater] = useState<string>();
  const [installing, setInstalling] = useState(false);

  function decision(v: string) {
    try {
      return memory.current.get(v) ?? localStorage.getItem(key(v));
    } catch {
      return memory.current.get(v);
    }
  }
  function remember(v: string, value: Decision) {
    memory.current.set(v, value);
    try {
      localStorage.setItem(key(v), value);
    } catch {
      // The reminder still respects the choice for this session.
    }
  }

  useEffect(() => {
    if (
      phase === "downloading" &&
      version &&
      !onUpdatePage &&
      !decision(version)
    ) {
      remember(version, "announced");
      setAnnouncement(version);
    }
  }, [phase, version, onUpdatePage]);
  useEffect(() => {
    if (!announcement) return;
    const timer = window.setTimeout(() => setAnnouncement(undefined), 5500);
    return () => window.clearTimeout(timer);
  }, [announcement]);

  if (
    !version ||
    onUpdatePage ||
    later === version ||
    decision(version) === "later"
  )
    return null;
  const downloading = phase === "downloading" && announcement === version;
  const ready = phase === "ready" && !state?.busy;
  if (!downloading && !ready) return null;

  async function install() {
    const api = window.desktop?.updates;
    if (!api || installing) return;
    setInstalling(true);
    try {
      const current = await api.request("install");
      client.setQueryData(["desktop-update"], current);
      if (current.busy && current.phase === "ready")
        message.info("当前有制作或发布任务正在进行，完成后可重启更新");
    } catch {
      void message.error("暂时无法重启更新，请稍后再试");
    } finally {
      setInstalling(false);
    }
  }

  return (
    <aside className="desktop-update-notice" aria-label="版本更新提醒">
      <Alert
        showIcon
        type={ready ? "success" : "info"}
        role="status"
        title={ready ? `新版 v${version} 已准备好` : `发现新版本 v${version}`}
        description={
          ready ? (
            <Space>
              <Button
                data-diag="ui.DesktopUpdateNotice.重启并更新"
                type="primary"
                size="small"
                loading={installing}
                onClick={() => void install()}
              >
                重启并更新
              </Button>
              <Button
                data-diag="ui.DesktopUpdateNotice.稍后"
                size="small"
                onClick={() => {
                  remember(version, "later");
                  setLater(version);
                }}
              >
                稍后
              </Button>
            </Space>
          ) : (
            <Space wrap>
              <span>正在后台下载。</span>
              <Link
                to="/settings/about"
                onClick={() => setAnnouncement(undefined)}
              >
                查看更新内容
              </Link>
            </Space>
          )
        }
      />
    </aside>
  );
}
