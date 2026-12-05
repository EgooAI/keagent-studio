import { Component, type ReactNode } from "react";
import { DiagnosticUpload } from "./components/DiagnosticUpload";

export function RecoveryDiagnostics() {
  return (
    <main className="app-main">
      <a href="#/dashboard">返回工作台</a>
      <DiagnosticUpload />
    </main>
  );
}
export function DesktopRecovery() {
  function open(page: string) {
    window.location.hash = page;
    window.location.reload();
  }
  return (
    <main className="login-page login-gate">
      <section className="login-panel" role="alert">
        <h1>工作台界面暂时无法显示</h1>
        <p>可以重新加载当前页面，或返回工作台继续使用温度家。</p>
        <button onClick={() => window.location.reload()}>重新加载</button>{" "}
        <button onClick={() => open("/dashboard")}>返回工作台</button>{" "}
        <button onClick={() => open("/recovery/diagnostics")}>反馈故障</button>{" "}
        <a
          download="温度家-界面故障.txt"
          href={
            "data:text/plain;charset=utf-8," +
            encodeURIComponent(
              `温度家界面异常\n时间 ${new Date().toISOString()}\n平台 ${window.desktop?.platform || "web"}\n现象 工作台界面未能显示`,
            )
          }
        >
          导出故障信息
        </a>
      </section>
    </main>
  );
}
export class DesktopBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <DesktopRecovery /> : this.props.children;
  }
}
