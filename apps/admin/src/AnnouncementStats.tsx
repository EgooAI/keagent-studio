import { useState } from "react";
import {
  Alert,
  Button,
  Descriptions,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Table,
} from "antd";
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
  return (
    <Modal
      open
      centered
      width={980}
      title={"公告统计 · " + title}
      onCancel={onClose}
      footer={<Button onClick={onClose}>关闭</Button>}
      styles={{ body: { maxHeight: "70vh", overflowY: "auto" } }}
    >
      <Space wrap>
        <span>{scope}</span>
        <Button
          loading={report.isFetching}
          onClick={() => void report.refetch()}
        >
          刷新统计
        </Button>
      </Space>
      {report.error && (
        <Alert
          type="error"
          title="统计读取失败"
          description={report.error.message}
        />
      )}
      {t && (
        <Descriptions
          bordered
          size="small"
          column={{ xs: 1, sm: 2, md: 3 }}
          style={{ marginBlock: 16 }}
          items={[
            { key: "audience", label: "当前目标人数", children: t.audience },
            { key: "reached", label: "范围内已读", children: t.targetRead },
            {
              key: "unread",
              label: "范围内未读",
              children: t.audience - t.targetRead,
            },
            {
              key: "rate",
              label: "范围内阅读率",
              children: t.audience
                ? ((100 * t.targetRead) / t.audience).toFixed(1) + "%"
                : "—",
            },
            { key: "read", label: "累计已读人数", children: t.readers },
            { key: "muted", label: "不再弹出人数", children: t.muted },
            { key: "all", label: "累计展示次数", children: t.auto + t.manual },
            { key: "auto", label: "自动弹出次数", children: t.auto },
            { key: "manual", label: "手动查看次数", children: t.manual },
          ]}
        />
      )}
      <h3>每日阅读趋势</h3>
      <Segmented
        value={days}
        onChange={(v) => setDays(Number(v))}
        options={[
          { label: "近 7 天", value: 7 },
          { label: "近 30 天", value: 30 },
        ]}
      />
      <Table<Day>
        size="small"
        rowKey="day"
        loading={report.isPending}
        pagination={false}
        scroll={{ y: 224 }}
        dataSource={report.data?.daily ?? []}
        columns={[
          { title: "日期（北京时间）", dataIndex: "day" },
          { title: "首次阅读人数", dataIndex: "newReaders" },
          { title: "当日查看人数", dataIndex: "viewers" },
          { title: "自动弹出次数", dataIndex: "auto" },
          { title: "手动查看次数", dataIndex: "manual" },
        ]}
      />
      <h3>用户明细</h3>
      <Space wrap>
        <Input.Search
          allowClear
          placeholder="搜索姓名、邮箱或账号 ID"
          onSearch={(v) => {
            setSearch(v.trim());
            setPage(1);
          }}
        />
        <Select
          aria-label="阅读状态"
          value={status}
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
              <>
                <strong>{p.name || p.userId}</strong>
                <div>{p.email}</div>
                {!p.targeted && <small>历史接收用户</small>}
              </>
            ),
          },
          { title: "阅读状态", render: (_, p) => (p.readAt ? "已读" : "未读") },
          { title: "自动弹出", dataIndex: "auto" },
          { title: "手动查看", dataIndex: "manual" },
          { title: "不再弹出", render: (_, p) => (p.muted ? "已勾选" : "—") },
          {
            title: "首次阅读",
            render: (_, p) => (p.readAt ? dateTime(p.readAt) : "—"),
          },
          {
            title: "最近查看",
            render: (_, p) => (p.lastView ? dateTime(p.lastView) : "—"),
          },
        ]}
      />
      <p className="admin-muted">
        阅读率按当前目标用户计算。历史已读记录计入阅读人数；展示次数和当日查看人数从支持来源记录的客户端打开正文时开始统计。
      </p>
    </Modal>
  );
}
