import { useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
} from "antd";
import { Link } from "react-router-dom";
import type { StoreRow } from "@keagent/shared-types";
import {
  localDate,
  money,
  parseYuan,
  PolicyPanel,
  policyLabels,
  useChannel,
  useChannelSave,
  useDirectory,
  useQuote,
} from "./ChannelForms";

export function BusinessSettings({ tab }: { tab?: string }) {
  if (tab === "offers") return <Offers />;
  if (tab === "history") return <History />;
  return <PolicyPanel scope={tab === "features" ? "features" : "fees"} />;
}
type OffersConfig = {
  revision: number;
  enterpriseRate: number;
  stores: Record<string, number>;
  enabled: boolean;
  starts: string | null;
  ends: string | null;
  firstPercent: number;
  days: number;
  tiers: { yuan: number; percent: number }[];
};
const required = [{ required: true, message: "请填写此项" }];
function Offers() {
  const q = useChannel<OffersConfig>("channel/offers");
  const stores = useChannel<StoreRow[]>("stores");
  const { save, busy } = useChannelSave();
  const d = q.data;
  if (q.error) return <Alert type="error" title={q.error.message} />;
  if (!d) return <p>读取充值规则…</p>;
  return (
    <Form
      key={d.revision}
      className="admin-stack"
      layout="vertical"
      initialValues={{
        ...d,
        starts: localDate(d.starts),
        ends: localDate(d.ends),
        contracts: Object.entries(d.stores).map(([id, rate]) => ({ id, rate })),
      }}
      onFinish={async ({ contracts, ...v }) => {
        const rates = Object.fromEntries(
          contracts.map((x: { id: string; rate: number }) => [x.id, x.rate]),
        );
        await save("channel/offers", {
          ...v,
          stores: rates,
          revision: d.revision,
          starts: v.starts ? new Date(v.starts).toISOString() : null,
          ends: v.ends ? new Date(v.ends).toISOString() : null,
        });
      }}
    >
      <section className="admin-panel">
        <h2>企业与门店协议比例</h2>
        <p className="admin-secondary">
          优先使用门店协议，其次使用企业版比例。填 0 沿用
          <Link to="/admin/credits?tab=pricing">默认充值比例</Link>
          。共享充值按协议计价，不参与赠分。
        </p>
        <Form.Item
          label="企业版每元积分"
          name="enterpriseRate"
          rules={required}
        >
          <InputNumber precision={0} min={0} max={1000000} />
        </Form.Item>
        <Form.List
          name="contracts"
          rules={[
            {
              validator: async (_, v) => {
                if (
                  new Set(v.map((x: { id: string }) => x.id)).size !== v.length
                )
                  throw new Error("同一门店只能设置一次");
              },
            },
          ]}
        >
          {(fields, { add, remove }, { errors }) => (
            <>
              {fields.map((f) => (
                <div key={f.key}>
                  <Space wrap align="baseline">
                    <Form.Item
                      label="协议门店"
                      name={[f.name, "id"]}
                      rules={required}
                    >
                      <Select
                        style={{ width: 245 }}
                        showSearch
                        optionFilterProp="label"
                        options={stores.data?.map((s) => ({
                          label: s.name,
                          value: s.id,
                        }))}
                      />
                    </Form.Item>
                    <Form.Item
                      label="每元积分"
                      name={[f.name, "rate"]}
                      rules={required}
                    >
                      <InputNumber min={1} precision={0} max={1000000} />
                    </Form.Item>
                    <Button type="link" danger onClick={() => remove(f.name)}>
                      移除
                    </Button>
                  </Space>
                </div>
              ))}
              <Button onClick={() => add({})}>添加门店协议</Button>
              <Form.ErrorList errors={errors} />
            </>
          )}
        </Form.List>
      </section>
      <section className="admin-panel">
        <h2>实名充值套餐与赠分</h2>
        <p className="admin-secondary">
          套餐金额会显示在充值窗口。活动生效时，按实收金额匹配最高可用档位，首充取两种优惠中较高的一项。赠分向下取整，独立到期。
        </p>
        <Form.Item name="enabled" valuePropName="checked">
          <Checkbox>启用赠分活动</Checkbox>
        </Form.Item>
        <div className="admin-policy-grid">
          <Form.Item name="starts" label="开始时间（留空立即生效）">
            <Input type="datetime-local" />
          </Form.Item>
          <Form.Item name="ends" label="截止时间（留空长期有效）">
            <Input type="datetime-local" />
          </Form.Item>
          <Form.Item name="firstPercent" label="首充赠送（%）" rules={required}>
            <InputNumber precision={0} min={0} max={100} />
          </Form.Item>
          <Form.Item name="days" label="赠分有效天数" rules={required}>
            <InputNumber precision={0} min={1} max={3650} />
          </Form.Item>
        </div>
        <Form.List name="tiers">
          {(fields, { add, remove }) => (
            <>
              {fields.map((f) => (
                <div key={f.key}>
                  <Space align="baseline" wrap>
                    <Form.Item
                      name={[f.name, "yuan"]}
                      label="充值满（元）"
                      rules={required}
                    >
                      <InputNumber min={1} max={100000000} precision={0} />
                    </Form.Item>
                    <Form.Item
                      name={[f.name, "percent"]}
                      label="赠送（%）"
                      rules={required}
                    >
                      <InputNumber precision={0} min={0} max={100} />
                    </Form.Item>
                    <Button type="link" danger onClick={() => remove(f.name)}>
                      移除
                    </Button>
                  </Space>
                </div>
              ))}
              <Button
                disabled={fields.length >= 30}
                onClick={() => add({ percent: 0 })}
              >
                添加套餐
              </Button>{" "}
              <span className="admin-secondary">按金额从小到大填写</span>
            </>
          )}
        </Form.List>
      </section>
      <div className="admin-policy-actions">
        <Button type="primary" loading={busy} htmlType="submit">
          保存充值规则
        </Button>
      </div>
    </Form>
  );
}
type Change = {
  id: string;
  createdAt: string;
  operator: string;
  action: string;
  metadata: Record<string, unknown> & {
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
  };
};
const changeNames: Record<string, string> = {
  "channel.POST.channel/policy": "套餐与分润",
  "credit.pricing.update": "充值与计费",
  "channel.POST.channel/offers": "充值活动",
  "credit.welcome.update": "欢迎赠分",
};
const labels: Record<string, string> = {
  ...policyLabels,
  enterpriseRate: "企业版每元积分",
  creditsPerYuan: "每元积分",
  personalMultiplier: "个人版倍率",
  stores: "门店协议",
  days: "赠分有效天数",
  enabled: "启用",
  starts: "起始时间",
  ends: "截止时间",
  firstPercent: "首充赠送比例",
  tiers: "阶梯套餐",
  version: "计费版本",
  revision: "活动版本",
  amount: "赠送积分",
  validityDays: "赠分有效天数",
  prices: "计费单价",
};
const priceLabels: Record<string, string> = {
  video_produce: "制作",
  video_publish: "发布",
  voice_clone: "声音复刻",
  script: "文案",
  tts_per_kilo_char: "语音合成",
  opening: "开场",
};
function historyValue(k: string, x: unknown, names: Map<string, string>) {
  if (x == null) return "—";
  if (k.endsWith("Fen")) return money(String(x));
  if (
    typeof x === "boolean" ||
    /^(personal|enterprise)(Produce|Publish|Voice|Lead)$|^ownerFreeSeat$/.test(
      k,
    )
  )
    return x ? "开启" : "关闭";
  if (k === "tiers" && Array.isArray(x))
    return x.map((v) => v.yuan + " 元赠 " + v.percent + "%").join("、") || "无";
  if ((k === "stores" || k === "prices") && typeof x === "object")
    return (
      Object.entries(x)
        .map(
          ([id, v]) =>
            (k === "prices" ? priceLabels[id] || id : names.get(id) || id) +
            " " +
            v +
            (k === "stores" ? " 分/元" : " 分"),
        )
        .join("、") || "无"
    );
  if (k === "starts" || k === "ends")
    return localDate(String(x)).replace("T", " ");
  return String(x);
}
function History() {
  const stores = useChannel<StoreRow[]>("stores");
  const names = new Map(stores.data?.map((s) => [s.id, s.name]));
  const q = useChannel<Change[]>("channel/history");
  return (
    <section className="admin-panel">
      <h2>最近 200 次政策修改</h2>
      {q.error && <Alert type="error" title={q.error.message} />}
      <Table<Change>
        rowKey="id"
        loading={q.isLoading}
        dataSource={q.data}
        columns={[
          {
            title: "时间",
            render: (_, r) => localDate(r.createdAt).replace("T", " "),
          },
          { title: "修改人", dataIndex: "operator" },
          {
            title: "业务",
            render: (_, r) => changeNames[r.action] || r.action,
          },
          {
            title: "变更内容",
            render: (_, r) => {
              const { before, after } = r.metadata;
              const show = (k: string, x: unknown) => historyValue(k, x, names);
              const entries = Object.entries(after || r.metadata).filter(
                ([k, v]) => JSON.stringify(before?.[k]) !== JSON.stringify(v),
              );
              return (
                <div style={{ overflowWrap: "anywhere", maxWidth: 560 }}>
                  {entries.map(([k, v]) => (
                    <div key={k}>
                      {labels[k] || k}　{before && <>{show(k, before[k])} → </>}
                      {show(k, v)}
                    </div>
                  ))}
                </div>
              );
            },
          },
        ]}
      />
    </section>
  );
}

