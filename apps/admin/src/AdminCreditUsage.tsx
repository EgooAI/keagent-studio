import { useState } from "react";
import { Alert, Button, Empty, Input, Space, Table, Tag } from "antd";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { serviceRequest } from "@keagent/api-client";

interface CreditUsage {
  items: { op: string; spent: number }[];
  total: number;
}

function shanghaiDay(offsetDays = 0) {
  const ms = Date.now() + 8 * 60 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function shanghaiMonthRange(monthOffset = 0) {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + monthOffset;
  const start = new Date(Date.UTC(year, month, 1));
  const end = monthOffset === 0 ? now : new Date(Date.UTC(year, month + 1, 0));
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  };
}

export default function AdminCreditUsage({
  opLabels,
}: {
  opLabels: Record<string, string>;
}) {
  const [range, setRange] = useState(() => ({
    from: shanghaiDay(-29),
    to: shanghaiDay(0),
  }));

  const presets = [
    { label: "今天", value: { from: shanghaiDay(0), to: shanghaiDay(0) } },
    { label: "近 7 天", value: { from: shanghaiDay(-6), to: shanghaiDay(0) } },
    { label: "本月", value: shanghaiMonthRange(0) },
    { label: "上月", value: shanghaiMonthRange(-1) },
    {
      label: "近 30 天",
      value: { from: shanghaiDay(-29), to: shanghaiDay(0) },
    },
  ];

  const rangeError =
    !range.from || !range.to
      ? "请选择开始和结束日期"
      : range.from > range.to
        ? "开始日期不能晚于结束日期"
        : "";
  const query = useQuery({
    queryKey: ["admin", "credits-usage", range.from, range.to],
    queryFn: () =>
      serviceRequest<CreditUsage>(
        `/v1/admin/credits/usage?${new URLSearchParams(range)}`,
      ),
    enabled: !rangeError,
    retry: false,
  });

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;

  return (
    <section
      className="admin-panel admin-table-panel"
      aria-labelledby="credits-usage-title"
    >
      <div className="admin-section-heading">
        <div>
          <h2 id="credits-usage-title">服务积分消耗</h2>
          <p className="admin-muted">
            汇总全平台已结算的实际消耗（按北京时间统计，包含起止日期全天）；冻结、退回、发放和过期不计入消耗。
          </p>
        </div>
        <Button
          icon={<RefreshCw size={14} />}
          disabled={!!rangeError}
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          刷新
        </Button>
      </div>

      <div className="admin-filter-strip">
        <Space wrap size={[8, 8]}>
          {presets.map((preset) => {
            const active =
              preset.value.from === range.from && preset.value.to === range.to;
            return (
              <Button
                key={preset.label}
                size="small"
                type={active ? "primary" : "default"}
                onClick={() => setRange(preset.value)}
              >
                {preset.label}
              </Button>
            );
          })}
          <label className="admin-date-filter">
            开始
            <Input
              type="date"
              aria-label="开始日期"
              value={range.from}
              max={range.to}
              onChange={(event) =>
                setRange({ ...range, from: event.target.value })
              }
            />
          </label>
          <label className="admin-date-filter">
            结束
            <Input
              type="date"
              aria-label="结束日期"
              value={range.to}
              min={range.from}
              onChange={(event) =>
                setRange({ ...range, to: event.target.value })
              }
            />
          </label>
        </Space>
        <div className="admin-summary-strip">
          <span>
            区间合计消耗{" "}
            <strong className="admin-num">
              {total.toLocaleString("zh-CN")} 积分
            </strong>
          </span>
        </div>
      </div>

      {rangeError ? (
        <Alert type="warning" showIcon title={rangeError} />
      ) : query.error ? (
        <Alert
          type="error"
          showIcon
          title="服务消耗加载失败"
          description={query.error.message}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      ) : (
        <Table
          size="small"
          rowKey="op"
          loading={query.isPending}
          dataSource={items}
          pagination={false}
          locale={{
            emptyText: <Empty description="该时间范围内暂无已结算消耗" />,
          }}
          columns={[
            {
              title: "收费项",
              dataIndex: "op",
              render: (op: string) => (
                <Space size={8}>
                  <Tag
                    color={
                      op === "video_produce"
                        ? "blue"
                        : op === "video_publish"
                          ? "green"
                          : "default"
                    }
                  >
                    {opLabels[op] ?? op}
                  </Tag>
                  <code className="admin-code">{op}</code>
                </Space>
              ),
            },
            {
              title: "消耗占比",
              align: "right",
              width: 110,
              render: (row: { spent: number }) =>
                total > 0 ? (
                  <span className="admin-num">
                    {((row.spent * 100) / total).toFixed(1)}%
                  </span>
                ) : (
                  <span className="admin-empty-val">—</span>
                ),
            },
            {
              title: "消耗积分",
              dataIndex: "spent",
              align: "right",
              width: 160,
              render: (spent: number) => (
                <strong className="admin-num">
                  {spent.toLocaleString("zh-CN")}
                </strong>
              ),
            },
          ]}
          footer={
            query.data
              ? () => (
                  <div className="admin-usage-footer">
                    {total === 0
                      ? "该时间范围内暂无已结算消耗，合计 0 积分"
                      : `合计消耗 ${total.toLocaleString("zh-CN")} 积分`}
                  </div>
                )
              : undefined
          }
        />
      )}
    </section>
  );
}
