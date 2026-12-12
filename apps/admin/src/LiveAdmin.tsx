import Portal from "./Portal";
import { AccountGovernance } from "./AccountGovernance";
import { ChannelFinancePage } from "./Settlements";
import { PartnersPage, OrdersPage } from "./ChannelPages";
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  Layout,
  Modal,
  Space,
  Spin,
} from "antd";
import { useQueryClient } from "@tanstack/react-query";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { Eye, LogOut, ShieldAlert } from "lucide-react";
import { AdminMenu, AdminFinder, FunctionDirectory } from "./AdminNavigation";
import { currentPage } from "./admin-navigation";
import {
  authRequest,
  serviceRequest,
  clearAccessToken,
  type SessionUser,
} from "@keagent/api-client";
import type { AdminUser, PortalMe } from "@keagent/shared-types";
import AdminUsers from "./AdminUsers";
import AdminTasks from "./AdminTasks";
import AdminPublishing from "./AdminPublishing";
import { BusinessSettings, StoreBenefits } from "./BusinessSettings";
import { Renewals } from "./Renewals";
import AdminDashboard from "./AdminDashboard";
import AdminAI from "./AdminAI";
import AdminAudit from "./AdminAudit";
import AdminCredits from "./AdminCredits";
import AdminSettings from "./AdminSettings";
import AdminMusic from "./AdminMusic";
import AdminAnnouncements from "./AdminAnnouncements";
import ResourcesPanel from "./ResourcesPanel";
import { auth, unwrap, useAdminAction, userLabel } from "./admin-api";

