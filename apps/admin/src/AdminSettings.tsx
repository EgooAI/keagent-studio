import { Navigate } from "react-router-dom";
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Skeleton,
  Tabs,
} from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";
import { ThemeSettings } from "@keagent/theme";
import { useAdminParams } from "./admin-api";

type MailSettings = {
  operationsEmail: string;
  smtpConfigured: boolean;
};

const mailPath = "/v1/admin/douyin/settings";
const mailKey = ["admin", "douyin", "settings"];

export default function AdminSettings() {
  const { params, setParams } = useAdminParams();
  if (params.get("tab") === "policy") {
    return <Navigate replace to="/admin/commissions?tab=policy" />;
  }

  return (
    <Tabs
      activeKey={params.get("tab") || "mail"}
      onChange={(tab) => setParams({ tab }, false)}
      destroyOnHidden
      items={[
        { key: "mail", label: "邮件通知", children: <MailNotifications /> },
        {
          key: "publishing",
          label: "发布频率",
          children: <PublishLimitSettings />,
        },
        {
          key: "appearance",
          label: "外观",
          children: (
            <section className="admin-panel admin-settings-panel">
              <ThemeSettings />
              <p className="admin-secondary" style={{ marginTop: 12 }}>
                配色仅应用于当前浏览器的管理后台。
              </p>
            </section>
          ),
        },
      ]}
    />
  );
}

function PublishLimitSettings() {
  const { message } = App.useApp();
  const client = useQueryClient();
  const key = ["admin", "publishing", "limit"];
  const path = "/v1/admin/publishing/limit";
  const query = useQuery({
    queryKey: key,
    queryFn: () => serviceRequest<{ limit: number }>(path),
  });
  const save = useMutation({
    mutationFn: (values: { limit: number }) =>
      serviceRequest<{ limit: number }>(path, values),
    onSuccess: (values) => {
      client.setQueryData(key, values);
      message.success("发布上限已保存");
    },
  });
  if (query.isPending) return <Skeleton active />;
  if (!query.data)
    return (
      <Alert
        type="error"
        title="发布上限读取失败"
        action={<Button onClick={() => void query.refetch()}>重试</Button>}
      />
    );
  return (
    <section className="admin-panel admin-settings-panel">
      <Form
        layout="vertical"
        initialValues={query.data}
        onFinish={(values) => save.mutate(values)}
      >
        <Form.Item
          label="每个账号每小时最多成功提交几条"
          name="limit"
          extra="视频号和抖音分别按最近 60 分钟计算。立即发布和定时发布共用名额，更改后适用于排队中的作品。"
          rules={[
            {
              required: true,
              type: "integer",
              min: 1,
              max: 2147483647,
              message: "请输入有效的正整数",
            },
          ]}
        >
          <InputNumber min={1} />
        </Form.Item>
        {save.error && <Alert type="error" title={save.error.message} />}
        <Button type="primary" htmlType="submit" loading={save.isPending}>
          保存发布上限
        </Button>
      </Form>
    </section>
  );
}

function MailNotifications() {
  const { message } = App.useApp();
  const client = useQueryClient();
  const [form] = Form.useForm<Pick<MailSettings, "operationsEmail">>();
  const query = useQuery({
    queryKey: mailKey,
    queryFn: () => serviceRequest<MailSettings>(mailPath),
  });
  const save = useMutation({
    mutationFn: ({ operationsEmail }: Pick<MailSettings, "operationsEmail">) =>
      serviceRequest<MailSettings>(mailPath, {
        operationsEmail: (operationsEmail || "").trim(),
      }),
    onSuccess: () => {
      message.success("运维邮箱已保存");
      return client.invalidateQueries({ queryKey: mailKey });
    },
  });

  return (
    <section
      className="admin-panel admin-settings-panel"
      aria-labelledby="admin-mail-title"
    >
      <div className="admin-section-heading">
        <div>
          <h2 id="admin-mail-title">抖音发布告警</h2>
          <p className="admin-secondary">接收发布流程异常和恢复通知。</p>
        </div>
      </div>
      {query.isPending ? (
        <Skeleton active paragraph={{ rows: 2 }} />
      ) : !query.data ? (
        <Alert
          type="error"
          showIcon
          title="邮件设置读取失败"
          description={query.error?.message}
          action={
            <Button
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              重试读取
            </Button>
          }
        />
      ) : (
        <>
          <Alert
            className="admin-notice"
            type={query.data.smtpConfigured ? "success" : "warning"}
            showIcon
            title={
              query.data.smtpConfigured ? "SMTP 已配置" : "SMTP 尚未完整配置"
            }
            description={
              query.data.smtpConfigured
                ? "可在发布统计页的「抖音流程告警」中查看待投递邮件数。"
                : "可先保存收件邮箱，启用投递还需在服务端补齐 SMTP 配置。"
            }
          />
          <Form
            form={form}
            layout="vertical"
            className="admin-mail-form"
            initialValues={{ operationsEmail: query.data.operationsEmail }}
            onFinish={(values) =>
              save.mutate(values, {
                onSuccess: (data) =>
                  form.setFieldValue("operationsEmail", data.operationsEmail),
              })
            }
          >
            <Form.Item
              name="operationsEmail"
              label="运维邮箱"
              extra="留空并保存即可关闭邮件通知。"
              rules={[
                {
                  type: "email",
                  transform: (value: string | undefined) => value?.trim(),
                  message: "请输入有效邮箱",
                },
              ]}
            >
              <Input
                autoComplete="email"
                placeholder="ops@example.com"
                maxLength={254}
                disabled={save.isPending}
              />
            </Form.Item>
            {save.error && (
              <Alert
                className="admin-notice"
                type="error"
                showIcon
                title="保存邮箱失败"
                description={save.error.message}
              />
            )}
            <Button
              type="primary"
              htmlType="submit"
              aria-label="保存邮箱"
              loading={save.isPending}
              disabled={save.isPending}
            >
              保存邮箱
            </Button>
          </Form>
        </>
      )}
    </section>
  );
}
