import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
} from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";
import { accountNameRefresh } from "./admin-api";
import type {
  AccountProfile,
  PartnerRow,
  StoreRow,
  RegionQuota,
} from "@keagent/shared-types";

export function useChannel<T>(path: string, enabled = true) {
  return useQuery({
    queryKey: ["admin", "channel", path],
    ...(path === "accounts" ? accountNameRefresh : {}),
    enabled,
    queryFn: () => serviceRequest<T>("/v1/admin/" + path),
  });
}
export function useChannelSave() {
  const client = useQueryClient(),
    { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  async function save(
    path: string,
    value: unknown,
    method: "PUT" | "POST" = "POST",
  ) {
    setBusy(true);
    try {
      await serviceRequest("/v1/admin/" + path, value, method);
      await client.invalidateQueries({ queryKey: ["admin"] });
      message.success("已保存");
      return true;
    } catch (e) {
      message.error(e instanceof Error ? e.message : "保存失败");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { save, busy };
}
export function fenToYuan(
  value: string | bigint | number | null | undefined,
  grouped = false,
) {
  let fen = 0n;
  if (typeof value === "bigint") {
    fen = value;
  } else if (typeof value === "number" && Number.isFinite(value)) {
    fen = BigInt(Math.trunc(value));
  } else if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    fen = BigInt(value.trim());
  }
  const abs = fen < 0n ? -fen : fen;
  return (
    (fen < 0n ? "-" : "") +
    (grouped ? (abs / 100n).toLocaleString("en-US") : (abs / 100n).toString()) +
    "." +
    (abs % 100n).toString().padStart(2, "0")
  );
}
export function money(
  value: string | bigint | number | null | undefined,
  grouped = false,
) {
  return fenToYuan(value, grouped).replace(/^(\-?)/, "$1¥");
}
export function adjustmentFen(value: string): bigint | null {
  if (!/^-?\d{1,17}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const fen =
    BigInt(whole.replace("-", "") + fraction.padEnd(2, "0")) *
    (value.startsWith("-") ? -1n : 1n);
  return fen < -(2n ** 63n) || fen >= 2n ** 63n ? null : fen;
}
const yuanPattern = /^\d{1,13}(?:\.\d{1,2})?$/;
export function parseYuan(value: string) {
  if (!yuanPattern.test(value)) return 0n;
  const [yuan, fraction = ""] = value.split(".");
  return BigInt(yuan) * 100n + BigInt(fraction.padEnd(2, "0"));
}
export const roles = { agent: "区域代理", bd: "招商经理", store_owner: "店东" };
export const planNames = { enterprise: "企业版", personal: "个人版" };
export function useDirectory() {
  const accounts = useChannel<AccountProfile[]>("accounts"),
    partners = useChannel<PartnerRow[]>("partners"),
    stores = useChannel<StoreRow[]>("stores"),
    regions = useChannel<RegionQuota[]>("regions");
  const users = (accounts.data ?? []).map((x) => ({
    value: x.userId,
    label: x.name + " · " + x.email,
  }));
  const partner = (type: string) =>
    (partners.data ?? [])
      .filter((x) => x.partnerType === type)
      .map((x) => ({
        value: x.id,
        label:
          (x.displayName ||
            users.find((u) => u.value === x.userId)?.label ||
            "未知合作方") +
          (x.status === "disabled"
            ? "（已停用）"
            : x.expiresAt && Date.parse(x.expiresAt) <= Date.now()
              ? "（已到期）"
              : ""),
        disabled:
          x.status === "disabled" ||
          (!!x.expiresAt && Date.parse(x.expiresAt) <= Date.now()),
      }));
  return {
    accounts: accounts.data ?? [],
    storeRows: stores.data ?? [],
    users,
    agents: partner("agent"),
    managers: partner("bd"),
    cities: (regions.data ?? []).map((x) => ({
      value: x.cityCode,
      label: x.cityName,
    })),
    stores: (stores.data ?? []).map((x) => ({
      value: x.id,
      label:
        x.name +
        "（剩余 " +
        (x.seatLimit - x.seatsUsed) +
        "/" +
        x.seatLimit +
        " 席）",
      disabled:
        x.status !== "active" ||
        (!!x.expiresAt && Date.parse(x.expiresAt) <= Date.now()),
    })),
    error: accounts.error || partners.error || stores.error || regions.error,
  };
}
export function Choice({
  name,
  label,
  options,
  required = false,
  disabled = false,
}: {
  name: string;
  label: string;
  options: { value: string; label: string; disabled?: boolean }[];
  required?: boolean;
  disabled?: boolean;
}) {
  return (
    <Form.Item
      name={name}
      label={label}
      rules={[{ required, message: "请选择" + label }]}
    >
      <Select
        allowClear={!required}
        disabled={disabled}
        showSearch={{ optionFilterProp: "label" }}
        options={options}
      />
    </Form.Item>
  );
}
export function ProfileFields({
  opening,
  previousPlan,
  lockedPlan,
  lockedStoreId,
}: {
  opening: boolean;
  previousPlan?: AccountProfile["planType"];
  lockedPlan?: AccountProfile["planType"];
  lockedStoreId?: string;
}) {
  const form = Form.useFormInstance();
  const plan = Form.useWatch("planType", form);
  const dir = useDirectory();
  const policy = useChannel<Record<string, number>>("channel/policy");
  return (
    <>
      {dir.error && <Alert type="error" title={dir.error.message} />}
      <Choice
        required
        name="planType"
        label="账号版本"
        disabled={!!lockedPlan}
        options={Object.entries(planNames).map(([value, label]) => ({
          value,
          label,
        }))}
      />
      {plan === "enterprise" ? (
        <Choice
          name="storeId"
          label="所属门店"
          required
          disabled={!!lockedStoreId}
          options={dir.stores}
        />
      ) : (
        <>
          <Choice name="bdId" label="直属招商经理" options={dir.managers} />
          {opening && (
            <Form.Item name="recordOrder" valuePropName="checked">
              <Checkbox>
                登记个人年费收款单（
                {money(BigInt(policy.data?.personalAnnualFeeFen ?? 44900))}）
              </Checkbox>
            </Form.Item>
          )}
        </>
      )}
      {(!opening || plan === "personal") && (
        <Form.Item
          name="expiresAt"
          label="到期时间"
          extra={
            previousPlan === "personal" && plan === "enterprise"
              ? "留空将继承所选门店的到期时间。"
              : opening
                ? "留空按套餐开通 " +
                  (policy.data?.personalValidityYears ?? 1) +
                  " 年"
                : "永久有效或跟随门店可在「续费与到期」办理。"
          }
        >
          <Input type="datetime-local" />
        </Form.Item>
      )}
      <Choice name="referrerUserId" label="转介绍人" options={dir.users} />
      {opening ? (
        <>
          <Form.Item label="收款备注" name="payNote">
            <Input />
          </Form.Item>
          <Alert
            type="info"
            title={`未领取过欢迎积分的账号开通后赠送 ${policy.data?.accountOpenGrantCredits ?? 1200} 积分，赠送积分不计分润。`}
          />
        </>
      ) : (
        <Choice name="agentId" label="直属代理" options={dir.agents} />
      )}
    </>
  );
}
export function profileValues(v: Record<string, unknown>) {
  return {
    planType: v.planType,
    storeId: v.planType === "enterprise" ? v.storeId : "",
    bdId: v.bdId || "",
    agentId: v.agentId || "",
    referrerUserId: v.referrerUserId || "",
    recordOrder: v.planType === "personal" && !!v.recordOrder,
    payNote: v.payNote || "",
    expiresAt: v.expiresAt ? new Date(String(v.expiresAt)).toISOString() : null,
  };
}
export function localDate(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
export function ProfileDrawer({
  profile,
  close,
}: {
  profile: AccountProfile;
  close: () => void;
}) {
  const { save, busy } = useChannelSave();
  const opening = !profile.openGrantDone;
  const [form] = Form.useForm();
  const [expiryEdited, setExpiryEdited] = useState(false);
  return (
    <Drawer
      open
      onClose={close}
      title={opening ? "补全归属并发开号积分" : "调整归属与版本"}
    >
      <p>
        {profile.name} · {profile.email}
      </p>
      <Alert
        type="info"
        title="调整归属后，新结算的付费视频按新归属分润。历史分润保留原归属。"
      />
      <Form
        layout="vertical"
        form={form}
        onValuesChange={(changed) => {
          if ("expiresAt" in changed) setExpiryEdited(true);
          if (
            profile.planType === "personal" &&
            "planType" in changed &&
            !expiryEdited
          )
            form.setFieldValue(
              "expiresAt",
              changed.planType === "enterprise"
                ? ""
                : localDate(profile.expiresAt),
            );
        }}
        initialValues={{ ...profile, expiresAt: localDate(profile.expiresAt) }}
        onFinish={async (v) => {
          if (
            await save(
              opening
                ? "accounts/provision"
                : "accounts/" + encodeURIComponent(profile.userId) + "/profile",
              {
                ...profileValues(v),
                reason: v.reason,
                ...(!expiryEdited && !opening ? { expiresAt: undefined } : {}),
                userId: profile.userId,
              },
              opening ? "POST" : "PUT",
            )
          )
            close();
        }}
      >
        <Form.Item
          noStyle
          shouldUpdate={(a, b) =>
            a.storeId !== b.storeId || a.planType !== b.planType
          }
        >
          {({ getFieldValue }) =>
            !opening &&
            (getFieldValue("planType") === "enterprise"
              ? getFieldValue("storeId")
              : "") !== (profile.storeId || "") ? (
              <Form.Item
                name="reason"
                label="调整归属原因"
                rules={[
                  {
                    required: true,
                    whitespace: true,
                    message: "请填写调整原因",
                  },
                ]}
              >
                <Input maxLength={300} />
              </Form.Item>
            ) : null
          }
        </Form.Item>
        <ProfileFields opening={opening} previousPlan={profile.planType} />
        <Button htmlType="submit" type="primary" loading={busy}>
          保存
        </Button>
      </Form>
    </Drawer>
  );
}
export function TopupButton({
  userId,
  buttonType = "default",
  label = "实名充值",
}: {
  userId?: string;
  buttonType?: "primary" | "default" | "link";
  label?: string;
}) {
  const [requestKey, setKey] = useState("");
  return (
    <>
      <Button type={buttonType} onClick={() => setKey(crypto.randomUUID())}>
        {label}
      </Button>
      {requestKey && (
        <TopupDialog
          userId={userId}
          requestKey={requestKey}
          close={() => setKey("")}
        />
      )}
    </>
  );
}
function TopupDialog({
  userId,
  requestKey,
  close,
}: {
  userId?: string;
  requestKey: string;
  close: () => void;
}) {
  const [form] = Form.useForm();
  const dir = useDirectory(),
    policy = useChannel<Record<string, number>>("channel/policy"),
    { save, busy } = useChannelSave();
  const selected = Form.useWatch("userId", form) ?? userId;
  const account = dir.accounts.find((x) => x.userId === selected);
  const store = dir.storeRows.find((x) => x.id === account?.storeId);
  const offers = useChannel<{ tiers: { yuan: number }[] }>("channel/offers");
  const fen = parseYuan(Form.useWatch("amountYuan", form) || "");
  const quote = useQuote("user", selected, fen);
  return (
    <Modal
      open
      title="实名充值入账"
      onCancel={close}
      onOk={() => form.submit()}
      confirmLoading={busy}
      okText="确认入账"
      okButtonProps={{
        disabled: !quote.data?.id || quote.isFetching || !!quote.error,
      }}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{ userId }}
        onFinish={async (v) => {
          if (
            await save("orders/topup", {
              userId: v.userId,
              amountFen: fen.toString(),
              quoteId: quote.data?.id,
              requestKey,
              payNote: v.payNote ?? "",
            })
          )
            close();
        }}
      >
        <Choice name="userId" label="充值账号" required options={dir.users} />
        <Form.Item
          name="amountYuan"
          label="实付金额（元）"
          rules={[
            {
              validator: (_, v) =>
                parseYuan(v || "") > 0n
                  ? Promise.resolve()
                  : Promise.reject(new Error("请输入正金额，最多两位小数")),
            },
          ]}
        >
          <Input inputMode="decimal" />
        </Form.Item>
        {offers.data?.tiers?.map((t) => (
          <Button
            size="small"
            key={t.yuan}
            onClick={() => form.setFieldValue("amountYuan", String(t.yuan))}
          >
            {t.yuan} 元
          </Button>
        ))}
        {quote.error && <Alert type="error" title={quote.error.message} />}
        <p>
          {account &&
            `${planNames[account.planType]}${store ? " · " + store.name : ""}｜`}
          到账付费积分{" "}
          {quote.data ? (
            <strong>
              {quote.data.paid}（每元 {quote.data.rate} 积分）
              {quote.data.gift > 0 && (
                <>
                  ，另赠 {quote.data.gift} 积分，有效 {quote.data.days} 天
                </>
              )}
            </strong>
          ) : (
            "…"
          )}
          {account?.planType === "personal" && "，个人版默认不分润。"}
        </p>
        {account?.planType === "enterprise" && (
          <p>
            门店使用付费积分生成视频时按条分润，纯赠分出片不分润，混用赠分与付费积分按全额分润。
            {policy.data && (
              <>
                每条代理 {money(policy.data.agentVideoShareFen)} / 店东{" "}
                {money(policy.data.storeOwnerVideoShareFen)} / 招商{" "}
                {money(policy.data.bdVideoShareFen)}。
              </>
            )}
          </p>
        )}
        <Form.Item name="payNote" label="收款备注">
          <Input.TextArea />
        </Form.Item>
      </Form>
    </Modal>
  );
}
export const policyLabels: Record<string, string> = {
  graceDays: "服务到期宽限天数",
  storeMonthlyTarget: "门店月出片目标（条）",
  ownerFreeSeat: "店东免占席位",
  seatPriceFen: "增购单席价格（元）",
  personalProduce: "个人版 · 视频制作",
  personalPublish: "个人版 · 平台发布",
  personalVoice: "个人版 · 声音复刻",
  personalLead: "个人版 · AI 获客",
  personalProduceLimit: "个人版 · 每月制作上限",
  personalPublishLimit: "个人版 · 每月发布上限",
  enterpriseProduceLimit: "企业版 · 每月制作上限",
  enterprisePublishLimit: "企业版 · 每月发布上限",
  enterpriseProduce: "企业版 · 视频制作",
  enterprisePublish: "企业版 · 平台发布",
  enterpriseVoice: "企业版 · 声音复刻",
  enterpriseLead: "企业版 · AI 获客",
  accountOpenGrantCredits: "开号赠送积分",
  accountOpenGrantValidityDays: "开号赠分有效天数",
  agentFeeFen: "代理签约费（元）",
  storeDeployFeeFen: "门店部署费（元）",
  storeValidityYears: "门店服务年数",
  storeDefaultSeatLimit: "门店默认席位",
  personalAnnualFeeFen: "个人年费（元）",
  personalValidityYears: "个人服务年数",
  agentTierThreshold: "代理第一阶门店数",
  agentTierLowFen: "第一阶每店奖励（元）",
  agentTierHighFen: "超额每店奖励（元）",
  bdAgentBonusFen: "签代理招商奖励（元）",
  bdStoreBonusFen: "开店招商奖励（元）",
  bdPersonalBonusFen: "个人开户招商奖励（元）",
  agentVideoShareFen: "每条付费视频代理分润（元）",
  storeOwnerVideoShareFen: "每条付费视频店东分润（元）",
  bdVideoShareFen: "每条付费视频招商分润（元）",
  referralStoreCredits: "推荐门店赠送积分",
  referralPersonalCredits: "推荐个人赠送积分",
  referralGrantValidityDays: "转介绍赠分有效天数",
};
function PolicyRateHint({ field }: { field: string }) {
  const value = Form.useWatch(field, Form.useFormInstance());
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  return "= " + fenToYuan(BigInt(value)) + "%";
}
const policyGroups = [
  {
    title: "收费标准与账号权益",
    description: "配置区域代理、门店部署、个人年费及新开号默认赠送积分。",
    keys: [
      "agentFeeFen",
      "storeDeployFeeFen",
      "storeValidityYears",
      "storeDefaultSeatLimit",
      "seatPriceFen",
      "ownerFreeSeat",
      "storeMonthlyTarget",
      "graceDays",
      "personalAnnualFeeFen",
      "personalValidityYears",
      "accountOpenGrantCredits",
      "accountOpenGrantValidityDays",
    ],
  },
  {
    title: "拓店阶梯与招商一次性奖励",
    description: "门店激活后按自然月超额累进计算代理拓店奖与招商经理推荐奖。",
    keys: [
      "agentTierThreshold",
      "agentTierLowFen",
      "agentTierHighFen",
      "bdAgentBonusFen",
      "bdStoreBonusFen",
      "bdPersonalBonusFen",
    ],
  },
  {
    title: "付费视频分润与转介绍激励",
    description:
      "企业版使用付费积分生成视频时按条分润，单价设为 0 可关闭该角色分润。转介绍奖励发放为赠送积分。",
    keys: [
      "agentVideoShareFen",
      "storeOwnerVideoShareFen",
      "bdVideoShareFen",
      "referralStoreCredits",
      "referralPersonalCredits",
      "referralGrantValidityDays",
    ],
  },
  {
    title: "套餐功能权限",
    description:
      "关闭后不再允许发起对应的新业务，已有作品和记录保留。每个账号按北京时间自然月统计，冻结中的任务占用额度，填 0 不限量。",
    keys: [
      "personalProduce",
      "personalPublish",
      "personalVoice",
      "personalLead",
      "enterpriseProduce",
      "enterprisePublish",
      "enterpriseVoice",
      "enterpriseLead",
      "personalProduceLimit",
      "personalPublishLimit",
      "enterpriseProduceLimit",
      "enterprisePublishLimit",
    ],
  },
] as const;

export function PolicyPanel({
  scope = "commission",
}: {
  scope?: "commission" | "fees" | "features";
}) {
  const p = useChannel<Record<string, number>>("channel/policy");
  const { save, busy } = useChannelSave();
  if (p.error) {
    return (
      <Alert
        className="admin-notice"
        type="error"
        showIcon
        title="招商政策读取失败"
        description={p.error.message}
      />
    );
  }
  if (!p.data) {
    return (
      <section className="admin-panel">
        <p className="admin-secondary">正在读取招商与分润政策…</p>
      </section>
    );
  }
  const known = new Set<string>(policyGroups.flatMap((g) => [...g.keys]));
  const extraKeys = Object.keys(p.data).filter(
    (k) => !known.has(k) && !k.endsWith("TopupShareBps"),
  );
  const groups = [
    ...policyGroups
      .filter((_, i) =>
        scope === "fees"
          ? i === 0
          : scope === "features"
            ? i === 3
            : i === 1 || i === 2,
      )
      .map((g) => ({
        ...g,
        keys: g.keys.filter((k) => k in p.data!),
      })),
    ...(scope === "commission" && extraKeys.length
      ? [{ title: "其他政策项", description: "", keys: extraKeys }]
      : []),
  ];
  return (
    <Form
      className="admin-stack"
      layout="vertical"
      initialValues={Object.fromEntries(
        Object.entries(p.data).map(([key, value]) => [
          key,
          key.endsWith("Fen") ? fenToYuan(value) : value,
        ]),
      )}
      onFinish={(values) =>
        save(
          "channel/policy",
          Object.fromEntries(
            Object.entries(values).map(([key, value]) => [
              key,
              key.endsWith("Fen") ? Number(parseYuan(String(value))) : value,
            ]),
          ),
        )
      }
    >
      {groups.map((group) => (
        <section key={group.title} className="admin-panel">
          <div className="admin-section-heading">
            <div>
              <h2>{group.title}</h2>
              {group.description && (
                <p className="admin-secondary">{group.description}</p>
              )}
            </div>
          </div>
          <div className="admin-policy-grid">
            {group.keys.map((k) =>
              k.endsWith("Fen") ? (
                <Form.Item
                  key={k}
                  label={policyLabels[k] || k + "（元）"}
                  name={k}
                  rules={[
                    { required: true, message: "请输入人民币金额" },
                    {
                      pattern: yuanPattern,
                      message: "请输入非负金额，最多两位小数",
                    },
                    {
                      validator: (_, value) =>
                        parseYuan(value || "") <= 1_000_000_000_000n
                          ? Promise.resolve()
                          : Promise.reject(new Error("金额不能超过 100 亿元")),
                    },
                  ]}
                >
                  <Input inputMode="decimal" />
                </Form.Item>
              ) : /^(personal|enterprise)(Produce|Publish|Voice|Lead)$|^ownerFreeSeat$/.test(
                  k,
                ) ? (
                <Form.Item key={k} name={k} label={policyLabels[k]}>
                  <Select
                    options={[
                      { value: 1, label: "开启" },
                      { value: 0, label: "关闭" },
                    ]}
                  />
                </Form.Item>
              ) : (
                <Form.Item
                  key={k}
                  label={policyLabels[k] || k}
                  extra={
                    k.endsWith("Bps") ? <PolicyRateHint field={k} /> : undefined
                  }
                  name={k}
                  rules={[{ required: true, message: "请输入整数值" }]}
                >
                  <InputNumber
                    min={0}
                    precision={0}
                    style={{ width: "100%" }}
                  />
                </Form.Item>
              ),
            )}
          </div>
        </section>
      ))}
      <div className="admin-policy-actions">
        <Button loading={busy} htmlType="submit" type="primary" size="large">
          {scope === "fees"
            ? "保存套餐与收费"
            : scope === "features"
              ? "保存功能权益"
              : "保存招商与分润政策"}
        </Button>
        <span className="admin-secondary">
          {scope === "features"
            ? "保存后对相应版本的所有账号生效。"
            : scope === "fees"
              ? "新开通的客户按此收费，已办理的期限保持不变。单席价格为 0 时暂停增购。"
              : "新分润政策在之后的签约、开号和视频结算时生效。"}
        </span>
      </div>
    </Form>
  );
}

export function useQuote(
  kind: "user" | "store",
  id: string | undefined,
  fen: bigint,
) {
  return useChannel<{
    id: string;
    rate: number;
    paid: number;
    gift: number;
    days: number;
  }>(
    "channel/quote?" +
      kind +
      "=" +
      encodeURIComponent(id || "") +
      "&fen=" +
      String(fen),
    !!id && fen > 0n,
  );
}