export default function LiveAdmin() {
  const client = useQueryClient();
  const { message } = App.useApp();
  const [portal, setPortal] = useState<PortalMe | null>(null);
  const [portalMode, setPortalMode] = useState(false);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingExit, setPendingExit] = useState<AdminUser | null>(null);
  const pendingAction = useAdminAction();
  const identity = useRef("");
  const mounted = useRef(true);
  const location = useLocation();
  const navigate = useNavigate();
  const page = currentPage(location.pathname, location.search);
  const [collapsed, setCollapsed] = useState(false);
  function clearAdminState() {
    client.clear();
    setPendingExit(null);
    Modal.destroyAll();
  }
  async function session() {
    try {
      const value = await authRequest<SessionUser>("session");
      const context = await serviceRequest<PortalMe>("/v1/portal/me");
      if (!mounted.current) return;
      const nextIdentity = `${value.userId}:${value.role}:${[context.isAdmin, ...context.roles, ...(context.managedStores || []).map((s) => s.id)].join(",")}`;
      if (identity.current !== nextIdentity) clearAdminState();
      identity.current = nextIdentity;
      setPortal(context);
      if (!context.roles.length) setPortalMode(false);
      setUser(value);
    } catch {
      if (!mounted.current) return;
      clearAdminState();
      identity.current = "";
      setPortal(null);
      setPortalMode(false);
      setUser(null);
    } finally {
      if (mounted.current) setReady(true);
    }
  }
  useEffect(() => {
    mounted.current = true;
    void session();
    const timer = setInterval(() => void session(), 15000);
    const lock = () => {
      clearAdminState();
      identity.current = "";
      setPortal(null);
      setPortalMode(false);
      setUser(null);
      clearAccessToken();
    };
    window.addEventListener("keagent:unauthorized", lock);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      window.removeEventListener("keagent:unauthorized", lock);
    };
  }, [client]);
  async function logout() {
    setBusy(true);
    try {
      await authRequest("logout");
      clearAdminState();
      identity.current = "";
      setPortal(null);
      setPortalMode(false);
      setUser(null);
    } catch (problem) {
      message.error(
        problem instanceof Error ? problem.message : "退出失败，请重试",
      );
    } finally {
      setBusy(false);
    }
  }
  if (!ready)
    return (
      <main className="admin-login">
        <div className="admin-login-loading">
          <Spin size="large" tip="正在验证管理员身份…" />
        </div>
      </main>
    );
  if (!user)
    return (
      <main className="admin-login">
        <section
          className="admin-login-card"
          aria-labelledby="admin-login-title"
        >
          <div className="admin-login-brand">
            <img
              className="admin-brand-mark"
              src="./keagent-icon.png"
              width="40"
              height="40"
              alt=""
            />
            <div>
              <h1 id="admin-login-title">登录 温度家管理后台</h1>
              <p className="admin-secondary">
                使用平台管理员、门店管理员、店东、区域代理或招商经理账号登录。
              </p>
            </div>
          </div>
          {error && <Alert type="error" showIcon title={error} />}
          <Form
            layout="vertical"
            requiredMark={false}
            onFinish={async (values) => {
              setBusy(true);
              setError("");
              try {
                await authRequest("login", [values]);
                await session();
              } catch (problem) {
                setError(
                  problem instanceof Error ? problem.message : "登录失败",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <Form.Item
              name="email"
              label="邮箱"
              rules={[
                { required: true, type: "email", message: "请输入有效邮箱" },
              ]}
            >
              <Input
                size="large"
                placeholder="admin@example.com"
                autoComplete="username"
              />
            </Form.Item>
            <Form.Item
              name="password"
              label="密码"
              rules={[{ required: true, message: "请输入密码" }]}
            >
              <Input.Password
                size="large"
                placeholder="输入登录密码"
                autoComplete="current-password"
              />
            </Form.Item>
            <Button
              type="primary"
              htmlType="submit"
              size="large"
              loading={busy}
              block
            >
              登录
            </Button>
          </Form>
        </section>
      </main>
    );
  const managedStore = portal?.managedStores?.[0];
  if (
    portal &&
    portal.roles.length &&
    ((!portal.isAdmin && !managedStore) || portalMode)
  )
    return (
      <Portal
        key={user.userId}
        user={user}
        me={portal}
        logout={() => void logout()}
        onReturnAdmin={
          portal.isAdmin || managedStore
            ? () => {
                setPortalMode(false);
                navigate("/admin/dashboard");
              }
            : undefined
        }
      />
    );
  if (managedStore && !portal?.isAdmin)
    return (
      <main className="admin-content">
        <header className="admin-page-head">
          <div>
            <h1>{managedStore.name}</h1>
            <p>门店管理 · {user.name}</p>
          </div>
          <Space>
            {!!portal?.roles.length && (
              <Button onClick={() => setPortalMode(true)}>切换渠道视角</Button>
            )}
            <Button onClick={() => void logout()}>退出登录</Button>
          </Space>
        </header>
        <AccountGovernance
          key={managedStore.id}
          currentId={user.userId}
          store={managedStore}
        />
      </main>
    );
  if (!portal?.isAdmin)
    return (
      <main className="admin-login">
        <section
          className="admin-login-card admin-denied-card"
          aria-labelledby="admin-denied-title"
        >
          <div className="admin-denied-icon" aria-hidden="true">
            <ShieldAlert size={26} />
          </div>
          <h1 id="admin-denied-title">当前账号没有后台查看权限</h1>
          <p className="admin-denied-email">{user.email}</p>
          <p className="admin-secondary">
            仅平台管理员、门店管理员、店东、区域代理和招商经理可登录查看后台数据；普通经纪人账号请使用桌面客户端。如需开通渠道或店东查看权限，请联系平台管理员。
          </p>
          <Button
            type="primary"
            size="large"
            onClick={() => void logout()}
            loading={busy}
            block
          >
            退出并切换账号
          </Button>
        </section>
      </main>
    );
  if (new URLSearchParams(location.search).get("appearance") === "1")
    return <Navigate replace to="/admin/settings?tab=appearance" />;

  const accountInitial = (user.name || user.email || "A")
    .trim()
    .slice(0, 1)
    .toUpperCase();

  return (
    <Layout className="admin-shell">
      <a
        href="#admin-main"
        className="admin-skip"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("admin-main")?.focus();
        }}
      >
        跳至主要内容
      </a>
      <Layout.Sider
        theme="light"
        width={224}
        breakpoint="lg"
        collapsedWidth={68}
        onCollapse={setCollapsed}
      >
        <div className="admin-sider-inner">
          <Link
            to="/admin/dashboard"
            className="admin-brand"
            aria-label="温度家 · 管理后台"
          >
            <img
              className="admin-brand-mark"
              src="./keagent-icon.png"
              width="34"
              height="34"
              alt=""
            />
            <div className="admin-brand-text">
              <img
                className="admin-brand-wordmark"
                src="./brand-wordmark.png"
                alt="温度家"
                height="20"
              />
              <small>管理后台</small>
            </div>
          </Link>
          <div className="admin-sider-menu">
            <AdminMenu page={page} collapsed={collapsed} />
          </div>
          <div className="admin-sidebar-foot">
            <span className="admin-avatar" aria-hidden="true">
              {accountInitial}
            </span>
            <div className="admin-sidebar-user">
              <strong>{user.name || "系统管理员"}</strong>
              {user.email && <span title={user.email}>{user.email}</span>}
            </div>
          </div>
        </div>
      </Layout.Sider>
      <Layout className="admin-workspace">
        <Layout.Content className="admin-content" id="admin-main" tabIndex={-1}>
          <div className="admin-nav-bar">
            <AdminFinder key={user.userId} page={page} />
            <Space wrap className="admin-account-controls">
              {portal.roles.length > 0 && (
                <Button
                  icon={<Eye size={15} />}
                  onClick={() => {
                    setPortalMode(true);
                    navigate("/portal/overview");
                  }}
                >
                  切换渠道视角
                </Button>
              )}
              <Button
                icon={<LogOut size={15} />}
                loading={busy}
                onClick={() => void logout()}
              >
                退出登录
              </Button>
            </Space>
          </div>
          <header className="admin-page-head">
            <div className="admin-page-heading">
              <h1>{page.label}</h1>
              <p>{page.description}</p>
            </div>
          </header>
          {pendingExit && (
            <Alert
              className="admin-notice"
              type="warning"
              showIcon
              title="密码已更改，但强制退出未完成"
              description={`${userLabel(pendingExit)} 的新密码已经生效，旧会话可能仍然有效。请重试强制退出，无需再次重置密码。请完成此步骤后再刷新或退出后台。`}
              action={
                <Button
                  danger
                  loading={pendingAction.busy}
                  onClick={async () => {
                    if (
                      await pendingAction.run(
                        () =>
                          unwrap(
                            auth.admin.revokeUserSessions({
                              userId: pendingExit.id,
                            }),
                          ),
                        "登录会话已撤销，密码重置处理完成",
                      )
                    )
                      setPendingExit(null);
                  }}
                >
                  重试强制退出
                </Button>
              }
            />
          )}
          <Routes>
            <Route
              path="/admin/business"
              element={<BusinessSettings key={page.href} tab={page.tab} />}
            />
            <Route path="/admin/renewals" element={<Renewals />} />
            <Route path="/admin/store-benefits" element={<StoreBenefits />} />
            <Route
              path="/admin/partners"
              element={<PartnersPage regions={page.tab === "regions"} />}
            />
            <Route
              path="/admin/stores"
              element={<Navigate replace to="/admin/users" />}
            />
            <Route
              path="/admin/orders"
              element={
                <OrdersPage key={page.href} topup={page.tab === "topup"} />
              }
            />
            <Route path="/admin/commissions" element={<ChannelFinancePage />} />
            <Route
              path="/admin/dashboard"
              element={
                <>
                  <FunctionDirectory />
                  <AdminDashboard />
                </>
              }
            />
            <Route
              path="/admin/users"
              element={
                <AdminUsers
                  currentUser={user}
                  pendingExit={pendingExit}
                  setPendingExit={(value) => {
                    if (
                      identity.current.startsWith(
                        `${user.userId}:${user.role}:`,
                      )
                    )
                      setPendingExit(value);
                  }}
                />
              }
            />
            <Route path="/admin/music" element={<AdminMusic />} />
            <Route
              path="/admin/announcements"
              element={<AdminAnnouncements />}
            />
            <Route path="/admin/resources" element={<ResourcesPanel />} />
            <Route
              path="/admin/framecraft"
              element={<Navigate replace to="/admin/resources" />}
            />
            <Route path="/admin/tasks" element={<AdminTasks />} />
            <Route path="/admin/publishing" element={<AdminPublishing />} />
            <Route
              path="/admin/douyin"
              element={<Navigate replace to="/admin/publishing" />}
            />
            <Route path="/admin/ai" element={<AdminAI />} />
            <Route path="/admin/audit" element={<AdminAudit />} />
            <Route
              path="/admin/credits"
              element={<AdminCredits key={page.href} />}
            />
            <Route
              path="/admin/devices"
              element={<Navigate replace to="/admin/users?tab=devices" />}
            />
            <Route
              path="/admin/auth-audit"
              element={<Navigate replace to="/admin/audit?tab=account" />}
            />
            <Route
              path="/admin/ai-config"
              element={<Navigate replace to="/admin/ai" />}
            />
            <Route path="/admin/settings" element={<AdminSettings />} />
            <Route
              path="*"
              element={<Navigate replace to="/admin/dashboard" />}
            />
          </Routes>
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
