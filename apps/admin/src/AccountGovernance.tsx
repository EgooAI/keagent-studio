import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Drawer,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
} from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";
import { CreditReports } from "./CreditReports";
import { accountNameRefresh, useAdminParams } from "./admin-api";

type Account = {
  id: string;
  name: string;
  email: string;
  role: string;
  banned: boolean;
  archivedAt: string | null;
  storeId: string | null;
  storeName: string | null;
  managedStore: string | null;
  managedName: string | null;
};
type Role = "platform" | "store" | "member";
type Action =
  "create" | "access" | "archive" | "restore" | "disable" | "enable";
const actions: Record<Action, string> = {
  create: "新建账号",
  access: "调整权限",
  archive: "归档账号",
  restore: "恢复为停用",
  disable: "停用账号",
  enable: "启用账号",
};
const roleNames: Record<Role, string> = {
  platform: "平台管理员",
  store: "门店管理员",
  member: "普通成员",
};
const roleOf = (row: Account): Role =>
  row.role.split(",").includes("admin")
    ? "platform"
    : row.managedStore
      ? "store"
      : "member";
const required = [{ required: true, message: "请填写此项" }];
type Values = {
  name?: string;
  email?: string;
  password?: string;
  role?: Role;
  storeId?: string;
  reason: string;
};

