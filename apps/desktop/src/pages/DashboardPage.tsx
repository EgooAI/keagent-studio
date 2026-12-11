import { useContext, useState } from "react";
import { App, Button, Empty } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isLive } from "@keagent/api-client";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  House,
  Megaphone,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { stageLabels } from "@keagent/shared-types";
import { StatusTag, formatPrice } from "../components/common";
import {
  factoryRequest,
  phaseLabel,
  type FactoryList,
} from "../components/factoryClient";
import { FactoryPhaseTag } from "../components/FactoryResult";
import {
  announcementsQueryKey,
  fetchNotices,
  isActiveUnread,
  openAnnouncementsCenter,
} from "../lib/announcements";
import { douyinApi, douyinDesktop } from "../lib/douyin";
import { OwnerContext } from "../lib/owner";
import { hasDesktopPush } from "../lib/desktopEvents";
import { theaterProgress } from "../lib/productionResults";
import { useQuickFetchPropertyVr } from "../lib/quickFetchPropertyVr";
import { imageProgressText } from "../lib/beikeMaterials";
import { readDraft } from "../lib/studioDraft";
import { useWorkspace } from "../lib/workspace";
import "./DashboardPage.css";

type BeikeAccountRecord = {
  loggedIn: boolean | null;
  accountName?: string | null;
  checkedAt: string;
  verificationRequired?: boolean;
};

function getTimeGreeting() {
  const hour = new Date().getHours();
  if (hour < 11) return "早安";
  if (hour < 14) return "午安";
  if (hour < 18) return "下午好";
  return "晚上好";
}

function TaskCover({ image }: { image: string }) {
  return (
    <span className="dashboard-cover" aria-hidden="true">
      <House size={20} />
      {image && (
        <img
          key={image}
          src={image}
          alt=""
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      )}
    </span>
  );
}

