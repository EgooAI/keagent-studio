import { OwnerContext } from "./lib/owner";
import { useDouyinDesktop } from "./lib/douyin";
import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useContext,
  useRef,
  type ReactNode,
} from "react";
import {
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  Alert,
  App as AntApp,
  Avatar,
  Button,
  Empty,
  Popconfirm,
  Skeleton,
} from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  ChevronRight,
  Coins,
  House,
  Mic,
  Moon,
  Send,
  Settings,
  SquarePlay,
  Sun,
  UsersRound,
} from "lucide-react";
import { demoApi, insufficientCreditsEvent, isLive } from "@keagent/api-client";
import { useThemeMode } from "@keagent/theme";
import { creditSummaryQuery } from "./lib/creditSummary";
import { useDesktopEventBridge, useSseHealthy } from "./lib/desktopEvents";
import { useExperimentalFeatures } from "./lib/experimentalFeatures";
import { useWorkspace } from "./lib/workspace";
import { DesktopBoundary } from "./DesktopBoundary";
import DouyinBrowserWorkspace from "./components/DouyinBrowserWorkspace";
import ChannelsVerification from "./components/ChannelsVerification";
import { DesktopDouyinVerificationNotice } from "./components/DouyinVerificationNotice";
import { DesktopUpdateNotice } from "./components/DesktopUpdateNotice";
import AnnouncementInbox from "./components/AnnouncementInbox";
import "./announcement.css";
import { useDesktopUpdateState } from "./components/DesktopUpdates";
import { useProductionSummary } from "./components/ProductionQueuePanel";
import { LEAD_SUBNAV_ITEMS } from "./pages/leads/navigation";
function routeLoader<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () =>
    (pending ??= load().catch((error) => {
      pending = undefined;
      throw error;
    }));
}

function prefetch(load: () => Promise<unknown>) {
  return () => {
    void load().catch(() => {});
  };
}

const loadDashboard = routeLoader(() => import("./pages/DashboardPage"));
const loadProperties = routeLoader(() => import("./pages/PropertiesPage"));
const loadStudio = routeLoader(() =>
  import("./pages/StudioPage").then((m) => ({ default: m.StudioPage })),
);
const loadPublish = routeLoader(() => import("./pages/PublishPage"));
const loadLeads = routeLoader(() => import("./pages/LeadsPage"));
const loadLeadWorkspace = routeLoader(
  () => import("./pages/leads/LeadWorkspace"),
);
const loadStyleHub = routeLoader(() => import("./pages/StyleHubPage"));
const loadSettings = routeLoader(() => import("./pages/SettingsPage"));
const prefetchDashboard = prefetch(loadDashboard);
const prefetchLeads = prefetch(isLive ? loadLeadWorkspace : loadLeads);
const prefetchStyleHub = prefetch(loadStyleHub);
const prefetchSettings = prefetch(loadSettings);

const DashboardPage = lazy(loadDashboard);
const PropertiesPage = lazy(loadProperties);
const PropertyDetailPage = lazy(() =>
  loadProperties().then((m) => ({
    default: m.PropertyDetailPage,
  })),
);
const StudioPage = lazy(loadStudio);
const BatchDetailPage = lazy(() =>
  import("./pages/ProductionPages").then((m) => ({
    default: m.BatchDetailPage,
  })),
);
const ProductionTaskPage = lazy(() =>
  import("./pages/ProductionPages").then((m) => ({
    default: m.ProductionTaskPage,
  })),
);
const DemoPublishPage = lazy(() => import("./pages/DemoPublishPage"));
const DemoPublishDetailPage = lazy(() =>
  import("./pages/DemoPublishPage").then((m) => ({
    default: m.PublishDetailPage,
  })),
);
const PublishPage = lazy(loadPublish);
const PublishDetailPage = lazy(() =>
  loadPublish().then((m) => ({ default: m.PublishDetailPage })),
);
const LeadsPage = lazy(loadLeads);
const LeadWorkspace = lazy(loadLeadWorkspace);
const StyleHubPage = lazy(loadStyleHub);
const SettingsPage = lazy(loadSettings);
const creditsPath = "/settings/credits";

