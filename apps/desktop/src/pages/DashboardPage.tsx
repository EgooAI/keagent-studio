import { useContext, useState } from "react";
import { Button, Empty } from "antd";
import { useQuery } from "@tanstack/react-query";
import { isLive } from "@keagent/api-client";
import {
  ArrowRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Clapperboard,
  FileCheck2,
  House,
  Layers,
  Megaphone,
  Send,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { stageLabels } from "@keagent/shared-types";
import { StatusTag } from "../components/common";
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
import { OwnerContext } from "../lib/owner";
import { hasDesktopPush } from "../lib/desktopEvents";
import { theaterProgress } from "../lib/productionResults";
import { useWorkspace } from "../lib/workspace";
import "./DashboardPage.css";

function TaskCover({ image }: { image: string }) {
  return (
    <span className="dashboard-cover" aria-hidden="true">
      <House size={22} />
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
  const isDesktop = !!window.desktop;
  const [dismissedNoticeId, setDismissedNoticeId] = useState("");
  const notices = useQuery({
    queryKey: announcementsQueryKey(owner),
    queryFn: fetchNotices,
    enabled: isLive,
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
    ? (factoryCounts?.done ?? 0)
    : data.tasks.filter((task) => task.status === "succeeded").length;

  const desktopTodos = factoryRows
    .filter((row) => row.phase === "review" || row.phase === "done")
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
  const demoRecent = [...data.tasks]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 6);
  const propertyImages = new Map(
    data.properties.map((property) => [property.id, property.image]),
  );

  return (
    <div className="studio-index-page creator-dashboard">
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
      <section className="command-hero" aria-labelledby="command-hero-title">
        <div className="command-hero-top">
          <div>
            <span className="command-hero-eyebrow">
              <Sparkles size={13} aria-hidden="true" />
              温度家 · 极速创作总控台
            </span>
            <h1 id="command-hero-title">{data.profile.name}的创作空间</h1>
            <p className="command-hero-desc">
              从 VR
              选镜、封面样式预演、口播限字核对，到本机合成与多平台分发，全链路一站贯通。
            </p>
          </div>
          <div className="command-hero-actions">
            <Button
              data-diag="ui.DashboardPage.启动视频创作"
              type="primary"
              className="command-hero-cta"
              icon={<Clapperboard size={18} />}
              onClick={() => navigate("/studio/create")}
            >
              启动视频创作
            </Button>
            <Button
              data-diag="ui.DashboardPage.导入房源"
              className="command-hero-secondary"
              icon={<Upload size={16} />}
              onClick={() => navigate("/properties?import=1")}
            >
              导入房源
            </Button>
            <Button
              data-diag="ui.DashboardPage.作品与发布"
              className="command-hero-secondary"
              icon={<Send size={16} />}
              onClick={() => navigate("/publish")}
            >
              作品与发布
            </Button>
          </div>
        </div>
        <div className="command-kpi-grid">
          <Link to="/properties" className="command-kpi-card">
            <span className="command-kpi-icon is-cyan" aria-hidden="true">
              <Building2 size={20} />
            </span>
            <div>
              <small>房源资产库</small>
              <strong>{data.properties.length} 套</strong>
            </div>
          </Link>
          <Link
            to="/publish?tab=production&status=review"
            className="command-kpi-card"
          >
            <span className="command-kpi-icon is-amber" aria-hidden="true">
              <FileCheck2 size={20} />
            </span>
            <div>
              <small>待核对封面与文案</small>
              <strong>{pendingReviewCount} 条</strong>
            </div>
          </Link>
          <Link
            to="/publish?tab=production&status=running"
            className="command-kpi-card"
          >
            <span className="command-kpi-icon" aria-hidden="true">
              <Layers size={20} />
            </span>
            <div>
              <small>正在生成与渲染</small>
              <strong>{activeCount} 条</strong>
            </div>
          </Link>
          <Link to="/publish?tab=artifacts" className="command-kpi-card">
            <span className="command-kpi-icon is-emerald" aria-hidden="true">
              <CheckCircle2 size={20} />
            </span>
            <div>
              <small>已完成成片</small>
              <strong>{finishedCount} 条</strong>
            </div>
          </Link>
        </div>
      </section>

      <section className="command-quick-strip" aria-label="核心工作流快捷入口">
        <Link to="/properties?import=1" className="command-flow-card">
          <div>
            <span className="command-flow-step">第 1 步 · 素材</span>
            <strong>导入房源与 VR 全景</strong>
            <p>支持贝壳链接导入、本机 VR 全景导入与素材整理</p>
          </div>
          <ArrowRight size={18} aria-hidden="true" />
        </Link>
        <Link to="/studio/create" className="command-flow-card">
          <div>
            <span className="command-flow-step">第 2 步 · 核对与制作</span>
            <strong>选景 · 封面预览 · 统一核对</strong>
            <p>制作前预览封面效果并核对标题与口播字数，确认后再制作</p>
          </div>
          <ArrowRight size={18} aria-hidden="true" />
        </Link>
        <Link to="/publish" className="command-flow-card">
          <div>
            <span className="command-flow-step">第 3 步 · 发布与获客</span>
            <strong>成片验收与平台发布</strong>
            <p>一键发布到抖音、视频号，联动 AI 获客追踪意向评论</p>
          </div>
          <ArrowRight size={18} aria-hidden="true" />
        </Link>
      </section>

      <div className="dashboard-columns">
        <section
          className="panel dashboard-card"
          aria-labelledby="dashboard-todos-title"
        >
          <h2 id="dashboard-todos-title">待你核对与处理</h2>
          <p className="dashboard-counts">
            {pendingReviewCount} 条待制作前核对 · {activeCount} 条正在处理中
          </p>
          {isDesktop ? (
            desktopTodos.length ? (
              <ul className="dashboard-inbox">
                {desktopTodos.map((row) => {
                  const review = row.phase === "review";
                  return (
                    <li key={row.id}>
                      <Link
                        className="dashboard-inbox-link"
                        to={
                          review
                            ? `/studio?taskId=${encodeURIComponent(row.id)}&from=publish&review=1`
                            : row.artifactId
                              ? `/publish/${row.artifactId}`
                              : `/studio?taskId=${encodeURIComponent(row.id)}&from=publish`
                        }
                      >
                        <TaskCover
                          image={propertyImages.get(row.propertyId) || ""}
                        />
                        <span className="dashboard-task-copy">
                          <strong>{row.propertyTitle}</strong>
                          <span>
                            {review
                              ? `${row.templateName} · 封面与文案已就绪，核对无误即可开始制作`
                              : `${row.templateName} · 成片已完成，可验收并发布`}
                          </span>
                        </span>
                        <span className="dashboard-action">
                          {review ? "核对并开始制作" : "验收成片"}{" "}
                          <ArrowUpRight aria-hidden="true" size={16} />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="dashboard-empty">
                <h3>暂时没有待处理的视频任务</h3>
                <p>可以直接开始创作新视频，或先前往房源库导入新房源。</p>
              </div>
            )
          ) : demoTodos.length ? (
            <ul className="dashboard-inbox">
              {demoTodos.map((task) => {
                const review = task.status === "awaiting_review";
                return (
                  <li key={task.id}>
                    <Link
                      className="dashboard-inbox-link"
                      to={
                        review
                          ? `/studio/tasks/${task.id}/review`
                          : `/publish/${task.id}`
                      }
                    >
                      <TaskCover image={task.propertySnapshot.image} />
                      <span className="dashboard-task-copy">
                        <strong>{task.propertySnapshot.community}</strong>
                        <span>
                          {review
                            ? "文案待确认，核对后继续制作"
                            : "成片已完成，可以安排发布"}
                        </span>
                      </span>
                      <span className="dashboard-action">
                        {review ? "审核文案" : "查看成片"}{" "}
                        <ArrowUpRight aria-hidden="true" size={16} />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="dashboard-empty">
              <h3>当前没有待办</h3>
              <p>可以添加房源，或开始制作下一批视频。</p>
            </div>
          )}
        </section>

        <aside
          className="panel dashboard-card"
          aria-labelledby="dashboard-summary-title"
        >
          <h2 id="dashboard-summary-title">工作流状态</h2>
          <dl className="dashboard-stats">
            <div>
              <dt>本地房源</dt>
              <dd>
                <strong>{data.properties.length}</strong> 套
              </dd>
            </div>
            <div>
              <dt>渲染中 / 排队</dt>
              <dd>
                <strong>{activeCount}</strong> 条
              </dd>
            </div>
            <div>
              <dt>累计成片</dt>
              <dd>
                <strong>{finishedCount}</strong> 条
              </dd>
            </div>
          </dl>
          <div className="dashboard-library-actions">
            <Button
              data-diag="ui.DashboardPage.新建一批 AI 视频"
              type="primary"
              onClick={() => navigate("/studio/create")}
              block
            >
              新建一批 AI 视频
            </Button>
            <Link className="dashboard-action" to="/properties">
              管理房源与 VR 素材 <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
          </div>
        </aside>
      </div>

      <section
        className="panel dashboard-card dashboard-recent"
        aria-labelledby="dashboard-recent-title"
      >
        <header>
          <h2 id="dashboard-recent-title">最近生产记录</h2>
          <Link className="dashboard-action" to="/publish?tab=production">
            全部制作任务 <ArrowUpRight aria-hidden="true" size={16} />
          </Link>
        </header>
        {isDesktop ? (
          factoryRows.length ? (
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
                    <th scope="col">视频搭配</th>
                    <th scope="col">当前阶段</th>
                    <th scope="col">状态</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {factoryRows.slice(0, 6).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link
                          className="dashboard-property-link"
                          title={row.propertyTitle}
                          to={
                            row.artifactId && row.phase === "archived"
                              ? `/publish/${row.artifactId}`
                              : `/studio?taskId=${encodeURIComponent(row.id)}&from=publish${row.phase === "review" ? "&review=1" : ""}`
                          }
                        >
                          <TaskCover
                            image={propertyImages.get(row.propertyId) || ""}
                          />
                          <span className="dashboard-task-copy">
                            <strong>{row.propertyTitle}</strong>
                            <span>
                              {row.propertyNumber
                                ? `房源号 ${row.propertyNumber}`
                                : row.templateVersion || "标准任务"}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td title={row.templateName}>{row.templateName}</td>
                      <td>
                        {row.phase === "running"
                          ? `渲染进度 ${theaterProgress(row)}%`
                          : phaseLabel[row.phase]}
                      </td>
                      <td>
                        <FactoryPhaseTag phase={row.phase} />
                      </td>
                      <td>
                        <Link
                          className="dashboard-action"
                          to={
                            row.artifactId && row.phase === "archived"
                              ? `/publish/${row.artifactId}`
                              : `/studio?taskId=${encodeURIComponent(row.id)}&from=publish${row.phase === "review" ? "&review=1" : ""}`
                          }
                        >
                          {row.phase === "review"
                            ? "核对封面与文案"
                            : row.phase === "running"
                              ? "查看渲染剧场"
                              : row.phase === "done" || row.phase === "archived"
                                ? "查看成片"
                                : "查看详情"}
                          <ArrowUpRight aria-hidden="true" size={15} />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty description="还没有制作任务，点击右上角「启动视频创作」开启第一条视频" />
          )
        ) : demoRecent.length ? (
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
                  <th scope="col">视频模式</th>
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
                        ? "经纪人露脸"
                        : "纯口播"}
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
                          ? "审核文案"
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
        ) : (
          <Empty description="还没有制作任务，先创建一条视频吧" />
        )}
      </section>
    </div>
  );
}
