import { useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Badge,
  Button,
  Checkbox,
  Empty,
  Modal,
  Skeleton,
  Typography,
} from "antd";
import { Bell } from "lucide-react";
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
const fetchNotices = () => authRequest<Notice[]>("announcements.list");
type Opening = { id: string; source: "auto" | "manual"; eventId: string };

function NoticeBody({
  notice,
  queryKey,
  opening,
}: {
  notice: Notice;
  queryKey: string[];
  opening: Opening;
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
        muted === undefined ? opening : { id: notice.id, muted },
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
  }, [opening, saveRead]);
  return (
    <article>
      <Typography.Title level={4} style={{ overflowWrap: "anywhere" }}>
        {notice.title}
      </Typography.Title>
      <Typography.Text type="secondary">
        {new Date(notice.publishedAt).toLocaleDateString("zh-CN")}
      </Typography.Text>
      <p
        style={{
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          lineHeight: 1.8,
        }}
      >
        {notice.body}
      </p>
      <Checkbox
        checked={
          isPending && variables !== undefined ? variables : notice.muted
        }
        disabled={isPending}
        onChange={(e) => saveRead(e.target.checked)}
      >
        此公告不再自动弹出
      </Checkbox>
      {isError && !notice.read && (
        <Alert
          title="已读状态未同步"
          action={<Button onClick={() => saveRead(undefined)}>重试</Button>}
        />
      )}
    </article>
  );
}

export default function AnnouncementInbox() {
  const owner = useContext(OwnerContext);
  const client = useQueryClient();
  const queryKey = useMemo(() => ["announcements", owner], [owner]);
  const [view, setView] = useState<Opening | null>(null);
  function openNotice(id: string, source: Opening["source"]) {
    setView({ id, source, eventId: crypto.randomUUID() });
  }
  const manual = useRef(false);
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
      if (active && !manual.current && show) openNotice(candidate.id, "auto");
    }
    void onEntry().catch(() => {
      /* The manual inbox remains available when offline. */
    });
    return () => {
      active = false;
    };
  }, [client, queryKey]);
  const items = list.data ?? [];
  const current = items.find((n) => n.id === view?.id);
  const unread =
    items.some((n) => !n.read) &&
    localStorage.getItem("keagent.announcement-dot." + owner) !== "off";
  function openManual() {
    manual.current = true;
    openNotice((items.find((n) => !n.read) ?? items[0])?.id ?? "", "manual");
    void list.refetch();
  }
  return (
    <>
      <button
        type="button"
        className="nav-item announcement-trigger"
        aria-label={unread ? "公告，有未读" : "公告"}
        onClick={openManual}
      >
        <Badge dot={unread} color="#5486ae">
          <Bell size={20} aria-hidden="true" />
        </Badge>
        <span>公告</span>
      </button>
      <Modal
        centered
        title="我的公告"
        open={view !== null}
        onCancel={() => setView(null)}
        styles={{ body: { maxHeight: "60vh", overflowY: "auto" } }}
        footer={
          <>
            {current && items.length > 1 && (
              <Button onClick={() => openNotice("", "manual")}>全部公告</Button>
            )}
            <Button type="primary" onClick={() => setView(null)}>
              关闭
            </Button>
          </>
        }
      >
        {list.error && (
          <Alert
            type="warning"
            title="公告暂时无法刷新"
            action={<Button onClick={() => void list.refetch()}>重试</Button>}
          />
        )}
        {current && view ? (
          <NoticeBody
            key={view.eventId}
            notice={current}
            opening={view}
            queryKey={queryKey}
          />
        ) : list.isPending ? (
          <Skeleton active />
        ) : items.length ? (
          items.map((n) => (
            <button
              className="announcement-row"
              type="button"
              key={n.id}
              onClick={() => openNotice(n.id, "manual")}
            >
              <strong>{n.title}</strong>
              <small>
                {new Date(n.publishedAt).toLocaleDateString("zh-CN")}
                {n.read ? "" : " · 未读"}
              </small>
            </button>
          ))
        ) : (
          !list.error && <Empty description="暂无公告" />
        )}
      </Modal>
    </>
  );
}
