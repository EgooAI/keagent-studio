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
  Input,
  Modal,
  Segmented,
  Skeleton,
  Tag,
} from "antd";
import {
  Bell,
  BellOff,
  Calendar,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  List,
  Megaphone,
  RefreshCw,
  Search,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { authRequest } from "@keagent/api-client";
import { OwnerContext } from "../lib/owner";
import { StartupNotices } from "./DesktopUpdateNotice";
import { useSseHealthy } from "../lib/desktopEvents";
import {
  announcementsQueryKey,
  fetchNotices,
  filterNotices,
  isActiveUnread,
  isExpiredNotice,
  nextPopupCandidate,
  OPEN_ANNOUNCEMENTS_EVENT,
  type Notice,
  type NoticeFilter,
} from "../lib/announcements";

type Opening = {
  id: string;
  source: "auto" | "manual";
  eventId: string;
  layout: "popup" | "inbox";
};

const URL_PATTERN = /(https?:\/\/[^\s<>"'，。；！？、）】》]+)/g;
const SECTION_HEADING = /^【[^】]{1,30}】$/;

function renderLineWithLinks(
  line: string,
  onOpenExternal: (url: string) => void,
): ReactNode {
  const parts = line.split(URL_PATTERN);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <a
        key={idx}
        className="announcement-inline-link"
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          if (window.desktop?.openExternal) {
            e.preventDefault();
            onOpenExternal(part);
          }
        }}
      >
        {part}
        <ExternalLink size={12} aria-hidden="true" />
      </a>
    ) : (
      part
    ),
  );
}

