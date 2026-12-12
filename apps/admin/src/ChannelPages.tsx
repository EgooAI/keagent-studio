import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { Plus, RefreshCw } from "lucide-react";
import type {
  OrderRow,
  RegionQuota,
  PartnerRow,
  StoreRow,
  CommissionEventRow,
} from "@keagent/shared-types";
import {
  Choice,
  localDate,
  money,
  roles,
  TopupButton,
  useChannel,
  useChannelSave,
  useDirectory,
} from "./ChannelForms";
import { dateTime } from "./admin-api";
import {
  ExpiryBadge,
  storeActivityColumns,
  StoreStatusTag,
} from "./StoreActivity";

export const orderNames: Record<OrderRow["orderType"], string> = {
  personal_renew: "个人续费",
  store_renew: "门店续费",
  store_topup: "共享积分充值",
  seat_purchase: "席位增购",
  agent_fee: "代理签约费",
  store_deploy: "门店部署费",
  personal_annual: "个人年费",
  credit_topup: "实名充值",
};

const orderColors: Record<OrderRow["orderType"], string> = {
  personal_renew: "cyan",
  store_renew: "blue",
  store_topup: "green",
  seat_purchase: "purple",
  agent_fee: "purple",
  store_deploy: "blue",
  personal_annual: "cyan",
  credit_topup: "green",
};

export const eventNames: Record<CommissionEventRow["eventType"], string> = {
  agent_tier_bonus: "拓店阶梯奖励",
  bd_signup_bonus: "招商奖励",
  video_rev_share: "视频分润",
  topup_rev_share: "充值分润（历史）",
  referral_credits: "转介绍赠分",
  refund_clawback: "退单冲红",
};

const eventColors: Record<CommissionEventRow["eventType"], string> = {
  agent_tier_bonus: "blue",
  bd_signup_bonus: "purple",
  video_rev_share: "green",
  topup_rev_share: "default",
  referral_credits: "gold",
  refund_clawback: "red",
};

const roleColors: Record<string, string> = {
  agent: "blue",
  store_owner: "cyan",
  bd: "purple",
  referrer: "gold",
};

const choices = (v: Record<string, string>) =>
  Object.entries(v).map(([value, label]) => ({ value, label }));

const textField = (
  name: string,
  label: string,
  required = false,
  disabled = false,
) => (
  <Form.Item name={name} label={label} rules={[{ required }]}>
    <Input disabled={disabled} />
  </Form.Item>
);

function ShortId({
  value,
  videoHold = false,
}: {
  value?: string;
  videoHold?: boolean;
}) {
  if (!value) return <span className="admin-empty-val">—</span>;
  const display = videoHold ? value.slice("hold:".length) : value;
  const short = display.length > 12 ? `${display.slice(0, 8)}…` : display;
  return (
    <Tooltip title={value}>
      <Typography.Text
        copyable={{ text: value }}
        className="admin-code"
        style={{ fontSize: 12 }}
      >
        {videoHold && "视频扣费 · "}
        {short}
      </Typography.Text>
    </Tooltip>
  );
}

