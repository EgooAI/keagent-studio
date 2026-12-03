import { useState } from "react";
import {
  Alert,
  Button,
  Input,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
} from "antd";
import { RefreshCw, Users } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";
import { dateTime } from "./admin-api";

interface Totals {
  audience: number;
  targetRead: number;
  readers: number;
  auto: number;
  manual: number;
  muted: number;
}
interface Day {
  day: string;
  auto: number;
  manual: number;
  viewers: number;
  newReaders: number;
}
interface Person {
  userId: string;
  name: string;
  email: string;
  targeted: boolean;
  muted: boolean;
  auto: number;
  manual: number;
  readAt: string | null;
  lastView: string | null;
}
interface Stats {
  totals: Totals;
  daily: Day[];
  items: Person[];
  total: number;
}

export default function AnnouncementStats({
  id,
  title,
  scope,
  onClose,
}: {
  id: string;
  title: string;
  scope: string;
  onClose: () => void;
}) {
  const [days, setDays] = useState(7),
    [page, setPage] = useState(1),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState("");
  const params = new URLSearchParams({
    id,
    days: String(days),
    page: String(page),
    search,
    status,
  });
  const report = useQuery({
    queryKey: ["admin", "announcement-stats", params.toString()],
    queryFn: () =>
      serviceRequest<Stats>("/v1/admin/announcements/stats?" + params),
  });
  const t = report.data?.totals;
  const readRate =
    t && t.audience > 0
      ? Math.round(((100 * t.targetRead) / t.audience) * 10) / 10
      : null;

  return (
    <Modal
      open
      centered
      width={980}
      title={
        <div className="admin-notice-modal-head">
          <strong>公告阅读统计 · {title}</strong>
          <small>查看目标范围触达率、每日阅读趋势与用户明细</small>
        </div>
      }
      onCancel={onClose}
      footer={<Button onClick={onClose}>关闭</Button>}
      styles={{ body: { maxHeight: "72vh", overflowY: "auto" } }}
    >
      <div className="admin-notice-stats-top">
        <Tag className="admin-notice-scope-tag">
          <Users size={12} aria-hidden="true" style={{ marginRight: 5 }} />
          {scope}
        </Tag>
        <Button
          size="small"
          icon={<RefreshCw size={13} />}
          loading={report.isFetching}
          onClick={() => void report.refetch()}
        >
          刷新统计
        </Button>
      </div>

      {report.error && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 14 }}
          title="统计读取失败"
          description={report.error.message}
        />
      )}

      {t && (
        <div className="admin-notice-stats-kpis">
          <div className="admin-notice-kpi">
            <span>范围内阅读率</span>
            <strong>{readRate !== null ? `${readRate}%` : "—"}</strong>
            {readRate !== null && (
              <Progress
                percent={readRate}
                showInfo={false}
                size="small"
                strokeColor="var(--accent)"
              />
            )}
            <small>
              已读 {t.targetRead} / 目标 {t.audience}（未读{" "}
              {Math.max(0, t.audience - t.targetRead)}）
            </small>
          </div>
          <div className="admin-notice-kpi">
            <span>累计已读人数</span>
            <strong>{t.readers}</strong>
            <small>含历史上曾处于目标范围的已读账号</small>
          </div>
          <div className="admin-notice-kpi">
            <span>累计展示次数</span>
            <strong>{t.auto + t.manual}</strong>
            <small>
              自动弹出 {t.auto} 次 · 手动查看 {t.manual} 次
            </small>
          </div>
          <div className="admin-notice-kpi">
            <span>不再自动弹出</span>
            <strong>{t.muted}</strong>
            <small>勾选免打扰的用户数</small>
          </div>
        </div>
      )}

      <div className="admin-notice-stats-section">
        <div className="admin-notice-stats-section-head">
          <h3>每日阅读趋势</h3>
          <Segmented
            size="small"
            value={days}
            onChange={(v) => setDays(Number(v))}
            options={[
              { label: "近 7 天", value: 7 },
              { label: "近 30 天", value: 30 },
            ]}
          />
        </div>
        <Table<Day>
          size="small"
          rowKey="day"
          loading={report.isPending}
          pagination={false}
          scroll={{ y: 220 }}
          dataSource={report.data?.daily ?? []}
          columns={[
            { title: "日期（北京时间）", dataIndex: "day" },
            { title: "首次阅读人数", dataIndex: "newReaders" },
            { title: "当日查看人数", dataIndex: "viewers" },
            { title: "自动弹出次数", dataIndex: "auto" },
            { title: "手动查看次数", dataIndex: "manual" },
          ]}
        />
      </div>

      <div className="admin-notice-stats-section">
        <div className="admin-notice-stats-section-head">
          <h3>用户明细</h3>
          <Space wrap>
            <Input.Search
              allowClear
              placeholder="搜索姓名、邮箱或账号 ID"
              style={{ width: 240 }}
              onSearch={(v) => {
                setSearch(v.trim());
                setPage(1);
              }}
            />
            <Select
              aria-label="阅读状态"
              value={status}
              style={{ width: 132 }}
              onChange={(v) => {
                setStatus(v);
                setPage(1);
              }}
              options={[
                { value: "", label: "全部状态" },
                { value: "read", label: "已读" },
                { value: "unread", label: "未读" },
                { value: "muted", label: "不再弹出" },
              ]}
            />
          </Space>
        </div>
        <Table<Person>
          size="small"
          scroll={{ x: 850 }}
          rowKey="userId"
          loading={report.isPending}
          dataSource={report.data?.items ?? []}
          pagination={{
            current: page,
            pageSize: 20,
            total: report.data?.total ?? 0,
            onChange: setPage,
            showSizeChanger: false,
          }}
          columns={[
            {
              title: "用户",
              render: (_, p) => (
                <div>
                  <strong>{p.name || p.userId}</strong>
                  <div className="admin-muted" style={{ marginTop: 1 }}>
                    {p.email}
                  </div>
                  {!p.targeted && (
                    <Tag style={{ marginTop: 4 }}>历史接收用户</Tag>
                  )}
                </div>
              ),
            },
            {
              title: "阅读状态",
              width: 96,
              render: (_, p) => (
                <Tag color={p.readAt ? "green" : undefined}>
                  {p.readAt ? "已读" : "未读"}
                </Tag>
              ),
            },
            { title: "自动弹出", dataIndex: "auto", width: 88 },
            { title: "手动查看", dataIndex: "manual", width: 88 },
            {
              title: "不再弹出",
              width: 96,
              render: (_, p) =>
                p.muted ? <Tag color="orange">已勾选</Tag> : "—",
            },
            {
              title: "首次阅读",
              width: 156,
              render: (_, p) => (p.readAt ? dateTime(p.readAt) : "—"),
            },
            {
              title: "最近查看",
              width: 156,
              render: (_, p) => (p.lastView ? dateTime(p.lastView) : "—"),
            },
          ]}
        />
      </div>

      <p className="admin-muted" style={{ marginTop: 14 }}>
        阅读率按当前目标用户计算。历史已读记录计入阅读人数；展示次数和当日查看人数从支持来源记录的客户端打开正文时开始统计。
      </p>
    </Modal>
  );
}
