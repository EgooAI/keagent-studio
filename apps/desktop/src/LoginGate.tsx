import { PhoneVerification } from "./components/PhoneVerification";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Alert, Button, Form, Input, Spin, Segmented } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import {
  authRequest,
  ServiceRequestError,
  type SessionUser,
} from "@keagent/api-client";
import { OwnerContext } from "./lib/owner";
import App from "./App";
import "./login.css";

export default function LoginGate({ children }: { children?: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [calibrating, setCalibrating] = useState(false);
  const coldStart = useRef(true);
  const [retrying, setRetrying] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const client = useQueryClient();
  const lock = useCallback(() => {
    coldStart.current = false;
    setCalibrating(false);
    setRetrying(false);
    setUser(null);
    setChecking(false);
    client.clear();
  }, [client]);
  const monitorSession = !busy && (checking || user !== null);
  useEffect(() => {
    if (!monitorSession) return;
    let active = true;
    let pending = false;
    let fullCheckQueued = false;
    let sseHealthy = false;
    let cachedUser: SessionUser | null = null;
    let resumeTimer: ReturnType<typeof setTimeout>;
    const invalidate = (event?: Event) => {
      if (event instanceof CustomEvent && event.detail?.message)
        setError(event.detail.message);
      active = false;
      lock();
    };
    const check = async (background = false) => {
      if (!active) return;
      if (pending) {
        if (!background) fullCheckQueued = true;
        return;
      }
      pending = true;
      try {
        const session = background
          ? await authRequest<SessionUser>("session", [{ background: true }])
          : await authRequest<SessionUser>("session");
        if (!active) return;
        if (cachedUser) {
          if (cachedUser.userId !== session.userId) client.clear();
          else
            void client.refetchQueries({
              type: "active",
              predicate: (query) => query.state.status === "error",
            });
          cachedUser = null;
        }
        setUser((prev) =>
          prev &&
          prev.userId === session.userId &&
          prev.sessionId === session.sessionId &&
          prev.name === session.name &&
          prev.email === session.email &&
          prev.role === session.role
            ? prev
            : session,
        );
        setChecking(false);
        setCalibrating(false);
        setRetrying(false);
      } catch (e) {
        if (!active) return;
        if (
          e instanceof ServiceRequestError &&
          (e.status === 401 || e.status === 403)
        ) {
          setError(e.message === "请重新登录" ? "" : e.message);
          invalidate();
        } else {
          setRetrying(true);
          if (cachedUser) {
            const cached = await authRequest<SessionUser | null>(
              "session-cache",
            ).catch(() => null);
            if (active && cached?.userId !== cachedUser.userId) invalidate();
          }
        }
      } finally {
        if (active) coldStart.current = false;
        pending = false;
        if (fullCheckQueued) {
          fullCheckQueued = false;
          void check();
        }
      }
    };
    if (coldStart.current && window.desktop) {
      void authRequest<SessionUser | null>("session-cache")
        .then((session) => {
          if (
            !active ||
            !coldStart.current ||
            !session?.userId ||
            !session.sessionId
          )
            return;
          cachedUser = session;
          setUser(session);
          setCalibrating(true);
          setChecking(false);
        })
        .catch(() => {});
    }
    void check();
    const timer = setInterval(() => {
      if (
        window.desktop &&
        (document.visibilityState === "hidden" || sseHealthy)
      )
        return;
      void check(true);
    }, 15000);
    const fullCheck = () => void check();
    const sseState = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      sseHealthy = detail?.healthy === true;
      if (detail?.state === "degraded") fullCheck();
    };
    const visible = () => {
      if (document.visibilityState === "visible") void check();
    };
    const resume = () => {
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(check, 1500);
    };
    window.addEventListener("online", fullCheck);
    window.addEventListener("focus", fullCheck);
    window.addEventListener("keagent:sse-state", sseState);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("keagent:unauthorized", invalidate);
    window.addEventListener("keagent:check-session", resume);
    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(resumeTimer);
      window.removeEventListener("online", fullCheck);
      window.removeEventListener("focus", fullCheck);
      window.removeEventListener("keagent:sse-state", sseState);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("keagent:unauthorized", invalidate);
      window.removeEventListener("keagent:check-session", resume);
    };
  }, [monitorSession, lock, client]);
  if (checking)
    return (
      <main className="login-page login-gate">
        <div role="status" className="login-checking">
          <Spin />
          <p>
            {retrying ? "暂时无法连接登录服务，正在重试…" : "正在验证登录身份…"}
          </p>
        </div>
      </main>
    );
  if (user)
    return (
      <OwnerContext.Provider key={user.userId} value={user.userId}>
        {(retrying || calibrating) && (
          <div className="session-network-banner" role="status">
            {retrying ? "网络连接中断，正在重连…" : "正在验证登录状态…"}
          </div>
        )}
        {children ?? (
          <App
            onLogout={async () => {
              setBusy(true);
              try {
                await authRequest("logout");
              } finally {
                lock();
                setBusy(false);
              }
            }}
          />
        )}
      </OwnerContext.Provider>
    );
  return (
    <main className="login-page login-gate">
      <section className="login-panel" aria-labelledby="login-title">
        <header>
          <span className="login-brand-badge">
            <Sparkles size={13} aria-hidden="true" />
            AI 房产创作引擎
          </span>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 12,
              margin: "6px 0 4px",
            }}
          >
            <img
              className="brand-img-light"
              src="./brand-lockup.png"
              alt="温度家"
              style={{ height: 42, width: "auto", objectFit: "contain" }}
            />
            <img
              className="brand-img-dark"
              src="./brand-lockup-light.png"
              alt="温度家"
              style={{ height: 42, width: "auto", objectFit: "contain" }}
            />
          </div>
          <h1 id="login-title">登录 温度家</h1>
          <p>一站式 VR 选镜、封面预演、AI 剪辑与多平台分发工作台。</p>
        </header>
        {error && (
          <>
            <Alert type="error" title={error} style={{ marginBottom: 16 }} />
            {window.desktop && (
              <Button
                onClick={() =>
                  void window
                    .desktop!.request("diagnostics.login-export", [])
                    .catch(() => setError("登录诊断导出失败，请重试"))
                }
              >
                导出本次登录诊断
              </Button>
            )}
          </>
        )}
        <Segmented
          block
          aria-label="登录方式"
          value={mobile ? "短信验证码登录" : "密码登录"}
          options={["密码登录", "短信验证码登录"]}
          onChange={(v) => {
            setMobile(v === "短信验证码登录");
            setError("");
          }}
          style={{ marginBottom: 16 }}
        />
        {mobile ? (
          <PhoneVerification
            purpose="login"
            onDone={() => {
              client.clear();
              setRetrying(false);
              setChecking(true);
              setError("");
            }}
          />
        ) : (
          <Form
            layout="vertical"
            onFinish={async (values) => {
              setBusy(true);
              setError("");
              try {
                await authRequest("login", [values]);
                client.clear();
                setRetrying(false);
                setChecking(true);
              } catch (e) {
                setError(e instanceof Error ? e.message : "登录失败");
              } finally {
                setBusy(false);
              }
            }}
          >
            <Form.Item
              name="email"
              label="手机号或邮箱"
              rules={[
                {
                  required: true,
                  whitespace: true,
                  message: "请输入手机号或邮箱",
                },
              ]}
            >
              <Input
                placeholder="请输入手机号或邮箱"
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
              />
            </Form.Item>
            <Form.Item
              name="password"
              label="密码"
              rules={[{ required: true }]}
            >
              <Input.Password autoComplete="current-password" />
            </Form.Item>
            <Button
              type="link"
              size="small"
              onClick={() => {
                setError("");
                setMobile(true);
              }}
              style={{ paddingInline: 0, marginBottom: 12 }}
            >
              忘记密码？使用已绑定的手机号
            </Button>
            <Button type="primary" htmlType="submit" loading={busy} block>
              登录
            </Button>
          </Form>
        )}
      </section>
    </main>
  );
}
