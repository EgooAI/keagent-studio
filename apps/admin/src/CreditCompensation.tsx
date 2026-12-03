import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, App, Button, Form, Input, InputNumber, Modal } from "antd";
import { Gift } from "lucide-react";
import { serviceRequest, ServiceRequestError } from "@keagent/api-client";
import { useAdminAction } from "./admin-api";

const endpoint = "/v1/admin/credits/compensation";
const format = (value: number) => value.toLocaleString("zh-CN");

interface GrantFields {
  amount: number;
  validityDays: number;
  note: string;
}

export default function CreditCompensation() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon={<Gift size={15} />} onClick={() => setOpen(true)}>
        全员补偿积分
      </Button>
      {open && <CompensationDialog close={() => setOpen(false)} />}
    </>
  );
}

function CompensationDialog({ close }: { close: () => void }) {
  const [form] = Form.useForm<GrantFields>();
  const amount = Form.useWatch("amount", form);
  const { run, busy } = useAdminAction();
  const { message } = App.useApp();
  const audience = useQuery({
    queryKey: ["admin", "credit-compensation-audience"],
    queryFn: () =>
      serviceRequest<{ recipientCount: number; operatorId: string }>(endpoint),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const recipients = audience.data?.recipientCount ?? 0;
  const canSubmit = recipients > 0 && !audience.isFetching && !audience.isError;

  async function issue(values: GrantFields) {
    if (!canSubmit || !audience.data) return;
    const storageKey =
      "keagent.credit-compensation." + audience.data.operatorId;
    const ok = await run(async () => {
      // Keep the same batch after a lost response, including across a page reload.
      const requestKey =
        sessionStorage.getItem(storageKey) || crypto.randomUUID();
      sessionStorage.setItem(storageKey, requestKey);
      try {
        const result = await serviceRequest<{
          recipientCount: number;
          totalAmount: number;
        }>(endpoint, {
          ...values,
          note: values.note.trim(),
          requestKey,
          expectedRecipients: recipients,
        });
        sessionStorage.removeItem(storageKey);
        message.success(
          `已向 ${format(result.recipientCount)} 个账号发放，共 ${format(result.totalAmount)} 积分`,
        );
      } catch (error) {
        if (error instanceof ServiceRequestError) {
          if (error.code === "COMPENSATION_AUDIENCE_CHANGED")
            await audience.refetch();
          if (error.code === "COMPENSATION_ALREADY_ISSUED")
            sessionStorage.removeItem(storageKey);
        }
        throw error;
      }
    }, "");
    if (ok) close();
  }

  return (
    <Modal
      open
      title="全员补偿积分"
      onCancel={() => {
        if (!busy) close();
      }}
      onOk={() => form.submit()}
      okText="确认向全员发放"
      confirmLoading={busy}
      okButtonProps={{ disabled: !canSubmit }}
      cancelButtonProps={{ disabled: busy }}
    >
      <Form<GrantFields>
        form={form}
        layout="vertical"
        disabled={busy}
        initialValues={{ validityDays: 365 }}
        onFinish={issue}
      >
        <p className="admin-secondary">
          发给所有正常账号，含管理员和零余额用户。已停用、已归档账号除外。
        </p>
        <Form.Item
          name="amount"
          label="每人赠送积分"
          rules={[
            {
              type: "integer",
              required: true,
              min: 1,
              max: 10000000,
              message: "请输入 1–10000000 的整数",
            },
          ]}
        >
          <InputNumber
            precision={0}
            min={1}
            max={10000000}
            style={{ width: "100%" }}
          />
        </Form.Item>
        <Form.Item
          name="validityDays"
          label="有效期（天）"
          rules={[
            {
              type: "integer",
              required: true,
              min: 1,
              max: 3650,
              message: "请输入 1–3650 的整数",
            },
          ]}
        >
          <InputNumber
            precision={0}
            min={1}
            max={3650}
            style={{ width: "100%" }}
          />
        </Form.Item>
        <Form.Item
          name="note"
          label="发放原因"
          extra="用户可在积分流水中看到这段说明。"
          rules={[
            { required: true, whitespace: true, message: "请填写发放原因" },
          ]}
        >
          <Input.TextArea
            rows={2}
            maxLength={300}
            showCount
            placeholder="例如：版本更新补偿、周年活动赠送"
          />
        </Form.Item>
        {audience.isError ? (
          <Alert
            type="error"
            showIcon
            title="发放人数加载失败"
            description={audience.error.message}
            action={
              <Button size="small" onClick={() => void audience.refetch()}>
                重试
              </Button>
            }
          />
        ) : (
          <Alert
            type="info"
            showIcon
            title={
              audience.isFetching
                ? "正在核对发放人数…"
                : recipients
                  ? `发放对象共 ${format(recipients)} 个账号`
                  : "当前没有可发放的正常账号"
            }
            description={
              canSubmit && amount > 0
                ? `每人 ${format(amount)} 积分，共计 ${format(recipients * amount)} 积分。`
                : undefined
            }
          />
        )}
      </Form>
    </Modal>
  );
}
