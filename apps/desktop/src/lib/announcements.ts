import { authRequest } from "@keagent/api-client";

export type Notice = {
  id: string;
  title: string;
  body: string;
  publishedAt: string;
  expiresAt?: string;
  expired?: boolean;
  read: boolean;
  muted: boolean;
};

export type NoticeFilter = "all" | "unread" | "expired";

export const OPEN_ANNOUNCEMENTS_EVENT = "keagent:open-announcements";

export function announcementsQueryKey(owner: string) {
  return ["announcements", owner] as const;
}

export async function fetchNotices() {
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

export function isExpiredNotice(notice: Notice, now = Date.now()): boolean {
  if (notice.expired === true) return true;
  if (notice.expiresAt) {
    const expires = Date.parse(notice.expiresAt);
    if (Number.isFinite(expires) && expires <= now) return true;
  }
  return false;
}

export function isActiveUnread(notice: Notice, now = Date.now()): boolean {
  return !isExpiredNotice(notice, now) && !notice.read;
}

export function nextPopupCandidate(
  items: Notice[],
  poppedIds: ReadonlySet<string>,
  now = Date.now(),
): Notice | undefined {
  return items.find(
    (n) => isActiveUnread(n, now) && !n.muted && !poppedIds.has(n.id),
  );
}

export function filterNotices(
  items: Notice[],
  filter: NoticeFilter,
  search: string,
  now = Date.now(),
): Notice[] {
  const keyword = search.trim().toLowerCase();
  return items.filter((n) => {
    if (filter === "unread" && !isActiveUnread(n, now)) return false;
    if (filter === "expired" && !isExpiredNotice(n, now)) return false;
    if (!keyword) return true;
    return (
      n.title.toLowerCase().includes(keyword) ||
      n.body.toLowerCase().includes(keyword)
    );
  });
}

export function openAnnouncementsCenter(id?: string) {
  window.dispatchEvent(
    new CustomEvent<{ id?: string }>(OPEN_ANNOUNCEMENTS_EVENT, {
      detail: { id },
    }),
  );
}
