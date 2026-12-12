import { Link } from "react-router-dom";
import { CreditReports } from "./CreditReports";
import CreditCompensation from "./CreditCompensation";
import { useEffect, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Collapse,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { Gift, Plus, RefreshCw } from "lucide-react";
import { dateTime, useAdminAction, useAdminParams } from "./admin-api";
import { serviceRequest } from "@keagent/api-client";
import AdminCreditUsage from "./AdminCreditUsage";
import CreditPilotPanel, {
  creditPackLabels,
  useCreditPilot,
} from "./CreditPilotPanel";
import UsageCostOverview from "./UsageCostOverview";
import ProviderCostPanel from "./ProviderCostPanel";
import LeadTrialPanel from "./LeadTrialPanel";
import { planNames, TopupButton, useDirectory } from "./ChannelForms";
import type { CreditPackId, PlanType } from "@keagent/shared-types";

interface CreditBalanceRow {
  ownerId: string;
  name: string;
  email: string;
  planType?: PlanType;
  storeName?: string;
  purchasedAvailable: number;
  purchasedHeld: number;
  grantedAvailable: number;
  grantedHeld: number;
  nextExpiry?: string;
}

interface CreditHoldRow {
  id: string;
  ownerId: string;
  name: string;
  email: string;
  op: string;
  refId: string;
  amount: number;
  idemKey: string;
  priceVersion: string;
  createdAt: string;
}

interface CreditBatchRow {
  batchId: string;
  amount: number;
  note: string;
  total: number;
  used: number;
  createdAt: string;
  expiresAt?: string;
  packId?: CreditPackId;
  priceFen?: number;
}

interface PricingPayload {
  prices: Record<string, number>;
  version: string;
  personalMultiplier?: number | string;
  creditsPerYuan?: number;
}

const opLabels: Record<string, string> = {
  video_produce: "视频制作",
  video_publish: "平台发布",
  opening: "MiniMax 开场（已停用）",
  voice_clone: "声音复刻",
  script: "AI 文案（历史项）",
  tts: "云端配音（历史项）",
  image_expand: "AI 扩图（已下线）",
};

const sourceLabels: Record<string, string> = {
  welcome: "欢迎赠送",
  admin_grant: "后台发放",
  account_open_grant: "开号赠送",
  referral_grant: "转介绍奖励",
  topup_order: "实名充值",
  campaign: "充值活动赠分",
  code: "兑换码",
  order: "在线支付",
  release: "扣费退回",
};

const ledgerMeta: Record<string, { label: string; color: string }> = {
  grant: { label: "发放", color: "green" },
  redeem: { label: "兑换", color: "cyan" },
  hold: { label: "冻结", color: "gold" },
  capture: { label: "消耗", color: "blue" },
  release: { label: "退回", color: "purple" },
  adjust: { label: "调账", color: "magenta" },
  expire: { label: "过期", color: "default" },
};

function useAdminGet<T>(
  key: (string | number)[],
  path: string,
  enabled = true,
) {
  return useQuery({
    queryKey: key,
    queryFn: () => serviceRequest<T>(path),
    enabled,
    retry: false,
  });
}

function personalPriceOf(enterprisePrice: number, multiplier: number) {
  if (enterprisePrice <= 0) return 0;
  return Math.ceil(enterprisePrice * multiplier - 1e-9);
}

function OwnerBalances({
  onInspect,
  onOperate,
}: {
  onInspect: (ownerId: string) => void;
  onOperate: (ownerId?: string) => void;
}) {
  const pricing = useAdminGet<PricingPayload>(
    ["admin", "credits-pricing"],
    "/v1/admin/credits/pricing",
  );
  const holds = useAdminGet<CreditHoldRow[]>(
    ["admin", "credits-holds"],
    "/v1/admin/credits/holds",
  );
  const [search, setSearch] = useState("");
  const [planType, setPlanType] = useState<string>("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const queryParams = new URLSearchParams({
    limit: String(pageSize),
    offset: String((page - 1) * pageSize),
  });
  if (search) queryParams.set("q", search);
  if (planType) queryParams.set("planType", planType);

  const balances = useAdminGet<{
    items: CreditBalanceRow[];
    total: number;
    limit: number;
    offset: number;
  }>(
    ["admin", "credits-list", search, planType, page, pageSize],
    `/v1/admin/credits/list?${queryParams.toString()}`,
  );

  const items = balances.data?.items ?? [];

  return (
    <section
      className="admin-panel admin-table-panel"
      aria-labelledby="credits-balances-title"
    >
      <div className="admin-section-heading">
        <div>
          <h2 id="credits-balances-title">用户积分余额</h2>
          <p className="admin-secondary">
            按总可用余额排序。客户实付充值请通过「实名充值」登记收款单，企业版账号后续使用付费积分生成视频时按条分润。
          </p>
        </div>
        <Space wrap>
          {!!holds.data?.length && (
            <Link to="/admin/credits?tab=holds">
              冻结对账 <Badge count={holds.data.length} size="small" />
            </Link>
          )}
          <CreditCompensation />
          <Button icon={<Gift size={15} />} onClick={() => onOperate()}>
            赠送 / 差错调账
          </Button>
          <TopupButton buttonType="primary" />
          <Button
            icon={<RefreshCw size={14} />}
            loading={balances.isFetching}
            onClick={() => void balances.refetch()}
          >
            刷新
          </Button>
        </Space>
      </div>

      <div className="admin-filter-strip">
        <Space wrap>
          <Input.Search
            placeholder="搜索姓名、邮箱、门店或编号"
            allowClear
            style={{ width: 260 }}
            onSearch={(v) => {
              setSearch(v.trim());
              setPage(1);
            }}
          />
          <Select
            placeholder="全部版本"
            allowClear
            style={{ width: 130 }}
            value={planType || undefined}
            options={[
              { value: "enterprise", label: "企业版" },
              { value: "personal", label: "个人版" },
            ]}
            onChange={(v) => {
              setPlanType(v || "");
              setPage(1);
            }}
          />
        </Space>
        <div className="admin-summary-strip">
          <span>
            共 <strong>{balances.data?.total ?? 0}</strong> 个积分账号
          </span>
        </div>
      </div>

      {balances.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="余额列表加载失败"
          description={balances.error.message}
        />
      )}

      <Table<CreditBalanceRow>
        size="small"
        rowKey="ownerId"
        loading={balances.isLoading || balances.isFetching}
        dataSource={items}
        scroll={{ x: "max-content" }}
        locale={{ emptyText: <Empty description="没有符合条件的积分账号" /> }}
        pagination={{
          current: page,
          pageSize,
          total: balances.data?.total ?? 0,
          showSizeChanger: true,
          pageSizeOptions: [15, 30, 50],
          showTotal: (total) => `共 ${total} 位用户`,
          onChange: (nextPage, nextSize) => {
            setPage(nextSize !== pageSize ? 1 : nextPage);
            setPageSize(nextSize);
          },
        }}
        columns={[
          {
            title: "用户",
            width: 240,
            render: (row: CreditBalanceRow) => (
              <div className="admin-user-cell">
                <strong style={{ fontWeight: 550 }}>
                  {row.name || "未命名用户"}
                </strong>
                <span className="admin-secondary">
                  {row.email || row.ownerId}
                </span>
              </div>
            ),
          },
          {
            title: "版本 / 门店",
            width: 170,
            render: (row: CreditBalanceRow) => (
              <div className="admin-user-cell">
                <div>
                  <Tag
                    color={row.planType === "enterprise" ? "blue" : "default"}
                  >
                    {planNames[row.planType || "personal"]}
                  </Tag>
                </div>
                {row.storeName && (
                  <span className="admin-secondary">{row.storeName}</span>
                )}
              </div>
            ),
          },
          {
            title: "合计可用",
            align: "right",
            width: 120,
            render: (row: CreditBalanceRow) => {
              const total = row.purchasedAvailable + row.grantedAvailable;
              const tariff = pricing.data;
              const unitCost = tariff
                ? ["video_produce", "video_publish"].reduce(
                    (sum, k) =>
                      sum +
                      personalPriceOf(
                        tariff.prices[k] ?? 0,
                        row.planType === "enterprise"
                          ? 1
                          : Number(tariff.personalMultiplier ?? 1.5),
                      ),
                    0,
                  )
                : 0;
              const estVideos = unitCost ? Math.floor(total / unitCost) : null;
              return (
                <div style={{ textAlign: "right" }}>
                  <strong className="admin-num">
                    {total.toLocaleString("zh-CN")}
                  </strong>
                  <div className="admin-secondary" style={{ fontSize: 11 }}>
                    {estVideos !== null
                      ? `约 ${estVideos} 条全流程`
                      : tariff
                        ? "当前免费"
                        : "—"}
                  </div>
                </div>
              );
            },
          },
          {
            title: "充值积分",
            align: "right",
            width: 125,
            render: (row: CreditBalanceRow) => (
              <span className="admin-num">
                {row.purchasedAvailable.toLocaleString("zh-CN")}
                {row.purchasedHeld > 0 && (
                  <span className="admin-num-sub">
                    （冻 {row.purchasedHeld}）
                  </span>
                )}
              </span>
            ),
          },
          {
            title: "赠送积分",
            align: "right",
            width: 125,
            render: (row: CreditBalanceRow) => (
              <span className="admin-num">
                {row.grantedAvailable.toLocaleString("zh-CN")}
                {row.grantedHeld > 0 && (
                  <span className="admin-num-sub">
                    （冻 {row.grantedHeld}）
                  </span>
                )}
              </span>
            ),
          },
          {
            title: "赠分最近过期",
            dataIndex: "nextExpiry",
            width: 165,
            render: (value?: string) =>
              value ? (
                <span className="admin-num">{dateTime(value)}</span>
              ) : (
                <span className="admin-empty-val">—</span>
              ),
          },
          {
            title: "操作",
            fixed: "end",
            align: "right",
            width: 208,
            render: (row: CreditBalanceRow) => (
              <Space className="admin-row-actions" size={2}>
                <Button type="link" onClick={() => onInspect(row.ownerId)}>
                  明细
                </Button>
                <TopupButton userId={row.ownerId} buttonType="link" />
                <Button type="link" onClick={() => onOperate(row.ownerId)}>
                  赠分/调账
                </Button>
              </Space>
            ),
          },
        ]}
      />
    </section>
  );
}

