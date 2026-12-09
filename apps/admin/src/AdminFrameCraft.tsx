import { useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Upload,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { Download, Layers, Plus, RefreshCw, UploadCloud } from "lucide-react";
import { serviceRequest } from "@keagent/api-client";

interface FrameCraftCloudPackage {
  id: string;
  templateKey: string;
  kind: "pack" | "cover" | "opening" | "body" | "ending";
  name: string;
  version: string;
  description: string;
  filename: string;
  bytes: number;
  sha256: string;
  published: boolean;
  revision: number;
}

interface FormFields {
  name?: string;
  description?: string;
  published?: boolean;
}

const KIND_LABELS: Record<string, string> = {
  pack: "组合模板",
  cover: "封面模板",
  opening: "开头模板",
  body: "中段模板",
  ending: "结尾模板",
};

const KIND_COLORS: Record<string, string> = {
  pack: "green",
  cover: "blue",
  opening: "orange",
  body: "purple",
  ending: "cyan",
};

function formatSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function AdminFrameCraft() {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormFields>();
  const list = useQuery({
    queryKey: ["admin", "framecraft-packages"],
    queryFn: () =>
      serviceRequest<FrameCraftCloudPackage[]>("/v1/admin/framecraft"),
  });

  const [editing, setEditing] = useState<FrameCraftCloudPackage | "new" | null>(
    null,
  );
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const changing = useRef(false);

  const openModal = (row: FrameCraftCloudPackage | "new") => {
    form.resetFields();
    if (row === "new") {
      form.setFieldsValue({ published: true });
    } else {
      form.setFieldsValue({
        name: row.name,
        description: row.description,
        published: row.published,
      });
    }
    setFile(null);
    setError("");
    setEditing(row);
  };

  const handleSave = async (values: FormFields) => {
    if (!editing || changing.current) return;
    setError("");
    if (editing === "new" && !file) {
      setError("请选择从 FrameCraft 工坊导出的 .zip 或 .yaml 模板文件");
      return;
    }
    changing.current = true;
    setBusy(true);
    try {
      if (editing === "new" && file) {
        const body = new FormData();
        body.set("package", file, file.name);
        if (values.name?.trim()) body.set("name", values.name.trim());
        if (values.description?.trim())
          body.set("description", values.description.trim());
        body.set("published", values.published === false ? "false" : "true");
        const res = await serviceRequest<{
          id: string;
          duplicate?: boolean;
        }>("/v1/admin/framecraft/upload", body, "POST");
        message.success(
          res.duplicate ? "云端已存在相同内容的模板包" : "模板包已上传并就绪",
        );
      } else if (editing !== "new") {
        await serviceRequest("/v1/admin/framecraft/update", {
          id: editing.id,
          name: values.name?.trim() || editing.name,
          description: values.description?.trim() || "",
          published: Boolean(values.published),
          revision: editing.revision,
        });
        message.success("模板包信息已更新");
      }
      setEditing(null);
      await list.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败，请重试");
    } finally {
      changing.current = false;
      setBusy(false);
    }
  };

  const togglePublish = async (row: FrameCraftCloudPackage) => {
    if (changing.current) return;
    changing.current = true;
    try {
      await serviceRequest("/v1/admin/framecraft/update", {
        id: row.id,
        name: row.name,
        description: row.description,
        published: !row.published,
        revision: row.revision,
      });
      message.success(!row.published ? "模板包已上架" : "模板包已下架");
      await list.refetch();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "更新状态失败");
    } finally {
      changing.current = false;
    }
  };

  const handleDownload = async (row: FrameCraftCloudPackage) => {
    try {
      const blob = await serviceRequest<Blob>(
        `/v1/framecraft/file/${encodeURIComponent(row.id)}`,
        undefined,
        "GET",
        "blob",
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = row.filename || `${row.templateKey}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "下载模板包失败");
    }
  };

  const rows = (list.data || []).filter((item) => {
    if (statusFilter === "published" && !item.published) return false;
    if (statusFilter === "unpublished" && item.published) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.templateKey.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q)
    );
  });

  return (
    <section
      className="admin-panel admin-table-panel"
      style={{ display: "grid", gap: 16 }}
    >
      <div className="admin-section-heading" style={{ marginBottom: 0 }}>
        <div>
          <h2 style={{ margin: 0 }}>FrameCraft 模板包</h2>
          <p className="admin-secondary" style={{ margin: "4px 0 0" }}>
            上传在 FrameCraft 模板工坊导出的 .zip 组合包或 .yaml
            单模板，上架后温度家桌面端会自动同步使用。
          </p>
        </div>
        <Button
          type="primary"
          icon={<Plus size={15} />}
          onClick={() => openModal("new")}
        >
          上传模板包 (.zip / .yaml)
        </Button>
      </div>

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <Space wrap>
          <Input.Search
            allowClear
            placeholder="搜索模板名称或版本标识…"
            style={{ width: 260 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            style={{ width: 130 }}
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: "all", label: "全部状态" },
              { value: "published", label: "已上架" },
              { value: "unpublished", label: "未上架" },
            ]}
          />
        </Space>
        <Button
          icon={<RefreshCw size={14} />}
          loading={list.isFetching}
          onClick={() => void list.refetch()}
        >
          刷新
        </Button>
      </div>

      {list.error && (
        <Alert
          type="error"
          showIcon
          title="读取云端模板包失败"
          description={list.error.message}
        />
      )}

      <Table
        rowKey="id"
        loading={list.isPending}
        dataSource={rows}
        locale={{
          emptyText: (
            <Empty description="暂无已上传的 FrameCraft 模板包，点击右上角上传" />
          ),
        }}
        columns={[
          {
            title: "模板名称",
            dataIndex: "name",
            render: (name: string, row: FrameCraftCloudPackage) => (
              <div style={{ display: "grid", gap: 2 }}>
                <Space size={6}>
                  <Layers size={14} />
                  <strong>{name}</strong>
                  <Tag color={KIND_COLORS[row.kind] || "default"}>
                    {KIND_LABELS[row.kind] || row.kind}
                  </Tag>
                </Space>
                <span style={{ fontSize: 12, color: "#64748b" }}>
                  {row.templateKey}
                </span>
                {row.description && (
                  <span style={{ fontSize: 12, color: "#475569" }}>
                    {row.description}
                  </span>
                )}
              </div>
            ),
          },
          {
            title: "文件与大小",
            width: 180,
            render: (_: unknown, row: FrameCraftCloudPackage) => (
              <div style={{ fontSize: 12 }}>
                <div>{row.filename}</div>
                <div style={{ color: "#64748b" }}>
                  {formatSize(row.bytes)} · v{row.version}
                </div>
              </div>
            ),
          },
          {
            title: "状态",
            dataIndex: "published",
            width: 100,
            render: (pub: boolean) => (
              <Tag color={pub ? "success" : "default"}>
                {pub ? "已上架" : "已下架"}
              </Tag>
            ),
          },
          {
            title: "操作",
            width: 220,
            render: (_: unknown, row: FrameCraftCloudPackage) => (
              <Space size={4}>
                <Button type="link" size="small" onClick={() => openModal(row)}>
                  编辑
                </Button>
                <Popconfirm
                  title={
                    row.published
                      ? "下架后新任务不可选择，已使用该包的桌面端仍可复做。确认下架？"
                      : "确认上架给桌面端使用？"
                  }
                  onConfirm={() => void togglePublish(row)}
                >
                  <Button type="link" size="small">
                    {row.published ? "下架" : "上架"}
                  </Button>
                </Popconfirm>
                <Button
                  type="link"
                  size="small"
                  icon={<Download size={13} />}
                  onClick={() => void handleDownload(row)}
                >
                  下载
                </Button>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        open={Boolean(editing)}
        title={editing === "new" ? "上传 FrameCraft 模板包" : "编辑模板包信息"}
        onCancel={() => !busy && setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={busy}
        okText={editing === "new" ? "上传" : "保存"}
        destroyOnHidden
      >
        {error && (
          <Alert
            type="error"
            showIcon
            title={error}
            style={{ marginBottom: 14 }}
          />
        )}
        <Form
          form={form}
          layout="vertical"
          onFinish={(v) => void handleSave(v)}
        >
          {editing === "new" && (
            <Form.Item label="模板包文件（.zip / .yaml）" required>
              <Upload.Dragger
                accept=".zip,.yaml,.yml"
                maxCount={1}
                beforeUpload={(f) => {
                  if (f.size > 50 * 1024 * 1024) {
                    setError("模板包不能超过 50 MB");
                    return Upload.LIST_IGNORE;
                  }
                  setFile(f);
                  setError("");
                  return false;
                }}
                onRemove={() => setFile(null)}
                fileList={
                  file
                    ? [
                        {
                          uid: file.name,
                          name: file.name,
                          size: file.size,
                          status: "done",
                        },
                      ]
                    : []
                }
              >
                <p style={{ marginBottom: 6 }}>
                  <UploadCloud size={26} />
                </p>
                <p style={{ margin: 0, fontWeight: 600 }}>
                  点击或拖拽 FrameCraft 导出的 .zip / .yaml 到这里
                </p>
                <p
                  style={{ margin: "4px 0 0", fontSize: 12, color: "#64748b" }}
                >
                  单文件不超过 50 MB，系统会自动校验模板结构与版本
                </p>
              </Upload.Dragger>
            </Form.Item>
          )}
          <Form.Item
            name="name"
            label="显示名称"
            extra={
              editing === "new" ? "留空则自动读取模板包内定义的名称" : undefined
            }
          >
            <Input
              maxLength={120}
              placeholder="例如：短视频带看 · 经纪人开场"
            />
          </Form.Item>
          <Form.Item name="description" label="模板说明">
            <Input.TextArea
              rows={3}
              maxLength={500}
              placeholder="简述适用场景、画幅比例或使用提示"
            />
          </Form.Item>
          <Form.Item name="published" label="上架状态" valuePropName="checked">
            <Switch checkedChildren="上架" unCheckedChildren="下架" />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
