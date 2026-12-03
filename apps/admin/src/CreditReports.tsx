import AdminUserSelect from "./AdminUserSelect";
import { useState } from "react";
import { Alert, Button, Input, Select, Space, Table, Tag } from "antd";
import type { TableColumnsType } from "antd";
import { useQuery } from "@tanstack/react-query";
import { fenToYuan } from "./ChannelForms";
import { serviceRequest } from "@keagent/api-client";

const metrics = {
  topup: "实名充值",
  redeem: "兑换入账",
  supplement: "付费补录",
  gift: "赠送",
  adjustIn: "人工调增",
  adjustOut: "人工调减",
  reserved: "冻结",
  released: "释放退回",
  spent: "实际消耗",
  expired: "过期",
  clawback: "退单回收",
  receiptFen: "充值实收（元）",
  refundFen: "退款（元）",
};
const eventNames: Record<string, string> = {
  topup: "实名充值",
  redeem: "兑换入账",
  supplement: "付费补录",
  gift: "赠送",
  adjust_in: "人工调增",
  adjust_out: "人工调减",
  hold: "冻结",
  release: "释放退回",
  capture: "实际消耗",
  expire: "过期",
  clawback: "退单回收",
  receipt: "充值收款",
  refund: "订单退款",
};
const opNames: Record<string, string> = {
  script: "文案生成",
  tts: "配音",
  tts_per_kilo_char: "配音",
  voice_clone: "音色复刻",
  video_produce: "视频制作",
  video_publish: "视频发布",
  opening: "历史开场生成",
  image_expand: "历史图片扩展",
  lead_analysis: "线索分析",
};
type Row = { [key: string]: string | number | null };
type View = "entries" | "groups" | "daily";
type Report = { items: Row[]; totals: Row; total: number; pageSize: number };
export function reportDay(offset = 0) {
  return new Date(Date.now() + 8 * 3600000 + offset * 86400000)
    .toISOString()
    .slice(0, 10);
}
function numberText(key: string, v: unknown) {
  return v == null
    ? "—"
    : key.endsWith("Fen")
      ? fenToYuan(String(v), true)
      : Number(v).toLocaleString("zh-CN");
}
export function CreditReports({
  ownerId = "",
  storeId = "",
  scoped = false,
  initialView = "groups",
}: {
  ownerId?: string;
  storeId?: string;
  scoped?: boolean;
  initialView?: View;
}) {
  const [view, setView] = useState<View>(initialView),
    [group, setGroup] = useState<"user" | "store" | "op">("user"),
    [page, setPage] = useState(1);
  const [range, setRange] = useState(
      ownerId
        ? { from: "", to: "" }
        : { from: reportDay(-29), to: reportDay() },
    ),
    [preset, setPreset] = useState(ownerId ? "all" : "30");
  const [filter, setFilter] = useState({
      owner: ownerId,
      store: storeId,
      kind: "",
      op: "",
      reference: "",
    }),
    [trail, setTrail] = useState("");
  const stores = useQuery({
    queryKey: ["admin", "report-store-options"],
    enabled: !scoped,
    queryFn: () =>
      serviceRequest<{ id: string; name: string }[]>("/v1/governance/stores"),
  });
  const query = new URLSearchParams({
    view,
    group,
    page: String(page),
    from: range.from,
    to: range.to,
    ownerId: filter.owner,
    storeId: filter.store,
    kind: filter.kind,
    op: filter.op,
    reference: filter.reference,
  });
  const request = useQuery({
    queryKey: ["admin", "credit-report", query.toString()],
    queryFn: () => serviceRequest<Report>("/v1/governance/reports?" + query),
    enabled: !range.from || !range.to || range.from <= range.to,
    retry: false,
  });
  function period(v: string) {
    setPreset(v);
    setPage(1);
    if (v !== "custom")
      setRange({
        from: v === "all" ? "" : reportDay(1 - Number(v)),
        to: v === "all" ? "" : reportDay(),
      });
  }
  function changeView(v: View) {
    setView(v);
    setPage(1);
  }
  function entries(row: Row) {
    setPage(1);
    setView("entries");
    if (view === "daily") {
      const d = String(row.date);
      setRange({ from: d, to: d });
      setPreset("custom");
      setTrail(d);
      return;
    }
    const k = String(row.key ?? "");
    setFilter((old) => ({
      ...old,
      [group === "user" ? "owner" : group === "store" ? "store" : "op"]: k,
    }));
    setTrail(String(row.label || row.key));
  }
  function related(ref: string, owner: string) {
    setFilter((old) => ({ ...old, owner, reference: ref, kind: "", op: "" }));
    setRange({ from: "", to: "" });
    setPreset("all");
    setPage(1);
    setTrail(ref);
  }
  function reset() {
    setFilter({
      owner: ownerId,
      store: storeId,
      kind: "",
      op: "",
      reference: "",
    });
    setTrail("");
    setView(initialView);
    period(ownerId ? "all" : "30");
  }
  const columns: TableColumnsType<Row> = [];
  const add = (key: string, title: string) =>
    columns.push({
      key,
      title,
      dataIndex: key,
      align: "right",
      width: 120,
      render: (v) => numberText(key, v),
    });
  if (view === "entries") {
    columns.push(
      {
        title: "北京时间",
        dataIndex: "createdAt",
        width: 175,
        render: (v) =>
          new Date(v).toLocaleString("zh-CN", {
            timeZone: "Asia/Shanghai",
            hour12: false,
          }),
      },
      { title: "用户", dataIndex: "name", width: 116 },
      {
        title: "变动原因",
        dataIndex: "kind",
        width: 112,
        render: (v) => eventNames[v] || v,
      },
      {
        title: "业务",
        dataIndex: "op",
        width: 100,
        render: (v) => opNames[v] || v || "—",
      },
    );
    add("amount", "可用余额增减");
    add("spent", "实际消耗");
    add("balance", filter.store ? "门店归属净额" : "变动后可用");
    if (!scoped) add("amountFen", "收款／退款（元）");
    columns.push(
      {
        title: "关联任务／订单",
        width: 230,
        render: (_, row) => {
          const ref = String(row.holdId || row.refId || "");
          return ref ? (
            <Button
              size="small"
              type="link"
              onClick={() => related(ref, String(row.ownerId))}
            >
              {String(row.taskRef || ref)}
            </Button>
          ) : (
            "—"
          );
        },
      },
      {
        title: "操作人",
        dataIndex: "operatorName",
        width: 116,
        render: (v) => v || "系统",
      },
      ...(!scoped ? [{ title: "备注", dataIndex: "note", width: 170 }] : []),
    );
  } else {
    columns.push({
      title:
        view === "daily"
          ? "日期"
          : { user: "用户", store: "门店", op: "消费项目" }[group],
      fixed: "left",
      width: 148,
      render: (_, row) => (
        <Button type="link" onClick={() => entries(row)}>
          {view === "daily"
            ? row.date
            : group === "op"
              ? opNames[String(row.key)] || row.key
              : row.label}
        </Button>
      ),
    });
    if (view === "daily") add("opening", "期初可用");
    for (const [key, title] of Object.entries(metrics))
      if (!scoped || !key.endsWith("Fen")) add(key, title);
    if (view === "daily") add("closing", "期末可用");
  }
  const totals = request.data?.totals;
  const cards: Record<string, string> = {
    topup: "期间实名充值积分",
    spent: "期间实际消耗",
    redeem: "期间兑换入账",
    gift: "期间赠送",
    ...(scoped
      ? {}
      : { receiptFen: "期间实收（元）", refundFen: "期间退款（元）" }),
    available: filter.store ? "门店归属净额" : "当前可用积分",
    held: filter.store ? "门店归属在途" : "当前冻结积分",
  };
  return (
    <section aria-label="积分统计与明细" className="admin-panel">
      <Space wrap>
        <Select
          aria-label="报表视图"
          value={view}
          onChange={changeView}
          options={[
            { value: "groups", label: "统计概览" },
            { value: "daily", label: "每日流水" },
            { value: "entries", label: "逐笔明细" },
          ]}
        />
        <Select
          aria-label="统计期间"
          value={preset}
          onChange={period}
          options={[
            ["1", "今日"],
            ["7", "近 7 天"],
            ["30", "近 30 天"],
            ["all", "累计"],
            ["custom", "自定义"],
          ].map(([value, label]) => ({ value, label }))}
        />
        <Input
          type="date"
          aria-label="统计起始日期"
          value={range.from}
          onChange={(e) => {
            setRange({ ...range, from: e.target.value });
            setPreset("custom");
            setPage(1);
          }}
        />
        <Input
          type="date"
          aria-label="统计结束日期"
          value={range.to}
          onChange={(e) => {
            setRange({ ...range, to: e.target.value });
            setPreset("custom");
            setPage(1);
          }}
        />
        {!scoped && !ownerId && (
          <AdminUserSelect
            value={filter.owner}
            label="统计用户"
            onChange={(owner) => {
              setFilter({ ...filter, owner: owner || "", reference: "" });
              setPage(1);
            }}
          />
        )}
        {!scoped && !storeId && (
          <Select
            aria-label="统计门店"
            placeholder="全部门店"
            allowClear
            showSearch
            optionFilterProp="label"
            value={filter.store || undefined}
            onChange={(store) => {
              setFilter({ ...filter, store: store || "", reference: "" });
              setPage(1);
            }}
            options={[
              ...(stores.data || []).map((s) => ({
                value: s.id,
                label: s.name,
              })),
              { value: ":personal", label: "未归属门店" },
              { value: ":unknown", label: "历史归属待核实" },
            ]}
          />
        )}
        {view === "groups" && (
          <Select
            aria-label="分组维度"
            value={group}
            onChange={(v) => {
              setGroup(v);
              setPage(1);
            }}
            options={[
              { value: "user", label: "按用户" },
              { value: "store", label: "按门店" },
              { value: "op", label: "按消费项目" },
            ]}
          />
        )}
        {view === "entries" && (
          <>
            <Select
              allowClear
              placeholder="全部变动"
              aria-label="变动类型"
              value={filter.kind || undefined}
              onChange={(v) => {
                setFilter({ ...filter, kind: v || "" });
                setPage(1);
              }}
              options={Object.entries(eventNames)
                .filter(([k]) => !scoped || !["receipt", "refund"].includes(k))
                .map(([value, label]) => ({ value, label }))}
            />
            <Input.Search
              aria-label="按业务筛选"
              placeholder="业务名称或编号"
              key={filter.op}
              defaultValue={filter.op}
              allowClear
              onSearch={(v) => {
                setFilter({
                  ...filter,
                  op:
                    Object.keys(opNames).find((k) => opNames[k] === v) ||
                    v.trim(),
                });
                setPage(1);
              }}
            />
          </>
        )}
        {trail && (
          <Tag closable onClose={reset}>
            {trail}
          </Tag>
        )}
      </Space>
      {range.from && range.to && range.from > range.to && (
        <Alert type="warning" title="开始日期不能晚于结束日期" />
      )}
      <div className="governance-metrics">
        {Object.entries(cards).map(([key, label]) => (
          <div key={key}>
            <span>{label}</span>
            <strong>{numberText(key, totals?.[key])}</strong>
          </div>
        ))}
      </div>
      {request.isError ? (
        <Alert
          type="error"
          title="积分报表加载失败"
          description={request.error.message}
          action={<Button onClick={() => void request.refetch()}>重试</Button>}
        />
      ) : (
        <Table<Row>
          size="small"
          rowKey={(row) => String(row.id || row.date || row.key)}
          loading={request.isLoading}
          columns={columns}
          dataSource={request.data?.items || []}
          scroll={{ x: "max-content" }}
          pagination={{
            current: page,
            total: request.data?.total || 0,
            pageSize: request.data?.pageSize || 30,
            showSizeChanger: false,
            onChange: setPage,
            showTotal: (n) => "共 " + n + " 条",
          }}
        />
      )}
    </section>
  );
}