const coreNavigation = [
  {
    path: "/dashboard",
    label: "工作台",
    icon: House,
    preload: prefetchDashboard,
  },
  {
    path: "/properties",
    label: "房源画册",
    icon: Building2,
    preload: prefetch(loadProperties),
  },
  {
    path: "/studio",
    label: "影像工坊",
    icon: SquarePlay,
    preload: prefetch(loadStudio),
  },
  {
    path: "/publish",
    label: "作品与发布",
    icon: Send,
    preload: prefetch(loadPublish),
  },
];

import { DiagnosticUpload } from "./components/DiagnosticUpload";
import diagnosticCatalog from "../../../services/cloud/diagnostic_catalog.json";

const DesktopUpdateBanner = memo(function DesktopUpdateBanner() {
  const { data: update } = useDesktopUpdateState(true);
  return <DesktopUpdateNotice state={update} />;
});

const SidebarSettingsLink = memo(function SidebarSettingsLink() {
  const { data: update } = useDesktopUpdateState(false);
  const location = useLocation();
  const updateBadge =
    update?.phase === "ready"
      ? "可更新"
      : update?.phase === "downloading"
        ? "下载中"
        : undefined;
  const active =
    location.pathname.startsWith("/settings") &&
    location.pathname !== creditsPath;
  return (
    <NavLink
      to={updateBadge ? "/settings/about" : "/settings"}
      onMouseEnter={prefetchSettings}
      onFocus={prefetchSettings}
      aria-label={updateBadge ? `偏好与账号，${updateBadge}` : "偏好与账号"}
      title={updateBadge ? "查看版本更新" : "偏好与账号"}
      className={() => `nav-item${active ? " active" : ""}`}
    >
      <Settings size={20} strokeWidth={1.9} aria-hidden="true" />
      <span>偏好与账号</span>
      {updateBadge && <span className="nav-count">{updateBadge}</span>}
    </NavLink>
  );
});

const SidebarWorksBadge = memo(function SidebarWorksBadge({
  demoActiveTasks,
}: {
  demoActiveTasks: number;
}) {
  const production = useProductionSummary(true);
  const publication = useDouyinDesktop(false);
  const attention =
    publication.data?.queue?.rows.filter(
      (row) =>
        row.kind !== "message" &&
        !row.reviewDeferred &&
        (row.state === "unknown" ||
          row.state === "interrupted" ||
          (row.state === "queued" &&
            ["LOGIN_REQUIRED", "VERIFICATION_REQUIRED"].includes(
              row.errorCode ?? "",
            ))),
    ).length ?? 0;
  const worksBadgeCount = production.desktop
    ? production.activeCount + attention
    : demoActiveTasks;
  return worksBadgeCount > 0 ? (
    <span className="nav-count">{worksBadgeCount}</span>
  ) : null;
});

const PublishingQueueWatcher = memo(function PublishingQueueWatcher() {
  const { message } = AntApp.useApp();
  const publication = useDouyinDesktop(true);
  const owner = useContext(OwnerContext);
  const previousQueue = useRef<
    { owner: string; states: Map<string, string>; since: number } | undefined
  >(undefined);
  useEffect(() => {
    const rows = publication.data?.queue?.rows;
    if (!rows) return;
    const previous = previousQueue.current;
    if (previous?.owner === owner) {
      const failed = rows.filter(
        (row) =>
          row.kind !== "message" &&
          row.state === "failed" &&
          previous.states.get(row.id) !== "failed" &&
          (previous.states.has(row.id) ||
            Date.parse(row.createdAt ?? "") >= previous.since),
      );
      if (failed.length)
        void message.warning({
          key: "video-queue-failure",
          content:
            failed.length === 1
              ? `《${failed[0].title}》发布失败，可在执行历史中查看原因。`
              : `${failed.length} 条视频发布失败，可在执行历史中查看原因。`,
        });
    }
    previousQueue.current = {
      owner,
      states: new Map(rows.map((row) => [row.id, row.state])),
      since: Date.now(),
    };
  }, [publication.data, owner, message]);
  return null;
});

