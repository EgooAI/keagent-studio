import {
  createContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { App, Button, Modal, Progress } from "antd";
import { ArrowUpCircle, CheckCircle2, Download, RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { useDesktopUpdateState } from "./DesktopUpdates";

const key = (version: string) => "keagent.desktop-update.notice." + version;

function deferred(version: string) {
  try {
    return localStorage.getItem(key(version)) === "later";
  } catch {
    return false;
  }
}

// Let the first dialog finish before another startup notice takes focus.
export const StartupNotices = createContext({
  deferAnnouncements: false,
  setReading: (_reading: boolean) => {},
});

export function DesktopUpdateNotice({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const client = useQueryClient();
  const { message } = App.useApp();
  const { data: state, isPending } = useDesktopUpdateState(true);
  const version = state?.nextVersion;
  const phase = state?.phase;
  const [reading, setReading] = useState(false);
  const [later, setLater] = useState<string>();
  const [requested, setRequested] = useState<string>();
  const [checkingStartup, setCheckingStartup] = useState(
    !!window.desktop?.updates,
  );
  const sending = useRef(false);

  // A slow or unavailable update server must not hold back announcements.
  useEffect(() => {
    if (!checkingStartup) return;
    const timer = window.setTimeout(() => setCheckingStartup(false), 3000);
    return () => window.clearTimeout(timer);
  }, [checkingStartup]);

  const ready = phase === "ready";
  const failed = phase === "error";
  const open =
    !!version &&
    !reading &&
    !state?.busy &&
    pathname !== "/settings/about" &&
    later !== version &&
    !deferred(version) &&
    (phase === "downloading" || ready || failed);
  const waiting = open && requested === version && !failed;

  useEffect(() => {
    if (!requested) return;
    // Consent is for this download only. Never restart later after a task
    // became busy, a download failed, or the target version changed.
    if (!waiting) {
      setRequested(undefined);
      return;
    }
    const api = window.desktop?.updates;
    if (!ready || !api || sending.current) return;
    sending.current = true;
    void api
      .request("install")
      .then((current) => {
        client.setQueryData(["desktop-update"], current);
        if (current.busy && current.phase === "ready")
          void message.info("制作或发布任务结束后，可重新选择更新");
      })
      .catch(() => {
        void message.error("暂时无法重启更新，请稍后再试");
      })
      .finally(() => {
        sending.current = false;
        setRequested(undefined);
      });
  }, [client, message, ready, requested, waiting]);

  function postpone() {
    if (!version || sending.current) return;
    setRequested(undefined);
    setLater(version);
    try {
      localStorage.setItem(key(version), "later");
    } catch {
      // The in-memory choice still applies until the window closes.
    }
  }

  async function retry() {
    try {
      const result = await window.desktop?.updates?.request("check");
      if (result) client.setQueryData(["desktop-update"], result);
    } catch {
      void message.error("暂时无法检查更新，请稍后重试");
    }
  }

  const deferAnnouncements =
    open ||
    phase === "closing" ||
    (checkingStartup &&
      (isPending || phase === "idle" || phase === "checking"));
  const notes = state?.releaseNotes
    ?.trim()
    .split(/\r?\n/)
    .filter((line) => line.trim());
  return (
    <StartupNotices.Provider value={{ deferAnnouncements, setReading }}>
      {children}
      {open && (
        <Modal
          open
          centered
          width={600}
          className="announcement-modal is-single desktop-update-modal"
          mask={{ closable: false }}
          closable={!waiting || !ready}
          keyboard={!waiting || !ready}
          onCancel={postpone}
          title={
            <div className="announcement-modal-title">
              <span className="announcement-modal-icon" aria-hidden="true">
                <ArrowUpCircle size={21} />
              </span>
              <div className="announcement-modal-title-copy">
                <strong>发现新版本 v{version}</strong>
                <small>温度家 · 当前版本 v{state.version}</small>
              </div>
            </div>
          }
          footer={
            <div className="desktop-update-actions">
              <Button
                data-diag="ui.DesktopUpdateNotice.稍后"
                disabled={waiting && ready}
                onClick={postpone}
              >
                稍后更新
              </Button>
              <Button
                type="primary"
                size="large"
                icon={
                  failed ? <RefreshCw size={16} /> : <ArrowUpCircle size={18} />
                }
                loading={waiting}
                data-diag={
                  failed ? undefined : "ui.DesktopUpdateNotice.重启并更新"
                }
                onClick={() => (failed ? void retry() : setRequested(version))}
              >
                {failed
                  ? "重新检查"
                  : waiting
                    ? ready
                      ? "正在重启"
                      : "下载后自动重启"
                    : "立即更新"}
              </Button>
            </div>
          }
        >
          <h2 className="announcement-article-title">本次更新</h2>
          <div
            className="announcement-article-body desktop-update-notes"
            tabIndex={0}
          >
            {notes?.length
              ? notes.map((line, index) => (
                  <div key={index} className="announcement-body-line">
                    {line.trim()}
                  </div>
                ))
              : "此版本未提供更新说明。"}
          </div>
          <div className="desktop-update-status" role="status">
            {failed ? (
              <span>{state.failureReason || "更新下载失败，请重新检查。"}</span>
            ) : ready ? (
              <>
                <CheckCircle2 size={17} />
                更新已下载，点击「立即更新」将重启温度家并安装。
              </>
            ) : (
              <>
                <Download size={17} />
                {waiting
                  ? "下载完成后将自动重启安装。选择「稍后更新」可取消自动重启。"
                  : "正在后台下载，点击「立即更新」后，下载完成将自动重启安装。"}
              </>
            )}
          </div>
          {phase === "downloading" && <Progress percent={state.percent} />}
        </Modal>
      )}
    </StartupNotices.Provider>
  );
}
