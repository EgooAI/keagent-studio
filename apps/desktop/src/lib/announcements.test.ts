import { describe, expect, it } from "vitest";
import {
  filterNotices,
  isActiveUnread,
  isExpiredNotice,
  nextPopupCandidate,
  type Notice,
} from "./announcements";

const now = Date.parse("2026-12-05T12:00:00Z");

const notices: Notice[] = [
  {
    id: "n-read",
    title: "已读进行中公告",
    body: "已经读过的内容",
    publishedAt: "2026-12-05T10:00:00Z",
    expiresAt: "2026-12-10T10:00:00Z",
    expired: false,
    read: true,
    muted: false,
  },
  {
    id: "n-unread",
    title: "新版本上线通知",
    body: "支持 30 天历史公告回看",
    publishedAt: "2026-12-05T11:00:00Z",
    expiresAt: "2026-12-12T11:00:00Z",
    expired: false,
    read: false,
    muted: false,
  },
  {
    id: "n-muted",
    title: "免打扰未读公告",
    body: "不会主动弹窗",
    publishedAt: "2026-12-05T09:00:00Z",
    expiresAt: "2026-12-12T09:00:00Z",
    expired: false,
    read: false,
    muted: true,
  },
  {
    id: "n-expired",
    title: "上月维护通知",
    body: "历史回看条目",
    publishedAt: "2026-11-20T08:00:00Z",
    expiresAt: "2026-11-27T08:00:00Z",
    expired: true,
    read: false,
    muted: false,
  },
];

describe("announcements helpers", () => {
  it("never pops already-read, muted, expired, or session-popped notices", () => {
    const popped = new Set<string>();
    expect(nextPopupCandidate(notices, popped, now)?.id).toBe("n-unread");
    popped.add("n-unread");
    expect(nextPopupCandidate(notices, popped, now)).toBeUndefined();
    expect(
      nextPopupCandidate([notices[0], notices[2], notices[3]], new Set(), now),
    ).toBeUndefined();
  });

  it("treats expired notices as history rather than active unread", () => {
    expect(isExpiredNotice(notices[3], now)).toBe(true);
    expect(isActiveUnread(notices[3], now)).toBe(false);
    expect(isActiveUnread(notices[1], now)).toBe(true);
  });

  it("filters notices by tab and search keyword across title and body", () => {
    expect(filterNotices(notices, "all", "", now)).toHaveLength(4);
    expect(filterNotices(notices, "unread", "", now).map((n) => n.id)).toEqual([
      "n-unread",
      "n-muted",
    ]);
    expect(filterNotices(notices, "expired", "", now).map((n) => n.id)).toEqual(
      ["n-expired"],
    );
    expect(
      filterNotices(notices, "all", "历史公告", now).map((n) => n.id),
    ).toEqual(["n-unread"]);
    expect(filterNotices(notices, "all", "维护", now).map((n) => n.id)).toEqual(
      ["n-expired"],
    );
  });
});
