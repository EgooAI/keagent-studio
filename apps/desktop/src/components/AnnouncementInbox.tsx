import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Alert,
  App,
  Badge,
  Button,
  Checkbox,
  Empty,
  Modal,
  Segmented,
  Skeleton,
  Tag,
} from "antd";
import {
  Bell,
  BellOff,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  List,
  Megaphone,
  RefreshCw,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { authRequest } from "@keagent/api-client";
import { OwnerContext } from "../lib/owner";

type Notice = {
  id: string;
  title: string;
  body: string;
  publishedAt: string;
  read: boolean;
  muted: boolean;
};

async function fetchNotices() {
  const notices = await authRequest<Notice[]>("announcements.list");
  if (
    !Array.isArray(notices) ||
    notices.some(
      (notice) =>
        !notice ||
        typeof notice.id !== "string" ||
        typeof notice.title !== "string" ||
        typeof notice.body !== "string",
    )
  ) {
    throw new Error("公告列表格式异常，请重试");
  }
  return notices;
}

type Opening = {
  id: string;
  source: "auto" | "manual";
  eventId: string;
  layout: "popup" | "inbox";
};

const URL_PATTERN = /(https?:\/\/[^\s<>"'，。；！？、）】》]+)/g;

function renderRichText(text: string): ReactNode {
  return text.split("\n").map((line, lineIdx, lines) => {
    const parts = line.split(URL_PATTERN);
    return (
      <span key={lineIdx}>
        {parts.map((part, idx) =>
          idx % 2 === 1 ? (
            <a
              key={idx}
              className="announcement-inline-link"
              href={part}
              target="_blank"
              rel="noopener noreferrer"
            >
              {part}
              <ExternalLink size={12} aria-hidden="true" />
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

function formatPublishedDate(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatShortDate(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString("zh-CN", {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "2-digit",
    day: "2-digit",
  });
}

function snippetOf(body: string) {
  const compact = body.replace(/\s+/g, " ").trim();
  return compact.length > 56 ? compact.slice(0, 56) + "…" : compact;
}

function NoticeArticle({
  notice,
  queryKey,
  opening,
  isPopup,
}: {
  notice: Notice;
  queryKey: string[];
  opening: Opening;
  isPopup: boolean;
}) {
  const client = useQueryClient();
  const { message } = App.useApp();
  const {
    mutate: saveRead,
    isPending,
    variables,
    isError,
  } = useMutation({
    mutationFn: (muted: boolean | undefined) =>
      authRequest("announcements.read", [
        muted === undefined
          ? { id: opening.id, source: opening.source, eventId: opening.eventId }
          : { id: notice.id, muted },
      ]),
    onSuccess: (_, muted) =>
      client.setQueryData<Notice[]>(queryKey, (items) =>
        items?.map((n) =>
          n.id === notice.id
            ? { ...n, read: true, muted: muted ?? n.muted }
            : n,
        ),
      ),
    onError: (_, muted) => {
      if (muted !== undefined)
        void message.error("公告提醒设置保存失败，请重试");
    },
  });

  useEffect(() => {
    saveRead(undefined);
  }, [opening.eventId, saveRead]);

  const mutedChecked =
    isPending && variables !== undefined ? variables : notice.muted;

  return (
    <article className="announcement-article">
      <header className="announcement-article-head">
        <div className="announcement-article-badges">
          <span className="announcement-kind-pill">
            <Megaphone size={13} aria-hidden="true" />
            {isPopup ? "官方通知" : "系统公告"}
          </span>
          {mutedChecked && (
            <Tag className="announcement-muted-tag">已设为不再自动弹出</Tag>
          )}
        </div>
        <h3 className="announcement-article-title">{notice.title}</h3>
        <div className="announcement-article-meta">
          <Calendar size={13} aria-hidden="true" />
          <time dateTime={notice.publishedAt}>
            发布于 {formatPublishedDate(notice.publishedAt)}
          </time>
        </div>
      </header>

      <div className="announcement-article-body">
        {renderRichText(notice.body)}
      </div>

      {isError && !notice.read && (
        <Alert
          type="warning"
          showIcon
          className="announcement-sync-alert"
          title="已读状态未同步"
          action={
            <Button
              data-diag="ui.AnnouncementInbox.重试"
              size="small"
              onClick={() => saveRead(undefined)}
            >
              重试
            </Button>
          }
        />
      )}

      <div className="announcement-article-pref">
        <Checkbox
          checked={mutedChecked}
          disabled={isPending}
          onChange={(e) => saveRead(e.target.checked)}
        >
          此公告不再自动弹出
        </Checkbox>
        <span className="announcement-pref-hint">
          {mutedChecked
            ? "仍可随时从侧栏「公告」回看"
            : "勾选后登录时不再主动弹窗提醒"}
        </span>
      </div>
    </article>
  );
}

export default function AnnouncementInbox() {
  const owner = useContext(OwnerContext);
  const client = useQueryClient();
  const queryKey = useMemo(() => ["announcements", owner], [owner]);
  const [view, setView] = useState<Opening | null>(null);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const manual = useRef(false);

  function openNotice(
    id: string,
    source: Opening["source"],
    layout: Opening["layout"],
  ) {
    setView({ id, source, eventId: crypto.randomUUID(), layout });
  }

  const list = useQuery({
    queryKey,
    queryFn: fetchNotices,
    staleTime: 60_000,
    refetchInterval: 300_000,
    retry: false,
  });

  // Only entering the signed-in app can request a popup. Background refreshes update the list.
  useEffect(() => {
    let active = true;
    async function onEntry() {
      const items = await client.fetchQuery({
        queryKey,
        queryFn: fetchNotices,
        staleTime: 0,
        retry: false,
      });
      if (!active || manual.current) return;
      const candidate =
        items.find((n) => !n.muted && !n.read) ?? items.find((n) => !n.muted);
      if (!candidate) return;
      const { show } = await authRequest<{ show: boolean }>(
        "announcements.popup",
        [{ id: candidate.id }],
      );
      if (active && !manual.current && show)
        openNotice(candidate.id, "auto", "popup");
    }
    void onEntry().catch(() => {
      /* The manual inbox remains available when offline. */
    });
    return () => {
      active = false;
    };
  }, [client, queryKey]);

  const items = list.data ?? [];
  const unreadItems = useMemo(() => items.filter((n) => !n.read), [items]);
  const unreadCount = unreadItems.length;
  const dotSuppressed =
    localStorage.getItem("keagent.announcement-dot." + owner) === "off";
  const unread = unreadCount > 0 && !dotSuppressed;

  const filteredItems = filter === "unread" ? unreadItems : items;
  const current = items.find((n) => n.id === view?.id);
  const currentIndex = current
    ? filteredItems.findIndex((n) => n.id === current.id)
    : -1;

  // Keep a notice selected when opening the inbox while data finishes loading.
  useEffect(() => {
    if (view && view.layout === "inbox" && !view.id && items.length > 0) {
      const target = items.find((n) => !n.read) ?? items[0];
      if (target) openNotice(target.id, "manual", "inbox");
    }
  }, [view, items]);

  function openManual() {
    manual.current = true;
    setFilter("all");
    const first = items.find((n) => !n.read) ?? items[0];
    openNotice(first?.id ?? "", "manual", "inbox");
    void list.refetch();
  }

  const isSplitInbox =
    view?.layout === "inbox" && (items.length > 1 || filter === "unread");
  const isPopup = view?.layout === "popup";

  const modalTitle = (
    <div className="announcement-modal-title">
      <span className="announcement-modal-icon" aria-hidden="true">
        {isPopup ? <Megaphone size={17} /> : <Bell size={17} />}
      </span>
      <div className="announcement-modal-title-copy">
        <strong>{isPopup ? "最新公告" : "公告中心"}</strong>
        <small>
          {isPopup
            ? items.length > 1
              ? `共 ${items.length} 条有效公告${unreadCount > 0 ? ` · ${unreadCount} 条未读` : ""}`
              : "来自 AI来客 官方通知"
            : items.length > 0
              ? `共 ${items.length} 条公告${unreadCount > 0 ? ` · ${unreadCount} 条未读` : " · 已全部阅读"}`
              : "及时了解版本更新与重要通知"}
        </small>
      </div>
    </div>
  );

  return (
    <>
      <button
        type="button"
        className="nav-item announcement-trigger"
        aria-label={unread ? `公告，有 ${unreadCount} 条未读` : "公告"}
        title={unread ? `公告（${unreadCount} 条未读）` : "公告"}
        onClick={openManual}
      >
        <Badge dot={unread} color="var(--accent)">
          <Bell size={20} strokeWidth={1.9} aria-hidden="true" />
        </Badge>
        <span>公告</span>
        {unread && <span className="nav-count">{unreadCount}</span>}
      </button>

      <Modal
        centered
        className={`announcement-modal${isSplitInbox ? " is-inbox" : " is-single"}`}
        width={isSplitInbox ? 860 : 580}
        title={modalTitle}
        open={view !== null}
        onCancel={() => setView(null)}
        footer={
          <div className="announcement-modal-footer">
            <div className="announcement-footer-left">
              {isPopup && items.length > 1 && (
                <Button
                  icon={<List size={14} />}
                  onClick={() => {
                    manual.current = true;
                    setFilter("all");
                    setView((prev) =>
                      prev ? { ...prev, layout: "inbox" } : prev,
                    );
                  }}
                >
                  全部公告 ({items.length})
                </Button>
              )}
              {isSplitInbox &&
                currentIndex >= 0 &&
                filteredItems.length > 1 && (
                  <div className="announcement-pager">
                    <Button
                      data-diag="ui.AnnouncementInbox.上一条"
                      size="small"
                      icon={<ChevronLeft size={14} />}
                      disabled={currentIndex <= 0}
                      onClick={() => {
                        const prev = filteredItems[currentIndex - 1];
                        if (prev) openNotice(prev.id, "manual", "inbox");
                      }}
                    >
                      上一条
                    </Button>
                    <span className="announcement-pager-index">
                      {currentIndex + 1} / {filteredItems.length}
                    </span>
                    <Button
                      data-diag="ui.AnnouncementInbox.下一条"
                      size="small"
                      disabled={currentIndex >= filteredItems.length - 1}
                      onClick={() => {
                        const next = filteredItems[currentIndex + 1];
                        if (next) openNotice(next.id, "manual", "inbox");
                      }}
                    >
                      下一条 <ChevronRight size={14} />
                    </Button>
                  </div>
                )}
            </div>
            <div className="announcement-footer-right">
              {!isPopup && (
                <Button
                  data-diag="ui.AnnouncementInbox.刷新"
                  icon={<RefreshCw size={14} />}
                  loading={list.isFetching}
                  onClick={() => void list.refetch()}
                >
                  刷新
                </Button>
              )}
              <Button type="primary" onClick={() => setView(null)}>
                {isPopup ? "我知道了" : "关闭"}
              </Button>
            </div>
          </div>
        }
      >
        {list.error && (
          <Alert
            type="warning"
            showIcon
            className="announcement-top-alert"
            title="公告暂时无法刷新"
            action={
              <Button
                data-diag="ui.AnnouncementInbox.重试"
                size="small"
                onClick={() => void list.refetch()}
              >
                重试
              </Button>
            }
          />
        )}

        {list.isPending && !items.length ? (
          <div className="announcement-skeleton">
            <Skeleton active paragraph={{ rows: 5 }} />
          </div>
        ) : !items.length ? (
          !list.error && (
            <div className="announcement-empty">
              <Empty description="当前暂无公告通知" />
            </div>
          )
        ) : isSplitInbox ? (
          <div className="announcement-split">
            <aside className="announcement-sidebar" aria-label="公告列表">
              <div className="announcement-sidebar-head">
                <Segmented
                  block
                  size="small"
                  value={filter}
                  onChange={(val) => {
                    const nextFilter = val as "all" | "unread";
                    setFilter(nextFilter);
                    const nextList =
                      nextFilter === "unread" ? unreadItems : items;
                    if (
                      nextList.length &&
                      !nextList.some((item) => item.id === view?.id)
                    ) {
                      openNotice(nextList[0].id, "manual", "inbox");
                    }
                  }}
                  options={[
                    { label: `全部 (${items.length})`, value: "all" },
                    { label: `未读 (${unreadCount})`, value: "unread" },
                  ]}
                />
              </div>

              <div className="announcement-list">
                {filteredItems.length ? (
                  filteredItems.map((n) => {
                    const active = n.id === view?.id;
                    return (
                      <button
                        className={`announcement-row${active ? " is-active" : ""}${!n.read ? " is-unread" : ""}`}
                        type="button"
                        key={n.id}
                        aria-current={active ? "true" : undefined}
                        onClick={() => openNotice(n.id, "manual", "inbox")}
                      >
                        <div className="announcement-row-top">
                          <span className="announcement-row-title">
                            {!n.read && (
                              <span
                                className="announcement-unread-dot"
                                aria-label="未读"
                              />
                            )}
                            <strong>{n.title}</strong>
                          </span>
                        </div>
                        <p className="announcement-row-snippet">
                          {snippetOf(n.body)}
                        </p>
                        <div className="announcement-row-meta">
                          <time dateTime={n.publishedAt}>
                            {formatShortDate(n.publishedAt)}
                          </time>
                          {n.muted && (
                            <span
                              className="announcement-row-muted"
                              title="已设为不再自动弹出"
                            >
                              <BellOff size={11} aria-hidden="true" />
                              免打扰
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                ) : (
                  <div className="announcement-list-empty">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="所有公告都已读完"
                    />
                  </div>
                )}
              </div>
            </aside>

            <div className="announcement-detail-pane">
              {current && view ? (
                <NoticeArticle
                  key={view.eventId}
                  notice={current}
                  opening={view}
                  queryKey={queryKey}
                  isPopup={false}
                />
              ) : (
                <div className="announcement-empty">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="请从左侧选择一条公告查看详情"
                  />
                </div>
              )}
            </div>
          </div>
        ) : current && view ? (
          <div className="announcement-single-pane">
            <NoticeArticle
              key={view.eventId}
              notice={current}
              opening={view}
              queryKey={queryKey}
              isPopup={isPopup}
            />
          </div>
        ) : (
          <div className="announcement-empty">
            <Empty description="暂无公告" />
          </div>
        )}
      </Modal>
    </>
  );
}
