import { Progress, Space, Tag, Tooltip } from "antd";
import type { PortalStore } from "@keagent/shared-types";

export const storeStatusMeta: Record<
  PortalStore["status"],
  { label: string; color: string }
> = {
  active: { label: "有效", color: "green" },
  pending: { label: "待开通", color: "gold" },
  disabled: { label: "已停用", color: "default" },
  expired: { label: "已到期", color: "red" },
};

export function StoreStatusTag({ status }: { status: PortalStore["status"] }) {
  const meta = storeStatusMeta[status] ?? { label: status, color: "default" };
  return <Tag color={meta.color}>{meta.label}</Tag>;
}

export function StoreActivityTag({
  row,
  compact = false,
}: {
  row: PortalStore;
  compact?: boolean;
}) {
  if (row.produced30 === 0) {
    return (
      <Tooltip title="近 30 日零产出">
        <Tag color="red">{compact ? "30日零产" : "近 30 日零产出"}</Tag>
      </Tooltip>
    );
  }
  if (row.produced7 === 0) {
    return (
      <Tooltip title="近 7 日零产出">
        <Tag color="orange">{compact ? "7日零产" : "近 7 日零产出"}</Tag>
      </Tooltip>
    );
  }
  return <Tag color="green">活跃正常</Tag>;
}

export function ExpiryBadge({
  expiresAt,
  mode,
}: {
  expiresAt?: string | null;
  mode?: string;
}) {
  if (!expiresAt)
    return (
      <span className="admin-empty-val">
        {mode === "permanent"
          ? "永久有效"
          : mode === "store"
            ? "跟随门店"
            : "未设置"}
      </span>
    );
  const dateText = new Date(expiresAt).toLocaleDateString("sv-SE");
  const remaining = Date.parse(expiresAt) - Date.now();
  return (
    <div className="admin-expiry-cell">
      <span className="admin-num">{dateText}</span>
      {remaining <= 0 ? (
        <Tag color="red">已到期</Tag>
      ) : remaining <= 30 * 24 * 60 * 60 * 1000 ? (
        <Tag color="orange">30 天内到期</Tag>
      ) : null}
    </div>
  );
}

export const storeActivityCompactColumn = {
  title: "本月出片 / 活跃",
  width: 152,
  render: (_: unknown, row: PortalStore) => {
    const count = row.producedThisMonth ?? 0;
    const pct = Math.floor((count * 100) / (row.outputTarget || 600));
    return (
      <div className="admin-progress-cell admin-progress-cell-compact">
        <div className="admin-progress-meta">
          <span className="admin-progress-numbers">
            <strong className="admin-num">{count}</strong>
            <span className="admin-muted">
              /{row.outputTarget || 600} ({pct}%)
            </span>
          </span>
          <StoreActivityTag row={row} compact />
        </div>
        <Progress
          percent={Math.min(100, pct)}
          size="small"
          showInfo={false}
          strokeColor={
            pct >= 100 ? "#16a34a" : pct >= 50 ? "#2563eb" : "#f59e0b"
          }
        />
      </div>
    );
  },
};

export const storeActivityColumns = [
  {
    title: "活跃预警",
    width: 150,
    render: (_: unknown, row: PortalStore) => (
      <Space size={4} wrap>
        <StoreActivityTag row={row} />
      </Space>
    ),
  },
  {
    title: "本月出片 / 目标",
    width: 210,
    render: (_: unknown, row: PortalStore) => {
      const count = row.producedThisMonth ?? 0;
      const pct = Math.floor((count * 100) / (row.outputTarget || 600));
      return (
        <div className="admin-progress-cell">
          <div className="admin-progress-meta">
            <strong className="admin-num">{count}</strong>
            <span className="admin-muted">
              / {row.outputTarget || 600} 条（{pct}%）
            </span>
          </div>
          <Progress
            percent={Math.min(100, pct)}
            size="small"
            showInfo={false}
            strokeColor={
              pct >= 100 ? "#16a34a" : pct >= 50 ? "#2563eb" : "#f59e0b"
            }
          />
        </div>
      );
    },
  },
];