const operations = {
  settings: "权益设置",
  seat_purchase: "增购席位",
  store_topup: "共享充值",
  offboard: "员工离职",
};
type Action = { store: StoreRow; operation: keyof typeof operations };
export function StoreBenefits() {
  const q = useChannel<StoreRow[]>("stores");
  const [search, setSearch] = useState("");
  const [action, setAction] = useState<Action>();
  return (
    <section className="admin-panel admin-stack">
      <div className="admin-section-heading">
        <div>
          <h2>席位与共享积分</h2>
          <p className="admin-secondary">
            成员使用视频服务时先扣个人积分，余额不足的部分可由门店补足。关闭共享后保留余额。
          </p>
        </div>
        <Input.Search
          placeholder="搜索门店"
          style={{ width: 230 }}
          allowClear
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {q.error && <Alert type="error" title={q.error.message} />}
      <Table<StoreRow>
        rowKey="id"
        scroll={{ x: 950 }}
        dataSource={q.data?.filter((s) => s.name.includes(search.trim()))}
        loading={q.isLoading}
        columns={[
          { title: "门店", dataIndex: "name" },
          {
            title: "已用席位",
            render: (_, s) => s.seatsUsed + " / " + s.seatLimit,
          },
          {
            title: "本月出片",
            render: (_, s) => s.producedThisMonth + " / " + s.outputTarget,
          },
          {
            title: "积分共享",
            render: (_, s) => (
              <Tag color={s.poolEnabled ? "green" : "default"}>
                {s.poolEnabled ? "开启" : "关闭"}
              </Tag>
            ),
          },
          {
            title: "可用 / 冻结",
            render: (_, s) => s.poolAvailable + " / " + s.poolHeld,
          },
          {
            title: "操作",
            render: (_, s) => (
              <Space wrap>
                {(Object.keys(operations) as Action["operation"][]).map(
                  (op) => (
                    <Button
                      size="small"
                      type="link"
                      key={op}
                      onClick={() => setAction({ operation: op, store: s })}
                    >
                      {operations[op]}
                    </Button>
                  ),
                )}
              </Space>
            ),
          },
        ]}
      />
      {action && (
        <BenefitDialog {...action} close={() => setAction(undefined)} />
      )}
    </section>
  );
}
function BenefitDialog({
  store,
  operation,
  close,
}: Action & { close: () => void }) {
  const [form] = Form.useForm();
  const { save, busy } = useChannelSave();
  const { accounts } = useDirectory();
  const policy = useChannel<Record<string, number>>("channel/policy");
  const price = policy.data?.seatPriceFen || 0;
  const [requestKey] = useState(() => crypto.randomUUID());
  const seats = operation === "seat_purchase",
    pool = operation === "store_topup";
  const count = Form.useWatch("count", form) || 1;
  const fen = parseYuan(Form.useWatch("amount", form) || "");
  const quote = useQuote("store", store.id, pool ? fen : 0n);
  return (
    <Modal
      open
      title={store.name + " · " + operations[operation]}
      confirmLoading={busy}
      okText={seats || pool ? "确认收款" : "确认保存"}
      onOk={() => form.submit()}
      onCancel={close}
      okButtonProps={{
        disabled:
          (seats && !price) ||
          (pool && (!quote.data?.id || !!quote.error || quote.isFetching)),
      }}
    >
      <Form
        layout="vertical"
        form={form}
        initialValues={{
          count: 1,
          poolEnabled: !!store.poolEnabled,
          monthlyTarget: store.monthlyTarget || 0,
        }}
        onFinish={async ({ amount, ...v }) => {
          if (
            await save("channel/benefits", {
              ...v,
              requestKey,
              operation,
              storeId: store.id,
              amountFen: seats
                ? String(price * count)
                : pool
                  ? String(fen)
                  : undefined,
              quoteId: quote.data?.id,
            })
          )
            close();
        }}
      >
        {operation === "settings" && (
          <>
            <Form.Item name="poolEnabled" valuePropName="checked">
              <Checkbox>允许成员使用共享积分</Checkbox>
            </Form.Item>
            <Form.Item
              name="monthlyTarget"
              label="每月出片目标（0 沿用默认）"
              rules={required}
            >
              <InputNumber precision={0} min={0} max={1000000} />
            </Form.Item>
          </>
        )}
        {operation === "offboard" && (
          <>
            <Alert
              type="warning"
              showIcon
              title="立即移出门店并释放席位，个人积分和历史记录保留，个人服务暂停至续费或重新分配。店东需先变更负责人。"
            />
            <Form.Item name="userId" label="离职成员" rules={required}>
              <Select
                options={accounts
                  .filter(
                    (x) =>
                      x.storeId === store.id && x.userId !== store.ownerUserId,
                  )
                  .map((x) => ({
                    value: x.userId,
                    label: x.name + " · " + x.email,
                  }))}
              />
            </Form.Item>
            <Form.Item
              name="reason"
              label="处理原因"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input />
            </Form.Item>
          </>
        )}
        {seats && (
          <>
            <Form.Item name="count" label="新增席位" rules={required}>
              <InputNumber precision={0} min={1} max={200 - store.seatLimit} />
            </Form.Item>
            {price ? (
              <p>
                每席 {money(price)} · 应收 {money(price * count)}，增购后共{" "}
                {store.seatLimit + count} 席。
              </p>
            ) : (
              <Alert type="warning" title="请先在套餐与收费中设置单席价格" />
            )}
          </>
        )}
        {pool && (
          <>
            <Form.Item name="amount" label="实收金额（元）" rules={required}>
              <Input inputMode="decimal" />
            </Form.Item>
            {quote.error && <Alert type="error" title={quote.error.message} />}
            {quote.data && (
              <p>
                每元 {quote.data.rate} 积分，本次到账 {quote.data.paid}{" "}
                共享积分。
              </p>
            )}
          </>
        )}
        {(seats || pool) && (
          <Form.Item name="payNote" label="线下收款备注">
            <Input />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}