function renderRichText(
  text: string,
  onOpenExternal: (url: string) => void,
): ReactNode {
  const lines = text.split("\n");
  return lines.map((line, lineIdx) => {
    const trimmed = line.trim();
    if (SECTION_HEADING.test(trimmed)) {
      return (
        <div key={lineIdx} className="announcement-body-heading">
          {trimmed}
        </div>
      );
    }
    if (trimmed === "") {
      return <div key={lineIdx} className="announcement-body-gap" />;
    }
    const bullet = trimmed.startsWith("• ") || trimmed.startsWith("- ");
    return (
      <div
        key={lineIdx}
        className={
          bullet ? "announcement-body-line is-bullet" : "announcement-body-line"
        }
      >
        {renderLineWithLinks(line, onOpenExternal)}
      </div>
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
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return (
      "今天 " +
      date.toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    );
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString("zh-CN", {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "2-digit",
    day: "2-digit",
  });
}

function formatExpiryDate(iso?: string) {
  if (!iso) return "";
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

function NoticeArticle({
  notice,
  queryKey,
  opening,
  isPopup,
}: {
  notice: Notice;
  queryKey: readonly string[];
  opening: Opening;
  isPopup: boolean;
}) {
  const client = useQueryClient();
  const { message } = App.useApp();
  const expired = isExpiredNotice(notice);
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
  const expiryText = formatExpiryDate(notice.expiresAt);

  function handleOpenExternal(url: string) {
    void window.desktop?.openExternal?.(url).catch(() => {
      void message.error("无法打开链接，请手动复制网址");
    });
  }

  return (
    <article className="announcement-article">
      <header className="announcement-article-head">
        <div className="announcement-article-badges">
          <span
            className={`announcement-kind-pill${expired ? " is-expired" : ""}`}
          >
            <Megaphone size={13} aria-hidden="true" />
            {expired ? "历史公告" : isPopup ? "新公告通知" : "系统公告"}
          </span>
          {expired && (
            <Tag className="announcement-expired-tag">
              已过期 · 30 天内可回看
            </Tag>
          )}
          {!expired && mutedChecked && (
            <Tag className="announcement-muted-tag">已设为不再自动弹出</Tag>
          )}
        </div>
        <h3 className="announcement-article-title">{notice.title}</h3>
        <div className="announcement-article-meta">
          <span className="announcement-meta-item">
            <Calendar size={13} aria-hidden="true" />
            <time dateTime={notice.publishedAt}>
              发布于 {formatPublishedDate(notice.publishedAt)}
            </time>
          </span>
          {expiryText && (
            <span className="announcement-meta-item">
              <Clock size={13} aria-hidden="true" />
              <span>
                {expired ? `已于 ${expiryText} 过期` : `展示至 ${expiryText}`}
              </span>
            </span>
          )}
        </div>
      </header>

      <div className="announcement-article-body">
        {renderRichText(notice.body, handleOpenExternal)}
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

      {!expired && (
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
              : "已读公告不会重复弹出，勾选可彻底免打扰"}
          </span>
        </div>
      )}
    </article>
  );
}

export default function AnnouncementInbox() {
  const { deferAnnouncements, setReading } = useContext(StartupNotices);
  const healthy = useSseHealthy();
  const owner = useContext(OwnerContext);
  const client = useQueryClient();
  const { message } = App.useApp();
  const queryKey = useMemo(() => announcementsQueryKey(owner), [owner]);
  const [view, setView] = useState<Opening | null>(null);
  const [filter, setFilter] = useState<NoticeFilter>("all");
  const [search, setSearch] = useState("");
  const viewRef = useRef<Opening | null>(null);
  viewRef.current = view;
  const poppedIdsRef = useRef<Set<string>>(new Set());
  const popupInFlightRef = useRef(false);

  useEffect(() => {
    if (!view) return;
    setReading(true);
    return () => setReading(false);
  }, [view, setReading]);

  // Reset per-session popup tracking when switching accounts.
  useEffect(() => {
    poppedIdsRef.current.clear();
    popupInFlightRef.current = false;
    setView(null);
    setFilter("all");
    setSearch("");
  }, [owner]);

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
    staleTime: 30_000,
    refetchInterval: healthy ? false : 120_000,
    refetchIntervalInBackground: false,
    retry: false,
  });

  // Immediately re-check for newly published notices when returning to the app window.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== "visible") return;
      const updatedAt = client.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
      if (Date.now() - updatedAt >= 30_000) void list.refetch();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [client, queryKey, list.refetch]);

  const items = list.data ?? [];
  const activeUnreadItems = useMemo(
    () => items.filter((n) => isActiveUnread(n)),
    [items],
  );
  const expiredItems = useMemo(
    () => items.filter((n) => isExpiredNotice(n)),
    [items],
  );
  const unreadCount = activeUnreadItems.length;
  const expiredCount = expiredItems.length;
  const dotSuppressed =
    localStorage.getItem("keagent.announcement-dot." + owner) === "off";
  const unread = unreadCount > 0 && !dotSuppressed;

  // Pop up on startup or when a refresh receives a new unread active notice.
  useEffect(() => {
    if (
      deferAnnouncements ||
      !items.length ||
      view !== null ||
      popupInFlightRef.current
    )
      return;
    const candidate = nextPopupCandidate(items, poppedIdsRef.current);
    if (!candidate) return;
    poppedIdsRef.current.add(candidate.id);
    popupInFlightRef.current = true;
    setReading(true);
    let active = true;
    let opened = false;
    void authRequest<{ show: boolean }>("announcements.popup", [
      { id: candidate.id },
    ])
      .then(({ show }) => {
        if (active && show && viewRef.current === null) {
          opened = true;
          openNotice(candidate.id, "auto", "popup");
        }
      })
      .catch(() => {
        // Offline or transient failure: allow retry on a future refresh.
        poppedIdsRef.current.delete(candidate.id);
      })
      .finally(() => {
        popupInFlightRef.current = false;
        if (active && !opened) setReading(false);
      });
    return () => {
      active = false;
      setReading(false);
    };
  }, [items, view, deferAnnouncements, setReading]);

  // Allow Dashboard banner or other surfaces to open the dual-column Announcement Center.
  useEffect(() => {
    const handler = (event: Event) => {
      const targetId = (event as CustomEvent<{ id?: string }>).detail?.id;
      setFilter("all");
      setSearch("");
      const target =
        (targetId && items.find((n) => n.id === targetId)) ||
        items.find((n) => isActiveUnread(n)) ||
        items[0];
      openNotice(target?.id ?? "", "manual", "inbox");
      void list.refetch();
    };
    window.addEventListener(OPEN_ANNOUNCEMENTS_EVENT, handler);
    return () => window.removeEventListener(OPEN_ANNOUNCEMENTS_EVENT, handler);
  }, [items, list.refetch]);

  const markAllRead = useMutation({
    mutationFn: () => authRequest("announcements.read", [{ all: true }]),
    onSuccess: () => {
      client.setQueryData<Notice[]>(queryKey, (prev) =>
        prev?.map((n) => ({ ...n, read: true })),
      );
      void message.success("已将全部公告标为已读");
    },
    onError: () => {
      void message.error("标记已读失败，请重试");
    },
  });

  const filteredItems = useMemo(
    () => filterNotices(items, filter, search),
    [items, filter, search],
  );
  const current = items.find((n) => n.id === view?.id);
  const currentIndex = current
    ? filteredItems.findIndex((n) => n.id === current.id)
    : -1;

  // Keep a notice selected when opening the inbox while data finishes loading.
  useEffect(() => {
    if (view && view.layout === "inbox" && !view.id && items.length > 0) {
      const target = items.find((n) => isActiveUnread(n)) ?? items[0];
      if (target) openNotice(target.id, "manual", "inbox");
    }
  }, [view, items]);

  function openManual() {
    setFilter("all");
    setSearch("");
    const first = items.find((n) => isActiveUnread(n)) ?? items[0];
    openNotice(first?.id ?? "", "manual", "inbox");
    void list.refetch();
  }

  const isPopup = view?.layout === "popup";
  // Always use the dual-column split modal in Announcement Center once items exist.
  const isSplitInbox = view?.layout === "inbox" && items.length > 0;
  const remainingUnreadInPopup = useMemo(
    () => activeUnreadItems.filter((n) => n.id !== current?.id),
    [activeUnreadItems, current?.id],
  );
  const nextUnreadInPopup = remainingUnreadInPopup[0];

  const filterOptions = useMemo(() => {
    const opts: { label: string; value: NoticeFilter }[] = [
      { label: `全部 (${items.length})`, value: "all" },
      { label: `未读 (${unreadCount})`, value: "unread" },
    ];
    if (expiredCount > 0) {
      opts.push({ label: `历史 (${expiredCount})`, value: "expired" });
    }
    return opts;
  }, [items.length, unreadCount, expiredCount]);

  const modalTitle = (
    <div className="announcement-modal-title">
      <span className="announcement-modal-icon" aria-hidden="true">
        {isPopup ? <Megaphone size={17} /> : <Bell size={17} />}
      </span>
      <div className="announcement-modal-title-copy">
        <strong>{isPopup ? "新公告通知" : "公告中心"}</strong>
        <small>
          {isPopup
            ? remainingUnreadInPopup.length > 0
              ? `另有 ${remainingUnreadInPopup.length} 条未读公告待查看`
              : items.length > 1
                ? `共 ${items.length} 条公告 · 来自 温度家 官方通知`
                : "来自 温度家 官方通知"
            : items.length > 0
              ? `共 ${items.length} 条公告${unreadCount > 0 ? ` · ${unreadCount} 条未读` : " · 已全部阅读"}${expiredCount > 0 ? ` · 含 ${expiredCount} 条 30 天内历史` : ""}`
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
        <Badge dot={unread} color="#ef4444">
          <Bell size={20} strokeWidth={1.9} aria-hidden="true" />
        </Badge>
        <span>公告</span>
        {unread && (
          <span className="nav-count announcement-unread-pill">
            {unreadCount}
          </span>
        )}
      </button>

      <Modal
        centered
        className={`announcement-modal${isSplitInbox ? " is-inbox" : " is-single"}`}
        width={isSplitInbox ? 880 : 600}
        title={modalTitle}
        open={view !== null}
        onCancel={() => setView(null)}
        footer={
          <div className="announcement-modal-footer">
            <div className="announcement-footer-left">
              {isPopup && items.length > 0 && (
                <Button
                  icon={<List size={14} />}
                  onClick={() => {
                    setFilter("all");
                    setSearch("");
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
              {isPopup && nextUnreadInPopup ? (
                <>
                  <Button onClick={() => setView(null)}>稍后查看</Button>
                  <Button
                    type="primary"
                    onClick={() => {
                      poppedIdsRef.current.add(nextUnreadInPopup.id);
                      openNotice(nextUnreadInPopup.id, "auto", "popup");
                    }}
                  >
                    下一条未读 ({remainingUnreadInPopup.length})
                  </Button>
                </>
              ) : (
                <Button type="primary" onClick={() => setView(null)}>
                  {isPopup ? "我知道了" : "关闭"}
                </Button>
              )}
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
                {items.length > 1 && (
                  <Input
                    allowClear
                    size="small"
                    prefix={<Search size={13} aria-hidden="true" />}
                    placeholder="搜索公告标题或内容…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                )}
                <Segmented
                  block
                  size="small"
                  value={filter}
                  onChange={(val) => {
                    const nextFilter = val as NoticeFilter;
                    setFilter(nextFilter);
                    const nextList = filterNotices(items, nextFilter, search);
                    if (
                      nextList.length &&
                      !nextList.some((item) => item.id === view?.id)
                    ) {
                      openNotice(nextList[0].id, "manual", "inbox");
                    }
                  }}
                  options={filterOptions}
                />
                {unreadCount > 0 && (
                  <div className="announcement-sidebar-actions">
                    <Button
                      type="link"
                      size="small"
                      className="announcement-mark-all"
                      icon={<CheckCheck size={13} aria-hidden="true" />}
                      loading={markAllRead.isPending}
                      onClick={() => markAllRead.mutate()}
                    >
                      全部标为已读
                    </Button>
                  </div>
                )}
              </div>

              <div className="announcement-list">
                {filteredItems.length ? (
                  filteredItems.map((n) => {
                    const active = n.id === view?.id;
                    const expired = isExpiredNotice(n);
                    const rowUnread = isActiveUnread(n);
                    return (
                      <button
                        className={`announcement-row${active ? " is-active" : ""}${rowUnread ? " is-unread" : ""}${expired ? " is-expired" : ""}`}
                        type="button"
                        key={n.id}
                        aria-current={active ? "true" : undefined}
                        onClick={() => openNotice(n.id, "manual", "inbox")}
                      >
                        <div className="announcement-row-top">
                          <span className="announcement-row-title">
                            {rowUnread && (
                              <span
                                className="announcement-unread-dot"
                                aria-label="未读"
                              />
                            )}
                            <strong>{n.title}</strong>
                          </span>
                        </div>
                        <div className="announcement-row-meta">
                          <time dateTime={n.publishedAt}>
                            {formatShortDate(n.publishedAt)}
                          </time>
                          <span className="announcement-row-flags">
                            {expired && (
                              <span className="announcement-row-expired">
                                已过期
                              </span>
                            )}
                            {!expired && n.muted && (
                              <span
                                className="announcement-row-muted"
                                title="已设为不再自动弹出"
                              >
                                <BellOff size={11} aria-hidden="true" />
                                免打扰
                              </span>
                            )}
                          </span>
                        </div>
                      </button>
                    );
                  })
                ) : (
                  <div className="announcement-list-empty">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        search.trim()
                          ? "没有匹配的公告"
                          : filter === "unread"
                            ? "所有公告都已读完"
                            : "暂无历史公告"
                      }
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
