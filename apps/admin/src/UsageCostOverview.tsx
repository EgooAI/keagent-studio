import { useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  Select,
  Table,
  Tabs,
  Tag,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";
import {
  billingRange,
  DateRangeFields,
  formatCost,
  operations,
  type CostGroup,
} from "./ProviderCostPanel";

type Filters = {
  from: string;
  to: string;
  business?: string;
  ownerId?: string;
  taskId?: string;
};
type UsageRow = {
  day?: string;
  ownerId?: string;
  ownerName?: string;
  taskId?: string;
  business?: string;
  spent: number;
  calls: number;
  unpriced: number;
  costMicros: number | null;
};
type Report = {
  daily: UsageRow[];
  tasks: UsageRow[];
  total: number;
  pageSize: number;
};
const usagePath = "/v1/admin/credits/provider-usage";
function params(filters: Filters) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(filters))
    if (value?.trim()) search.set(key, value.trim());
  return search;
}
function costAmount(row: Pick<UsageRow, "costMicros" | "calls">) {
  return row.calls ? formatCost(row.costMicros) : "无调用记录";
}
function ModelCosts({ filters, row }: { filters: Filters; row: UsageRow }) {
  const search = params({
    ...filters,
    ownerId: row.ownerId,
    taskId: row.taskId,
    business: row.business,
  });
  const query = useQuery({
    queryKey: ["admin", "task-model-cost", search.toString()],
    queryFn: () =>
      serviceRequest<{ summary: CostGroup[] }>(usagePath + "?" + search),
  });
  if (query.error)
    return (
      <Alert
        type="error"
        title="调用明细加载失败"
        description={query.error.message}
      />
    );
  return (
    <Table<CostGroup>
      size="small"
      loading={query.isPending}
      pagination={false}
      dataSource={query.data?.summary}
      rowKey={(g) => JSON.stringify([g.operation, g.provider, g.model])}
      columns={[
        {
          title: "调用环节",
          dataIndex: "operation",
          render: (op: string) => operations[op] ?? op,
        },
        {
          title: "供应商 / 模型",
          render: (_, g) => g.provider + " / " + g.model,
        },
        { title: "调用次数", dataIndex: "count", align: "right" },
        {
          title: "API 预估金额",
          align: "right",
          render: (_, g) => formatCost(g.costMicros),
        },
        { title: "待核算调用", dataIndex: "unknown", align: "right" },
      ]}
    />
  );
}
export default function UsageCostOverview({
  opLabels,
}: {
  opLabels: Record<string, string>;
}) {
  const [filters, setFilters] = useState<Filters>(billingRange);
  const [page, setPage] = useState(1);
  const [form] = Form.useForm<Filters>();
  const search = params(filters);
  search.set("view", "overview");
  search.set("page", String(page));
  const query = useQuery({
    queryKey: ["admin", "usage-cost-overview", search.toString()],
    queryFn: async () => {
      const result = await serviceRequest<Report>(usagePath + "?" + search);
      if (!Array.isArray(result.daily) || !Array.isArray(result.tasks)) {
        throw new Error("当前后台版本不支持积分与成本总览，请更新后台服务。");
      }
      return result;
    },
    retry: false,
  });
  const report = query.data;
  const total = (report?.daily ?? []).reduce(
    (sum, row) => ({
      spent: sum.spent + row.spent,
      calls: sum.calls + row.calls,
      unpriced: sum.unpriced + row.unpriced,
      costMicros:
        row.costMicros === null
          ? sum.costMicros
          : (sum.costMicros ?? 0) + row.costMicros,
    }),
    { spent: 0, calls: 0, unpriced: 0, costMicros: null as number | null },
  );
  const labels: Record<string, string> = { ...operations, ...opLabels };
  const metrics = [
    {
      title: "实扣积分",
      dataIndex: "spent",
      align: "right" as const,
      render: (n: number) => n.toLocaleString("zh-CN"),
    },
    {
      title: "API 预估金额",
      align: "right" as const,
      render: (_: unknown, r: UsageRow) => costAmount(r),
    },
    { title: "调用次数", dataIndex: "calls", align: "right" as const },
    { title: "待核算调用", dataIndex: "unpriced", align: "right" as const },
  ];
  const empty = {
    emptyText: <Empty description="该范围内没有积分实扣或 API 调用" />,
  };
  return (
    <div className="admin-stack">
      <section className="admin-panel">
        <Form
          form={form}
          layout="inline"
          initialValues={filters}
          style={{ rowGap: 10 }}
          onFinish={(v) => {
            setPage(1);
            setFilters(v);
            if (
              params(filters).toString() === params(v).toString() &&
              page === 1
            )
              void query.refetch();
          }}
        >
          <DateRangeFields />
          <Form.Item name="business" label="业务">
            <Select
              allowClear
              placeholder="全部业务"
              style={{ width: 154 }}
              options={[
                "video_produce",
                "voice_clone",
                "video_publish",
                "voice_preview",
                "lead_analysis",
                "lead_draft",
                "image_expand",
              ].map((value) => ({ value, label: labels[value] }))}
            />
          </Form.Item>
          <Form.Item name="ownerId" label="用户编号">
            <Input allowClear placeholder="全部用户" style={{ width: 150 }} />
          </Form.Item>
          <Form.Item name="taskId" label="任务编号">
            <Input allowClear placeholder="全部任务" style={{ width: 150 }} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={query.isFetching}>
            查询
          </Button>
        </Form>
      </section>
      {query.error ? (
        <Alert
          type="error"
          showIcon
          title="积分与成本加载失败"
          description={query.error.message}
        />
      ) : (
        <>
          <div className="admin-kpi-grid">
            {[
              ["实扣积分", total.spent.toLocaleString("zh-CN") + " 积分"],
              [
                "已估算 API 金额",
                total.calls ? formatCost(total.costMicros) : formatCost(0),
              ],
              ["API 调用次数", total.calls.toLocaleString("zh-CN")],
              ["待核算调用", total.unpriced.toLocaleString("zh-CN")],
            ].map(([title, value]) => (
              <div className="admin-kpi-card" key={title}>
                <span className="admin-kpi-label">{title}</span>
                <strong className="admin-kpi-value">
                  {report ? value : "—"}
                </strong>
              </div>
            ))}
          </div>
          <section className="admin-panel admin-table-panel">
            <p className="admin-muted">
              按北京时间分别统计积分结算日和 API
              调用日。人民币金额按调用用量和供应商费率估算，仅合计已核算部分。
            </p>
            <Tabs
              items={[
                {
                  key: "tasks",
                  label: "任务明细",
                  children: (
                    <Table<UsageRow>
                      size="small"
                      loading={query.isPending}
                      dataSource={report?.tasks}
                      locale={empty}
                      rowKey={(r) =>
                        JSON.stringify([r.ownerId, r.business, r.taskId])
                      }
                      scroll={{ x: 790 }}
                      pagination={{
                        current: page,
                        pageSize: report?.pageSize ?? 25,
                        total: report?.total ?? 0,
                        showSizeChanger: false,
                        hideOnSinglePage: true,
                        onChange: setPage,
                      }}
                      expandable={{
                        rowExpandable: (r) =>
                          !!r.ownerId && !!r.taskId && r.calls > 0,
                        expandedRowRender: (r) => (
                          <ModelCosts row={r} filters={filters} />
                        ),
                      }}
                      columns={[
                        {
                          title: "用户",
                          render: (_, r) => (
                            <div>
                              {r.ownerName && <strong>{r.ownerName}</strong>}
                              <div className="admin-muted">{r.ownerId}</div>
                            </div>
                          ),
                        },
                        {
                          title: "业务",
                          render: (_, r) => (
                            <Tag>{labels[r.business ?? ""] ?? r.business}</Tag>
                          ),
                        },
                        {
                          title: "任务 / 音色编号",
                          render: (_, r) => r.taskId || "未关联任务（合计）",
                        },
                        ...metrics,
                      ]}
                    />
                  ),
                },
                {
                  key: "daily",
                  label: "每日汇总",
                  children: (
                    <Table<UsageRow>
                      size="small"
                      loading={query.isPending}
                      dataSource={report?.daily}
                      locale={empty}
                      rowKey="day"
                      pagination={{
                        pageSize: 15,
                        showSizeChanger: false,
                        hideOnSinglePage: true,
                      }}
                      columns={[
                        { title: "日期", dataIndex: "day" },
                        ...metrics,
                      ]}
                    />
                  ),
                },
              ]}
            />
          </section>
        </>
      )}
    </div>
  );
}
