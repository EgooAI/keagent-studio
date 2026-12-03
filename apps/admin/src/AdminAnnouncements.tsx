import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
} from "antd";
import {
  BarChart3,
  Calendar,
  Copy,
  Eye,
  ExternalLink,
  Megaphone,
  Moon,
  Pencil,
  Plus,
  Search,
  Send,
  Sparkles,
  Sun,
  Users,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";
import { dateTime, useAdminAction } from "./admin-api";
import AdminUserSelect from "./AdminUserSelect";
import AnnouncementStats from "./AnnouncementStats";

const endpoint = "/v1/admin/announcements";

const labels = {
  all: "全部用户",
  personal: "个人版用户",
  enterprise: "企业版用户",
  store: "指定门店",
  user: "指定用户",
};

const audienceHints: Record<Audience, string> = {
  all: "所有登录 AI来客 桌面端的账号均可见",
  personal: "仅个人版账号可见",
  enterprise: "仅企业版账号可见",
  store: "仅该门店下属经纪人及店长可见",
  user: "仅定向推送给选中的单个用户",
};

const dayPresets = [3, 7, 15, 30, 90];

const templates = [
  {
    key: "release",
    label: "版本更新",
    title: "AI来客新版本已上线，欢迎体验升级功能",
    body: "各位伙伴好，AI来客已完成新一轮功能升级：\n\n【本次更新】\n• 新增：\n• 优化：\n• 修复：\n\n【升级方式】\n重启客户端或前往「设置 → 软件更新与关于」即可自动更新。\n\n如有使用疑问，欢迎随时联系门店管理员或客服团队。",
    days: 15,
  },
  {
    key: "maintenance",
    label: "系统维护",
    title: "系统定时维护通知（预计影响约 30 分钟）",
    body: "为保障服务稳定与生成速度，AI来客计划进行系统升级维护：\n\n【维护时间】\nYYYY 年 MM 月 DD 日 HH:MM – HH:MM\n\n【影响范围】\n• 维护期间视频文案生成与云端同步可能短暂中断；\n• 已在本地完成的成片预览与草稿不受影响。\n\n建议提前安排制作任务，感谢您的理解与配合。",
    days: 7,
  },
  {
    key: "campaign",
    label: "活动通知",
    title: "限时福利活动开启，助力门店高效获客",
    body: "各位伙伴好，本期专项福利活动正式开启：\n\n【活动内容】\n• 福利说明：\n• 适用对象：\n\n【参与方式】\n1. 登录 AI来客 桌面端；\n2. 前往「设置 → 积分与兑换」查看详情。\n\n活动截止日期：YYYY 年 MM 月 DD 日，欢迎踊跃参与！",
    days: 30,
  },
];

type Audience = keyof typeof labels;
type Draft = {
  title: string;
  body: string;
  audience: Audience;
  targetId?: string;
  days: number;
};
type Notice = Draft & {
  id: string;
  revision: number;
  state: "draft" | "published" | "withdrawn";
  expired: boolean;
  targetName: string;
  readCount: number;
  publishedAt: string | null;
  expiresAt: string | null;
};

type StateFilter = "all" | "active" | "draft" | "withdrawn" | "expired";

const URL_PATTERN = /(https?:\/\/[^\s<>"'，。；！？、）】》]+)/g;

function renderPreviewBody(text: string): ReactNode {
  return text.split("\n").map((line, lineIdx, lines) => {
    const parts = line.split(URL_PATTERN);
    return (
      <span key={lineIdx}>
        {parts.map((part, idx) =>
          idx % 2 === 1 ? (
            <a
              key={idx}
              className="admin-notice-preview-link"
              href={part}
              target="_blank"
              rel="noopener noreferrer"
            >
              {part}
              <ExternalLink size={11} aria-hidden="true" />
            </a>
          ) : (
            part
          ),
        )}
        {lineIdx < lines.length - 1 ? "\n" : null}
      </span>
    );
  });
}

function scope(n: Pick<Notice, "audience" | "targetName">) {
  return [labels[n.audience], n.targetName].filter(Boolean).join(" · ");
}

function noticeStatus(n: Notice) {
  if (n.state === "draft")
    return { key: "draft", label: "草稿", color: "blue" };
  if (n.state === "withdrawn")
    return { key: "withdrawn", label: "已撤回", color: "default" };
  if (n.expired) return { key: "expired", label: "已过期", color: "orange" };
  return { key: "active", label: "展示中", color: "green" };
}

function formatExpiryPreview(days?: number) {
  const safeDays = Number(days);
  if (!Number.isFinite(safeDays) || safeDays < 1) return "";
  const target = new Date(Date.now() + safeDays * 86400_000);
  return target.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function snippet(text: string) {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > 64 ? compact.slice(0, 64) + "…" : compact;
}

function ClientNoticePreviewCard({
  title,
  body,
  scopeText,
  timeText,
  theme,
}: {
  title: string;
  body: string;
  scopeText: string;
  timeText: string;
  theme: "light" | "dark";
}) {
  const emptyTitle = !title.trim();
  const emptyBody = !body.trim();
  return (
    <div className={`admin-notice-preview-stage is-${theme}`}>
      <div className="admin-notice-preview-window">
        <div className="admin-notice-preview-header">
          <span className="admin-notice-preview-icon" aria-hidden="true">
            <Megaphone size={15} />
          </span>
          <div>
            <strong>最新公告</strong>
            <small>来自 AI来客 官方通知</small>
          </div>
        </div>
        <div className="admin-notice-preview-content">
          <div className="admin-notice-preview-head">
            <span className="admin-notice-preview-pill">
              <Megaphone size={11} aria-hidden="true" />
              官方通知
            </span>
            <h4 className={emptyTitle ? "is-placeholder" : undefined}>
              {title.trim() || "在此显示公告标题…"}
            </h4>
            <div className="admin-notice-preview-meta">
              <Calendar size={12} aria-hidden="true" />
              <span>{timeText}</span>
            </div>
          </div>
          <div
            className={`admin-notice-preview-body${emptyBody ? " is-placeholder" : ""}`}
          >
            {emptyBody
              ? "输入正文内容后，这里将实时呈现用户在客户端看到的排版效果。支持分段换行与网址自动识别。"
              : renderPreviewBody(body)}
          </div>
          <div className="admin-notice-preview-pref">
            <Checkbox checked={false} disabled>
              此公告不再自动弹出
            </Checkbox>
          </div>
        </div>
        <div className="admin-notice-preview-footer">
          <span className="admin-notice-preview-scope" title={scopeText}>
            <Users size={12} aria-hidden="true" />
            {scopeText}
          </span>
          <span className="admin-notice-preview-cta">我知道了</span>
        </div>
      </div>
    </div>
  );
}

export default function AdminAnnouncements() {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ["admin", "announcements"],
    queryFn: () => serviceRequest<Notice[]>(endpoint),
  });
  const [editing, setEditing] = useState<{
    id: string;
    revision: number;
  } | null>(null);
  const [preview, setPreview] = useState<Notice | null>(null);
  const [stats, setStats] = useState<Notice | null>(null);
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [search, setSearch] = useState("");
  const [previewTheme, setPreviewTheme] = useState<"light" | "dark">("light");
  const submitIntent = useRef<"draft" | "publish-preview">("draft");

  const [form] = Form.useForm<Draft>();
  const watchedTitle = Form.useWatch("title", form) ?? "";
  const watchedBody = Form.useWatch("body", form) ?? "";
  const audience = Form.useWatch("audience", form);
  const targetId = Form.useWatch("targetId", form);
  const watchedDays = Form.useWatch("days", form);

  const stores = useQuery({
    queryKey: ["admin", "report-store-options"],
    queryFn: () =>
      serviceRequest<{ id: string; name: string }[]>("/v1/governance/stores"),
    enabled: !!editing && audience === "store",
  });
  const { busy, run } = useAdminAction();

  function edit(n?: Notice) {
    form.resetFields();
    form.setFieldsValue(
      n
        ? {
            title: n.title,
            body: n.body,
            audience: n.audience,
            targetId: n.targetId,
            days: n.days,
          }
        : { audience: "all", days: 30 },
    );
    setEditing(
      n
        ? { id: n.id, revision: n.revision }
        : { id: crypto.randomUUID(), revision: 0 },
    );
  }

  function duplicateAsDraft(n: Notice) {
    form.resetFields();
    const copyTitle = n.title.endsWith("（副本）")
      ? n.title
      : (n.title + "（副本）").slice(0, 80);
    form.setFieldsValue({
      title: copyTitle,
      body: n.body,
      audience: n.audience,
      targetId: n.targetId || undefined,
      days: n.days,
    });
    setEditing({ id: crypto.randomUUID(), revision: 0 });
  }

  function insertSnippet(snippetText: string) {
    const current = (form.getFieldValue("body") as string | undefined) ?? "";
    const prefix = current.length === 0 || current.endsWith("\n") ? "" : "\n";
    const next = (current + prefix + snippetText).slice(0, 3000);
    form.setFieldValue("body", next);
  }

  async function save(values: Draft) {
    if (!editing) return;
    const savedId = editing.id;
    const openPreviewAfter = submitIntent.current === "publish-preview";
    const ok = await run(
      () => serviceRequest(endpoint, { ...editing, ...values, action: "save" }),
      openPreviewAfter ? "草稿已保存，请确认后发布" : "草稿已保存",
    );
    if (!ok) return;
    setEditing(null);
    if (openPreviewAfter) {
      const latest = await queryClient.fetchQuery({
        queryKey: ["admin", "announcements"],
        queryFn: () => serviceRequest<Notice[]>(endpoint),
      });
      const saved = latest.find((item) => item.id === savedId);
      if (saved) setPreview(saved);
    }
  }

  async function act(n: Notice, action: "publish" | "withdraw") {
    if (
      await run(
        () =>
          serviceRequest(endpoint, { id: n.id, revision: n.revision, action }),
        action === "publish" ? "公告已发布" : "公告已撤回",
      )
    )
      setPreview(null);
  }

  const allNotices = list.data ?? [];
  const counts = useMemo(() => {
    const result = {
      all: allNotices.length,
      active: 0,
      draft: 0,
      withdrawn: 0,
      expired: 0,
    };
    for (const item of allNotices) {
      const key = noticeStatus(item).key as keyof typeof result;
      result[key]++;
    }
    return result;
  }, [allNotices]);

  const filteredNotices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allNotices.filter((n) => {
      if (stateFilter !== "all" && noticeStatus(n).key !== stateFilter) {
        return false;
      }
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.body.toLowerCase().includes(q) ||
        scope(n).toLowerCase().includes(q)
      );
    });
  }, [allNotices, stateFilter, search]);

  const draftScopeText = useMemo(() => {
    if (!audience) return "请选择接收范围";
    if (audience === "store") {
      const storeName = stores.data?.find((s) => s.id === targetId)?.name;
      return storeName ? `指定门店 · ${storeName}` : "指定门店（待选择）";
    }
    if (audience === "user") {
      return targetId ? "指定用户 · 已选定账号" : "指定用户（待选择）";
    }
    return labels[audience];
  }, [audience, stores.data, targetId]);

  const bodyCharCount = watchedBody.trim().length;
  const readingMinutes = Math.max(1, Math.ceil(bodyCharCount / 320));
  const showStarterTemplates =
    editing?.revision === 0 && !watchedTitle.trim() && !watchedBody.trim();

  return (
    <section className="admin-panel admin-table-panel">
      <div className="admin-section-heading">
        <div>
          <h2>公告管理</h2>
          <p className="admin-muted">
            向桌面端用户定向推送官方公告。每账号每天最多自动弹出 5
            次，用户可勾选不再自动弹出并随时在侧栏「公告」回看。
          </p>
        </div>
        <Button type="primary" icon={<Plus size={15} />} onClick={() => edit()}>
          新建公告
        </Button>
      </div>

      <div className="admin-notice-toolbar">
        <Segmented
          value={stateFilter}
          onChange={(v) => setStateFilter(v as StateFilter)}
          options={[
            { label: `全部 (${counts.all})`, value: "all" },
            { label: `展示中 (${counts.active})`, value: "active" },
            { label: `草稿 (${counts.draft})`, value: "draft" },
            { label: `已过期 (${counts.expired})`, value: "expired" },
            { label: `已撤回 (${counts.withdrawn})`, value: "withdrawn" },
          ]}
        />
        <Input
          allowClear
          prefix={<Search size={14} />}
          placeholder="搜索公告标题、正文或范围"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: 260, maxWidth: "100%" }}
        />
      </div>

      {list.error && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 14 }}
          title="公告读取失败"
          action={<Button onClick={() => void list.refetch()}>重试</Button>}
        />
      )}

      <Table<Notice>
        rowKey="id"
        dataSource={filteredNotices}
        loading={list.isPending}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        locale={{
          emptyText: (
            <Empty
              description={
                allNotices.length ? "没有符合筛选条件的公告" : "暂无公告"
              }
            >
              {!allNotices.length && (
                <Button
                  type="primary"
                  icon={<Plus size={14} />}
                  onClick={() => edit()}
                >
                  创建第一条公告
                </Button>
              )}
            </Empty>
          ),
        }}
        columns={[
          {
            title: "公告内容",
            render: (_, n) => (
              <div className="admin-notice-cell">
                <button
                  type="button"
                  className="admin-notice-title-btn"
                  onClick={() => setPreview(n)}
                >
                  {n.title}
                </button>
                <p className="admin-notice-snippet">{snippet(n.body)}</p>
              </div>
            ),
          },
          {
            title: "接收范围",
            width: 180,
            render: (_, n) => (
              <Tag className="admin-notice-scope-tag">{scope(n)}</Tag>
            ),
          },
          {
            title: "状态",
            width: 96,
            render: (_, n) => {
              const s = noticeStatus(n);
              return <Tag color={s.color}>{s.label}</Tag>;
            },
          },
          {
            title: "发布与有效期",
            width: 196,
            render: (_, n) =>
              n.publishedAt ? (
                <div className="admin-notice-time-cell">
                  <span>{dateTime(n.publishedAt)}</span>
                  {n.expiresAt && (
                    <small>截止 {dateTime(n.expiresAt).slice(0, 10)}</small>
                  )}
                </div>
              ) : (
                <span className="admin-muted">发布后展示 {n.days} 天</span>
              ),
          },
          {
            title: "阅读统计",
            width: 148,
            render: (_, n) =>
              n.publishedAt ? (
                <Button
                  type="link"
                  size="small"
                  icon={<BarChart3 size={14} />}
                  style={{ paddingInline: 0 }}
                  onClick={() => setStats(n)}
                >
                  {n.readCount} 人已读
                </Button>
              ) : (
                <span className="admin-muted">未发布</span>
              ),
          },
          {
            title: "操作",
            width: 210,
            render: (_, n) =>
              n.state === "draft" ? (
                <Space size={6} wrap>
                  <Button
                    size="small"
                    icon={<Pencil size={13} />}
                    onClick={() => edit(n)}
                  >
                    编辑
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<Send size={13} />}
                    onClick={() => setPreview(n)}
                  >
                    预览发布
                  </Button>
                </Space>
              ) : (
                <Space size={6} wrap>
                  <Button
                    size="small"
                    icon={<Eye size={13} />}
                    onClick={() => setPreview(n)}
                  >
                    查看
                  </Button>
                  <Tooltip title="复制内容并新建为草稿">
                    <Button
                      size="small"
                      icon={<Copy size={13} />}
                      onClick={() => duplicateAsDraft(n)}
                    >
                      复制
                    </Button>
                  </Tooltip>
                  {n.state === "published" && !n.expired && (
                    <Popconfirm
                      title="撤回后将立即从用户公告中移除"
                      okText="确认撤回"
                      cancelText="取消"
                      onConfirm={() => act(n, "withdraw")}
                    >
                      <Button size="small" danger loading={busy}>
                        撤回
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              ),
          },
        ]}
      />

      {stats && (
        <AnnouncementStats
          id={stats.id}
          title={stats.title}
          scope={scope(stats)}
          onClose={() => setStats(null)}
        />
      )}

      {/* 双栏编写 + 客户端所见即所得实时预览弹窗 */}
      <Modal
        forceRender
        centered
        className="admin-notice-composer-modal"
        width={1060}
        title={
          <div className="admin-notice-modal-head">
            <strong>{editing?.revision ? "编辑公告草稿" : "新建公告"}</strong>
            <small>左侧撰写内容与推送范围，右侧实时预览客户端展示效果</small>
          </div>
        }
        open={!!editing}
        onCancel={() => setEditing(null)}
        footer={
          <div className="admin-notice-composer-footer">
            <span className="admin-muted">
              {bodyCharCount > 0
                ? `正文 ${bodyCharCount} 字 · 预计阅读约 ${readingMinutes} 分钟`
                : "填写标题与正文后可保存草稿或直接预览发布"}
            </span>
            <Space>
              <Button disabled={busy} onClick={() => setEditing(null)}>
                取消
              </Button>
              <Button
                loading={busy && submitIntent.current === "draft"}
                onClick={() => {
                  submitIntent.current = "draft";
                  form.submit();
                }}
              >
                保存草稿
              </Button>
              <Button
                type="primary"
                icon={<Send size={14} />}
                loading={busy && submitIntent.current === "publish-preview"}
                onClick={() => {
                  submitIntent.current = "publish-preview";
                  form.submit();
                }}
              >
                保存并预览发布
              </Button>
            </Space>
          </div>
        }
      >
        <div className="admin-notice-composer-grid">
          <div className="admin-notice-editor-col">
            {showStarterTemplates && (
              <div className="admin-notice-templates">
                <span className="admin-notice-templates-label">
                  <Sparkles size={13} aria-hidden="true" />
                  快速套用模板：
                </span>
                <Space size={6} wrap>
                  {templates.map((tpl) => (
                    <Button
                      key={tpl.key}
                      size="small"
                      onClick={() =>
                        form.setFieldsValue({
                          title: tpl.title,
                          body: tpl.body,
                          days: tpl.days,
                        })
                      }
                    >
                      {tpl.label}
                    </Button>
                  ))}
                </Space>
              </div>
            )}

            <Form form={form} layout="vertical" onFinish={save}>
              <Form.Item
                name="title"
                label="公告标题"
                rules={[
                  {
                    required: true,
                    whitespace: true,
                    message: "请输入公告标题",
                  },
                ]}
              >
                <Input
                  maxLength={80}
                  showCount
                  placeholder="例如：AI来客新版本上线，支持封面样式预演与配音语速调节"
                />
              </Form.Item>

              <Form.Item
                name="body"
                label={
                  <div className="admin-notice-body-label">
                    <span>公告正文</span>
                    <div className="admin-notice-format-bar">
                      <button
                        type="button"
                        onClick={() => insertSnippet("【小节标题】\n")}
                      >
                        + 小节标题
                      </button>
                      <button type="button" onClick={() => insertSnippet("• ")}>
                        + 项目符号
                      </button>
                      <button
                        type="button"
                        onClick={() => insertSnippet("1. \n2. ")}
                      >
                        + 编号步骤
                      </button>
                    </div>
                  </div>
                }
                rules={[
                  {
                    required: true,
                    whitespace: true,
                    message: "请输入公告正文",
                  },
                ]}
              >
                <Input.TextArea
                  rows={10}
                  maxLength={3000}
                  showCount
                  placeholder="清晰说明更新内容、影响范围或操作指引。支持分段换行，输入 https:// 链接将在客户端自动变为可点击链接。"
                />
              </Form.Item>

              <div className="admin-notice-settings-box">
                <div className="admin-notice-settings-row">
                  <Form.Item
                    name="audience"
                    label="接收范围"
                    rules={[{ required: true, message: "请选择接收范围" }]}
                    extra={audience ? audienceHints[audience] : undefined}
                  >
                    <Select
                      placeholder="选择接收范围"
                      options={Object.entries(labels).map(([value, label]) => ({
                        value,
                        label,
                      }))}
                      onChange={() => form.setFieldValue("targetId", undefined)}
                    />
                  </Form.Item>

                  <Form.Item
                    name="days"
                    label="展示有效天数（1–90 天）"
                    rules={[{ required: true, message: "请设置有效天数" }]}
                    extra={
                      watchedDays
                        ? `若今天发布，将展示至 ${formatExpiryPreview(watchedDays)}`
                        : undefined
                    }
                  >
                    <InputNumber
                      min={1}
                      max={90}
                      precision={0}
                      addonAfter="天"
                      style={{ width: "100%" }}
                    />
                  </Form.Item>
                </div>

                <div className="admin-notice-day-presets">
                  <span>常用时长：</span>
                  {dayPresets.map((d) => (
                    <button
                      key={d}
                      type="button"
                      className={watchedDays === d ? "is-active" : undefined}
                      onClick={() => form.setFieldValue("days", d)}
                    >
                      {d} 天
                    </button>
                  ))}
                </div>

                {audience === "user" && (
                  <Form.Item
                    name="targetId"
                    label="指定接收用户"
                    rules={[{ required: true, message: "请选择接收用户" }]}
                    style={{ marginTop: 12, marginBottom: 0 }}
                  >
                    <AdminUserSelect
                      label="接收用户"
                      style={{ width: "100%" }}
                      onChange={(value) =>
                        form.setFieldValue("targetId", value)
                      }
                    />
                  </Form.Item>
                )}

                {audience === "store" && (
                  <Form.Item
                    name="targetId"
                    label="指定接收门店"
                    rules={[{ required: true, message: "请选择接收门店" }]}
                    style={{ marginTop: 12, marginBottom: 0 }}
                  >
                    <Select
                      showSearch
                      optionFilterProp="label"
                      placeholder="搜索并选择门店"
                      loading={stores.isFetching}
                      options={stores.data?.map((s) => ({
                        value: s.id,
                        label: s.name,
                      }))}
                    />
                  </Form.Item>
                )}
              </div>
            </Form>
          </div>

          <aside
            className="admin-notice-preview-col"
            aria-label="客户端实时预览"
          >
            <div className="admin-notice-preview-bar">
              <span>客户端弹窗实时预览</span>
              <Segmented
                size="small"
                value={previewTheme}
                onChange={(v) => setPreviewTheme(v as "light" | "dark")}
                options={[
                  {
                    value: "light",
                    label: (
                      <span className="admin-notice-theme-opt">
                        <Sun size={12} /> 浅色
                      </span>
                    ),
                  },
                  {
                    value: "dark",
                    label: (
                      <span className="admin-notice-theme-opt">
                        <Moon size={12} /> 深色
                      </span>
                    ),
                  },
                ]}
              />
            </div>

            <ClientNoticePreviewCard
              title={watchedTitle}
              body={watchedBody}
              scopeText={draftScopeText}
              timeText={`发布于 ${new Date().toLocaleDateString("zh-CN")}（预览）`}
              theme={previewTheme}
            />
          </aside>
        </div>
      </Modal>

      {/* 发布确认 / 公告详情预览弹窗 */}
      <Modal
        centered
        width={640}
        open={!!preview}
        title={preview?.state === "draft" ? "发布前预览确认" : "公告详情预览"}
        onCancel={() => setPreview(null)}
        footer={
          <div className="admin-notice-composer-footer">
            <div>
              {preview?.state === "draft" && (
                <Button
                  icon={<Pencil size={14} />}
                  disabled={busy}
                  onClick={() => {
                    const target = preview;
                    setPreview(null);
                    edit(target);
                  }}
                >
                  返回修改
                </Button>
              )}
            </div>
            <Space>
              <Button onClick={() => setPreview(null)}>关闭</Button>
              {preview?.state === "draft" && (
                <Button
                  type="primary"
                  icon={<Send size={14} />}
                  loading={busy}
                  onClick={() => void act(preview, "publish")}
                >
                  确认发布
                </Button>
              )}
            </Space>
          </div>
        }
      >
        {preview && (
          <div className="admin-notice-confirm-body">
            <div className="admin-notice-confirm-meta">
              <Tag color={noticeStatus(preview).color}>
                {noticeStatus(preview).label}
              </Tag>
              <span>接收范围：{scope(preview)}</span>
              <span>
                {preview.expiresAt
                  ? `截止 ${dateTime(preview.expiresAt)}`
                  : `发布后展示 ${preview.days} 天`}
              </span>
            </div>

            {preview.state === "draft" && (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 14 }}
                title="发布后将立即向目标用户的桌面端生效，且已发布公告不可编辑（支持撤回）。"
              />
            )}

            <ClientNoticePreviewCard
              title={preview.title}
              body={preview.body}
              scopeText={scope(preview)}
              timeText={
                preview.publishedAt
                  ? `发布于 ${dateTime(preview.publishedAt)}`
                  : `发布后展示 ${preview.days} 天`
              }
              theme="light"
            />
          </div>
        )}
      </Modal>
    </section>
  );
}