export function AccountGovernance({
  currentId,
  store,
}: {
  currentId: string;
  store?: { id: string; name: string };
}) {
  const platform = !store;
  const [archived, setArchived] = useState(false),
    [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<{
      action: Action;
      row?: Account;
    } | null>(null),
    [inspected, setInspected] = useState<Account | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const client = useQueryClient(),
    { message } = App.useApp(),
    { setParams } = useAdminParams();
  const [form] = Form.useForm<Values>(),
    role = Form.useWatch("role", form);
  const params = new URLSearchParams({ archived: String(archived), q: search });
  const directory = useQuery({
    queryKey: [
      "admin",
      "governance-directory",
      currentId,
      store?.id,
      archived,
      search,
    ],
    queryFn: () =>
      serviceRequest<Account[]>("/v1/governance/directory?" + params),
    ...accountNameRefresh,
    retry: false,
  });
  const stores = useQuery({
    queryKey: ["admin", "governance-stores", currentId],
    queryFn: () =>
      serviceRequest<{ id: string; name: string }[]>("/v1/governance/stores"),
    enabled:
      platform && !!dialog && ["create", "access"].includes(dialog.action),
  });
  function open(action: Action, row?: Account) {
    form.resetFields();
    form.setFieldsValue({
      role: row ? roleOf(row) : platform ? "store" : "member",
      storeId: store?.id || row?.managedStore || row?.storeId || undefined,
    });
    setError("");
    setDialog({ action, row });
  }
  async function submit(values: Values) {
    if (!dialog || busy) return;
    setBusy(true);
    setError("");
    try {
      const { action, row } = dialog;
      const body: Record<string, unknown> = {
        userId: row?.id,
        reason: values.reason.trim(),
      };
      if (action === "create" || action === "access") {
        body.role = platform ? values.role : "member";
        if (
          body.role === "store" ||
          (action === "create" && body.role === "member")
        )
          body.storeId = store?.id || values.storeId;
      }
      if (action === "create") {
        const email = values.email!.trim();
        const result = await serviceRequest<{ ticket: string }>(
          "/api/auth/staff/prepare",
          { email, password: values.password },
        );
        Object.assign(body, {
          email,
          name: values.name!.trim(),
          ticket: result.ticket,
        });
      }
      await serviceRequest("/v1/governance/" + action, body);
      await client.invalidateQueries();
      setDialog(null);
      form.resetFields();
      message.success(actions[action] + "成功");
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  function detail(row: Account) {
    if (platform) setParams({ userId: row.id }, false);
    else setInspected(row);
  }
  const directoryPanel = (
    <section className="admin-panel">
      <div className="admin-section-heading">
        <h2>{platform ? "管理员与账号归档" : "本店成员"}</h2>
        <Button type="primary" onClick={() => open("create")}>
          {platform ? "新建账号" : "新建本店成员"}
        </Button>
      </div>
      <Space wrap>
        <Input.Search
          aria-label="搜索账号"
          placeholder="搜索姓名或邮箱"
          allowClear
          onSearch={setSearch}
        />
        {platform && (
          <Select
            aria-label="归档状态"
            value={archived}
            onChange={setArchived}
            options={[
              { value: false, label: "在册账号" },
              { value: true, label: "已归档账号" },
            ]}
          />
        )}
      </Space>
      {directory.error ? (
        <Alert
          type="error"
          title="账号列表加载失败"
          description={directory.error.message}
          action={
            <Button onClick={() => void directory.refetch()}>重试</Button>
          }
        />
      ) : (
        <Table<Account>
          size="small"
          rowKey="id"
          loading={directory.isLoading}
          dataSource={directory.data || []}
          scroll={{ x: 760 }}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          columns={[
            {
              title: "用户",
              render: (_, r) => (
                <div>
                  <Button type="link" onClick={() => detail(r)}>
                    {r.name || r.email}
                  </Button>
                  <div className="admin-secondary">{r.email}</div>
                </div>
              ),
            },
            { title: "权限", render: (_, r) => roleNames[roleOf(r)] },
            {
              title: "所属门店",
              render: (_, r) => r.managedName || r.storeName || "—",
            },
            {
              title: "状态",
              render: (_, r) => (
                <Tag color={r.archivedAt || r.banned ? "default" : "green"}>
                  {r.archivedAt ? "已归档" : r.banned ? "已停用" : "正常"}
                </Tag>
              ),
            },
            {
              title: "操作",
              render: (_, r) => (
                <Space wrap>
                  <Button size="small" onClick={() => detail(r)}>
                    查看详情
                  </Button>
                  {r.id !== currentId &&
                    (r.archivedAt ? (
                      <Button size="small" onClick={() => open("restore", r)}>
                        恢复
                      </Button>
                    ) : (
                      <>
                        {platform && !r.banned && (
                          <Button
                            size="small"
                            onClick={() => open("access", r)}
                          >
                            调整权限
                          </Button>
                        )}
                        <Button
                          size="small"
                          onClick={() =>
                            open(r.banned ? "enable" : "disable", r)
                          }
                        >
                          {r.banned ? "启用" : "停用"}
                        </Button>
                        {platform && (
                          <Button
                            size="small"
                            danger
                            onClick={() => open("archive", r)}
                          >
                            归档
                          </Button>
                        )}
                      </>
                    ))}
                </Space>
              ),
            },
          ]}
        />
      )}
    </section>
  );
  return (
    <>
      {platform ? (
        directoryPanel
      ) : (
        <Tabs
          destroyOnHidden
          items={[
            { key: "members", label: "成员管理", children: directoryPanel },
            {
              key: "credits",
              label: "本店积分流水",
              children: <CreditReports storeId={store.id} scoped />,
            },
          ]}
        />
      )}
      <Modal
        open={!!dialog}
        title={
          dialog
            ? actions[dialog.action] +
              (dialog.row ? " · " + dialog.row.name : "")
            : ""
        }
        onCancel={() => !busy && setDialog(null)}
        onOk={() => form.submit()}
        confirmLoading={busy}
        okText="确认"
        forceRender
      >
        {dialog?.action === "archive" && (
          <Alert
            showIcon
            type="warning"
            title="归档后账号会退出登录，实名资料和历史流水将保留。"
          />
        )}
        {dialog?.action === "restore" && (
          <Alert
            showIcon
            type="info"
            title="恢复后账号处于停用状态，启用后才可登录。"
          />
        )}
        {error && <Alert type="error" showIcon title={error} />}
        <Form layout="vertical" form={form} onFinish={submit}>
          {dialog?.action === "create" && (
            <>
              <Form.Item name="name" label="真实姓名" rules={required}>
                <Input maxLength={80} />
              </Form.Item>
              <Form.Item
                name="email"
                label="登录邮箱"
                rules={[
                  { required: true, type: "email", message: "请输入有效邮箱" },
                ]}
              >
                <Input autoComplete="off" />
              </Form.Item>
              <Form.Item
                name="password"
                label="初始密码"
                rules={[
                  {
                    required: true,
                    min: 8,
                    max: 128,
                    message: "请输入 8–128 位密码",
                  },
                ]}
              >
                <Input.Password autoComplete="new-password" />
              </Form.Item>
            </>
          )}
          {dialog &&
            ["access", "create"].includes(dialog.action) &&
            platform && (
              <>
                <Form.Item name="role" label="后台权限" rules={required}>
                  <Select
                    options={Object.entries(roleNames).map(
                      ([value, label]) => ({ value, label }),
                    )}
                  />
                </Form.Item>
                {(role === "store" ||
                  (role === "member" && dialog.action === "create")) && (
                  <Form.Item name="storeId" label="门店" rules={required}>
                    <Select
                      showSearch
                      optionFilterProp="label"
                      loading={stores.isLoading}
                      options={stores.data?.map((s) => ({
                        value: s.id,
                        label: s.name,
                      }))}
                    />
                  </Form.Item>
                )}
                {stores.error && (
                  <Alert type="error" title={stores.error.message} />
                )}
              </>
            )}
          <Form.Item
            name="reason"
            label="操作原因"
            rules={[
              { required: true, whitespace: true, message: "请填写操作原因" },
            ]}
          >
            <Input.TextArea rows={2} maxLength={300} />
          </Form.Item>
        </Form>
      </Modal>
      <Drawer
        title={inspected?.name + " · 本店积分明细"}
        width="min(1100px,95vw)"
        open={!!inspected}
        onClose={() => setInspected(null)}
        destroyOnHidden
      >
        {inspected && (
          <>
            <p>
              {inspected.email} · {store?.name} ·{" "}
              {inspected.banned ? "已停用" : "正常"}
            </p>
            <CreditReports
              key={inspected.id}
              ownerId={inspected.id}
              storeId={store?.id}
              scoped
              initialView="entries"
            />
          </>
        )}
      </Drawer>
    </>
  );
}