export function ChannelDirectory({
  kind,
}: {
  kind: "partners" | "stores" | "regions";
}) {
  const dir = useDirectory();
  const policy = useChannel<Record<string, number>>("channel/policy");
  const query = useChannel<(RegionQuota & PartnerRow & StoreRow)[]>(kind);
  const [editing, setEditing] = useState<Partial<
    PartnerRow & StoreRow & RegionQuota
  > | null>(null);
  const { save, busy } = useChannelSave();
  const [newId, setNewId] = useState("");
  const [form] = Form.useForm();
  const type = Form.useWatch("partnerType", form);
  const region = kind === "regions",
    partner = kind === "partners";
  const noun = region ? "城市配额" : partner ? "合作方" : "门店";
  const subtitle = region
    ? "控制每城区域保护上限（1–20 家），签约代理时自动校验剩余名额。"
    : partner
      ? "管理区域代理与招商经理签约关系。合同期限可在「续费与到期」调整。"
      : "管理企业门店席位、归属代理/招商、本月产出进度与服务有效期。";
  const label = (opts: { label: string; value: string }[], v?: string) =>
    (v && opts.find((x) => x.value === v)?.label) || (
      <span className="admin-empty-val">—</span>
    );

  function edit(row: NonNullable<typeof editing>) {
    setNewId(crypto.randomUUID());
    form.resetFields();
    form.setFieldsValue({
      ...row,
      expiresAt: localDate(row.expiresAt),
      partnerType: row.partnerType || "agent",
      status: row.status || "active",
      maxAgents: row.maxAgents ?? 3,
    });
    setEditing(row);
  }

  const existing = !!(editing?.id || editing?.cityCode);

  const cols = region
    ? [
        {
          title: "城市",
          render: (_: unknown, r: RegionQuota) => (
            <div className="admin-user-cell">
              <strong style={{ fontWeight: 550 }}>{r.cityName}</strong>
              <span className="admin-secondary">{r.cityCode}</span>
            </div>
          ),
        },
        {
          title: "代理占用",
          width: 220,
          render: (_: unknown, r: RegionQuota) => {
            const pct = Math.min(
              100,
              Math.round((r.activeAgents / Math.max(1, r.maxAgents)) * 100),
            );
            return (
              <div className="admin-progress-cell">
                <div className="admin-progress-meta">
                  <strong className="admin-num">
                    {r.activeAgents} / {r.maxAgents}
                  </strong>
                  <span className="admin-muted">家有效代理</span>
                </div>
                <Progress
                  percent={pct}
                  size="small"
                  showInfo={false}
                  strokeColor={r.remainingSlots <= 0 ? "#dc2626" : "#2563eb"}
                />
              </div>
            );
          },
        },
        {
          title: "剩余名额",
          width: 120,
          render: (_: unknown, r: RegionQuota) =>
            r.remainingSlots <= 0 ? (
              <Tag color="red">已满额</Tag>
            ) : (
              <Tag color="green">余 {r.remainingSlots} 席</Tag>
            ),
        },
        {
          title: "备注",
          dataIndex: "note",
          render: (v: string) =>
            v || <span className="admin-empty-val">—</span>,
        },
      ]
    : partner
      ? [
          {
            title: "合作方",
            render: (_: unknown, r: PartnerRow) => (
              <div className="admin-user-cell">
                <strong style={{ fontWeight: 550 }}>
                  {r.displayName || "未命名合作方"}
                </strong>
                {r.phone && <span className="admin-secondary">{r.phone}</span>}
              </div>
            ),
          },
          {
            title: "角色",
            dataIndex: "partnerType",
            width: 110,
            render: (v: "agent" | "bd") => (
              <Tag color={roleColors[v]}>{roles[v]}</Tag>
            ),
          },
          {
            title: "状态",
            dataIndex: "status",
            width: 96,
            render: (v: "active" | "disabled", row: PartnerRow) =>
              v === "active" &&
              row.expiresAt &&
              Date.parse(row.expiresAt) <= Date.now() ? (
                <Tag color="red">已到期</Tag>
              ) : (
                <Tag color={v === "active" ? "green" : "default"}>
                  {v === "active" ? "有效" : "已停用"}
                </Tag>
              ),
          },
          {
            title: "签约账号",
            dataIndex: "userId",
            render: (v: string) => label(dir.users, v),
          },
          {
            title: "所属城市",
            dataIndex: "cityCode",
            width: 120,
            render: (v: string) => label(dir.cities, v),
          },
          {
            title: "上级招商",
            dataIndex: "parentBdId",
            render: (v: string) => label(dir.managers, v),
          },
        ]
      : [
          {
            title: "门店",
            width: 190,
            render: (_: unknown, row: StoreRow) => (
              <div className="admin-user-cell">
                <strong style={{ fontWeight: 550 }}>{row.name}</strong>
                <span className="admin-secondary">
                  {row.cityName || row.cityCode || "未填城市"}
                </span>
              </div>
            ),
          },
          {
            title: "状态",
            dataIndex: "status",
            width: 92,
            render: (v: StoreRow["status"]) => <StoreStatusTag status={v} />,
          },
          {
            title: "店东",
            dataIndex: "ownerUserId",
            render: (v: string) => label(dir.users, v),
          },
          {
            title: "区域代理",
            dataIndex: "agentId",
            render: (v: string) => label(dir.agents, v),
          },
          {
            title: "招商经理",
            dataIndex: "bdId",
            render: (v: string) => label(dir.managers, v),
          },
          {
            title: "席位",
            width: 96,
            render: (_: unknown, row: StoreRow) => (
              <Tag
                color={row.seatsUsed >= row.seatLimit ? "red" : "blue"}
                className="admin-num"
              >
                {row.seatsUsed} / {row.seatLimit}
              </Tag>
            ),
          },
          {
            title: "7 / 30 日出片",
            width: 120,
            align: "right" as const,
            render: (_: unknown, row: StoreRow) => (
              <span className="admin-num">
                {row.produced7} / {row.produced30}
              </span>
            ),
          },
          {
            title: "本月充值",
            width: 120,
            align: "right" as const,
            render: (_: unknown, row: StoreRow) => (
              <span className="admin-num">
                {money(row.monthTopupFen ?? "0", true)}
              </span>
            ),
          },
          ...storeActivityColumns,
          {
            title: "到期时间",
            width: 185,
            render: (_: unknown, row: StoreRow) => (
              <ExpiryBadge expiresAt={row.expiresAt} />
            ),
          },
        ];

  return (
    <section className="admin-panel admin-table-panel">
      <div className="admin-section-heading">
        <div>
          <h2>
            {region
              ? "城市区域配额"
              : partner
                ? "区域代理与招商经理"
                : "企业门店列表"}
          </h2>
          <p className="admin-secondary">{subtitle}</p>
        </div>
        <Space wrap>
          <Button
            icon={<RefreshCw size={14} />}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            刷新
          </Button>
          <Button
            type="primary"
            icon={<Plus size={15} />}
            onClick={() => edit({})}
          >
            新增{noun}
          </Button>
        </Space>
      </div>
      {query.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title={`${noun}加载失败`}
          description={query.error.message}
        />
      )}
      <Table
        size="small"
        rowKey={region ? "cityCode" : "id"}
        loading={query.isLoading}
        dataSource={query.data}
        scroll={{ x: "max-content" }}
        locale={{ emptyText: <Empty description={`暂无${noun}记录`} /> }}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        columns={[
          ...cols,
          {
            title: "操作",
            width: 84,
            align: "right" as const,
            render: (_, row) => (
              <Button
                type="link"
                className="admin-row-actions"
                onClick={() => edit(row)}
              >
                编辑
              </Button>
            ),
          },
        ]}
      />
      <Modal
        open={!!editing}
        title={(existing ? "编辑" : "新增") + noun}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy}
        forceRender
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={async (v) => {
            const body = {
              ...v,
              id: editing?.id || newId,
              expiresAt: v.expiresAt
                ? new Date(v.expiresAt).toISOString()
                : null,
            };
            for (const k of [
              "agentId",
              "bdId",
              "ownerUserId",
              "referrerUserId",
              "parentBdId",
            ]) {
              if (k in v) body[k] = v[k] || "";
            }
            if (await save(kind, body, existing && !region ? "PUT" : "POST"))
              setEditing(null);
          }}
        >
          {region ? (
            <>
              {textField("cityCode", "城市编码", true, existing)}
              {textField("cityName", "城市名称", true)}
              <Form.Item
                name="maxAgents"
                label="代理名额上限"
                rules={[{ required: true }]}
              >
                <InputNumber min={1} max={20} style={{ width: "100%" }} />
              </Form.Item>
            </>
          ) : (
            <>
              {partner ? (
                <>
                  <Choice
                    required
                    name="partnerType"
                    label="合作类型"
                    options={choices({ agent: "区域代理", bd: "招商经理" })}
                    disabled={existing}
                  />
                  <Choice
                    required
                    name="userId"
                    label="签约账号"
                    options={dir.users}
                    disabled={existing}
                  />
                  {textField("displayName", "合作方名称", true)}
                  {textField("phone", "联系电话")}
                  {type === "agent" && (
                    <Choice
                      name="parentBdId"
                      label="上级招商经理"
                      options={dir.managers}
                    />
                  )}
                </>
              ) : (
                <>
                  <Alert
                    className="admin-notice"
                    type="info"
                    showIcon
                    title="提示：指定店东后该账号可登录只读渠道后台；如需计入企业席位与出片统计，请在「用户与设备」将对应成员划入本门店。"
                  />
                  {textField("name", "门店名称", true)}
                  <Choice
                    name="ownerUserId"
                    label="店东账号"
                    options={dir.users}
                  />
                  <Choice
                    name="agentId"
                    label="区域代理"
                    options={dir.agents}
                  />
                  <Choice name="bdId" label="招商经理" options={dir.managers} />
                  <Choice
                    name="referrerUserId"
                    label="转介绍人"
                    options={dir.users}
                  />
                  <Form.Item name="expiresAt" label="到期时间">
                    <Input type="datetime-local" />
                  </Form.Item>
                  {existing && (
                    <Form.Item name="seatLimit" label="席位上限">
                      <InputNumber
                        min={1}
                        max={200}
                        style={{ width: "100%" }}
                      />
                    </Form.Item>
                  )}
                </>
              )}
              <Choice
                name="cityCode"
                label="城市"
                required={partner && type === "agent"}
                options={dir.cities}
              />
              <Choice
                name="status"
                label="状态"
                options={choices(
                  partner
                    ? { active: "有效", disabled: "停用" }
                    : {
                        active: "有效",
                        pending: "待开通",
                        disabled: "停用",
                        expired: "到期",
                      },
                )}
              />
              {!existing && (!partner || type === "agent") && (
                <>
                  <Form.Item name="recordOrder" valuePropName="checked">
                    <Checkbox>
                      同步登记{" "}
                      {money(
                        partner
                          ? (policy.data?.agentFeeFen ?? 1288800)
                          : (policy.data?.storeDeployFeeFen ?? 349900),
                      )}{" "}
                      线下收款并发放奖励
                    </Checkbox>
                  </Form.Item>
                  {textField("payNote", "收款备注")}
                </>
              )}
            </>
          )}
          {textField("note", "备注")}
        </Form>
      </Modal>
    </section>
  );
}