interface OwnerDetail {
  ownerId: string;
  name?: string;
  email?: string;
  planType?: PlanType;
  storeName?: string;
  lots?: {
    id: string;
    kind: string;
    initialAmount: number;
    remaining: number;
    held: number;
    source: string;
    expiresAt?: string;
    createdAt: string;
  }[];
  holds?: {
    id: string;
    op: string;
    amount: number;
    state: string;
    createdAt: string;
  }[];
  ledger?: {
    id?: string;
    kind: string;
    amount: number;
    op: string;
    refId: string;
    operatorId: string;
    metadata?: { note?: string; spent?: number };
    createdAt: string;
  }[];
}

function OwnerDetailDrawer({
  ownerId,
  onClose,
}: {
  ownerId: string | null;
  onClose: () => void;
}) {
  const detail = useAdminGet<OwnerDetail>(
    ["admin", "credits-owner", ownerId ?? ""],
    `/v1/admin/credits/list?ownerId=${encodeURIComponent(ownerId ?? "")}`,
    !!ownerId,
  );
  const lots = detail.data?.lots ?? [];
  const purchasedAvail = lots
    .filter((l) => l.kind === "purchased")
    .reduce((sum, l) => sum + l.remaining, 0);
  const grantedAvail = lots
    .filter((l) => l.kind === "granted")
    .reduce((sum, l) => sum + l.remaining, 0);
  const totalHeld = lots.reduce((sum, l) => sum + l.held, 0);

  return (
    <Drawer
      rootClassName="admin-detail-drawer"
      open={!!ownerId}
      onClose={onClose}
      width={720}
      title={
        detail.data?.name ? `${detail.data.name} · 积分明细` : "用户积分明细"
      }
    >
      {detail.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="明细加载失败"
          description={detail.error.message}
        />
      )}
      {detail.data && (
        <>
          <div className="admin-event-summary" style={{ marginBottom: 16 }}>
            <div className="admin-event-summary-item">
              <span>合计可用积分</span>
              <strong className="admin-num">
                {(purchasedAvail + grantedAvail).toLocaleString("zh-CN")}
              </strong>
            </div>
            <div className="admin-event-summary-item">
              <span>充值积分可用</span>
              <strong className="admin-num" style={{ color: "var(--accent)" }}>
                {purchasedAvail.toLocaleString("zh-CN")}
              </strong>
            </div>
            <div className="admin-event-summary-item">
              <span>赠送积分可用</span>
              <strong
                className="admin-num"
                style={{ color: "var(--admin-success)" }}
              >
                {grantedAvail.toLocaleString("zh-CN")}
              </strong>
            </div>
            {totalHeld > 0 && (
              <div className="admin-event-summary-item">
                <span>当前冻结中</span>
                <strong
                  className="admin-num"
                  style={{ color: "var(--admin-warning)" }}
                >
                  {totalHeld.toLocaleString("zh-CN")}
                </strong>
              </div>
            )}
          </div>

          <Descriptions
            bordered
            size="small"
            column={2}
            style={{ marginBottom: 18 }}
            items={[
              {
                key: "user",
                label: "用户",
                children:
                  detail.data.name || detail.data.email
                    ? `${detail.data.name || "未命名"} · ${detail.data.email || "—"}`
                    : "—",
              },
              {
                key: "plan",
                label: "版本 / 门店",
                children: (
                  <Space size={6} wrap>
                    <Tag
                      color={
                        detail.data.planType === "enterprise"
                          ? "blue"
                          : "default"
                      }
                    >
                      {planNames[detail.data.planType || "personal"]}
                    </Tag>
                    {detail.data.storeName || ""}
                  </Space>
                ),
              },
              {
                key: "id",
                label: "用户编号",
                children: (
                  <Typography.Text copyable style={{ fontSize: 12 }}>
                    {detail.data.ownerId}
                  </Typography.Text>
                ),
              },
              {
                key: "lots",
                label: "积分批次",
                children: `${lots.length} 个`,
              },
            ]}
          />

          <h3 className="admin-detail-heading" style={{ marginTop: 0 }}>
            积分批次
          </h3>
          <Table
            size="small"
            rowKey="id"
            dataSource={lots}
            pagination={{ pageSize: 6, hideOnSinglePage: true }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="暂无有效积分批次"
                />
              ),
            }}
            style={{ marginBottom: 18 }}
            columns={[
              {
                title: "类别",
                dataIndex: "kind",
                width: 78,
                render: (kind: string) => (
                  <Tag color={kind === "purchased" ? "blue" : "green"}>
                    {kind === "purchased" ? "充值" : "赠送"}
                  </Tag>
                ),
              },
              {
                title: "剩余 / 初始",
                align: "right",
                width: 120,
                render: (lot: NonNullable<OwnerDetail["lots"]>[number]) => (
                  <span className="admin-num">
                    <strong>{lot.remaining.toLocaleString("zh-CN")}</strong> /{" "}
                    {lot.initialAmount.toLocaleString("zh-CN")}
                  </span>
                ),
              },
              {
                title: "冻结",
                dataIndex: "held",
                align: "right",
                width: 72,
                render: (v: number) =>
                  v > 0 ? (
                    <span className="admin-num">{v}</span>
                  ) : (
                    <span className="admin-empty-val">0</span>
                  ),
              },
              {
                title: "来源",
                dataIndex: "source",
                render: (source: string) => sourceLabels[source] ?? source,
              },
              {
                title: "过期时间",
                dataIndex: "expiresAt",
                render: (value?: string) =>
                  value ? dateTime(value) : "不过期",
              },
              {
                title: "发放时间",
                dataIndex: "createdAt",
                render: (value: string) => dateTime(value),
              },
            ]}
          />

          <div className="admin-section-heading">
            <h3 className="admin-detail-heading">变动流水（最近 50 条）</h3>
            <Link
              to={"/admin/users?userId=" + encodeURIComponent(ownerId || "")}
            >
              查看全部积分明细
            </Link>
          </div>
          <Table
            size="small"
            rowKey={(row, idx) =>
              row.id || `${row.kind}-${row.createdAt}-${row.amount}-${idx}`
            }
            dataSource={detail.data.ledger ?? []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            columns={[
              {
                title: "类型",
                dataIndex: "kind",
                width: 82,
                render: (value: string) => {
                  const meta = ledgerMeta[value] ?? {
                    label: value,
                    color: "default",
                  };
                  return <Tag color={meta.color}>{meta.label}</Tag>;
                },
              },
              {
                title: "余额变动",
                dataIndex: "amount",
                width: 96,
                align: "right",
                render: (value: number) => (
                  <span
                    className="admin-num"
                    style={{
                      fontWeight: 600,
                      color:
                        value > 0
                          ? "var(--admin-success)"
                          : value < 0
                            ? "var(--admin-danger)"
                            : "var(--admin-muted)",
                    }}
                  >
                    {value > 0 ? `+${value}` : value}
                  </span>
                ),
              },
              {
                title: "实扣消耗",
                width: 88,
                align: "right",
                render: (row: NonNullable<OwnerDetail["ledger"]>[number]) =>
                  row.kind === "capture" ? (
                    <span className="admin-num">
                      {row.metadata?.spent ?? "—"}
                    </span>
                  ) : (
                    <span className="admin-empty-val">—</span>
                  ),
              },
              {
                title: "业务项",
                dataIndex: "op",
                render: (op: string) =>
                  op ? (
                    (opLabels[op] ?? op)
                  ) : (
                    <span className="admin-empty-val">—</span>
                  ),
              },
              {
                title: "备注",
                render: (row: NonNullable<OwnerDetail["ledger"]>[number]) =>
                  row.metadata?.note ||
                  row.refId || <span className="admin-empty-val">—</span>,
              },
              {
                title: "时间",
                dataIndex: "createdAt",
                width: 155,
                render: (value: string) => (
                  <span className="admin-num">{dateTime(value)}</span>
                ),
              },
            ]}
          />
          <p className="admin-muted admin-block">
            说明：发起制作或发布时先冻结余额，成功结算时实扣消耗单独列示，失败自动退回。
          </p>
        </>
      )}
    </Drawer>
  );
}

