import { useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { serviceRequest } from "@keagent/api-client";
import { dateTime, useAdminAction } from "./admin-api";
import AdminUserSelect from "./AdminUserSelect";
import AnnouncementStats from "./AnnouncementStats";

const endpoint = "/v1/admin/announcements";
const labels = {
  all: "全部用户",
  personal: "个人版用户",
  enterprise: "企业版用户",
  store: "指定门店",
  user: "指定用户",
};
type Audience = keyof typeof labels;
type Draft = {
  title: string;
  body: string;
  audience: Audience;
  targetId?: string;
  days: number;
};
type Notice = Draft & {
  id: string;
  revision: number;
  state: "draft" | "published" | "withdrawn";
  expired: boolean;
  targetName: string;
  readCount: number;
  publishedAt: string | null;
  expiresAt: string | null;
};
function scope(n: Notice) {
  return [labels[n.audience], n.targetName].filter(Boolean).join(" · ");
}

export default function AdminAnnouncements() {
  const list = useQuery({
    queryKey: ["admin", "announcements"],
    queryFn: () => serviceRequest<Notice[]>(endpoint),
  });
  const [editing, setEditing] = useState<{
    id: string;
    revision: number;
  } | null>(null);
  const [preview, setPreview] = useState<Notice | null>(null);
  const [stats, setStats] = useState<Notice | null>(null);
  const [form] = Form.useForm<Draft>();
  const audience = Form.useWatch("audience", form);
  const stores = useQuery({
    queryKey: ["admin", "report-store-options"],
    queryFn: () =>
      serviceRequest<{ id: string; name: string }[]>("/v1/governance/stores"),
    enabled: !!editing && audience === "store",
  });
  const { busy, run } = useAdminAction();
  function edit(n?: Notice) {
    form.resetFields();
    form.setFieldsValue(n ?? { days: 30 });
    setEditing(n ?? { id: crypto.randomUUID(), revision: 0 });
  }
  async function save(values: Draft) {
    if (
      editing &&
      (await run(
        () =>
          serviceRequest(endpoint, { ...editing, ...values, action: "save" }),
        "草稿已保存",
      ))
    )
      setEditing(null);
  }
  async function act(n: Notice, action: "publish" | "withdraw") {
    if (
      await run(
        () =>
          serviceRequest(endpoint, { id: n.id, revision: n.revision, action }),
        action === "publish" ? "公告已发布" : "公告已撤回",
      )
    )
      setPreview(null);
  }
  return (
    <section className="admin-panel admin-table-panel">
      <div className="admin-section-heading">
        <h2>公告列表</h2>
        <Button type="primary" onClick={() => edit()}>
          新建公告
        </Button>
      </div>
      {list.error && (
        <Alert
          type="error"
          title="公告读取失败"
          action={<Button onClick={() => void list.refetch()}>重试</Button>}
        />
      )}
      <Table<Notice>
        rowKey="id"
        dataSource={list.data ?? []}
        loading={list.isPending}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        locale={{ emptyText: <Empty description="暂无公告" /> }}
        columns={[
          {
            title: "标题",
            render: (_, n) => (
              <Button type="link" onClick={() => setPreview(n)}>
                {n.title}
              </Button>
            ),
          },
          { title: "接收范围", render: (_, n) => scope(n) },
          {
            title: "状态",
            render: (_, n) => (
              <Tag
                color={
                  n.state === "published" && !n.expired ? "green" : undefined
                }
              >
                {n.state === "draft"
                  ? "草稿"
                  : n.state === "withdrawn"
                    ? "已撤回"
                    : n.expired
                      ? "已过期"
                      : "已发布"}
              </Tag>
            ),
          },
          {
            title: "发布时间",
            render: (_, n) => (n.publishedAt ? dateTime(n.publishedAt) : "—"),
          },
          {
            title: "阅读统计",
            render: (_, n) =>
              n.publishedAt ? (
                <Button type="link" onClick={() => setStats(n)}>
                  查看统计（{n.readCount} 人已读）
                </Button>
              ) : (
                "—"
              ),
          },
          {
            title: "操作",
            render: (_, n) =>
              n.state === "draft" ? (
                <Space>
                  <Button onClick={() => edit(n)}>编辑</Button>
                  <Button onClick={() => setPreview(n)}>预览并发布</Button>
                </Space>
              ) : n.state === "published" && !n.expired ? (
                <Popconfirm
                  title="撤回后将从用户公告中移除"
                  onConfirm={() => act(n, "withdraw")}
                >
                  <Button loading={busy}>撤回</Button>
                </Popconfirm>
              ) : null,
          },
        ]}
      />
      {stats && (
        <AnnouncementStats
          id={stats.id}
          title={stats.title}
          scope={scope(stats)}
          onClose={() => setStats(null)}
        />
      )}
      <Modal
        forceRender
        title={editing?.revision ? "编辑草稿" : "新建公告"}
        open={!!editing}
        onCancel={() => setEditing(null)}
        okText="保存草稿"
        confirmLoading={busy}
        onOk={() => form.submit()}
      >
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item
            name="title"
            label="标题"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item
            name="body"
            label="正文"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input.TextArea rows={6} maxLength={3000} showCount />
          </Form.Item>
          <Form.Item
            name="audience"
            label="接收范围"
            rules={[{ required: true }]}
          >
            <Select
              placeholder="选择接收范围"
              options={Object.entries(labels).map(([value, label]) => ({
                value,
                label,
              }))}
              onChange={() => form.setFieldValue("targetId", undefined)}
            />
          </Form.Item>
          {audience === "user" && (
            <Form.Item
              name="targetId"
              label="接收用户"
              rules={[{ required: true }]}
            >
              <AdminUserSelect
                label="接收用户"
                onChange={(value) => form.setFieldValue("targetId", value)}
              />
            </Form.Item>
          )}
          {audience === "store" && (
            <Form.Item
              name="targetId"
              label="接收门店"
              rules={[{ required: true }]}
            >
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="选择门店"
                loading={stores.isFetching}
                options={stores.data?.map((s) => ({
                  value: s.id,
                  label: s.name,
                }))}
              />
            </Form.Item>
          )}
          <Form.Item
            name="days"
            label="发布后保留天数"
            rules={[{ required: true }]}
          >
            <InputNumber min={1} max={90} precision={0} />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        open={!!preview}
        title="公告预览"
        onCancel={() => setPreview(null)}
        footer={
          <Space>
            <Button onClick={() => setPreview(null)}>关闭</Button>
            {preview?.state === "draft" && (
              <Button
                type="primary"
                loading={busy}
                onClick={() => void act(preview, "publish")}
              >
                确认发布
              </Button>
            )}
          </Space>
        }
      >
        {preview && (
          <>
            <p>
              {scope(preview)} ·{" "}
              {preview.expiresAt
                ? "截止 " + dateTime(preview.expiresAt)
                : "发布后展示 " + preview.days + " 天"}
            </p>
            <h3>{preview.title}</h3>
            <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {preview.body}
            </p>
          </>
        )}
      </Modal>
    </section>
  );
}
