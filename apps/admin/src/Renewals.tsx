import { useState } from "react";
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
} from "antd";
import { Link, useSearchParams } from "react-router-dom";
import {
  localDate,
  parseYuan,
  useChannel,
  useChannelSave,
} from "./ChannelForms";

const kinds = {
  personal: "个人客户",
  enterprise: "企业成员",
  store: "门店",
  owner: "店东",
  agent: "区域代理",
  bd: "招商经理",
};
const modes = {
  fixed: "独立期限",
  permanent: "永久有效",
  store: "跟随门店",
  unset: "未设置",
  suspended: "已暂停",
};
type Term = {
  kind: keyof typeof kinds;
  id: string;
  name: string;
  status: string;
  expiresAt: string | null;
  expiryMode: keyof typeof modes;
  storeName: string;
  storeUntil: string | null;
  storeStatus: string;
  followers: number;
};
const keyOf = (t: Term) => t.kind + "/" + t.id;
function deadline(t: Term) {
  return [t.expiresAt, t.storeUntil]
    .filter((v): v is string => !!v)
    .sort((x, y) => Date.parse(x) - Date.parse(y))[0];
}
function days(t: Term) {
  const d = deadline(t);
  return d ? Math.ceil((Date.parse(d) - Date.now()) / 86400000) : Infinity;
}
function expired(t: Term) {
  return days(t) <= 0 || [t.status, t.storeStatus].includes("expired");
}
function blocked(t: Term) {
  return [t.status, t.storeStatus].some(
    (s) => s === "disabled" || s === "pending",
  );
}
const periods = ["1", "7", "15", "30", "expired", "unset"];
function matches(t: Term, p: string) {
  if (!p) return true;
  if (p === "unset") return t.expiryMode === "unset";
  if (blocked(t)) return false;
  return p === "expired" ? expired(t) : !expired(t) && days(t) <= Number(p);
}
const periodName = (p: string) =>
  p === "expired" ? "已到期" : p === "unset" ? "未设置" : p + " 天内";
const canExtend = (t: Term) =>
  t.expiryMode !== "store" && t.expiryMode !== "permanent";
const canPay = (t: Term) =>
  canExtend(t) && ["store", "personal"].includes(t.kind) && !blocked(t);
