import { useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Input,
  Layout,
  Menu,
  Progress,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
} from "antd";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  Coins,
  LayoutDashboard,
  LogOut,
  Receipt,
  RefreshCw,
  Store,
  TrendingUp,
  Users,
  Video,
  Wallet,
} from "lucide-react";
import { serviceRequest, type SessionUser } from "@keagent/api-client";
import type {
  CommissionEventRow,
  PortalMe,
  PortalOverview,
  PortalRole,
  PortalSettlementItem,
  PortalStore,
  PortalStoreMember,
} from "@keagent/shared-types";
import { money, roles } from "./ChannelForms";
import { dateTime } from "./admin-api";
import { eventNames, EventTable } from "./ChannelPages";
import {
  ExpiryBadge,
  storeActivityColumns,
  StoreStatusTag,
} from "./StoreActivity";

function usePortal<T>(path: string, enabled = true) {
  return useQuery({
    queryKey: ["portal", path],
    enabled,
    queryFn: () => serviceRequest<T>("/v1/portal/" + path),
  });
}

interface DevelopmentItem {
  id: string;
  kind: "agent" | "store" | "personal";
  name: string;
  createdAt: string;
}

const roleDescriptions: Record<PortalRole, string> = {
  store_owner: "查看本店经营数据、员工出片与发布情况、充值分成与月度结佣。",
  agent: "查看区域名下门店活跃度、本月拓店阶梯进度、视频分润与月度结佣。",
  bd: "查看名下拓展代理/门店/个人清单、招商奖励、长期分润与月度结佣。",
};

const roleTagColors: Record<PortalRole, string> = {
  store_owner: "cyan",
  agent: "blue",
  bd: "purple",
};

const devKindMeta: Record<
  DevelopmentItem["kind"],
  { label: string; color: string }
> = {
  agent: { label: "区域代理", color: "blue" },
  store: { label: "企业门店", color: "green" },
  personal: { label: "个人账号", color: "gold" },
};

const settlementStatusMeta = (r: PortalSettlementItem) =>
  r.payoutStatus === "paid"
    ? { label: "已打款", color: "green" }
    : r.batchStatus === "draft"
      ? { label: "草稿 · 待核对", color: "blue" }
      : { label: "已锁单 · 待打款", color: "gold" };