const DesktopEventBridge = memo(function DesktopEventBridge() {
  useDesktopEventBridge();
  return null;
});

const SidebarCreditsRow = memo(function SidebarCreditsRow() {
  const healthy = useSseHealthy();
  const creditSummary = useQuery({
    ...creditSummaryQuery,
    enabled: isLive,
    refetchInterval: healthy ? false : 30_000,
  });
  const balance = creditSummary.data;
  const availableCredits =
    (balance?.purchased?.available ?? 0) + (balance?.granted?.available ?? 0);
  const formattedCredits = balance
    ? availableCredits.toLocaleString("zh-CN")
    : creditSummary.isError
      ? "暂不可用"
      : "—";
  const lowCredits = balance !== undefined && availableCredits < 200;
  return (
    <NavLink
      to={creditsPath}
      onMouseEnter={prefetchSettings}
      onFocus={prefetchSettings}
      end
      aria-label={
        balance ? `可用积分 ${formattedCredits}，积分兑换` : "积分兑换"
      }
      title={
        balance
          ? `可用积分 ${formattedCredits}，点击前往积分与兑换`
          : "查看积分与兑换"
      }
      className={({ isActive }) =>
        `flagship-credit-pod${isActive ? " active" : ""}${lowCredits ? " is-low" : ""}`
      }
    >
      <span id="sidebar-credit-balance" className="sidebar-credit-amount">
        <Coins size={14} strokeWidth={2} aria-hidden="true" />
        <span className="sidebar-credit-unit">积分</span>
        <strong>{formattedCredits}</strong>
      </span>
      <span className="credit-pod-cta">
        兑换
        <ChevronRight size={13} strokeWidth={2.1} aria-hidden="true" />
      </span>
    </NavLink>
  );
});

function WorkspacePage({ children }: { children: ReactNode }) {
  const location = useLocation();
  return (
    <DesktopBoundary
      resetKey={location.pathname + location.search}
      fallback={
        <Alert
          type="error"
          showIcon
          title="当前页面暂时无法显示"
          description="可以重新加载当前页，也可以从左侧打开其他页面。"
          action={
            <Button onClick={() => window.location.reload()}>
              重新加载当前页
            </Button>
          }
        />
      }
    >
      <Suspense fallback={<Skeleton active paragraph={{ rows: 10 }} />}>
        {children}
      </Suspense>
    </DesktopBoundary>
  );
}