export default function DashboardPage() {
  const { data } = useWorkspace();
  const owner = useContext(OwnerContext);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const isDesktop = !!window.desktop;
  const { fetchingId, fetchVrForProperty, imageProgress } =
    useQuickFetchPropertyVr();
  const [dismissedNoticeId, setDismissedNoticeId] = useState("");
  const [connectingPlatform, setConnectingPlatform] = useState<
    "beike" | "channels" | null
  >(null);

  const notices = useQuery({
    queryKey: announcementsQueryKey(owner),
    queryFn: fetchNotices,
    enabled: isLive,
    staleTime: 30_000,
    retry: false,
  });

  const socialAccounts = useQuery({
    queryKey: ["douyin", "accounts"],
    queryFn: douyinApi.accounts,
    enabled: isLive,
    staleTime: 20_000,
    retry: false,
  });

  const beikeRecord = useQuery({
    queryKey: ["beike-account-record"],
    queryFn: () =>
      window.desktop!.request(
        "beikeBrowser.record",
      ) as Promise<BeikeAccountRecord | null>,
    enabled: isLive && isDesktop,
    staleTime: 30_000,
    retry: false,
  });

  const factoryList = useQuery({
    queryKey: ["dashboard-factory-summary"],
    queryFn: () => factoryRequest<FactoryList>("list", { page: 1 }),
    enabled: isDesktop,
    refetchInterval: (query) => {
      if (hasDesktopPush()) return false;
      const counts = query.state.data?.counts;
      const active =
        (counts?.preparing || 0) +
        (counts?.queued || 0) +
        (counts?.running || 0);
      return active > 0 ? 2500 : 15_000;
    },
    retry: false,
  });

  if (!data) return null;

  const activeUnreadNotices = (notices.data ?? []).filter((n) =>
    isActiveUnread(n),
  );
  const latestUnreadNotice = activeUnreadNotices[0];
  const showNoticeBanner =
    isLive &&
    !!latestUnreadNotice &&
    latestUnreadNotice.id !== dismissedNoticeId;

  const factoryCounts = factoryList.data?.counts;
  const factoryRows = factoryList.data?.rows ?? [];
  const pendingReviewCount = isDesktop
    ? (factoryCounts?.review ?? 0)
    : data.tasks.filter((task) => task.status === "awaiting_review").length;
  const activeCount = isDesktop
    ? (factoryCounts?.preparing ?? 0) +
      (factoryCounts?.queued ?? 0) +
      (factoryCounts?.running ?? 0)
    : data.tasks.filter(
        (task) => task.status === "running" || task.status === "queued",
      ).length;
  const finishedCount = isDesktop
    ? (factoryCounts?.done ?? 0) + (factoryCounts?.archived ?? 0)
    : data.tasks.filter((task) => task.status === "succeeded").length;

  const channelsAccount = socialAccounts.data?.items.find(
    (a) => a.platform === "channels" && !a.unboundAt,
  );
  const channelsReady = channelsAccount?.loginStatus === "logged_in";
  const beikeReady = beikeRecord.data?.loggedIn === true;

  const realProperties = data.properties.filter((p) => !p.sample);
  const sampleProperty = data.properties.find((p) => p.sample);
  const showcaseProperty =
    realProperties.find((p) => p.image) || data.properties.find((p) => p.image);
  const showcaseImage = showcaseProperty?.image || "./media/interior-1.jpg";
  const showcaseCommunity =
    showcaseProperty?.community || showcaseProperty?.title || "阳光宽厅样板房";
  const showcaseSelling =
    showcaseProperty?.sellingPoints?.[0] ||
    showcaseProperty?.layout ||
    "实景自动运镜";

  const savedDraft = isDesktop ? readDraft(owner) : undefined;
  const draftPropertyIds = savedDraft?.propertyIds ?? [];
  const draftFirstProp = draftPropertyIds.length
    ? data.properties.find((p) => p.id === draftPropertyIds[0])
    : undefined;
  const draftShotCount =
    draftFirstProp && savedDraft?.sceneIdsByProperty
      ? (savedDraft.sceneIdsByProperty[draftFirstProp.id]?.length ?? 0)
      : 0;

  const showNewbieLaunchpad =
    isLive &&
    isDesktop &&
    (!channelsReady || !beikeReady || realProperties.length === 0);
  const completedSetupSteps =
    (beikeReady ? 1 : 0) +
    (channelsReady ? 1 : 0) +
    (realProperties.length > 0 ? 1 : 0);

  const desktopTodos = factoryRows
    .filter(
      (row) =>
        row.phase === "review" ||
        row.phase === "done" ||
        row.phase === "archived",
    )
    .slice(0, 5);
  const desktopTodoIds = new Set(desktopTodos.map((row) => row.id));
  const recentDesktopRows = factoryRows
    .filter((row) => !desktopTodoIds.has(row.id))
    .slice(0, 5);
  const demoPending = data.tasks.filter(
    (task) => task.status === "awaiting_review",
  );
  const demoUnpublished = data.tasks
    .filter((task) => task.status === "succeeded")
    .filter(
      (task) =>
        !data.publishTasks.some((item) => item.productionTaskId === task.id),
    );
  const demoTodos = [...demoPending, ...demoUnpublished].slice(0, 4);
  const demoTodoIds = new Set(demoTodos.map((task) => task.id));
  const demoRecent = [...data.tasks]
    .filter((task) => !demoTodoIds.has(task.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);
  const propertyImages = new Map(
    data.properties.map((property) => [property.id, property.image]),
  );

  async function quickConnectBeike() {
    if (!window.desktop || connectingPlatform) return;
    setConnectingPlatform("beike");
    try {
      await window.desktop.request("beikeBrowser.login", [
        { operationId: crypto.randomUUID() },
      ]);
      await queryClient.invalidateQueries({
        queryKey: ["beike-account-record"],
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : "贝壳登录未完成";
      if (!/关闭|已结束|AbortError/.test(text)) void message.warning(text);
    } finally {
      setConnectingPlatform(null);
    }
  }

  async function quickConnectChannels() {
    if (!window.desktop || connectingPlatform) {
      navigate("/settings/platforms");
      return;
    }
    setConnectingPlatform("channels");
    try {
      if (channelsAccount) {
        await douyinDesktop("account.open", {
          accountId: channelsAccount.id,
          platform: "channels",
        });
      } else {
        await douyinDesktop("account.add", {
          accountId: "",
          platform: "channels",
        });
      }
      await queryClient.invalidateQueries({ queryKey: ["douyin"] });
    } catch {
      navigate("/settings/platforms");
    } finally {
      setConnectingPlatform(null);
    }
  }

  const connectionLine = !isLive
    ? `${data.profile.name}的创作空间 · 把 3D 实景一键化作带本人嗓音的竖屏带看短片`
    : [
        channelsReady
          ? `微信视频号「${channelsAccount?.name || "已绑定"}」在线`
          : "微信视频号待扫码连接",
        isDesktop
          ? beikeReady
            ? "贝壳找房已连接"
            : "贝壳找房待登录"
          : "桌面端支持 3D 实景合成",
      ].join(" · ");

  return (
    <div className="studio-index-page creator-dashboard flagship-dashboard">
      {showNoticeBanner && latestUnreadNotice && (
        <div
          className="dashboard-notice-banner"
          role="region"
          aria-label="最新未读公告"
        >
          <button
            type="button"
            className="dashboard-notice-main"
            onClick={() => openAnnouncementsCenter(latestUnreadNotice.id)}
          >
            <span className="dashboard-notice-badge">
              <Megaphone size={12} aria-hidden="true" />
              新公告
            </span>
            <span
              className="dashboard-notice-title"
              title={latestUnreadNotice.title}
            >
              {latestUnreadNotice.title}
            </span>
            {activeUnreadNotices.length > 1 && (
              <span className="dashboard-notice-more">
                另有 {activeUnreadNotices.length - 1} 条未读
              </span>
            )}
          </button>
          <div className="dashboard-notice-actions">
            <Button
              size="small"
              type="link"
              onClick={() => openAnnouncementsCenter(latestUnreadNotice.id)}
            >
              立即查看 <ArrowRight size={13} aria-hidden="true" />
            </Button>
            <Button
              size="small"
              type="text"
              aria-label="暂时收起公告提醒"
              icon={<X size={14} />}
              onClick={() => setDismissedNoticeId(latestUnreadNotice.id)}
            />
          </div>
        </div>
      )}

      {/* 旗舰顶部：左流光白昼主控台 × 右曜石 3D 空间双层悬浮展台 */}
      <section
        className="flagship-hero-stage flagship-glass"
        aria-labelledby="command-hero-title"
      >
        <div className="flagship-hero-copy">
          <div>
            <h1 id="command-hero-title">
              {getTimeGreeting()}，{data.profile.name}
            </h1>
            <p className="flagship-hero-sub">{connectionLine}</p>
          </div>

          <div className="flagship-hero-metrics" aria-label="创作概览">
            <Link to="/properties" className="flagship-metric-item">
              <strong>{data.properties.length}</strong>
              <span>套房源画册</span>
            </Link>
            <span className="flagship-metric-sep" aria-hidden="true" />
            <Link
              to="/publish?tab=production&status=review"
              className="flagship-metric-item is-accent"
            >
              <strong>{pendingReviewCount}</strong>
              <span>条待审阅文稿</span>
            </Link>
            <span className="flagship-metric-sep" aria-hidden="true" />
            <Link
              to="/publish?tab=artifacts"
              className="flagship-metric-item is-emerald"
            >
              <strong>{finishedCount}</strong>
              <span>部已合成成片</span>
            </Link>
            {activeCount > 0 && (
              <>
                <span className="flagship-metric-sep" aria-hidden="true" />
                <Link
                  to="/publish?tab=production&status=running"
                  className="flagship-metric-item"
                >
                  <strong>{activeCount}</strong>
                  <span>条正在合成</span>
                </Link>
              </>
            )}
          </div>

          <div className="flagship-hero-actions">
            <Button
              data-diag="ui.DashboardPage.启动视频创作"
              type="primary"
              size="large"
              icon={<Sparkles size={16} />}
              onClick={() => navigate("/studio/create")}
            >
              开始创作房源短片
            </Button>
            <Button
              data-diag="ui.DashboardPage.导入房源"
              size="large"
              icon={<Upload size={15} />}
              onClick={() => navigate("/properties?import=1")}
            >
              导入房源
            </Button>
            {draftFirstProp && (
              <Button
                size="large"
                className="flagship-draft-resume-btn"
                onClick={() => navigate("/studio")}
              >
                继续草稿（
                {draftFirstProp.community || draftFirstProp.title}
                {draftShotCount > 0
                  ? draftShotCount >= 6
                    ? ` 已选 ${draftShotCount} 幕`
                    : ` ${draftShotCount}/6 幕`
                  : ""}
                ）→
              </Button>
            )}
          </div>
        </div>

        {/* 右侧：曜石黑 3D 空间双层悬浮展台 */}
        <div className="obsidian-pod flagship-showcase-pod" aria-hidden="true">
          <div className="showcase-3d-stage">
            <div className="showcase-vr-card">
              <img src={showcaseImage} alt="" />
              <div className="showcase-vr-shade" />
              <span className="showcase-vr-tag">360° 全屋实景自动运镜</span>
              <span className="showcase-vr-room">
                {showcaseCommunity} · 实景空间
              </span>
            </div>

            <div className="showcase-phone-card">
              <img src={showcaseImage} alt="" />
              <div className="showcase-phone-shade" />
              <div className="showcase-phone-titles">
                <div className="showcase-pt-1">{showcaseCommunity}</div>
                <div className="showcase-pt-2">{showcaseSelling}</div>
              </div>
              <div className="showcase-phone-foot">
                <span>▶ 00:24</span>
                <span>9:16</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 纯新手首次启航：三步就绪清单（未连接贝壳/视频号或零真实房源时自动置顶呈现） */}
      {showNewbieLaunchpad && (
        <section
          className="panel flagship-glass flagship-launchpad"
          aria-labelledby="launchpad-title"
        >
          <div className="flagship-launchpad-head">
            <div>
              <h2 id="launchpad-title">首次启航 · 三步就绪清单</h2>
              <p className="muted">
                大约只需 2
                分钟，连接一次后每天导房拉取实景与发微信视频号都会自动完成。
              </p>
            </div>
            <span className="flagship-launchpad-progress">
              当前进度 {completedSetupSteps} / 3
            </span>
          </div>

          <div className="flagship-launchpad-grid">
            <div
              className={`launchpad-step-card${!beikeReady ? " is-current" : " is-done"}`}
            >
              <div>
                <div className="launchpad-step-top">
                  <span className="launchpad-step-num">
                    {beikeReady ? <Check size={15} /> : "1"}
                  </span>
                  <span
                    className={
                      beikeReady ? "launchpad-state-ok" : "launchpad-state-wait"
                    }
                  >
                    {beikeReady ? "贝壳找房已登录" : "待登录"}
                  </span>
                </div>
                <h3>1. 连接贝壳找房</h3>
                <p className="muted">
                  用于按商圈小区或房源号导入资料，并在后台自动下载全屋 3D
                  实景画面。
                </p>
              </div>
              <Button
                type={beikeReady ? "default" : "primary"}
                loading={connectingPlatform === "beike"}
                block
                onClick={() =>
                  beikeReady
                    ? navigate("/settings/platforms")
                    : void quickConnectBeike()
                }
              >
                {beikeReady ? "查看连接状态" : "登录贝壳找房账号"}
              </Button>
            </div>

            <div
              className={`launchpad-step-card${beikeReady && !channelsReady ? " is-current" : channelsReady ? " is-done" : ""}`}
            >
              <div>
                <div className="launchpad-step-top">
                  <span className="launchpad-step-num">
                    {channelsReady ? <Check size={15} /> : "2"}
                  </span>
                  <span
                    className={
                      channelsReady
                        ? "launchpad-state-ok"
                        : "launchpad-state-wait"
                    }
                  >
                    {channelsReady
                      ? `已连接：${channelsAccount?.name || "视频号"}`
                      : "待扫码绑定"}
                  </span>
                </div>
                <h3>2. 扫码连接微信视频号</h3>
                <p className="muted">
                  拿出手机微信扫一扫即可完成绑定，成片做好后可一键直发或整点定时排期。
                </p>
              </div>
              <Button
                type={!channelsReady ? "primary" : "default"}
                loading={connectingPlatform === "channels"}
                block
                onClick={() => void quickConnectChannels()}
              >
                {channelsReady ? "管理视频号连接" : "用手机微信扫码连接"}
              </Button>
            </div>

            <div
              className={`launchpad-step-card${beikeReady && channelsReady && realProperties.length === 0 ? " is-current" : realProperties.length > 0 ? " is-done" : ""}`}
            >
              <div>
                <div className="launchpad-step-top">
                  <span className="launchpad-step-num">
                    {realProperties.length > 0 ? <Check size={15} /> : "3"}
                  </span>
                  <span className="muted" style={{ fontSize: 13 }}>
                    {realProperties.length > 0
                      ? `已入库 ${realProperties.length} 套`
                      : "支持 0 积分试拍"}
                  </span>
                </div>
                <h3>3. 导入首套好房出片</h3>
                <p className="muted">
                  从贝壳导入在售房源；若想先熟悉手感，也可先用内置样板房免费试拍一条。
                </p>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <Button
                  type={
                    beikeReady && channelsReady && realProperties.length === 0
                      ? "primary"
                      : "default"
                  }
                  style={{ flex: 1 }}
                  onClick={() => navigate("/properties?import=1")}
                >
                  导入贝壳房源
                </Button>
                {sampleProperty && (
                  <Button
                    style={{ flex: 1 }}
                    onClick={() =>
                      navigate(
                        `/studio?propertyId=${encodeURIComponent(sampleProperty.id)}`,
                      )
                    }
                  >
                    免费试拍样板房
                  </Button>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 下方左右双栏真实工作区：左「待你审阅与发布」 × 右「房源画册近况」 */}
      <div className="flagship-dashboard-split">
        <section
          className="panel flagship-glass dashboard-card"
          aria-labelledby="dashboard-todos-title"
        >
          <div className="flagship-panel-head">
            <h2 id="dashboard-todos-title">待你审阅与发布</h2>
            <span className="muted">
              {pendingReviewCount} 条待审阅文稿 · {activeCount} 条合成中
            </span>
          </div>

          {isDesktop ? (
            desktopTodos.length ? (
              <ul className="flagship-todo-list">
                {desktopTodos.map((row) => {
                  const review = row.phase === "review";
                  const target = review
                    ? `/studio?taskId=${encodeURIComponent(row.id)}&from=publish&review=1`
                    : row.artifactId
                      ? `/publish/${row.artifactId}`
                      : `/studio?taskId=${encodeURIComponent(row.id)}&from=publish`;
                  return (
                    <li
                      key={row.id}
                      className={`flagship-todo-item${review ? " is-review" : ""}`}
                    >
                      <div className="flagship-todo-left">
                        <TaskCover
                          image={propertyImages.get(row.propertyId) || ""}
                        />
                        <div className="flagship-todo-copy">
                          <strong>{row.propertyTitle}</strong>
                          <span className={review ? "is-amber" : "is-emerald"}>
                            {review
                              ? `${row.templateName} · 封面题字与讲房解说词已就绪，核对无误即可合成短片`
                              : `${row.templateName} · 高清成片已就绪，可预览并发往微信视频号`}
                          </span>
                        </div>
                      </div>
                      <Button
                        type={review ? "primary" : "default"}
                        size="small"
                        onClick={() => navigate(target)}
                      >
                        {review ? "去审阅文稿 →" : "预览并发视频号 →"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="dashboard-empty">
                <h3>当前没有待审阅或待发的任务</h3>
                <p>
                  可以直接开始创作下一条房源短片，或先到房源画册导入新房源。
                </p>
              </div>
            )
          ) : demoTodos.length ? (
            <ul className="flagship-todo-list">
              {demoTodos.map((task) => {
                const review = task.status === "awaiting_review";
                const target = review
                  ? `/studio/tasks/${task.id}/review`
                  : `/publish/${task.id}`;
                return (
                  <li
                    key={task.id}
                    className={`flagship-todo-item${review ? " is-review" : ""}`}
                  >
                    <div className="flagship-todo-left">
                      <TaskCover image={task.propertySnapshot.image} />
                      <div className="flagship-todo-copy">
                        <strong>{task.propertySnapshot.community}</strong>
                        <span className={review ? "is-amber" : "is-emerald"}>
                          {review
                            ? "封面与讲房文稿待确认，核对无误后继续合成"
                            : "成片已就绪，可以预览并安排发布"}
                        </span>
                      </div>
                    </div>
                    <Button
                      type={review ? "primary" : "default"}
                      size="small"
                      onClick={() => navigate(target)}
                    >
                      {review ? "去审阅文稿 →" : "查看成片 →"}
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="dashboard-empty">
              <h3>当前没有待处理事项</h3>
              <p>可以导入新房源，或开始创作下一批房源短片。</p>
            </div>
          )}
        </section>

        <aside
          className="panel flagship-glass dashboard-card"
          aria-labelledby="dashboard-album-title"
        >
          <div className="flagship-panel-head">
            <h2 id="dashboard-album-title">房源画册近况</h2>
            <Link className="dashboard-action" to="/properties">
              查看全部 {data.properties.length} 套{" "}
              <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
          </div>

          {data.properties.length ? (
            <ul className="flagship-property-mini-list">
              {data.properties.slice(0, 4).map((p) => {
                const ready =
                  (p.importStatus === "ready" || p.sample) &&
                  !imageProgress?.[p.id] &&
                  fetchingId !== p.id;
                const importing =
                  p.importStatus === "importing" || fetchingId === p.id;
                return (
                  <li key={p.id} className="flagship-property-mini-item">
                    <div style={{ minWidth: 0 }}>
                      <div className="flagship-prop-mini-title">
                        <Link to={`/properties/${p.id}`}>
                          <strong>{p.community || p.title}</strong>
                        </Link>
                        {p.priceCents > 0 && (
                          <span className="flagship-prop-mini-price">
                            {formatPrice(p.priceCents)}
                          </span>
                        )}
                      </div>
                      <div className="flagship-prop-mini-meta">
                        {[p.layout, p.areaSqm > 0 ? `${p.areaSqm}㎡` : ""]
                          .filter(Boolean)
                          .join(" · ")}
                        {(p.layout || p.areaSqm > 0) && " · "}
                        <span
                          className={
                            ready
                              ? "is-emerald"
                              : importing
                                ? "is-accent"
                                : "is-amber"
                          }
                        >
                          {p.sample
                            ? "内置样板实景就绪"
                            : ready
                              ? "3D 实景已就绪"
                              : importing
                                ? p.importStatus === "importing"
                                  ? "正在后台拉取实景…"
                                  : "正在获取房源素材…"
                                : "缺少 3D 实景"}
                        </span>
                      </div>
                      {imageProgress?.[p.id] && (
                        <small role="status">
                          {imageProgressText(imageProgress[p.id])}
                        </small>
                      )}
                    </div>

                    {ready ? (
                      <Button
                        size="small"
                        onClick={() =>
                          navigate(
                            `/studio?propertyId=${encodeURIComponent(p.id)}`,
                          )
                        }
                      >
                        去拍短片
                      </Button>
                    ) : (
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        loading={importing || !!imageProgress?.[p.id]}
                        onClick={() => void fetchVrForProperty(p)}
                      >
                        {importing || imageProgress?.[p.id]
                          ? "获取中"
                          : "获取房源素材"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="dashboard-empty">
              <h3>房源画册还是空的</h3>
              <p>从贝壳导入一套房源即可自动准备全屋 3D 实景画面。</p>
              <Button
                type="primary"
                onClick={() => navigate("/properties?import=1")}
              >
                从贝壳导入房源
              </Button>
            </div>
          )}
        </aside>
      </div>

      {/* 最近创作记录（自动排除上方待办区已有条目，避免同屏重复显示） */}
      {(isDesktop ? recentDesktopRows.length > 0 : demoRecent.length > 0) && (
        <section
          className="panel flagship-glass dashboard-card dashboard-recent"
          aria-labelledby="dashboard-recent-title"
        >
          <header>
            <h2 id="dashboard-recent-title">最近创作动态</h2>
            <Link className="dashboard-action" to="/publish?tab=production">
              查看全部制作进度 <ArrowUpRight aria-hidden="true" size={16} />
            </Link>
          </header>
          {isDesktop ? (
            <div
              className="dashboard-table-scroll"
              tabIndex={0}
              role="region"
              aria-labelledby="dashboard-recent-title"
            >
              <table
                className="dashboard-table"
                aria-labelledby="dashboard-recent-title"
              >
                <thead>
                  <tr>
                    <th scope="col">房源</th>
                    <th scope="col">成片风格</th>
                    <th scope="col">当前进度</th>
                    <th scope="col">状态</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {recentDesktopRows.map((row) => {
                    const rowTarget =
                      row.artifactId &&
                      (row.phase === "done" || row.phase === "archived")
                        ? `/publish/${row.artifactId}`
                        : `/studio?taskId=${encodeURIComponent(row.id)}&from=publish${row.phase === "review" ? "&review=1" : ""}`;
                    return (
                      <tr key={row.id}>
                        <td>
                          <Link
                            className="dashboard-property-link"
                            title={row.propertyTitle}
                            to={rowTarget}
                          >
                            <TaskCover
                              image={propertyImages.get(row.propertyId) || ""}
                            />
                            <span className="dashboard-task-copy">
                              <strong>{row.propertyTitle}</strong>
                              <span>
                                {row.propertyNumber
                                  ? `房源号 ${row.propertyNumber}`
                                  : row.templateVersion || "标准短片"}
                              </span>
                            </span>
                          </Link>
                        </td>
                        <td title={row.templateName}>{row.templateName}</td>
                        <td>
                          {row.phase === "running"
                            ? `正在合成 ${theaterProgress(row)}%`
                            : phaseLabel[row.phase]}
                        </td>
                        <td>
                          <FactoryPhaseTag phase={row.phase} />
                        </td>
                        <td>
                          <Link className="dashboard-action" to={rowTarget}>
                            {row.phase === "review"
                              ? "去审阅文稿"
                              : row.phase === "running"
                                ? "查看进度"
                                : row.phase === "done" ||
                                    row.phase === "archived"
                                  ? "查看成片"
                                  : "查看详情"}
                            <ArrowUpRight aria-hidden="true" size={15} />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div
              className="dashboard-table-scroll"
              tabIndex={0}
              role="region"
              aria-labelledby="dashboard-recent-title"
            >
              <table
                className="dashboard-table"
                aria-labelledby="dashboard-recent-title"
              >
                <thead>
                  <tr>
                    <th scope="col">房源</th>
                    <th scope="col">成片风格</th>
                    <th scope="col">当前阶段</th>
                    <th scope="col">状态</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {demoRecent.map((task) => (
                    <tr key={task.id}>
                      <td>
                        <Link
                          className="dashboard-property-link"
                          to={`/studio/tasks/${task.id}`}
                        >
                          <TaskCover image={task.propertySnapshot.image} />
                          <span className="dashboard-task-copy">
                            <strong>{task.propertySnapshot.community}</strong>
                            <span>
                              {task.propertySnapshot.layout} ·{" "}
                              {task.propertySnapshot.areaSqm} ㎡
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td>
                        {task.configSnapshot.videoMode === "avatar"
                          ? "真人片头 + 实景"
                          : "实景漫游讲房"}
                      </td>
                      <td>{stageLabels[task.stage]}</td>
                      <td>
                        <StatusTag status={task.status} />
                      </td>
                      <td>
                        <Link
                          className="dashboard-action"
                          to={
                            task.status === "succeeded"
                              ? `/publish/${task.id}`
                              : `/studio/tasks/${task.id}`
                          }
                        >
                          {task.status === "awaiting_review"
                            ? "去审阅文稿"
                            : task.status === "succeeded"
                              ? "查看成片"
                              : "查看任务"}
                          <ArrowUpRight aria-hidden="true" size={15} />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