export default function Portal({
  user,
  me,
  logout,
  onReturnAdmin,
}: {
  user: SessionUser;
  me: PortalMe;
  logout: () => void;
  onReturnAdmin?: () => void;
}) {
  const location = useLocation();
  const nav = useNavigate();
  const [picked, pick] = useState<PortalRole>(me.roles[0]);
  const view: PortalRole = me.roles.includes(picked) ? picked : me.roles[0];
  const page = location.pathname.split("/")[2] || "";
  const params = "?view=" + view;
  const [store, setStore] = useState("");
  const [month, setMonth] = useState("");
  const [eventType, setEventType] = useState("");

  const overview = usePortal<PortalOverview>(
    "overview" + params,
    page === "overview",
  );
  const stores = usePortal<PortalStore[]>(
    "stores" + params,
    page === "stores" || (page === "overview" && view !== "bd"),
  );
  const storeId = stores.data?.some((s) => s.id === store)
    ? store
    : stores.data?.[0]?.id;
  const members = usePortal<PortalStoreMember[]>(
    "store-members" + params + "&storeId=" + encodeURIComponent(storeId ?? ""),
    page === "stores" && !!storeId && view !== "bd",
  );
  const developments = usePortal<DevelopmentItem[]>(
    "developments" + params,
    view === "bd" && (page === "stores" || page === "overview"),
  );
  const commissionQuery = new URLSearchParams({ view });
  if (month) commissionQuery.set("billingMonth", month);
  if (eventType) commissionQuery.set("eventType", eventType);
  const events = usePortal<{ items: CommissionEventRow[]; totalFen: string }>(
    "commissions?" + commissionQuery.toString(),
    page === "commissions",
  );
  const settlements = usePortal<PortalSettlementItem[]>(
    "settlements" + params,
    page === "settlements",
  );

  const navMeta = [
    {
      key: "overview",
      label: "数据概览",
      icon: <LayoutDashboard size={17} />,
      description: roleDescriptions[view],
    },
    {
      key: "stores",
      label:
        view === "store_owner"
          ? "本店账号与用量"
          : view === "agent"
            ? "名下门店与账号"
            : "名下拓展与门店",
      icon: view === "store_owner" ? <Users size={17} /> : <Store size={17} />,
      description:
        view === "store_owner"
          ? "查看本店席位使用、各经纪人积分余额及出片发布统计。"
          : view === "agent"
            ? "跟踪区域内门店的活跃度预警、本月 600 条产出进度及成员明细。"
            : "查看已拓展的区域代理、企业门店与个人账号清单。",
    },
    {
      key: "commissions",
      label: "分润明细",
      icon: <Receipt size={17} />,
      description:
        "按账期与类型核对每一笔视频分润、历史充值分润、拓店/招商奖励与冲红记录。",
    },
    {
      key: "settlements",
      label: "月度结佣",
      icon: <Wallet size={17} />,
      description: "每月 25–31 日结算，可查看各账期净额、调账说明及打款状态。",
    },
  ] as const;

  const currentPage = navMeta.find((item) => item.key === page);
  if (!location.pathname.startsWith("/portal/") || !currentPage) {
    return <Navigate replace to="/portal/overview" />;
  }

  const activeQueries = [
    overview,
    stores,
    members,
    events,
    developments,
    settlements,
  ].filter((q) => q.isEnabled);
  const error = activeQueries.find((q) => q.error)?.error;
  const refreshing = activeQueries.some((q) => q.isFetching);
  const refreshAll = () => {
    for (const q of activeQueries) void q.refetch();
  };

  const accountInitial = (user.name || user.email || "U")
    .trim()
    .slice(0, 1)
    .toUpperCase();

  const ov = overview.data;
  const pendingTotalFen = ov
    ? BigInt(ov.unsettledCommissionFen || "0") +
      BigInt(ov.pendingPayoutFen || "0")
    : 0n;
  const tierThreshold = Math.max(1, ov?.tierThreshold || 5);
  const tierStores = ov?.tierStores ?? 0;
  const tierPct = Math.min(100, Math.round((tierStores / tierThreshold) * 100));

  return (
    <Layout className="admin-shell">
      <Layout.Sider
        theme="light"
        width={224}
        breakpoint="lg"
        collapsedWidth={68}
      >
        <div className="admin-sider-inner">
          <div className="admin-brand">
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
              <small>渠道数据看板</small>
            </div>
          </div>

          <div className="portal-role-box">
            {me.roles.length > 1 ? (
              <>
                <span className="portal-role-label">切换查看视角</span>
                <Select
                  style={{ width: "100%" }}
                  aria-label="查看视角"
                  value={view}
                  options={me.roles.map((v) => ({ value: v, label: roles[v] }))}
                  onChange={(v) => {
                    pick(v);
                    setStore("");
                  }}
                />
              </>
            ) : (
              <div className="portal-role-pill">
                <Tag color={roleTagColors[view]} style={{ margin: 0 }}>
                  {roles[view]}
                </Tag>
                <span>只读数据视角</span>
              </div>
            )}
          </div>

          <div className="admin-sider-menu">
            <Menu
              mode="inline"
              selectedKeys={[page]}
              items={navMeta.map(({ key, label, icon }) => ({
                key,
                label,
                icon,
                "aria-label": label,
              }))}
              onClick={({ key }) => nav("/portal/" + key)}
            />
          </div>

          <div className="admin-sidebar-foot">
            <span className="admin-avatar" aria-hidden="true">
              {accountInitial}
            </span>
            <div className="admin-sidebar-user">
              <strong>{user.name || roles[view]}</strong>
              {user.email && <span title={user.email}>{user.email}</span>}
            </div>
          </div>
        </div>
      </Layout.Sider>

      <Layout className="admin-workspace">
        <Layout.Content className="admin-content" id="admin-main" tabIndex={-1}>
          <header className="admin-page-head">
            <div className="admin-page-heading">
              <div className="portal-heading-row">
                <h1>{currentPage.label}</h1>
                <Tag color={roleTagColors[view]}>{roles[view]}</Tag>
              </div>
              <p>{currentPage.description}</p>
            </div>
            <Space wrap className="admin-account-controls">
              {onReturnAdmin && (
                <Button icon={<ArrowLeft size={15} />} onClick={onReturnAdmin}>
                  返回主管理后台
                </Button>
              )}
              <Button
                icon={<RefreshCw size={14} />}
                loading={refreshing}
                onClick={refreshAll}
              >
                刷新数据
              </Button>
              <Button icon={<LogOut size={15} />} onClick={logout}>
                退出登录
              </Button>
            </Space>
          </header>

          <Alert
            className="admin-notice"
            type="info"
            showIcon
            title="当前为只读数据视图：如需开通或停用账号、调整归属或实名充值，请联系平台管理员。"
          />

          {error && (
            <Alert
              className="admin-notice"
              type="error"
              showIcon
              title="数据加载失败"
              description={error.message}
              action={<Button onClick={refreshAll}>重试</Button>}
            />
          )}

          {page === "overview" && (
            <div className="admin-workbench-layout">
              {overview.isPending ? (
                <section className="admin-panel">
                  <Skeleton active paragraph={{ rows: 4 }} />
                </section>
              ) : ov ? (
                <>
                  <section aria-label="收益与结佣">
                    <div className="portal-section-title">收益与结佣</div>
                    <div className="admin-kpi-grid">
                      <div className="admin-kpi-card portal-kpi-card portal-kpi-primary">
                        <div className="admin-kpi-top">
                          <span className="admin-kpi-label">
                            <span className="admin-kpi-icon" aria-hidden="true">
                              <TrendingUp size={16} />
                            </span>
                            本月预估分润
                          </span>
                        </div>
                        <strong className="admin-kpi-value">
                          {money(ov.monthCommissionFen, true)}
                        </strong>
                        <span
                          className="portal-kpi-sub"
                          title="分润金额含本月入账的历史充值分润，条数仅计付费出片。"
                        >
                          视频分润 {money(ov.monthRevShareFen, true)}
                          （本月付费出片 {ov.monthPaidVideos ?? 0} 条）·
                          签约/拓店奖 {money(ov.monthSignupBonusFen, true)}
                        </span>
                      </div>

                      <div className="admin-kpi-card portal-kpi-card">
                        <div className="admin-kpi-top">
                          <span className="admin-kpi-label">
                            <span className="admin-kpi-icon" aria-hidden="true">
                              <Wallet size={16} />
                            </span>
                            待结佣总额
                          </span>
                        </div>
                        <strong className="admin-kpi-value">
                          {money(pendingTotalFen, true)}
                        </strong>
                        <span className="portal-kpi-sub">
                          待归集 {money(ov.unsettledCommissionFen, true)} ·
                          待打款 {money(ov.pendingPayoutFen, true)}
                        </span>
                      </div>

                      <div className="admin-kpi-card portal-kpi-card">
                        <div className="admin-kpi-top">
                          <span className="admin-kpi-label">
                            <span
                              className="admin-kpi-icon admin-kpi-icon-success"
                              aria-hidden="true"
                            >
                              <Coins size={16} />
                            </span>
                            累计已结佣
                          </span>
                        </div>
                        <strong
                          className="admin-kpi-value"
                          style={{ color: "var(--admin-success)" }}
                        >
                          {money(ov.paidFen, true)}
                        </strong>
                        <span className="portal-kpi-sub">
                          每月 25–31 日结佣打款
                        </span>
                      </div>

                      <div className="admin-kpi-card portal-kpi-card">
                        <div className="admin-kpi-top">
                          <span className="admin-kpi-label">
                            <span
                              className="admin-kpi-icon admin-kpi-icon-success"
                              aria-hidden="true"
                            >
                              <Receipt size={16} />
                            </span>
                            本月归属充值
                          </span>
                        </div>
                        <strong className="admin-kpi-value">
                          {money(ov.monthTopupFen, true)}
                        </strong>
                        <span className="portal-kpi-sub">
                          企业实名充值额（分润按实际付费出片结算）
                        </span>
                      </div>
                    </div>
                  </section>

                  {view === "agent" && (
                    <section className="admin-panel portal-tier-card">
                      <div
                        className="admin-section-heading"
                        style={{ marginBottom: 10 }}
                      >
                        <div>
                          <h2>本月拓店阶梯进度</h2>
                          <p className="admin-secondary">
                            自然月内第 1–{tierThreshold} 家门店 ¥1,000/店；超过{" "}
                            {tierThreshold} 家后超额部分 ¥1,499/店（超额累进）。
                          </p>
                        </div>
                        <Tag
                          color={tierStores > tierThreshold ? "green" : "blue"}
                          className="admin-num"
                        >
                          {tierStores > tierThreshold
                            ? `已达高阶（超出 ${tierStores - tierThreshold} 家）`
                            : `本月已拓 ${tierStores} / ${tierThreshold} 家`}
                        </Tag>
                      </div>
                      <Progress
                        percent={tierPct}
                        strokeColor={
                          tierStores > tierThreshold ? "#16a34a" : "#2563eb"
                        }
                        format={() => `${tierStores} / ${tierThreshold} 家`}
                      />
                    </section>
                  )}

                  <section aria-label="业务与产出概览">
                    <div className="portal-section-title">
                      {view === "bd" ? "拓展规模概览" : "业务与视频产出"}
                    </div>
                    {view === "bd" ? (
                      <div className="admin-kpi-grid">
                        <div className="admin-kpi-card portal-kpi-card">
                          <div className="admin-kpi-top">
                            <span className="admin-kpi-label">
                              <span
                                className="admin-kpi-icon"
                                aria-hidden="true"
                              >
                                <Building2 size={16} />
                              </span>
                              拓展区域代理
                            </span>
                          </div>
                          <strong className="admin-kpi-value">
                            {ov.bdAgentCount}
                          </strong>
                          <span className="portal-kpi-sub">
                            每签 1 家奖 ¥1,888
                          </span>
                        </div>
                        <div className="admin-kpi-card portal-kpi-card">
                          <div className="admin-kpi-top">
                            <span className="admin-kpi-label">
                              <span
                                className="admin-kpi-icon admin-kpi-icon-success"
                                aria-hidden="true"
                              >
                                <Store size={16} />
                              </span>
                              拓展企业门店
                            </span>
                          </div>
                          <strong className="admin-kpi-value">
                            {ov.bdStoreCount}
                          </strong>
                          <span className="portal-kpi-sub">
                            每开 1 店奖 ¥500，后续付费出片按条分润
                          </span>
                        </div>
                        <div className="admin-kpi-card portal-kpi-card">
                          <div className="admin-kpi-top">
                            <span className="admin-kpi-label">
                              <span
                                className="admin-kpi-icon"
                                aria-hidden="true"
                              >
                                <Users size={16} />
                              </span>
                              拓展个人账号
                            </span>
                          </div>
                          <strong className="admin-kpi-value">
                            {ov.bdPersonalCount}
                          </strong>
                          <span className="portal-kpi-sub">
                            每开 1 人奖 ¥100
                          </span>
                        </div>
                        <div className="admin-kpi-card portal-kpi-card">
                          <div className="admin-kpi-top">
                            <span className="admin-kpi-label">
                              <span
                                className="admin-kpi-icon"
                                aria-hidden="true"
                              >
                                <Video size={16} />
                              </span>
                              名下门店近 30 日出片
                            </span>
                          </div>
                          <strong className="admin-kpi-value">
                            {ov.produced30}
                          </strong>
                          <span className="portal-kpi-sub">
                            近 7 日出片 {ov.produced7} 条 · 30 日发布{" "}
                            {ov.published30} 次
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="admin-kpi-grid">
                        <div className="admin-kpi-card portal-kpi-card">
                          <div className="admin-kpi-top">
                            <span className="admin-kpi-label">
                              <span
                                className="admin-kpi-icon"
                                aria-hidden="true"
                              >
                                <Store size={16} />
                              </span>
                              {view === "store_owner" ? "我的门店" : "名下门店"}
                            </span>
                          </div>
                          <strong className="admin-kpi-value">
                            {ov.storeCount}
                          </strong>
                          <span className="portal-kpi-sub">
                            在店企业账号 {ov.accountCount} 个
                          </span>
                        </div>
                        <div className="admin-kpi-card portal-kpi-card">
                          <div className="admin-kpi-top">
                            <span className="admin-kpi-label">
                              <span
                                className="admin-kpi-icon admin-kpi-icon-success"
                                aria-hidden="true"
                              >
                                <Video size={16} />
                              </span>
                              本月出片量
                            </span>
                          </div>
                          <strong className="admin-kpi-value">
                            {ov.producedThisMonth}
                          </strong>
                          <span className="portal-kpi-sub">
                            近 7 日 {ov.produced7} 条 · 近 30 日 {ov.produced30}{" "}
                            条
                          </span>
                        </div>
                        <div className="admin-kpi-card portal-kpi-card">
                          <div className="admin-kpi-top">
                            <span className="admin-kpi-label">
                              <span
                                className="admin-kpi-icon"
                                aria-hidden="true"
                              >
                                <TrendingUp size={16} />
                              </span>
                              近 30 日成功发布
                            </span>
                          </div>
                          <strong className="admin-kpi-value">
                            {ov.published30}
                          </strong>
                          <span className="portal-kpi-sub">
                            近 7 日发布 {ov.published7} 次
                          </span>
                        </div>
                        <div className="admin-kpi-card portal-kpi-card">
                          <div className="admin-kpi-top">
                            <span className="admin-kpi-label">
                              <span
                                className={
                                  ov.zeroOutputStores7d > 0
                                    ? "admin-kpi-icon admin-kpi-icon-danger"
                                    : "admin-kpi-icon admin-kpi-icon-success"
                                }
                                aria-hidden="true"
                              >
                                <AlertTriangle size={16} />
                              </span>
                              7 日零产出预警门店
                            </span>
                          </div>
                          <strong
                            className={
                              ov.zeroOutputStores7d > 0
                                ? "admin-kpi-value admin-kpi-value-danger"
                                : "admin-kpi-value"
                            }
                          >
                            {ov.zeroOutputStores7d}
                          </strong>
                          <span className="portal-kpi-sub">
                            {ov.zeroOutputStores7d > 0
                              ? "建议尽快跟进门店使用习惯"
                              : "全部门店近 7 日均有产出"}
                          </span>
                        </div>
                      </div>
                    )}
                  </section>

                  {view !== "bd" ? (
                    <section className="admin-panel admin-table-panel">
                      <div className="admin-section-heading">
                        <div>
                          <h2>
                            {view === "store_owner"
                              ? "我的门店活跃度与目标进度"
                              : "名下门店活跃度监控"}
                          </h2>
                          <p className="admin-secondary">
                            按单店 600
                            条/月测算基准展示当前自然月进度与零产出预警。
                          </p>
                        </div>
                        <Button
                          type="link"
                          onClick={() => nav("/portal/stores")}
                        >
                          查看成员用量 →
                        </Button>
                      </div>
                      <Table<PortalStore>
                        size="small"
                        rowKey="id"
                        loading={stores.isLoading}
                        dataSource={stores.data}
                        scroll={{ x: "max-content" }}
                        pagination={{ pageSize: 10, hideOnSinglePage: true }}
                        locale={{
                          emptyText: <Empty description="暂无归属门店数据" />,
                        }}
                        columns={[
                          {
                            title: "门店",
                            render: (_, r) => (
                              <div className="admin-user-cell">
                                <strong style={{ fontWeight: 550 }}>
                                  {r.name}
                                </strong>
                                <span className="admin-secondary">
                                  {r.cityName || r.cityCode || "未填城市"}
                                </span>
                              </div>
                            ),
                          },
                          {
                            title: "状态",
                            width: 90,
                            render: (_, r) => (
                              <StoreStatusTag status={r.status} />
                            ),
                          },
                          {
                            title: "企业席位",
                            width: 96,
                            render: (_, r) => (
                              <Tag color="blue" className="admin-num">
                                {r.seatsUsed} / {r.seatLimit}
                              </Tag>
                            ),
                          },
                          {
                            title: "本月充值",
                            align: "right" as const,
                            width: 120,
                            render: (_, r) => (
                              <span className="admin-num">
                                {money(r.monthTopupFen ?? "0", true)}
                              </span>
                            ),
                          },
                          ...storeActivityColumns,
                          {
                            title: "到期时间",
                            width: 180,
                            render: (_, r) => (
                              <ExpiryBadge expiresAt={r.expiresAt} />
                            ),
                          },
                        ]}
                      />
                    </section>
                  ) : (
                    <section className="admin-panel admin-table-panel">
                      <div className="admin-section-heading">
                        <div>
                          <h2>近期拓展清单</h2>
                          <p className="admin-secondary">
                            展示由您拓展的区域代理、企业门店与个人账号记录。
                          </p>
                        </div>
                        <Button
                          type="link"
                          onClick={() => nav("/portal/stores")}
                        >
                          查看全部 →
                        </Button>
                      </div>
                      <Table<DevelopmentItem>
                        size="small"
                        rowKey={(r) => r.kind + r.id}
                        dataSource={(developments.data ?? []).slice(0, 8)}
                        loading={developments.isLoading}
                        pagination={false}
                        locale={{
                          emptyText: <Empty description="暂无拓展记录" />,
                        }}
                        columns={[
                          {
                            title: "拓展对象",
                            dataIndex: "name",
                            render: (v: string) => (
                              <strong style={{ fontWeight: 550 }}>{v}</strong>
                            ),
                          },
                          {
                            title: "类型",
                            width: 120,
                            render: (_, r) => (
                              <Tag color={devKindMeta[r.kind].color}>
                                {devKindMeta[r.kind].label}
                              </Tag>
                            ),
                          },
                          {
                            title: "登记时间",
                            width: 180,
                            render: (_, r) => (
                              <span className="admin-num">
                                {dateTime(r.createdAt)}
                              </span>
                            ),
                          },
                        ]}
                      />
                    </section>
                  )}
                </>
              ) : null}
            </div>
          )}

          {page === "stores" && (
            <div className="admin-stack">
              <section className="admin-panel admin-table-panel">
                <div className="admin-section-heading">
                  <div>
                    <h2>
                      {view === "store_owner" ? "我的门店概况" : "名下门店列表"}
                    </h2>
                    <p className="admin-secondary">
                      汇总门店企业席位、近 7/30
                      日出片与发布次数、本月充值额及服务到期时间。
                    </p>
                  </div>
                </div>
                <Table<PortalStore>
                  size="small"
                  dataSource={stores.data}
                  loading={stores.isLoading}
                  rowKey="id"
                  scroll={{ x: "max-content" }}
                  pagination={{ pageSize: 10, hideOnSinglePage: true }}
                  locale={{
                    emptyText: <Empty description="暂无归属门店数据" />,
                  }}
                  columns={[
                    {
                      title: "门店",
                      render: (_, r) => (
                        <div className="admin-user-cell">
                          <strong style={{ fontWeight: 550 }}>{r.name}</strong>
                          <span className="admin-secondary">
                            {r.cityName || r.cityCode || "未填城市"}
                          </span>
                        </div>
                      ),
                    },
                    {
                      title: "状态",
                      width: 90,
                      render: (_, r) => <StoreStatusTag status={r.status} />,
                    },
                    {
                      title: "使用席位",
                      width: 100,
                      render: (_, r) => (
                        <Tag color="blue" className="admin-num">
                          {r.seatsUsed} / {r.seatLimit}
                        </Tag>
                      ),
                    },
                    {
                      title: "7 / 30 日出片",
                      align: "right" as const,
                      width: 120,
                      render: (_, r) => (
                        <span className="admin-num">
                          {r.produced7} / {r.produced30}
                        </span>
                      ),
                    },
                    {
                      title: "7 / 30 日发布",
                      align: "right" as const,
                      width: 120,
                      render: (_, r) => (
                        <span className="admin-num">
                          {r.published7} / {r.published30}
                        </span>
                      ),
                    },
                    {
                      title: "本月充值",
                      align: "right" as const,
                      width: 120,
                      render: (_, r) => (
                        <span className="admin-num">
                          {money(r.monthTopupFen ?? "0", true)}
                        </span>
                      ),
                    },
                    ...(view === "bd" ? [] : storeActivityColumns),
                    {
                      title: "到期时间",
                      width: 180,
                      render: (_, r) => <ExpiryBadge expiresAt={r.expiresAt} />,
                    },
                  ]}
                />
              </section>

              {view === "bd" && (
                <section className="admin-panel admin-table-panel">
                  <div className="admin-section-heading">
                    <div>
                      <h2>名下拓展清单</h2>
                      <p className="admin-secondary">
                        包含由您拓展的区域代理、企业门店与个人版经纪人。
                      </p>
                    </div>
                  </div>
                  <Table<DevelopmentItem>
                    size="small"
                    rowKey={(r) => r.kind + r.id}
                    dataSource={developments.data}
                    loading={developments.isLoading}
                    pagination={{ pageSize: 15, hideOnSinglePage: true }}
                    locale={{ emptyText: <Empty description="暂无拓展记录" /> }}
                    columns={[
                      {
                        title: "对象",
                        dataIndex: "name",
                        render: (v: string) => (
                          <strong style={{ fontWeight: 550 }}>{v}</strong>
                        ),
                      },
                      {
                        title: "类型",
                        width: 120,
                        render: (_, r) => (
                          <Tag color={devKindMeta[r.kind].color}>
                            {devKindMeta[r.kind].label}
                          </Tag>
                        ),
                      },
                      {
                        title: "登记时间",
                        width: 185,
                        render: (_, r) => (
                          <span className="admin-num">
                            {dateTime(r.createdAt)}
                          </span>
                        ),
                      },
                    ]}
                  />
                </section>
              )}

              {view !== "bd" && storeId && (
                <section className="admin-panel admin-table-panel">
                  <div className="admin-section-heading">
                    <div>
                      <h2>门店成员账号与用量</h2>
                      <p className="admin-secondary">
                        查看所选门店下所有企业版成员的积分余额、视频制作及发布情况。
                      </p>
                    </div>
                    {(stores.data?.length ?? 0) > 1 && (
                      <Select
                        aria-label="查看门店"
                        style={{ width: 220 }}
                        value={storeId}
                        options={stores.data?.map((s) => ({
                          value: s.id,
                          label: s.name,
                        }))}
                        onChange={setStore}
                      />
                    )}
                  </div>
                  <Table<PortalStoreMember>
                    size="small"
                    rowKey="userId"
                    loading={members.isLoading}
                    dataSource={members.data}
                    scroll={{ x: "max-content" }}
                    pagination={{ pageSize: 15, hideOnSinglePage: true }}
                    locale={{
                      emptyText: (
                        <Empty description="该门店暂未绑定企业版成员账号；如需开通或划入成员，请联系平台管理员。" />
                      ),
                    }}
                    columns={[
                      {
                        title: "成员",
                        render: (_, m) => (
                          <div className="admin-user-cell">
                            <div className="admin-user-cell-head">
                              <strong style={{ fontWeight: 550 }}>
                                {m.name || "未命名用户"}
                              </strong>
                              {m.isOwner && <Tag color="cyan">店东</Tag>}
                            </div>
                            {m.email && (
                              <span className="admin-secondary">{m.email}</span>
                            )}
                          </div>
                        ),
                      },
                      {
                        title: "充值积分",
                        align: "right" as const,
                        width: 115,
                        render: (_, m) => (
                          <span className="admin-num">
                            {m.purchased.toLocaleString("zh-CN")}
                          </span>
                        ),
                      },
                      {
                        title: "赠送积分",
                        align: "right" as const,
                        width: 115,
                        render: (_, m) => (
                          <span className="admin-num">
                            {m.granted.toLocaleString("zh-CN")}
                          </span>
                        ),
                      },
                      {
                        title: "本月 / 累计出片",
                        align: "right" as const,
                        width: 135,
                        render: (_, m) => (
                          <span className="admin-num">
                            <strong>{m.producedThisMonth ?? 0}</strong> /{" "}
                            {m.produced}
                          </span>
                        ),
                      },
                      {
                        title: "累计成功发布",
                        align: "right" as const,
                        width: 120,
                        render: (_, m) => (
                          <span className="admin-num">{m.published}</span>
                        ),
                      },
                      {
                        title: "到期时间",
                        width: 180,
                        render: (_, m) => (
                          <ExpiryBadge expiresAt={m.expiresAt} />
                        ),
                      },
                      {
                        title: "最后活跃",
                        width: 175,
                        render: (_, m) =>
                          m.lastActiveAt ? (
                            <span className="admin-num">
                              {dateTime(m.lastActiveAt)}
                            </span>
                          ) : (
                            <span className="admin-empty-val">暂未登录</span>
                          ),
                      },
                    ]}
                  />
                </section>
              )}
            </div>
          )}

          {page === "commissions" && (
            <section className="admin-panel admin-table-panel">
              <div className="admin-section-heading">
                <div>
                  <h2>我的分润与奖励明细</h2>
                  <p className="admin-secondary">
                    仅展示您当前「{roles[view]}」视角下的分润、奖励与冲红流水。
                  </p>
                </div>
              </div>
              <div className="admin-filter-strip">
                <Space wrap>
                  <span className="admin-date-filter">
                    <span>账期筛选</span>
                    <Input
                      type="month"
                      value={month}
                      aria-label="账期"
                      onChange={(e) => setMonth(e.target.value)}
                    />
                  </span>
                  <Select
                    placeholder="全部事件类型"
                    allowClear
                    style={{ width: 165 }}
                    value={eventType || undefined}
                    options={Object.entries(eventNames).map(
                      ([value, label]) => ({
                        value,
                        label,
                      }),
                    )}
                    onChange={(v) => setEventType(v || "")}
                  />
                  {(month || eventType) && (
                    <Button
                      onClick={() => {
                        setMonth("");
                        setEventType("");
                      }}
                    >
                      清空筛选
                    </Button>
                  )}
                </Space>
              </div>
              {events.isLoading ? (
                <Skeleton active paragraph={{ rows: 4 }} />
              ) : events.data ? (
                <EventTable
                  items={events.data.items}
                  total={events.data.totalFen}
                  portalMode
                />
              ) : (
                <Empty description="暂无分润明细" />
              )}
            </section>
          )}

          {page === "settlements" && (
            <section className="admin-panel admin-table-panel">
              <div className="admin-section-heading">
                <div>
                  <h2>月度结佣账单</h2>
                  <p className="admin-secondary">
                    平台于每月 25–31
                    日按月归集核对并锁单打款，可在此核对每期净额、调账说明与打款备注。
                  </p>
                </div>
              </div>
              <Table<PortalSettlementItem>
                size="small"
                rowKey="id"
                loading={settlements.isLoading}
                dataSource={settlements.data}
                scroll={{ x: "max-content" }}
                pagination={{ pageSize: 12, hideOnSinglePage: true }}
                locale={{
                  emptyText: (
                    <Empty description="暂无月度结佣账单，将在月底结佣生成后展示。" />
                  ),
                }}
                columns={[
                  {
                    title: "账期",
                    dataIndex: "billingMonth",
                    width: 105,
                    render: (v: string) => (
                      <strong className="admin-num">{v}</strong>
                    ),
                  },
                  {
                    title: "账面分润",
                    align: "right" as const,
                    width: 120,
                    render: (_, r) => (
                      <span className="admin-num">
                        {money(r.grossFen, true)}
                      </span>
                    ),
                  },
                  {
                    title: "调账金额",
                    align: "right" as const,
                    width: 115,
                    render: (_, r) => (
                      <span className="admin-num">
                        {money(r.adjustFen, true)}
                      </span>
                    ),
                  },
                  {
                    title: "调账说明",
                    render: (_, r) =>
                      r.adjustNote || (
                        <span className="admin-empty-val">—</span>
                      ),
                  },
                  {
                    title: "结佣净额",
                    align: "right" as const,
                    width: 125,
                    render: (_, r) => (
                      <strong className="admin-num">
                        {money(r.netFen, true)}
                      </strong>
                    ),
                  },
                  {
                    title: "状态",
                    width: 145,
                    render: (_, r) => {
                      const meta = settlementStatusMeta(r);
                      return <Tag color={meta.color}>{meta.label}</Tag>;
                    },
                  },
                  {
                    title: "打款备注",
                    render: (_, r) =>
                      r.payoutNote || (
                        <span className="admin-empty-val">—</span>
                      ),
                  },
                  {
                    title: "打款时间",
                    width: 175,
                    render: (_, r) =>
                      r.paidAt ? (
                        <span className="admin-num">{dateTime(r.paidAt)}</span>
                      ) : (
                        <span className="admin-empty-val">—</span>
                      ),
                  },
                ]}
              />
            </section>
          )}
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