export default function App({ onLogout }: { onLogout?: () => Promise<void> }) {
  const { data, error, isPending } = useWorkspace();
  const queryClient = useQueryClient();
  const location = useLocation();
  useEffect(() => {
    const [section, id] = location.pathname.split("/").filter(Boolean);
    const page =
      section === "settings"
        ? id || "account"
        : section === "properties" && id
          ? "property"
          : section === "publish" && id
            ? "film"
            : section === "studio" && id
              ? (
                  {
                    tasks: "task",
                    batches: "batch",
                    create: "create",
                  } as Record<string, string>
                )[id] || "studio"
              : section === "leads"
                ? id || "todo"
                : section;
    const action = "page_" + page;
    if (Object.hasOwn(diagnosticCatalog.ui, action))
      void window.desktop
        ?.request("diagnostics.ui", [{ action }])
        .catch(() => {});
  }, [location.pathname]);
  const socialScope = new URLSearchParams(location.search);
  const navigate = useNavigate();
  const { message } = AntApp.useApp();
  const { mode: themeMode, toggleMode } = useThemeMode();
  const { enableLeads } = useExperimentalFeatures();
  useEffect(
    () =>
      demoApi.subscribe(() => {
        void queryClient.invalidateQueries({ queryKey: ["workspace"] });
      }),
    [queryClient],
  );
  useEffect(() => {
    if (isLive) return;
    const timer = window.setInterval(() => {
      void Promise.resolve(demoApi.tick()).catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    document.querySelector(".app-main")?.scrollTo(0, 0);
  }, [location.pathname]);
  useEffect(() => {
    const onInsufficient = () => {
      void queryClient.invalidateQueries({
        queryKey: creditSummaryQuery.queryKey,
      });
      message.warning({
        key: "insufficient-credits",
        content: "积分不足，请联系管理员充值或前往积分兑换。",
        onClick: () => navigate(creditsPath),
      });
    };
    window.addEventListener(insufficientCreditsEvent, onInsufficient);
    const expired = () =>
      message.warning({
        key: "account-expired",
        content: "账号服务已到期，请联系管理员续费",
      });
    window.addEventListener("keagent:account-expired", expired);
    return () => {
      window.removeEventListener("keagent:account-expired", expired);
      window.removeEventListener(insufficientCreditsEvent, onInsufficient);
    };
  }, [message, navigate, queryClient]);
  const demoActiveTasks =
    data?.tasks.filter((t) =>
      ["queued", "running", "awaiting_review"].includes(t.status),
    ).length ?? 0;
  const profileName =
    data?.profile.name.trim() || (isLive ? "用户" : "演示经纪人");
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        跳至主要内容
      </a>
      <DesktopUpdateBanner />
      <DesktopEventBridge />
      <PublishingQueueWatcher />
      <aside className="sidebar">
        <div className="sidebar-brand-row">
          <Link
            to="/dashboard"
            className="brand"
            aria-label="温度家 工作台"
            onMouseEnter={prefetchDashboard}
            onFocus={prefetchDashboard}
          >
            <span className="brand-logo-jewel">
              <img src="./keagent-icon.png" width="36" height="36" alt="" />
            </span>
            <span>
              <strong className="brand-wordmark-slot">
                <img
                  className="brand-wordmark"
                  src={
                    themeMode === "dark"
                      ? "./brand-wordmark-light.png"
                      : "./brand-wordmark.png"
                  }
                  alt="温度家"
                  height="22"
                />
              </strong>
              <small style={{ whiteSpace: "nowrap" }}>实景 · 温暖讲房</small>
            </span>
          </Link>
          <button
            type="button"
            className="theme-toggle-btn"
            aria-label={
              themeMode === "dark"
                ? "切换到流光白昼模式"
                : "切换到全暗房深色模式"
            }
            title={
              themeMode === "dark"
                ? "切换到流光白昼模式"
                : "切换到全暗房深色模式"
            }
            onClick={toggleMode}
          >
            {themeMode === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
        <nav aria-label="主要导航">
          {coreNavigation.map(({ path, label, icon: Icon, preload }) => (
            <NavLink
              to={path}
              key={path}
              onMouseEnter={preload}
              onFocus={preload}
              aria-label={label}
              title={label}
              className={({ isActive }) =>
                `nav-item${isActive ? " active" : ""}`
              }
            >
              <Icon size={21} strokeWidth={1.9} aria-hidden="true" />
              <span>{label}</span>
              {path === "/properties" && (data?.properties.length ?? 0) > 0 && (
                <span className="nav-count">{data!.properties.length}</span>
              )}
              {path === "/publish" && (
                <SidebarWorksBadge demoActiveTasks={demoActiveTasks} />
              )}
            </NavLink>
          ))}
          <div className="nav-section-divider" aria-hidden="true" />
          <NavLink
            to="/style"
            onMouseEnter={prefetchStyleHub}
            onFocus={prefetchStyleHub}
            aria-label="声音与片头"
            title="声音与片头"
            className={({ isActive }) => `nav-item${isActive ? " active" : ""}`}
          >
            <Mic size={21} strokeWidth={1.9} aria-hidden="true" />
            <span>声音与片头</span>
          </NavLink>
          {enableLeads && (
            <NavLink
              to="/leads"
              onMouseEnter={prefetchLeads}
              onFocus={prefetchLeads}
              aria-label="AI 获客"
              title="AI 获客（内测）"
              className={({ isActive }) =>
                `nav-item${isActive ? " active" : ""}`
              }
            >
              <UsersRound size={21} strokeWidth={1.9} aria-hidden="true" />
              <span>AI 获客</span>
            </NavLink>
          )}
          {enableLeads && isLive && location.pathname.startsWith("/leads") && (
            <div className="lead-subnav">
              {LEAD_SUBNAV_ITEMS.map(({ path, label }) => {
                const search = new URLSearchParams();
                for (const key of ["platform", "accountId"])
                  if (socialScope.get(key))
                    search.set(key, socialScope.get(key)!);
                return (
                  <NavLink
                    key={path}
                    end
                    onMouseEnter={prefetchLeads}
                    onFocus={prefetchLeads}
                    to={{ pathname: path, search: search.toString() }}
                    title={label}
                  >
                    {label}
                  </NavLink>
                );
              })}
            </div>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-account-group">
            {isLive && <AnnouncementInbox />}
            {isLive && <SidebarCreditsRow />}
            <SidebarSettingsLink />
            <div className="sidebar-credit-card personal-summary">
              <button
                className="sidebar-profile"
                onMouseEnter={prefetchSettings}
                onFocus={prefetchSettings}
                type="button"
                aria-label="个人面板"
                onClick={() => navigate("/settings/account")}
              >
                <Avatar size={30} src={data?.profile.avatar} alt="个人头像">
                  {Array.from(profileName)[0]}
                </Avatar>
                <span>
                  <strong>{profileName}</strong>
                </span>
              </button>
            </div>
          </div>
        </div>
      </aside>
      <div className="app-workspace">
        <main id="main-content" className="app-main" tabIndex={-1}>
          {isLive && <ChannelsVerification />}
          {isLive && <DesktopDouyinVerificationNotice />}
          {error && isLive && location.pathname === "/settings/diagnostics" ? (
            <DiagnosticUpload />
          ) : error && !data ? (
            <div className="panel error-boundary">
              <Alert
                type="error"
                showIcon
                title={
                  isLive ? "工作区数据暂时无法读取" : "演示数据暂时无法读取"
                }
                description={error.message}
              />
              <p>
                {isLive
                  ? "请检查网络连接并重试，或查看诊断与日志。"
                  : "为保护已有草稿，系统不会自动清除数据。可先重试，或确认恢复初始演示数据。"}
              </p>
              <Button
                onClick={() =>
                  void queryClient.invalidateQueries({
                    queryKey: ["workspace"],
                  })
                }
              >
                重试读取
              </Button>{" "}
              {isLive ? (
                <Button onClick={() => navigate("/settings/diagnostics")}>
                  前往诊断与日志
                </Button>
              ) : (
                <Popconfirm
                  title="清空本浏览器的演示数据？"
                  description="房源、任务和草稿会恢复到初始演示状态。"
                  onConfirm={async () => {
                    try {
                      await demoApi.resetDemo();
                      void queryClient.invalidateQueries({
                        queryKey: ["workspace"],
                      });
                    } catch (e) {
                      message.error((e as Error).message);
                    }
                  }}
                >
                  <Button danger>重置演示</Button>
                </Popconfirm>
              )}
            </div>
          ) : isPending ? (
            <Skeleton active paragraph={{ rows: 12 }} />
          ) : (
            <WorkspacePage>
              <Routes>
                <Route index element={<Navigate to="/dashboard" replace />} />
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/properties" element={<PropertiesPage />} />
                <Route
                  path="/properties/:propertyId"
                  element={<PropertyDetailPage />}
                />
                <Route path="/studio" element={<StudioPage />} />
                <Route path="/studio/create" element={<StudioPage />} />
                {!isLive && (
                  <>
                    <Route
                      path="/studio/batches/:batchId"
                      element={<BatchDetailPage />}
                    />
                    <Route
                      path="/studio/tasks/:taskId"
                      element={<ProductionTaskPage />}
                    />
                    <Route
                      path="/studio/tasks/:taskId/review"
                      element={<ProductionTaskPage />}
                    />
                  </>
                )}
                <Route path="/publish" element={<PublishPage />} />
                {!isLive && (
                  <>
                    <Route path="/publish/demo" element={<DemoPublishPage />} />
                    <Route
                      path="/publish/demo/:productionTaskId"
                      element={<DemoPublishDetailPage />}
                    />
                  </>
                )}
                <Route
                  path="/publish/:productionTaskId"
                  element={<PublishDetailPage />}
                />
                <Route path="/style" element={<StyleHubPage />} />
                <Route
                  path="/leads"
                  element={isLive ? <LeadWorkspace /> : <LeadsPage />}
                />
                <Route
                  path="/leads/todo"
                  element={<Navigate to="/leads" replace />}
                />
                <Route
                  path="/leads/collection"
                  element={
                    <Navigate to={isLive ? "/leads/works" : "/leads"} replace />
                  }
                />
                <Route
                  path="/leads/comment-lead"
                  element={
                    <Navigate to={isLive ? "/leads/works" : "/leads"} replace />
                  }
                />
                <Route
                  path="/leads/comment-observation"
                  element={
                    <Navigate to={isLive ? "/leads/works" : "/leads"} replace />
                  }
                />
                {isLive && (
                  <Route path="/leads/:area" element={<LeadWorkspace />} />
                )}
                <Route
                  path="/settings"
                  element={<SettingsPage onLogout={onLogout} />}
                />
                <Route
                  path="/settings/overview"
                  element={<Navigate to="/settings/platforms" replace />}
                />
                <Route
                  path="/settings/voices"
                  element={<Navigate to="/style?tab=voices" replace />}
                />
                <Route
                  path="/settings/appearance"
                  element={<Navigate to="/style?tab=openings" replace />}
                />
                <Route
                  path="/settings/music"
                  element={<Navigate to="/style?tab=music" replace />}
                />
                <Route
                  path="/settings/framecraft"
                  element={
                    <Navigate to="/settings/storage?view=templates" replace />
                  }
                />
                <Route
                  path="/settings/privacy"
                  element={<Navigate to="/settings/about" replace />}
                />
                <Route
                  path="/settings/profile"
                  element={<Navigate to="/settings/account" replace />}
                />
                <Route
                  path="/settings/defaults"
                  element={<Navigate to="/settings/diagnostics" replace />}
                />
                <Route
                  path="/settings/service-status"
                  element={<Navigate to="/settings/diagnostics" replace />}
                />
                <Route
                  path="/settings/ai"
                  element={<Navigate to="/settings/diagnostics" replace />}
                />
                <Route
                  path="/settings/:section"
                  element={<SettingsPage onLogout={onLogout} />}
                />
                <Route
                  path="*"
                  element={
                    <Empty description="页面不存在">
                      <Button onClick={() => navigate("/dashboard")}>
                        返回工作台
                      </Button>
                    </Empty>
                  }
                />
              </Routes>
            </WorkspacePage>
          )}
          <footer className="app-footer">
            <span>温度家</span>
            <span>
              {isLive
                ? "房产创作工作台"
                : "前端交互演示 · 房源、生成与平台结果均为模拟"}
            </span>
          </footer>
        </main>
        {isLive && <DouyinBrowserWorkspace />}
      </div>
    </div>
  );
}