type OpMode = "grant_bonus" | "adjust" | "grant_purchased";

function CreditOperationDialog({
  open,
  initialOwnerId,
  onClose,
}: {
  open: boolean;
  initialOwnerId?: string;
  onClose: () => void;
}) {
  const [form] = Form.useForm();
  const dir = useDirectory();
  const { run, busy } = useAdminAction();
  const [mode, setMode] = useState<OpMode>("grant_bonus");

  useEffect(() => {
    if (open) {
      setMode("grant_bonus");
      form.resetFields();
      form.setFieldsValue({
        ownerId: initialOwnerId || undefined,
        amount: 1200,
        validityDays: 365,
        delta: undefined,
        note: "",
      });
    }
  }, [open, initialOwnerId, form]);

  async function submit() {
    const values = await form.validateFields();
    let ok = false;
    if (mode === "adjust") {
      ok = await run(
        () =>
          serviceRequest("/v1/admin/credits/adjust", {
            ownerId: values.ownerId,
            delta: values.delta,
            note: values.note,
          }),
        "差错调账已完成",
      );
    } else {
      const kind = mode === "grant_purchased" ? "purchased" : "granted";
      ok = await run(
        () =>
          serviceRequest("/v1/admin/credits/grant", {
            ownerId: values.ownerId,
            kind,
            amount: values.amount,
            validityDays: kind === "granted" ? values.validityDays : undefined,
            note: values.note,
          }),
        kind === "granted" ? "赠送积分已发放" : "付费积分已补录",
      );
    }
    if (ok) {
      form.resetFields();
      onClose();
    }
  }

  return (
    <Modal
      title="赠送积分与差错调账"
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      confirmLoading={busy}
      okText={mode === "adjust" ? "确认调账" : "确认发放"}
      width={540}
    >
      <Segmented<OpMode>
        block
        value={mode}
        onChange={setMode}
        style={{ marginBottom: 16 }}
        options={[
          { value: "grant_bonus", label: "发放赠送积分" },
          { value: "adjust", label: "正负差错调账" },
          { value: "grant_purchased", label: "特殊补录（仅发积分）" },
        ]}
      />

      {mode === "grant_bonus" && (
        <Alert
          type="info"
          showIcon
          title="赠送积分到期自动失效。企业版仅消耗赠分出片时不分润，混用付费积分出片时按条分润。"
          style={{ marginBottom: 16 }}
        />
      )}
      {mode === "adjust" && (
        <Alert
          type="warning"
          showIcon
          title="差错调账支持正数补发或负数扣回（如发错积分收回），必填说明并记录审计日志。"
          style={{ marginBottom: 16 }}
        />
      )}
      {mode === "grant_purchased" && (
        <Alert
          type="error"
          showIcon
          title="补录仅发放付费积分。客户实付充值请通过「实名充值」登记收款单。企业版账号后续使用付费积分出片时按条分润，补录的付费积分同样适用。"
          style={{ marginBottom: 16 }}
        />
      )}

      <Form form={form} layout="vertical">
        <Form.Item
          name="ownerId"
          label="目标用户"
          rules={[{ required: true, message: "请选择用户" }]}
        >
          <Select
            showSearch={{ optionFilterProp: "label" }}
            placeholder="输入姓名或邮箱搜索用户"
            options={dir.users}
          />
        </Form.Item>

        {mode === "adjust" ? (
          <Form.Item
            name="delta"
            label="调整数额（正数增加，负数扣减）"
            rules={[
              { required: true, message: "请输入非零整数" },
              {
                validator: (_, v) =>
                  typeof v === "number" && v !== 0
                    ? Promise.resolve()
                    : Promise.reject(new Error("调整数额不能为 0")),
              },
            ]}
          >
            <InputNumber
              min={-10000000}
              max={10000000}
              precision={0}
              placeholder="例如：-500 表示扣减 500 积分"
              style={{ width: "100%" }}
            />
          </Form.Item>
        ) : (
          <>
            <Form.Item
              name="amount"
              label="发放数额（积分）"
              rules={[{ required: true, message: "请输入数额" }]}
            >
              <InputNumber
                min={1}
                max={10000000}
                precision={0}
                style={{ width: "100%" }}
              />
            </Form.Item>
            {mode === "grant_bonus" && (
              <Form.Item
                name="validityDays"
                label="有效期（天）"
                rules={[{ required: true, message: "请输入有效期天数" }]}
              >
                <InputNumber
                  min={1}
                  max={3650}
                  precision={0}
                  style={{ width: "100%" }}
                />
              </Form.Item>
            )}
          </>
        )}

        <Form.Item
          name="note"
          label="操作备注"
          rules={[
            { required: true, whitespace: true, message: "必须填写备注" },
          ]}
        >
          <Input.TextArea
            placeholder={
              mode === "adjust"
                ? "例如：误发 500 积分差错收回"
                : "例如：活动补贴赠送 / 售后补偿"
            }
            rows={2}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function OpenHolds() {
  const holds = useAdminGet<CreditHoldRow[]>(
    ["admin", "credits-holds"],
    "/v1/admin/credits/holds",
  );
  const { run, busy } = useAdminAction();
  async function settle(holdId: string, action: "capture" | "release") {
    await run(
      () => serviceRequest("/v1/admin/credits/settle", { holdId, action }),
      action === "capture" ? "已确认实扣" : "已释放退款",
    );
  }
  return (
    <section
      className="admin-panel admin-table-panel"
      aria-labelledby="credits-holds-title"
    >
      <div className="admin-section-heading">
        <div>
          <h2 id="credits-holds-title">在途冻结对账</h2>
          <p className="admin-muted">
            制作或发布结果未知时积分保持冻结；核查实际结果后，可在此人工确认扣费或释放退回。
          </p>
        </div>
        <Button
          icon={<RefreshCw size={14} />}
          loading={holds.isFetching}
          onClick={() => void holds.refetch()}
        >
          刷新
        </Button>
      </div>
      <Table<CreditHoldRow>
        size="small"
        rowKey="id"
        loading={holds.isLoading}
        dataSource={holds.data ?? []}
        scroll={{ x: "max-content" }}
        locale={{ emptyText: <Empty description="当前没有待对账的在途冻结" /> }}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        columns={[
          {
            title: "业务项",
            dataIndex: "op",
            width: 120,
            render: (op: string) => (
              <Tag color="blue">{opLabels[op] ?? op}</Tag>
            ),
          },
          {
            title: "用户",
            width: 220,
            render: (row: CreditHoldRow) => (
              <div className="admin-user-cell">
                <strong style={{ fontWeight: 550 }}>
                  {row.name || "未命名用户"}
                </strong>
                <span className="admin-secondary">
                  {row.email || row.ownerId}
                </span>
              </div>
            ),
          },
          {
            title: "关联任务 / 单号",
            dataIndex: "refId",
            width: 160,
            render: (value: string) =>
              value ? (
                <Tooltip title={value}>
                  <Typography.Text
                    copyable={{ text: value }}
                    className="admin-code"
                  >
                    {value.length > 14 ? `${value.slice(0, 10)}…` : value}
                  </Typography.Text>
                </Tooltip>
              ) : (
                <span className="admin-empty-val">—</span>
              ),
          },
          {
            title: "冻结数额",
            dataIndex: "amount",
            align: "right",
            width: 100,
            render: (value: number) => (
              <strong className="admin-num">
                {value.toLocaleString("zh-CN")}
              </strong>
            ),
          },
          {
            title: "价目版本",
            dataIndex: "priceVersion",
            width: 96,
            render: (value: string) => (
              <code className="admin-code">{value || "—"}</code>
            ),
          },
          {
            title: "冻结时间",
            dataIndex: "createdAt",
            width: 170,
            render: (value: string) => (
              <span className="admin-num">{dateTime(value)}</span>
            ),
          },
          {
            title: "人工处理",
            align: "right",
            width: 170,
            render: (row: CreditHoldRow) => (
              <Space className="admin-row-actions" size={4}>
                <Popconfirm
                  title={`确认向 ${row.name || row.ownerId} 实扣 ${row.amount} 积分？`}
                  okText="确认扣费"
                  cancelText="取消"
                  onConfirm={() => void settle(row.id, "capture")}
                >
                  <Button type="link" disabled={busy}>
                    确认扣费
                  </Button>
                </Popconfirm>
                <Popconfirm
                  title={`确认释放退回 ${row.amount} 积分给用户？`}
                  okText="确认退回"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void settle(row.id, "release")}
                >
                  <Button type="link" danger disabled={busy}>
                    释放退回
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
    </section>
  );
}

const activePriceMeta = [
  {
    key: "video_produce",
    label: "视频制作（每条）",
    desc: "不区分视频格式，同任务成片计费一次",
  },
  {
    key: "video_publish",
    label: "平台发布（每平台/次）",
    desc: "抖音、视频号等每成功发布一个平台扣一次",
  },
  {
    key: "voice_clone",
    label: "声音复刻（每次）",
    desc: "设为 0 表示免费包含在套餐内",
  },
] as const;

const legacyPriceMeta = [
  { key: "script", label: "AI 文案（历史底层项）" },
  { key: "tts_per_kilo_char", label: "云端配音 / 千字（历史底层项）" },
] as const;

function PricingAndWelcome() {
  const pricing = useAdminGet<PricingPayload>(
    ["admin", "credits-pricing"],
    "/v1/admin/credits/pricing",
  );
  const welcome = useAdminGet<{
    enabled: boolean;
    amount: number;
    validityDays: number;
  }>(["admin", "credits-welcome"], "/v1/admin/credits/welcome");
  const { run, busy } = useAdminAction();
  const [draft, setDraft] = useState<Record<string, number>>({});

  const [rate, setRate] = useState<number | null>();
  const [factor, setFactor] = useState<number | null>();
  const [editingVersion, setEditingVersion] = useState<string>();
  useEffect(() => {
    if (!editingVersion && pricing.data?.prices) {
      setDraft({ ...pricing.data.prices });
    }
  }, [pricing.data, editingVersion]);

  const multiplier =
    factor === undefined
      ? Number(pricing.data?.personalMultiplier ?? 1.5)
      : (factor ?? 0);
  const creditsPerYuan =
    rate === undefined ? (pricing.data?.creditsPerYuan ?? 120) : (rate ?? 0);
  function reset() {
    setRate(undefined);
    setFactor(undefined);
    setEditingVersion(undefined);
    setDraft({ ...pricing.data?.prices });
  }
  function edit() {
    setEditingVersion((v) => v ?? pricing.data?.version);
  }

  const changedPatch: Record<string, number> = {};
  if (pricing.data?.prices) {
    for (const [k, v] of Object.entries(draft)) {
      if (
        k !== "opening" &&
        k !== "image_expand" &&
        v !== pricing.data.prices[k]
      ) {
        changedPatch[k] = v;
      }
    }
  }
  const hasPriceChanges =
    !!pricing.data &&
    multiplier > 0 &&
    creditsPerYuan > 0 &&
    (Object.keys(changedPatch).length > 0 ||
      multiplier !== Number(pricing.data.personalMultiplier ?? 1.5) ||
      creditsPerYuan !== (pricing.data.creditsPerYuan ?? 120));

  async function saveAllPricing() {
    if (!hasPriceChanges) return;
    if (
      await run(
        () =>
          serviceRequest("/v1/admin/credits/pricing", {
            prices: changedPatch,
            creditsPerYuan,
            personalMultiplier: multiplier,
            version: editingVersion,
          }),
        "计费价目已保存，新订单和新任务生效",
      )
    ) {
      setEditingVersion(undefined);
      setRate(undefined);
      setFactor(undefined);
    }
  }

  async function saveWelcome(
    enabled: boolean,
    amount: number,
    validityDays: number,
  ) {
    await run(
      () =>
        serviceRequest("/v1/admin/credits/welcome", {
          enabled,
          amount,
          validityDays,
        }),
      "欢迎赠送配置已保存",
    );
  }

  const yuanOf = (credits: number) =>
    creditsPerYuan > 0 ? `¥${(credits / creditsPerYuan).toFixed(2)}` : "—";

  const entTotal = (draft.video_produce ?? 0) + (draft.video_publish ?? 0);
  const perTotal =
    personalPriceOf(draft.video_produce ?? 0, multiplier) +
    personalPriceOf(draft.video_publish ?? 0, multiplier);

  return (
    <div className="admin-stack">
      <section className="admin-panel" aria-labelledby="credits-pricing-title">
        <div className="admin-section-heading">
          <div>
            <h2 id="credits-pricing-title">
              计费单价对照（当前版本 {pricing.data?.version ?? "…"}）
            </h2>
            <p className="admin-secondary">
              修改企业版基准单价后统一保存，个人版自动按 ×{multiplier}{" "}
              向上取整折算；改价不影响已在途的冻结单。
            </p>
          </div>
          <Space>
            <Button disabled={!hasPriceChanges || busy} onClick={reset}>
              还原
            </Button>
            <Popconfirm
              title="保存充值比例与计费价目？"
              description="仅影响新充值和新任务，原余额、历史订单和已冻结积分不重算。"
              disabled={!hasPriceChanges}
              onConfirm={saveAllPricing}
              okText="确认生效"
              cancelText="取消"
            >
              <Button type="primary" disabled={!hasPriceChanges} loading={busy}>
                保存全部价目
              </Button>
            </Popconfirm>
          </Space>
        </div>

        {pricing.error && (
          <Alert
            type="error"
            title="无法加载计费规则"
            description={pricing.error.message}
          />
        )}
        {pricing.data && (
          <Form layout="vertical" className="admin-policy-grid">
            <Form.Item
              label="充值换算比例（积分 / 元）"
              extra="按实收金额向下取整。企业和门店协议价可在充值活动中设置。"
            >
              <InputNumber
                aria-label="每元充值积分"
                value={rate === undefined ? creditsPerYuan : rate}
                min={1}
                max={1000000}
                precision={0}
                onChange={(v) => {
                  edit();
                  setRate(v);
                }}
              />
            </Form.Item>
            <Form.Item label="个人版扣费倍率" extra="每个收费项单独向上取整">
              <InputNumber
                aria-label="个人版扣费倍率"
                value={factor === undefined ? multiplier : factor}
                min={0.01}
                max={100}
                precision={2}
                step={0.1}
                onChange={(v) => {
                  edit();
                  setFactor(v);
                }}
              />
            </Form.Item>
          </Form>
        )}
        <div className="admin-event-summary">
          <div className="admin-event-summary-item">
            <span>基础充值比例</span>
            <strong className="admin-num">1 元 = {creditsPerYuan} 积分</strong>
          </div>
          <div className="admin-event-summary-item">
            <span>企业版（制作 + 单平台发布）</span>
            <strong className="admin-num">
              {entTotal} 积分（{yuanOf(entTotal)}/条）
            </strong>
          </div>
          <div className="admin-event-summary-item">
            <span>个人版（×{multiplier} 倍）</span>
            <strong className="admin-num">
              {perTotal} 积分（{yuanOf(perTotal)}/条）
            </strong>
          </div>
        </div>

        {pricing.data && (
          <Table
            size="small"
            rowKey="key"
            pagination={false}
            dataSource={activePriceMeta.map((item) => ({
              ...item,
              enterprise: draft[item.key] ?? 0,
            }))}
            columns={[
              {
                title: "收费项",
                render: (row) => (
                  <div className="admin-user-cell">
                    <strong style={{ fontWeight: 550 }}>{row.label}</strong>
                    <span className="admin-secondary">{row.desc}</span>
                  </div>
                ),
              },
              {
                title: "企业版单价（积分）",
                width: 190,
                render: (row) => (
                  <InputNumber
                    min={0}
                    max={1000000}
                    precision={0}
                    value={row.enterprise}
                    onChange={(next) => {
                      edit();
                      setDraft((prev) => ({ ...prev, [row.key]: next ?? 0 }));
                    }}
                    style={{ width: 140 }}
                  />
                ),
              },
              {
                title: "企业版折合",
                align: "right",
                width: 110,
                render: (row) => (
                  <span className="admin-num">{yuanOf(row.enterprise)}</span>
                ),
              },
              {
                title: `个人版单价（×${multiplier}）`,
                align: "right",
                width: 145,
                render: (row) => (
                  <strong className="admin-num">
                    {personalPriceOf(row.enterprise, multiplier)} 积分
                  </strong>
                ),
              },
              {
                title: "个人版折合",
                align: "right",
                width: 110,
                render: (row) => (
                  <span className="admin-num">
                    {yuanOf(personalPriceOf(row.enterprise, multiplier))}
                  </span>
                ),
              },
            ]}
          />
        )}

        {pricing.data && (
          <Collapse
            ghost
            style={{ marginTop: 12 }}
            items={[
              {
                key: "legacy",
                label:
                  "高级：历史底层 AI 单项计费（默认均已归零，请勿随意开启）",
                children: (
                  <div className="admin-subpanel">
                    <Alert
                      type="warning"
                      showIcon
                      title="已切换为按条视频计费，以下历史底层项保持 0 即可，避免重复扣费。"
                      style={{ marginBottom: 12 }}
                    />
                    {legacyPriceMeta.map((item) => (
                      <div key={item.key} className="admin-pricing-row">
                        <span>{item.label}</span>
                        <InputNumber
                          min={0}
                          max={1000000}
                          precision={0}
                          value={draft[item.key] ?? 0}
                          onChange={(next) => {
                            edit();
                            setDraft((prev) => ({
                              ...prev,
                              [item.key]: next ?? 0,
                            }));
                          }}
                          style={{ width: 140 }}
                        />
                      </div>
                    ))}
                  </div>
                ),
              },
            ]}
          />
        )}
      </section>

      <section className="admin-panel" aria-labelledby="credits-welcome-title">
        <div className="admin-section-heading">
          <div>
            <h2 id="credits-welcome-title">历史项：首次进工作区欢迎赠送</h2>
            <p className="admin-secondary">
              开号赠分在「经营设置 →
              套餐与收费」中管理。此处保留旧版欢迎赠送配置。
            </p>
          </div>
        </div>
        {welcome.data && (
          <WelcomeForm
            initial={welcome.data}
            busy={busy}
            onSave={(enabled, amount, validityDays) =>
              void saveWelcome(enabled, amount, validityDays)
            }
          />
        )}
      </section>
    </div>
  );
}

function WelcomeForm({
  initial,
  busy,
  onSave,
}: {
  initial: { enabled: boolean; amount: number; validityDays: number };
  busy: boolean;
  onSave: (enabled: boolean, amount: number, validityDays: number) => void;
}) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [amount, setAmount] = useState(initial.amount);
  const [days, setDays] = useState(initial.validityDays);

  useEffect(() => {
    setEnabled(initial.enabled);
    setAmount(initial.amount);
    setDays(initial.validityDays);
  }, [initial.enabled, initial.amount, initial.validityDays]);

  return (
    <div className="admin-stack">
      <div className="admin-pricing-row" style={{ paddingTop: 0 }}>
        <span>自动发放开关</span>
        <Switch
          checked={enabled}
          onChange={setEnabled}
          checkedChildren="开启"
          unCheckedChildren="关闭"
        />
      </div>
      {enabled && (
        <Alert
          type="warning"
          showIcon
          title="已开启工作区欢迎赠送：请确认不会与开号赠分叠加导致双倍发放。"
        />
      )}
      <div className="admin-form-columns">
        <Form.Item label="赠送数额（积分）" style={{ marginBottom: 0 }}>
          <InputNumber
            min={0}
            max={1000000}
            value={amount}
            onChange={(next) => setAmount(next ?? 0)}
            style={{ width: "100%" }}
          />
        </Form.Item>
        <Form.Item label="有效期（天）" style={{ marginBottom: 0 }}>
          <InputNumber
            min={1}
            max={3650}
            value={days}
            onChange={(next) => setDays(next ?? 30)}
            style={{ width: "100%" }}
          />
        </Form.Item>
      </div>
      <div>
        <Button
          type="primary"
          disabled={
            busy ||
            (enabled === initial.enabled &&
              amount === initial.amount &&
              days === initial.validityDays)
          }
          onClick={() => onSave(enabled, amount, days)}
        >
          保存配置
        </Button>
      </div>
    </div>
  );
}

function CreditCodes() {
  const batches = useAdminGet<CreditBatchRow[]>(
    ["admin", "credit-codes"],
    "/v1/admin/credit-codes",
  );
  const { run, busy } = useAdminAction();
  const pilot = useCreditPilot();
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();
  const selectedPack = Form.useWatch<CreditPackId | undefined>("packId", form);
  const [issued, setIssued] = useState<{
    batchId: string;
    codes: string[];
    amount: number;
  } | null>(null);

  async function createBatch() {
    const values = await form.validateFields();
    const holder: {
      created?: { batchId: string; codes: string[]; amount: number };
    } = {};
    const ok = await run(async () => {
      holder.created = await serviceRequest<{
        batchId: string;
        codes: string[];
        amount: number;
      }>("/v1/admin/credit-codes", {
        amount: values.amount,
        packId: values.packId,
        count: values.count,
        validityDays: values.validityDays,
        note: values.note,
      });
    }, "兑换码已生成");
    if (ok && holder.created) {
      setIssued(holder.created);
      setCreating(false);
      form.resetFields();
    }
  }

  return (
    <>
      <section
        className="admin-panel admin-table-panel"
        aria-labelledby="credits-codes-title"
      >
        <div className="admin-section-heading">
          <div>
            <h2 id="credits-codes-title">兑换码批次</h2>
            <p className="admin-muted">
              用于活动或零售补充；批量生成兑换码并跟踪核销进度，明文仅在生成时展示一次。
            </p>
          </div>
          <Space>
            <Button
              icon={<RefreshCw size={14} />}
              loading={batches.isFetching}
              onClick={() => void batches.refetch()}
            >
              刷新
            </Button>
            <Button
              type="primary"
              icon={<Plus size={15} />}
              onClick={() => setCreating(true)}
            >
              生成兑换码批次
            </Button>
          </Space>
        </div>
        <Table<CreditBatchRow>
          size="small"
          rowKey="batchId"
          loading={batches.isLoading}
          dataSource={batches.data ?? []}
          scroll={{ x: 860 }}
          locale={{ emptyText: <Empty description="还没有生成过兑换码批次" /> }}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            {
              title: "批次",
              dataIndex: "batchId",
              render: (value: string) => (
                <Typography.Text
                  copyable={{ text: value }}
                  style={{ fontSize: 12 }}
                >
                  {value.slice(0, 8)}…
                </Typography.Text>
              ),
            },
            {
              title: "面额",
              dataIndex: "amount",
              align: "right",
              render: (value: number) => (
                <span className="admin-num">
                  {value.toLocaleString("zh-CN")}
                </span>
              ),
            },
            {
              title: "关联积分包",
              render: (_, row) =>
                row.packId ? (
                  <Tag color="blue">
                    {creditPackLabels[row.packId]}
                    {row.priceFen
                      ? ` · ¥${(row.priceFen / 100).toFixed(2)}`
                      : ""}
                  </Tag>
                ) : (
                  <span className="admin-empty-val">—</span>
                ),
            },
            { title: "总数量", dataIndex: "total", align: "right" },
            { title: "已兑换", dataIndex: "used", align: "right" },
            {
              title: "备注",
              dataIndex: "note",
              render: (value: string) =>
                value || <span className="admin-empty-val">—</span>,
            },
            {
              title: "兑换截止",
              dataIndex: "expiresAt",
              render: (value?: string) => (value ? dateTime(value) : "不限"),
            },
            {
              title: "创建时间",
              dataIndex: "createdAt",
              render: (value: string) => dateTime(value),
            },
          ]}
        />
      </section>
      <Modal
        title="生成兑换码批次"
        open={creating}
        onCancel={() => setCreating(false)}
        onOk={() => void createBatch()}
        confirmLoading={busy}
        okText="生成"
      >
        <Alert
          type="warning"
          showIcon
          title="明文码只在生成时显示一次，请立即复制保存；系统只保留哈希。"
          style={{ marginBottom: 16 }}
        />
        <Form
          form={form}
          layout="vertical"
          initialValues={{ amount: 1200, count: 20 }}
        >
          {pilot.data?.packs.some((pack) => pack.enabled) && (
            <Form.Item name="packId" label="关联试点积分包">
              <Select
                allowClear
                virtual={false}
                placeholder="直接填写面额"
                options={pilot.data.packs
                  .filter((pack) => pack.enabled)
                  .map((pack) => ({
                    value: pack.id,
                    label: `${creditPackLabels[pack.id]} · ${pack.credits} 积分`,
                  }))}
              />
            </Form.Item>
          )}
          {!selectedPack && (
            <Form.Item
              name="amount"
              label="每码面额"
              rules={[{ required: true }]}
            >
              <InputNumber min={1} max={10000000} style={{ width: "100%" }} />
            </Form.Item>
          )}
          <Form.Item
            name="count"
            label="生成数量（1–500）"
            rules={[{ required: true }]}
          >
            <InputNumber min={1} max={500} style={{ width: "100%" }} />
          </Form.Item>
          <Form.Item name="validityDays" label="兑换截止（天，留空不限）">
            <InputNumber min={1} max={3650} style={{ width: "100%" }} />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input.TextArea placeholder="例如：12 月渠道活动批次" rows={2} />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title={`兑换码已生成（${issued?.codes.length ?? 0} 个 × ${issued?.amount} 积分）`}
        open={!!issued}
        onCancel={() => setIssued(null)}
        footer={
          <Button type="primary" onClick={() => setIssued(null)}>
            我已保存，关闭
          </Button>
        }
      >
        <Alert
          type="warning"
          showIcon
          title="关闭后无法再次查看明文。"
          style={{ marginBottom: 12 }}
        />
        <Typography.Paragraph
          copyable={{ text: (issued?.codes ?? []).join("\n") }}
          className="admin-codes-box"
        >
          {(issued?.codes ?? []).join("\n")}
        </Typography.Paragraph>
        <p className="admin-muted">批次编号：{issued?.batchId}</p>
      </Modal>
    </>
  );
}

function UsageAndCostPanel({ initialSub }: { initialSub?: string }) {
  const [sub, setSub] = useState<"overview" | "usage" | "provider-cost">(
    initialSub === "provider-cost" || initialSub === "usage"
      ? initialSub
      : "overview",
  );
  return (
    <div className="admin-stack">
      <div>
        <Segmented
          value={sub}
          onChange={setSub}
          options={[
            { value: "overview", label: "积分与成本总览" },
            { value: "usage", label: "服务积分消耗" },
            { value: "provider-cost", label: "AI 供应商成本" },
          ]}
        />
      </div>
      {sub === "overview" ? (
        <UsageCostOverview opLabels={opLabels} />
      ) : sub === "usage" ? (
        <AdminCreditUsage opLabels={opLabels} />
      ) : (
        <ProviderCostPanel />
      )}
    </div>
  );
}

function AuxiliaryPanel({ initialSub }: { initialSub?: string }) {
  const [sub, setSub] = useState<"codes" | "pilot-packs" | "lead-trial">(
    initialSub === "pilot-packs" || initialSub === "lead-trial"
      ? initialSub
      : "codes",
  );
  return (
    <div className="admin-stack">
      <div>
        <Segmented
          value={sub}
          onChange={(v) => setSub(v as "codes" | "pilot-packs" | "lead-trial")}
          options={[
            { value: "codes", label: "兑换码批次" },
            { value: "pilot-packs", label: "试点积分包" },
            { value: "lead-trial", label: "获客试用额度" },
          ]}
        />
      </div>
      {sub === "codes" ? (
        <CreditCodes />
      ) : sub === "pilot-packs" ? (
        <CreditPilotPanel />
      ) : (
        <LeadTrialPanel />
      )}
    </div>
  );
}

export default function AdminCredits() {
  const { params } = useAdminParams();
  const tab = params.get("tab") || "balances";
  switch (tab) {
    case "overview":
    case "daily":
    case "entries":
      return (
        <CreditReports
          key={tab}
          initialView={tab === "overview" ? "groups" : tab}
        />
      );
    case "holds":
      return <OpenHolds />;
    case "pricing":
      return <PricingAndWelcome />;
    case "analytics":
    case "usage":
    case "provider-cost":
      return <UsageAndCostPanel key={tab} initialSub={tab} />;
    case "auxiliary":
    case "codes":
    case "pilot-packs":
    case "lead-trial":
      return <AuxiliaryPanel key={tab} initialSub={tab} />;
    default:
      return <BalancePage />;
  }
}

function BalancePage() {
  const [inspected, setInspected] = useState<string | null>(null);
  const [opTarget, setOpTarget] = useState<{
    open: boolean;
    ownerId?: string;
  }>({ open: false });

  return (
    <>
      <OwnerBalances
        onInspect={setInspected}
        onOperate={(ownerId) => setOpTarget({ open: true, ownerId })}
      />
      <OwnerDetailDrawer
        ownerId={inspected}
        onClose={() => setInspected(null)}
      />
      <CreditOperationDialog
        open={opTarget.open}
        initialOwnerId={opTarget.ownerId}
        onClose={() => setOpTarget({ open: false })}
      />
    </>
  );
}