export function PartnersPage({ regions }: { regions: boolean }) {
  const kind = regions ? "regions" : "partners";
  return <ChannelDirectory key={kind} kind={kind} />;
}
export function OrdersPage({ topup }: { topup: boolean }) {
  const [refund, setRefund] = useState<OrderRow | null>(null),
    [reason, setReason] = useState("");
  const [params, setParams] = useState<Record<string, string>>({});
  const patch = (k: string, v?: string) =>
    setParams((p) => ({ ...p, [k]: v || "" }));
  const orders = useChannel<OrderRow[]>(
    "orders?" +
      new URLSearchParams(
        topup ? { ...params, orderType: "credit_topup" } : params,
      ),
  );
  const { save, busy } = useChannelSave();
  const rows = orders.data ?? [];
  const activeFen = rows.reduce(
    (sum, r) => (r.status === "activated" ? sum + BigInt(r.amountFen) : sum),
    0n,
  );
  const activeCount = rows.filter((r) => r.status === "activated").length;

  return (
    <section className="admin-panel admin-table-panel">
      <div className="admin-section-heading">
        <div>
          <h2>{topup ? "实名充值订单" : "线下收款与实名充值订单"}</h2>
          <p className="admin-secondary">
            {topup ? (
              <>
                仅展示实名充值记录。赠送积分或修正差错请前往
                <Link to="/admin/credits">余额与调账</Link>。
              </>
            ) : (
              "查询各类收款订单，退单将自动生成负数冲红记录。"
            )}
          </p>
        </div>
        <Space wrap>
          <Button
            icon={<RefreshCw size={14} />}
            loading={orders.isFetching}
            onClick={() => void orders.refetch()}
          >
            刷新
          </Button>
          <TopupButton buttonType="primary" />
        </Space>
      </div>
      <div className="admin-filter-strip">
        <Space wrap>
          <Input.Search
            placeholder="搜索姓名、门店、合作方或备注"
            allowClear
            style={{ width: 240 }}
            onSearch={(v) => patch("q", v)}
          />
          {!topup && (
            <Select
              aria-label="订单类型"
              placeholder="全部类型"
              allowClear
              style={{ width: 130 }}
              options={choices(orderNames)}
              onChange={(v) => patch("orderType", v)}
            />
          )}
          <Select
            placeholder="全部状态"
            allowClear
            style={{ width: 120 }}
            options={choices({ activated: "已入账", refunded: "已退款" })}
            onChange={(v) => patch("status", v)}
          />
          <span className="admin-date-filter">
            <span>入账日期</span>
            <Input
              aria-label="起始日期"
              type="date"
              onChange={(e) => patch("from", e.target.value)}
            />
            <span>至</span>
            <Input
              aria-label="截止日期（不含）"
              type="date"
              onChange={(e) => patch("to", e.target.value)}
            />
          </span>
        </Space>
        <div className="admin-summary-strip">
          <span>
            有效单 <strong>{activeCount}</strong> 笔
          </span>
          <span>
            实收合计{" "}
            <strong className="admin-num">{money(activeFen, true)}</strong>
          </span>
        </div>
      </div>
      {orders.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="订单加载失败"
          description={orders.error.message}
        />
      )}
      <Table
        size="small"
        rowKey="id"
        dataSource={rows}
        loading={orders.isLoading}
        scroll={{ x: "max-content" }}
        locale={{ emptyText: <Empty description="暂无收款订单记录" /> }}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        columns={[
          {
            title: "订单号",
            dataIndex: "id",
            width: 130,
            render: (v: string) => <ShortId value={v} />,
          },
          {
            title: "类型",
            width: 112,
            render: (_, r) => (
              <Tag color={orderColors[r.orderType]}>
                {orderNames[r.orderType]}
              </Tag>
            ),
          },
          {
            title: "收款对象",
            dataIndex: "targetName",
            render: (v: string) => (
              <strong style={{ fontWeight: 550 }}>{v || "—"}</strong>
            ),
          },
          {
            title: "实付金额",
            align: "right" as const,
            width: 124,
            render: (_, r) => (
              <span className="admin-num" style={{ fontWeight: 600 }}>
                {money(r.amountFen, true)}
              </span>
            ),
          },
          {
            title: "到账积分",
            dataIndex: "creditsGranted",
            align: "right" as const,
            width: 110,
            render: (v: number, r: OrderRow) => {
              const quote = r.metadata?.quote as
                { gift: number; rate: number } | undefined;
              return v > 0 ? (
                <>
                  <span className="admin-num">{v.toLocaleString("zh-CN")}</span>
                  {quote && (
                    <div className="admin-secondary">
                      每元 {quote.rate} 分
                      {quote.gift > 0 && <> · 另赠 {quote.gift}</>}
                    </div>
                  )}
                </>
              ) : (
                <span className="admin-empty-val">—</span>
              );
            },
          },
          {
            title: "状态",
            width: 92,
            render: (_, r) => (
              <Tag color={r.status === "activated" ? "green" : "default"}>
                {r.status === "activated" ? "已入账" : "已退款"}
              </Tag>
            ),
          },
          {
            title: "收款备注",
            dataIndex: "payNote",
            render: (v: string) =>
              v || <span className="admin-empty-val">—</span>,
          },
          {
            title: "入账时间",
            width: 175,
            render: (_, r) => (
              <span className="admin-num">{dateTime(r.activatedAt)}</span>
            ),
          },
          {
            title: "操作",
            width: 100,
            align: "right" as const,
            render: (_, r) =>
              r.status === "activated" ? (
                <Button
                  type="link"
                  disabled={busy}
                  danger
                  onClick={() => {
                    setReason("");
                    setRefund(r);
                  }}
                >
                  退单冲红
                </Button>
              ) : (
                <span className="admin-empty-val">已冲红</span>
              ),
          },
        ]}
      />
      <Modal
        title="确认退单冲红"
        open={!!refund}
        onCancel={() => !busy && setRefund(null)}
        confirmLoading={busy}
        okText="确认退单"
        okButtonProps={{ danger: true, disabled: !reason.trim() }}
        onOk={async () => {
          if (
            refund &&
            reason.trim() &&
            (await save("orders/" + encodeURIComponent(refund.id) + "/refund", {
              reason: reason.trim(),
            }))
          )
            setRefund(null);
        }}
      >
        <p>
          {refund?.orderType === "credit_topup" ||
          refund?.orderType === "store_topup"
            ? "将收回本单剩余付费和赠送积分，并冲红相关分润。有冻结积分时需先完成结算。"
            : refund?.orderType === "agent_fee"
              ? "本单关联分润将冲红，代理签约状态需单独调整。"
              : "将冲红相关分润，按订单记录恢复续费前的期限或席位。开通订单退单会终止相应服务。"}{" "}
          订单 {refund?.id}
        </p>
        <label>
          退单原因
          <Input.TextArea
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
      </Modal>
    </section>
  );
}

