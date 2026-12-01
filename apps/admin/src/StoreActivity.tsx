import { Progress, Space, Tag } from "antd";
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

export function ExpiryBadge({ expiresAt }: { expiresAt?: string | null }) {
  if (!expiresAt) return <span className="admin-empty-val">—</span>;
  const dateText = expiresAt.slice(0, 10);
  const remaining = Date.parse(expiresAt) - Date.now();
  return (
    <Space size={6} wrap>
      <span className="admin-num">{dateText}</span>
      {remaining <= 0 ? (
        <Tag color="red">已到期</Tag>
      ) : remaining <= 30 * 24 * 60 * 60 * 1000 ? (
        <Tag color="orange">30 天内到期</Tag>
      ) : null}
    </Space>
  );
}

export const storeActivityColumns = [
  {
    title: "活跃预警",
    width: 150,
    render: (_: unknown, row: PortalStore) => {
      if (row.produced30 === 0) {
        return (
          <Space size={4} wrap>
            <Tag color="red">近 30 日零产出</Tag>
          </Space>
        );
      }
      if (row.produced7 === 0) {
        return <Tag color="orange">近 7 日零产出</Tag>;
      }
      return <Tag color="green">活跃正常</Tag>;
    },
  },
  {
    title: "本月出片 / 600 条目标",
    width: 210,
    render: (_: unknown, row: PortalStore) => {
      const count = row.producedThisMonth ?? 0;
      const pct = Math.floor((count * 100) / 600);
      return (
        <div className="admin-progress-cell">
          <div className="admin-progress-meta">
            <strong className="admin-num">{count}</strong>
            <span className="admin-muted">/ 600 条（{pct}%）</span>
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