export function ExpiryNotice() {
  const q = useChannel<Term[]>("channel/terms");
  const terms = Array.isArray(q.data) ? q.data : [];
  const counts = periods
    .slice(0, 5)
    .map((p) => ({ p, n: terms.filter((t) => matches(t, p)).length }))
    .filter((x) => x.n);
  if (!counts.length) return null;
  return (
    <Alert
      type="warning"
      showIcon
      title={
        <Space wrap>
          服务到期提醒
          {counts.map(({ p, n }) => (
            <Link key={p} to={"/admin/renewals?period=" + p}>
              {periodName(p)} {n} 项
            </Link>
          ))}
        </Space>
      }
    />
  );
}
export function Renewals() {
  const q = useChannel<Term[]>("channel/terms");
  const [search, setSearch] = useState("");
  const [params, setParams] = useSearchParams();
  const [kind, setKind] = useState(params.get("kind") || "");
  const period = params.get("period") || "";
  const [selected, setSelected] = useState<string[]>([]);
  const [edit, setEdit] = useState<{ rows: Term[]; mode: string }>();
  const terms = Array.isArray(q.data) ? q.data : [];
  const rows = terms.filter(
    (t) =>
      (!kind || kind === t.kind) &&
      matches(t, period) &&
      [t.name, t.id, t.storeName]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const chosen = rows.filter((t) => selected.includes(keyOf(t)));
  return (
    <section className="admin-panel admin-stack">
      <div className="admin-section-heading">
        <div>
          <h2>服务有效期</h2>
          <p className="admin-secondary">
            企业成员和店东同时受门店期限限制，实际到期时间取较早的一项。未设置的旧账号保留现有权限。
          </p>
        </div>
        <Button
          type="primary"
          disabled={!chosen.length || chosen.length > 200}
          onClick={() => setEdit({ rows: chosen, mode: "extend" })}
        >
          批量延期{chosen.length ? "（" + chosen.length + "）" : ""}
        </Button>
      </div>
      <Space wrap>
        <Input.Search
          placeholder="搜索姓名、门店或编号"
          allowClear
          style={{ width: 245 }}
          onChange={(e) => {
            setSearch(e.target.value);
            setSelected([]);
          }}
        />
        <Select
          style={{ width: 150 }}
          value={kind}
          onChange={(k) => {
            setKind(k);
            setSelected([]);
          }}
          options={[
            { value: "", label: "全部对象" },
            ...Object.entries(kinds).map(([value, label]) => ({
              value,
              label,
            })),
          ]}
        />
        <Select
          style={{ width: 175 }}
          value={period}
          onChange={(p) => {
            setParams(p ? { period: p } : {});
            setSelected([]);
          }}
          options={[
            { value: "", label: "全部期限" },
            ...periods.map((p) => ({
              value: p,
              label:
                periodName(p) +
                "（" +
                terms.filter((t) => matches(t, p)).length +
                "）",
            })),
          ]}
        />
      </Space>
      {q.error && <Alert type="error" title={q.error.message} />}
      <Table<Term>
        size="middle"
        loading={q.isLoading}
        rowKey={keyOf}
        dataSource={rows}
        scroll={{ x: 955 }}
        pagination={{
          defaultPageSize: 15,
          showTotal: (n) => "共 " + n + " 项",
        }}
        rowSelection={{
          selectedRowKeys: selected,
          onChange: (keys) => setSelected(keys.map(String)),
          getCheckboxProps: (t) => ({ disabled: !canExtend(t) }),
        }}
        columns={[
          {
            title: "服务对象",
            render: (_, t) => (
              <>
                <strong>{t.name}</strong>
                <div className="admin-secondary">
                  {kinds[t.kind]} {t.kind !== "store" && t.storeName}
                </div>
              </>
            ),
          },
          {
            title: "期限方式",
            render: (_, t) => (
              <>
                {modes[t.expiryMode]}
                {t.kind === "store" && (
                  <div className="admin-secondary">
                    {t.followers} 名成员跟随
                  </div>
                )}
              </>
            ),
          },
          {
            title: "实际到期时间",
            render: (_, t) => (
              <>
                {localDate(deadline(t)).replace("T", " ") || "—"}
                {t.storeUntil &&
                  t.expiryMode !== "store" &&
                  deadline(t) === t.storeUntil && (
                    <div className="admin-secondary">受门店期限限制</div>
                  )}
              </>
            ),
          },
          {
            title: "状态",
            render: (_, t) =>
              blocked(t) ? (
                <Tag>未启用</Tag>
              ) : expired(t) ? (
                <Tag color="red">已到期</Tag>
              ) : days(t) <= 30 ? (
                <Tag color="orange">剩余 {days(t)} 天</Tag>
              ) : (
                <Tag color="green">有效</Tag>
              ),
          },
          {
            title: "操作",
            width: 175,
            render: (_, t) => (
              <Space>
                {canPay(t) && (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => setEdit({ rows: [t], mode: "renew" })}
                  >
                    续费
                  </Button>
                )}
                <Button
                  type="link"
                  size="small"
                  onClick={() => setEdit({ rows: [t], mode: "fixed" })}
                >
                  调整期限
                </Button>
              </Space>
            ),
          },
        ]}
      />
      {edit && (
        <TermDialog
          {...edit}
          close={(ok) => {
            if (ok) setSelected([]);
            setEdit(undefined);
          }}
        />
      )}
    </section>
  );
}
function TermDialog({
  rows,
  mode,
  close,
}: {
  rows: Term[];
  mode: string;
  close: (ok: boolean) => void;
}) {
  const [form] = Form.useForm();
  const { save, busy } = useChannelSave();
  const [requestKey] = useState(() => crypto.randomUUID());
  const t = rows[0],
    paid = mode === "renew";
  const op = Form.useWatch("mode", form) ?? mode;
  const choices = [
    { value: "fixed", label: "指定到期时间" },
    ...(canExtend(t) ? [{ value: "extend", label: "免费延期" }] : []),
    ...(["enterprise", "owner"].includes(t.kind)
      ? [{ value: "store", label: "跟随门店" }]
      : []),
    ...(["personal", "store", "enterprise"].includes(t.kind)
      ? [{ value: "permanent", label: "永久有效" }]
      : []),
  ];
  return (
    <Modal
      open
      title={
        paid ? "登记线下续费" : rows.length > 1 ? "批量延期" : "调整服务期限"
      }
      onCancel={() => close(false)}
      confirmLoading={busy}
      onOk={() => form.submit()}
      okText={paid ? "确认收款并续费" : "确认调整"}
    >
      <p>
        {rows.length > 1 ? "共 " + rows.length + " 项 · " : ""}
        {rows
          .slice(0, 4)
          .map((r) => kinds[r.kind] + " " + r.name)
          .join("、")}
        {rows.length > 4 ? "…" : ""}
      </p>
      {rows.length === 1 && (
        <p>
          当前期限　{modes[t.expiryMode]}{" "}
          {localDate(t.expiresAt).replace("T", " ")}{" "}
          {t.storeUntil &&
            " · 门店至 " + localDate(t.storeUntil).replace("T", " ")}
        </p>
      )}
      <Form
        layout="vertical"
        form={form}
        initialValues={{
          mode,
          count: 1,
          unit: paid ? "year" : "month",
          until: localDate(t.expiresAt),
        }}
        onFinish={async (v) => {
          if (
            await save("channel/terms", {
              requestKey,
              targets: rows.map(({ kind, id }) => ({ kind, id })),
              mode: op,
              reason: v.reason,
              amountFen: paid ? parseYuan(v.amount).toString() : undefined,
              until: op === "fixed" ? new Date(v.until).toISOString() : null,
              count: v.count,
              unit: v.unit,
            })
          )
            close(true);
        }}
      >
        {!paid && rows.length === 1 && (
          <Form.Item name="mode" label="调整方式">
            <Select options={choices} />
          </Form.Item>
        )}
        {op === "fixed" && (
          <Form.Item name="until" label="到期时间" rules={[{ required: true }]}>
            <Input type="datetime-local" />
          </Form.Item>
        )}
        {(op === "extend" || paid) && (
          <>
            <Alert
              showIcon
              type="info"
              title="未到期从原期限累加，已到期或未设置从办理时起算。跟随门店的成员自动同步。"
            />
            <Space>
              <Form.Item name="count" label="时长" rules={[{ required: true }]}>
                <InputNumber min={1} precision={0} />
              </Form.Item>
              <Form.Item name="unit" label="单位">
                <Select
                  style={{ width: 105 }}
                  options={[
                    { value: "day", label: "天" },
                    { value: "month", label: "个月" },
                    { value: "year", label: "年" },
                  ]}
                />
              </Form.Item>
            </Space>
          </>
        )}
        {paid && (
          <Form.Item
            name="amount"
            label="实收金额（元）"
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
        )}
        <Form.Item
          name="reason"
          label={paid ? "收款备注 / 凭证编号" : "调整原因"}
          rules={[{ required: true, whitespace: true }]}
        >
          <Input.TextArea maxLength={300} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