export function EventTable({
  items,
  total,
  portalMode = false,
}: {
  items: CommissionEventRow[];
  total: string;
  portalMode?: boolean;
}) {
  const totalCredits = items.reduce((sum, r) => sum + (r.creditAmount || 0), 0);
  const columns = [
    {
      title: "账期",
      dataIndex: "billingMonth",
      width: 96,
      render: (v: string) => <span className="admin-num">{v}</span>,
    },
    {
      title: "事件类型",
      width: 120,
      render: (_: unknown, r: CommissionEventRow) => (
        <Tag color={eventColors[r.eventType]}>{eventNames[r.eventType]}</Tag>
      ),
    },
    ...(!portalMode
      ? [
          {
            title: "收款角色",
            width: 105,
            render: (_: unknown, r: CommissionEventRow) => (
              <Tag color={roleColors[r.beneficiaryRole]}>
                {{ ...roles, referrer: "转介绍人" }[r.beneficiaryRole]}
              </Tag>
            ),
          },
          {
            title: "收款人",
            dataIndex: "beneficiaryName",
            render: (v: string) => (
              <strong style={{ fontWeight: 550 }}>{v || "—"}</strong>
            ),
          },
        ]
      : []),
    {
      title: "来源门店",
      render: (_: unknown, r: CommissionEventRow) =>
        r.storeName || <span className="admin-empty-val">—</span>,
    },
    {
      title: "来源用户",
      render: (_: unknown, r: CommissionEventRow) =>
        r.sourceUserName || <span className="admin-empty-val">—</span>,
    },
    {
      title: "比例 / 说明",
      width: 138,
      align: "right" as const,
      render: (_: unknown, r: CommissionEventRow) =>
        r.eventType === "video_rev_share" ? (
          r.metadata?.mixed === true ? (
            "混用赠分+买分"
          ) : (
            "付费积分"
          )
        ) : r.rateBps > 0 ? (
          <span className="admin-num">{(r.rateBps / 100).toFixed(0)}%</span>
        ) : (
          <span className="admin-empty-val">—</span>
        ),
    },
    {
      title: "现金金额",
      width: 120,
      align: "right" as const,
      render: (_: unknown, r: CommissionEventRow) => {
        const fen = BigInt(r.amountFen || "0");
        return (
          <span
            className="admin-num"
            style={{
              fontWeight: 600,
              color:
                fen < 0n
                  ? "var(--admin-danger)"
                  : fen > 0n
                    ? "var(--admin-success)"
                    : "var(--admin-muted)",
            }}
          >
            {fen > 0n ? "+" : ""}
            {money(fen, true)}
          </span>
        );
      },
    },
    {
      title: "奖励积分",
      width: 104,
      align: "right" as const,
      render: (_: unknown, r: CommissionEventRow) =>
        r.creditAmount ? (
          <span className="admin-num">
            {r.creditAmount > 0 ? "+" : ""}
            {r.creditAmount.toLocaleString("zh-CN")}
          </span>
        ) : (
          <span className="admin-empty-val">—</span>
        ),
    },
    {
      title: "结佣状态",
      width: 96,
      render: (_: unknown, r: CommissionEventRow) =>
        BigInt(r.amountFen || "0") === 0n ? (
          <span className="admin-empty-val">积分激励</span>
        ) : r.settlementItemId ? (
          <Tag color="blue">已归集</Tag>
        ) : (
          <Tag color="orange">待归集</Tag>
        ),
    },
    ...(!portalMode
      ? [
          {
            title: "来源订单 / 凭证",
            width: 185,
            render: (_: unknown, r: CommissionEventRow) => (
              <ShortId
                value={r.orderId}
                videoHold={r.orderId.startsWith("hold:")}
              />
            ),
          },
        ]
      : []),
    {
      title: "发生时间",
      width: 170,
      render: (_: unknown, r: CommissionEventRow) => (
        <span className="admin-num">{dateTime(r.createdAt)}</span>
      ),
    },
  ];

  return (
    <>
      <div className="admin-event-summary">
        <div className="admin-event-summary-item">
          <span>现金分润合计</span>
          <strong className="admin-num">{money(total, true)}</strong>
        </div>
        {totalCredits !== 0 && (
          <div className="admin-event-summary-item">
            <span>转介绍积分合计</span>
            <strong className="admin-num">
              {totalCredits.toLocaleString("zh-CN")} 积分
            </strong>
          </div>
        )}
        <div className="admin-event-summary-item">
          <span>明细笔数</span>
          <strong className="admin-num">{items.length} 笔</strong>
        </div>
      </div>
      <Table
        size="small"
        rowKey="id"
        dataSource={items}
        scroll={{ x: "max-content" }}
        locale={{ emptyText: <Empty description="当前筛选下暂无分润明细" /> }}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        columns={columns}
      />
    </>
  );
}

