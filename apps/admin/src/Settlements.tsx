import { useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
} from "antd";
import { Download, RefreshCw } from "lucide-react";
import type { SettlementBatch, SettlementDetail } from "@keagent/shared-types";
import {
  adjustmentFen,
  fenToYuan,
  money,
  PolicyPanel,
  roles,
  useChannel,
  useChannelSave,
} from "./ChannelForms";
import { CommissionsPage, EventTable } from "./ChannelPages";
import { dateTime, useAdminParams } from "./admin-api";

type Item = SettlementDetail["items"][number];

const statusMeta: Record<
  SettlementBatch["status"],
  { label: string; color: string }
> = {
  draft: { label: "草稿 · 待核对", color: "blue" },
  confirmed: { label: "已锁单 · 打款中", color: "gold" },
  paid: { label: "已全部打款", color: "green" },
};

function exportPayouts({ batch, items }: SettlementDetail) {
  const csvText = (field: string) => {
    const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(field) ? "'" + field : field;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const lines = [
    "账期,收款人编号,姓名,角色,账面分润（元）,调账（元）,结佣净额（元）,账面分润（分）,调账（分）,结佣净额（分）,调账说明,打款状态,打款备注,打款时间",
  ];
  for (const i of items) {
    lines.push(
      [
        batch.billingMonth,
        csvText(i.beneficiaryUserId),
        csvText(i.beneficiaryName),
        roles[i.beneficiaryRole],
        fenToYuan(i.grossFen),
        fenToYuan(i.adjustFen),
        fenToYuan(i.netFen),
        i.grossFen,
        i.adjustFen,
        i.netFen,
        csvText(i.adjustNote),
        i.payoutStatus === "paid" ? "已打款" : "待打款",
        csvText(i.payoutNote),
        i.paidAt ?? "",
      ].join(","),
    );
  }
  const url = URL.createObjectURL(
    new Blob(["\uFEFF" + lines.join("\r\n")], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = batch.billingMonth + "-结佣打款清单.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function AdjustmentPreview({ grossFen }: { grossFen: string }) {
  const raw = Form.useWatch("adjustYuan", Form.useFormInstance());
  const adjust = adjustmentFen(String(raw ?? "").trim());
  return (
    <p className="admin-secondary" style={{ marginBottom: 14 }}>
      调整后结佣净额：
      <strong className="admin-num" style={{ color: "var(--admin-ink)" }}>
        {adjust === null ? "—" : money(BigInt(grossFen) + adjust, true)}
      </strong>
    </p>
  );
}

function BatchDetails({ id }: { id: string }) {
  const query = useChannel<SettlementDetail>(
    "settlements/" + encodeURIComponent(id),
  );
  const { save, busy } = useChannelSave();
  const [editing, setEditing] = useState<{
    item: Item;
    mode: "adjust" | "payout";
  } | null>(null);
  if (query.error)
    return (
      <Alert
        type="error"
        showIcon
        title="结佣明细加载失败"
        description={query.error.message}
      />
    );
  if (!query.data) return <Spin />;
  const { batch, items, events } = query.data;
  const draft = batch.status === "draft";
  const paidCount = items.filter((i) => i.payoutStatus === "paid").length;

  return (
    <section className="admin-subpanel">
      <div className="admin-toolbar">
        <Space wrap>
          {draft ? (
            <Popconfirm
              title="锁单后将固定本月明细和调账金额，确认锁单？"
              okText="确认锁单"
              cancelText="取消"
              onConfirm={() => save("settlements/" + id + "/confirm", {})}
            >
              <Button type="primary" disabled={busy || !items.length}>
                确认锁单
              </Button>
            </Popconfirm>
          ) : (
            <Button
              icon={<Download size={14} />}
              onClick={() => exportPayouts({ batch, items, events })}
            >
              导出 CSV 打款清单
            </Button>
          )}
          <span className="admin-secondary" style={{ marginTop: 0 }}>
            共 <strong>{items.length}</strong> 位收款人 · 已打款{" "}
            <strong>{paidCount}</strong> 位
          </span>
        </Space>
      </div>
      <Table<Item>
        size="small"
        rowKey="id"
        dataSource={items}
        scroll={{ x: "max-content" }}
        pagination={false}
        expandable={{
          expandedRowRender: (i) => (
            <div style={{ padding: "8px 0" }}>
              <EventTable
                items={events.filter((e) => e.settlementItemId === i.id)}
                total={i.grossFen}
              />
            </div>
          ),
        }}
        columns={[
          {
            title: "收款人",
            render: (_, i) => (
              <strong style={{ fontWeight: 550 }}>{i.beneficiaryName}</strong>
            ),
          },
          {
            title: "角色",
            width: 100,
            render: (_, i) => (
              <Tag
                color={
                  i.beneficiaryRole === "agent"
                    ? "blue"
                    : i.beneficiaryRole === "bd"
                      ? "purple"
                      : "cyan"
                }
              >
                {roles[i.beneficiaryRole]}
              </Tag>
            ),
          },
          {
            title: "账面分润",
            align: "right" as const,
            render: (_, i) => (
              <span className="admin-num">{money(i.grossFen, true)}</span>
            ),
          },
          {
            title: "调账金额",
            align: "right" as const,
            render: (_, i) => (
              <span className="admin-num">{money(i.adjustFen, true)}</span>
            ),
          },
          {
            title: "调账说明",
            render: (_, i) =>
              i.adjustNote || <span className="admin-empty-val">—</span>,
          },
          {
            title: "结佣净额",
            align: "right" as const,
            render: (_, i) => (
              <strong className="admin-num">{money(i.netFen, true)}</strong>
            ),
          },
          {
            title: "打款状态",
            width: 100,
            render: (_, i) => (
              <Tag color={i.payoutStatus === "paid" ? "green" : "orange"}>
                {i.payoutStatus === "paid" ? "已打款" : "待打款"}
              </Tag>
            ),
          },
          {
            title: "打款备注",
            render: (_, i) =>
              i.payoutNote || <span className="admin-empty-val">—</span>,
          },
          {
            title: "操作",
            width: 110,
            align: "right" as const,
            render: (_, item) =>
              draft ? (
                <Button
                  type="link"
                  onClick={() => setEditing({ item, mode: "adjust" })}
                >
                  调账
                </Button>
              ) : item.payoutStatus === "pending" ? (
                <Button
                  type="link"
                  onClick={() => setEditing({ item, mode: "payout" })}
                >
                  标记已打款
                </Button>
              ) : (
                <span className="admin-empty-val">已完成</span>
              ),
          },
        ]}
      />
      {editing && (
        <Modal
          open
          title={
            (editing.mode === "adjust" ? "调整结佣金额" : "确认已打款") +
            " · " +
            editing.item.beneficiaryName
          }
          onCancel={() => setEditing(null)}
          footer={null}
        >
          <p className="admin-secondary" style={{ marginBottom: 12 }}>
            当前结佣净额：
            <strong className="admin-num" style={{ color: "var(--admin-ink)" }}>
              {money(editing.item.netFen, true)}
            </strong>
          </p>
          <Form
            layout="vertical"
            initialValues={{
              adjustYuan: fenToYuan(editing.item.adjustFen),
              adjustNote: editing.item.adjustNote,
            }}
            onFinish={async (v) => {
              const adjust = adjustmentFen(String(v.adjustYuan ?? "").trim());
              if (editing.mode === "adjust" && adjust === null) return;
              const input =
                editing.mode === "adjust"
                  ? {
                      adjustFen: adjust!.toString(),
                      adjustNote: v.adjustNote,
                    }
                  : { payoutStatus: "paid", payoutNote: v.payoutNote || "" };
              if (
                await save(
                  "settlements/items/" + encodeURIComponent(editing.item.id),
                  input,
                  "PUT",
                )
              )
                setEditing(null);
            }}
          >
            {editing.mode === "adjust" ? (
              <>
                <Form.Item
                  name="adjustYuan"
                  label="调账金额（元，可负数，最多两位小数）"
                  rules={[
                    {
                      validator: (_, v) =>
                        adjustmentFen(String(v ?? "").trim()) !== null
                          ? Promise.resolve()
                          : Promise.reject(
                              new Error("请输入金额，最多两位小数，可为负数"),
                            ),
                    },
                  ]}
                >
                  <Input inputMode="decimal" />
                </Form.Item>
                <AdjustmentPreview grossFen={editing.item.grossFen} />
                <Form.Item
                  name="adjustNote"
                  label="调账说明"
                  rules={[
                    { required: true, whitespace: true, message: "请填写原因" },
                  ]}
                >
                  <Input.TextArea rows={2} />
                </Form.Item>
              </>
            ) : (
              <Form.Item name="payoutNote" label="打款备注">
                <Input.TextArea
                  rows={2}
                  placeholder="可填写打款流水号、银行回单号或抵扣说明"
                />
              </Form.Item>
            )}
            <Button type="primary" htmlType="submit" loading={busy} block>
              {editing.mode === "adjust" ? "保存调账" : "确认已打款"}
            </Button>
          </Form>
        </Modal>
      )}
    </section>
  );
}

function SettlementWorkbench() {
  const [month, setMonth] = useState(() =>
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
    }).format(new Date()),
  );
  const batches = useChannel<SettlementBatch[]>("settlements");
  const { save, busy } = useChannelSave();
  const selected = batches.data?.find((b) => b.billingMonth === month);
  const locked = selected && selected.status !== "draft";

  return (
    <section className="admin-panel admin-table-panel">
      <div className="admin-section-heading">
        <div>
          <h2>每月 25–31 日结佣工作台</h2>
          <p className="admin-secondary">
            按自然月归集未结算的正负分润与冲红，草稿支持重算与手工调账；确认锁单后导出
            CSV 线下打款并逐人登记。
          </p>
        </div>
        <Button
          icon={<RefreshCw size={14} />}
          loading={batches.isFetching}
          onClick={() => void batches.refetch()}
        >
          刷新
        </Button>
      </div>
      <div className="admin-filter-strip">
        <Space wrap>
          <span className="admin-date-filter">
            <span>选择结佣月份</span>
            <Input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              aria-label="结佣月份"
            />
          </span>
          <Button
            type="primary"
            disabled={!month || !!locked}
            loading={busy}
            onClick={() =>
              save("settlements/generate", { billingMonth: month })
            }
          >
            {locked ? "该月已锁单" : selected ? "重算草稿" : "生成月度草稿"}
          </Button>
        </Space>
      </div>
      {batches.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="结佣批次加载失败"
          description={batches.error.message}
        />
      )}
      <Table<SettlementBatch>
        size="small"
        rowKey="id"
        dataSource={batches.data}
        loading={batches.isLoading}
        locale={{
          emptyText: (
            <Empty description="尚未生成任何月度结佣单，请在上方选择月份生成草稿。" />
          ),
        }}
        pagination={{ pageSize: 12, hideOnSinglePage: true }}
        expandable={{
          expandedRowRender: (b) => <BatchDetails id={b.id} />,
        }}
        columns={[
          {
            title: "账期",
            dataIndex: "billingMonth",
            width: 110,
            render: (v: string) => <strong className="admin-num">{v}</strong>,
          },
          {
            title: "状态",
            width: 150,
            render: (_, b) => (
              <Tag color={statusMeta[b.status].color}>
                {statusMeta[b.status].label}
              </Tag>
            ),
          },
          {
            title: "账面分润",
            align: "right" as const,
            render: (_, b) => (
              <span className="admin-num">{money(b.totalGrossFen, true)}</span>
            ),
          },
          {
            title: "调账合计",
            align: "right" as const,
            render: (_, b) => (
              <span className="admin-num">{money(b.totalAdjustFen, true)}</span>
            ),
          },
          {
            title: "结佣净额",
            align: "right" as const,
            render: (_, b) => (
              <strong className="admin-num">
                {money(b.totalNetFen, true)}
              </strong>
            ),
          },
          {
            title: "锁单 / 完成时间",
            width: 185,
            render: (_, b) =>
              b.paidAt ? (
                <span className="admin-num">{dateTime(b.paidAt)}</span>
              ) : b.confirmedAt ? (
                <span className="admin-num">{dateTime(b.confirmedAt)}</span>
              ) : (
                <span className="admin-empty-val">未锁单</span>
              ),
          },
        ]}
      />
    </section>
  );
}

export function ChannelFinancePage() {
  const { params, setParams } = useAdminParams();
  const tab = params.get("tab") || "events";
  return (
    <Tabs
      activeKey={
        ["events", "settlements", "policy"].includes(tab) ? tab : "events"
      }
      onChange={(next) =>
        setParams({ tab: next === "events" ? undefined : next }, false)
      }
      destroyOnHidden
      items={[
        { key: "events", label: "分润明细", children: <CommissionsPage /> },
        {
          key: "settlements",
          label: "月度结佣工作台",
          children: <SettlementWorkbench />,
        },
        {
          key: "policy",
          label: "招商与分润政策",
          children: <PolicyPanel />,
        },
      ]}
    />
  );
}