export function CommissionsPage() {
  const [p, set] = useState<Record<string, string>>({});
  const dir = useDirectory();
  const q = useChannel<{ items: CommissionEventRow[]; totalFen: string }>(
    "commissions?" + new URLSearchParams(p),
  );
  const filter = (key: string, v?: string) =>
    set((prev) => ({ ...prev, [key]: v || "" }));

  return (
    <section className="admin-panel admin-table-panel">
      <div className="admin-section-heading">
        <div>
          <h2>实时分润与奖励台账</h2>
          <p className="admin-secondary">
            每笔企业实名充值、拓店阶梯奖励、招商推荐奖及退单冲红均固化快照在此，历史记录不可篡改。
          </p>
        </div>
        <Button
          icon={<RefreshCw size={14} />}
          loading={q.isFetching}
          onClick={() => void q.refetch()}
        >
          刷新
        </Button>
      </div>
      <div className="admin-filter-strip">
        <Space wrap>
          <span className="admin-date-filter">
            <span>账期</span>
            <Input
              type="month"
              aria-label="账期"
              onChange={(e) => filter("billingMonth", e.target.value)}
            />
          </span>
          {(
            [
              [
                "beneficiaryRole",
                "收款角色",
                choices({ ...roles, referrer: "转介绍人" }),
              ],
              ["beneficiaryUserId", "收款人", dir.users],
              ["eventType", "事件类型", choices(eventNames)],
              ["storeId", "门店", dir.stores],
            ] as const
          ).map(([key, label, options]) => (
            <Select
              key={key}
              placeholder={label}
              allowClear
              style={{ width: 165 }}
              showSearch={{ optionFilterProp: "label" }}
              options={options}
              onChange={(v) => filter(key, v)}
            />
          ))}
        </Space>
      </div>
      {q.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="分润台账加载失败"
          description={q.error.message}
        />
      )}
      <EventTable items={q.data?.items ?? []} total={q.data?.totalFen ?? "0"} />
    </section>
  );
}
