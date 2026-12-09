import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Upload,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  CopyPlus,
  Download,
  Layers,
  Package,
  Plus,
  Puzzle,
  RefreshCw,
  UploadCloud,
} from "lucide-react";
import { serviceRequest } from "@keagent/api-client";

type FragmentKind = "cover" | "opening" | "body" | "ending" | "copy";
type PackageKind = "pack" | FragmentKind;

interface ComposedPartRef {
  id: string;
  name: string;
  version: string;
  templateKey?: string;
}

interface FrameCraftMetadata {
  previews?: string[];
  key?: string;
  kind?: PackageKind;
  name?: string;
  version?: string;
  source?: string;
  canvas?: {
    width_px?: number;
    height_px?: number;
    width?: number;
    height?: number;
  };
  parts?: Record<string, string>;
  composedFrom?: Partial<Record<FragmentKind, ComposedPartRef>>;
}

interface FrameCraftCloudPackage {
  id: string;
  templateKey: string;
  kind: PackageKind;
  name: string;
  version: string;
  description: string;
  filename: string;
  bytes: number;
  sha256: string;
  metadata?: FrameCraftMetadata | null;
  published: boolean;
  revision: number;
  usedByCount?: number;
}

type UploadEntry = {
  previews?: Partial<Record<"cover.jpg" | "caption.jpg" | "sample.mp4", File>>;
  file: File;
  uid: string;
  status: "pending" | "uploading" | "success" | "duplicate" | "failed";
  detail?: string;
};

const uploadLabels = {
  pending: "待上传",
  uploading: "上传中",
  success: "已上传",
  duplicate: "已存在",
  failed: "上传失败",
};

interface EditFormFields {
  name?: string;
  description?: string;
  published?: boolean;
}

interface ComposeFormFields {
  name: string;
  version: string;
  description?: string;
  published: boolean;
  cover?: string;
  opening?: string;
  body?: string;
  ending?: string;
  copy?: string;
}

const FRAGMENT_KINDS: FragmentKind[] = [
  "cover",
  "opening",
  "body",
  "ending",
  "copy",
];

const KIND_LABELS: Record<PackageKind, string> = {
  pack: "成套模板",
  cover: "封面片段",
  opening: "开头片段",
  body: "中段片段",
  ending: "结尾片段",
  copy: "文案片段",
};

const SHORT_ROLE_LABELS: Record<FragmentKind, string> = {
  cover: "封面",
  opening: "开头",
  body: "中段",
  ending: "结尾",
  copy: "文案",
};

const KIND_COLORS: Record<PackageKind, string> = {
  pack: "green",
  cover: "blue",
  opening: "orange",
  body: "purple",
  ending: "cyan",
  copy: "geekblue",
};

const SEMVER_PATTERN = /^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$/;

function formatSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCanvas(meta?: FrameCraftMetadata | null): string | null {
  const canvas = meta?.canvas;
  const w = Number(canvas?.width_px ?? canvas?.width);
  const h = Number(canvas?.height_px ?? canvas?.height);
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0)
    return null;
  let a = w;
  let b = h;
  while (b) [a, b] = [b, a % b];
  const orient = w === h ? "方形" : w > h ? "横屏" : "竖屏";
  return `${orient} ${w / a}:${h / a} (${w}×${h})`;
}

function bumpPatchVersion(version?: string): string {
  const match = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(
    (version || "").trim(),
  );
  if (!match) return "1.0.0";
  const nextPatch = Math.min(99999, Number(match[3]) + 1);
  return `${match[1]}.${match[2]}.${nextPatch}`;
}

function hasRealPart(ref?: string): boolean {
  return Boolean(ref && !ref.startsWith("builtin.blank-"));
}

export default function AdminFrameCraft() {
  const { message } = App.useApp();
  const [editForm] = Form.useForm<EditFormFields>();
  const [composeForm] = Form.useForm<ComposeFormFields>();

  const list = useQuery({
    queryKey: ["admin", "framecraft-packages"],
    queryFn: () =>
      serviceRequest<FrameCraftCloudPackage[]>("/v1/admin/framecraft"),
  });

  const [view, setView] = useState<"packs" | "fragments">("packs");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState<"all" | FragmentKind>("all");

  // Upload / Edit modal state
  const [editing, setEditing] = useState<
    FrameCraftCloudPackage | "upload-pack" | "upload-fragment" | null
  >(null);
  const [queue, setQueue] = useState<UploadEntry[]>([]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Compose modal state
  const [composing, setComposing] = useState(false);
  const [composeSourceName, setComposeSourceName] = useState<string>("");
  const [composeError, setComposeError] = useState("");
  const [composeBusy, setComposeBusy] = useState(false);

  const changing = useRef(false);

  const allItems = list.data || [];
  const packs = useMemo(
    () => allItems.filter((item) => item.kind === "pack"),
    [allItems],
  );
  const fragments = useMemo(
    () => allItems.filter((item) => item.kind !== "pack"),
    [allItems],
  );
  const enabledFragmentsByKind = useMemo(() => {
    const map: Record<FragmentKind, FrameCraftCloudPackage[]> = {
      cover: [],
      opening: [],
      body: [],
      ending: [],
      copy: [],
    };
    for (const item of fragments) {
      if (item.published && item.kind !== "pack") {
        map[item.kind].push(item);
      }
    }
    return map;
  }, [fragments]);

  const fragmentById = useMemo(
    () => new Map(fragments.map((item) => [item.id, item])),
    [fragments],
  );

  // Watched selections inside Compose modal for live workflow preview
  const watchedCoverId = Form.useWatch("cover", composeForm);
  const watchedOpeningId = Form.useWatch("opening", composeForm);
  const watchedBodyId = Form.useWatch("body", composeForm);
  const watchedEndingId = Form.useWatch("ending", composeForm);
  const watchedCopyId = Form.useWatch("copy", composeForm);

  const composedPreviewCanvas = useMemo(() => {
    for (const id of [
      watchedBodyId,
      watchedOpeningId,
      watchedEndingId,
      watchedCoverId,
    ]) {
      if (!id) continue;
      const frag = fragmentById.get(id);
      const label = formatCanvas(frag?.metadata);
      if (label) return label;
    }
    return "默认竖屏 9:16 (1080×1920)";
  }, [
    watchedBodyId,
    watchedOpeningId,
    watchedEndingId,
    watchedCoverId,
    fragmentById,
  ]);

  const openUploadOrEdit = (
    target: FrameCraftCloudPackage | "upload-pack" | "upload-fragment",
  ) => {
    editForm.resetFields();
    if (target === "upload-pack" || target === "upload-fragment") {
      editForm.setFieldsValue({ published: true });
    } else {
      editForm.setFieldsValue({
        name: target.name,
        description: target.description,
        published: target.published,
      });
    }
    setQueue([]);
    setError("");
    setEditing(target);
  };

  const openComposer = (basePack?: FrameCraftCloudPackage) => {
    composeForm.resetFields();
    setComposeError("");
    if (basePack?.metadata?.composedFrom) {
      const from = basePack.metadata.composedFrom;
      const pickIfEnabled = (role: FragmentKind) => {
        const ref = from[role];
        if (!ref?.id) return undefined;
        const found = fragmentById.get(ref.id);
        return found?.published ? found.id : undefined;
      };
      composeForm.setFieldsValue({
        name: basePack.name,
        version: bumpPatchVersion(basePack.version),
        description: basePack.description || "",
        published: true,
        cover: pickIfEnabled("cover"),
        opening: pickIfEnabled("opening"),
        body: pickIfEnabled("body"),
        ending: pickIfEnabled("ending"),
        copy: pickIfEnabled("copy"),
      });
      setComposeSourceName(`${basePack.name} v${basePack.version}`);
    } else {
      composeForm.setFieldsValue({
        name: "",
        version: "1.0.0",
        description: "",
        published: true,
        cover: enabledFragmentsByKind.cover[0]?.id,
        body: enabledFragmentsByKind.body[0]?.id,
      });
      setComposeSourceName("");
    }
    setComposing(true);
  };

  const pendingUploads = queue.filter(
    (entry) => entry.status === "pending" || entry.status === "failed",
  );
  const uploadFinished =
    queue.length > 0 &&
    queue.every(
      (entry) => entry.status === "success" || entry.status === "duplicate",
    );

  const updateUpload = (
    uid: string,
    status: UploadEntry["status"],
    detail?: string,
  ) => {
    setQueue((entries) =>
      entries.map((entry) =>
        entry.uid === uid ? { ...entry, status, detail } : entry,
      ),
    );
  };

  function setPreviewFile(
    uid: string,
    name: "cover.jpg" | "caption.jpg" | "sample.mp4",
    file?: File,
  ) {
    setQueue((entries) =>
      entries.map((entry) => {
        if (entry.uid !== uid) return entry;
        const previews = { ...entry.previews };
        if (file) previews[name] = file;
        else delete previews[name];
        return { ...entry, previews };
      }),
    );
  }

  const uploadTemplates = async (values: EditFormFields) => {
    const results = new Map<string, { id: string; duplicate?: boolean }>();
    setQueue((entries) =>
      entries.map((entry) =>
        entry.status === "failed"
          ? { ...entry, status: "pending", detail: undefined }
          : entry,
      ),
    );
    for (const { uid, file, previews } of pendingUploads) {
      if (!mounted.current) return;
      updateUpload(uid, "uploading");
      const body = new FormData();
      body.set("package", file, file.name);
      for (const [name, attachment] of Object.entries(previews ?? {}))
        body.set(name, attachment, attachment.name);
      if (queue.length === 1 && values.name?.trim())
        body.set("name", values.name.trim());
      if (values.description?.trim())
        body.set("description", values.description.trim());
      body.set("published", String(values.published !== false));
      try {
        const result = await serviceRequest<{
          id: string;
          duplicate?: boolean;
        }>("/v1/admin/framecraft/upload", body, "POST");
        results.set(uid, result);
        updateUpload(uid, result.duplicate ? "duplicate" : "success");
      } catch (err) {
        updateUpload(
          uid,
          "failed",
          err instanceof Error ? err.message : "上传失败，请重试",
        );
      }
    }
    if (!mounted.current || !results.size) return;
    const refreshed = await list.refetch();
    if (!mounted.current) return;
    const catalog = new Map(
      refreshed.data?.map((item) => [item.id, item.kind]),
    );
    if (queue.length === 1) {
      const result = results.get(queue[0].uid)!;
      const kind = catalog.get(result.id);
      if (kind && !result.duplicate)
        setView(kind === "pack" ? "packs" : "fragments");
      message.success(
        result.duplicate
          ? "云端已存在相同内容的模板文件"
          : kind === "pack" || (!kind && editing === "upload-pack")
            ? "已上传至成套全流程模板"
            : "已上传至片段模板库",
      );
      setEditing(null);
      return;
    }
    setQueue((entries) =>
      entries.map((entry) => {
        const result = results.get(entry.uid);
        const kind = result && catalog.get(result.id);
        return kind ? { ...entry, detail: KIND_LABELS[kind] } : entry;
      }),
    );
  };

  const handleSaveUploadOrEdit = async (values: EditFormFields) => {
    if (!editing || changing.current) return;
    setError("");
    const isUpload = editing === "upload-pack" || editing === "upload-fragment";
    if (isUpload && !queue.length) {
      setError(
        editing === "upload-pack"
          ? "请选择完整的 FrameCraft 成套模板 .zip 文件"
          : "请选择要上传的片段模板（.yaml / .yml / .zip）",
      );
      return;
    }
    changing.current = true;
    setBusy(true);
    try {
      if (isUpload) {
        await uploadTemplates(values);
        return;
      } else {
        await serviceRequest("/v1/admin/framecraft/update", {
          id: editing.id,
          name: values.name?.trim() || editing.name,
          description: values.description?.trim() || "",
          published: Boolean(values.published),
          revision: editing.revision,
        });
        message.success(
          editing.kind === "pack" ? "成套模板信息已更新" : "片段模板信息已更新",
        );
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

  const handleComposeSubmit = async (values: ComposeFormFields) => {
    if (changing.current) return;
    setComposeError("");
    if (!values.cover || !values.body) {
      setComposeError("请至少选择封面片段和中段片段");
      return;
    }
    const parts: Record<string, string> = {
      cover: values.cover,
      body: values.body,
    };
    if (values.opening) parts.opening = values.opening;
    if (values.ending) parts.ending = values.ending;
    if (values.copy) parts.copy = values.copy;

    changing.current = true;
    setComposeBusy(true);
    try {
      const res = await serviceRequest<{
        id: string;
        duplicate?: boolean;
        published?: boolean;
        name?: string;
        version?: string;
      }>("/v1/admin/framecraft/compose", {
        name: values.name.trim(),
        version: (values.version || "1.0.0").trim(),
        description: (values.description || "").trim(),
        published: Boolean(values.published),
        parts,
      });
      message.success(
        res.duplicate
          ? "已存在完全一致的成套模板组合（已复用原模板包）"
          : res.published
            ? `成套模板「${res.name || values.name.trim()}」已组合并上架给用户`
            : `成套模板「${res.name || values.name.trim()}」已组合保存为未上架草稿`,
      );
      setComposing(false);
      setView("packs");
      await list.refetch();
    } catch (err) {
      setComposeError(err instanceof Error ? err.message : "组合模板失败");
    } finally {
      changing.current = false;
      setComposeBusy(false);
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
      if (row.kind === "pack") {
        message.success(
          !row.published
            ? "成套模板已上架（桌面端用户立即可见）"
            : "成套模板已下架",
        );
      } else {
        message.success(
          !row.published ? "片段已启用（可在组合模板时选用）" : "片段已停用",
        );
      }
      await list.refetch();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "更新状态失败");
    } finally {
      changing.current = false;
    }
  };

  const deletePackage = async (row: FrameCraftCloudPackage) => {
    if (changing.current) return;
    changing.current = true;
    try {
      const result = await serviceRequest<{ cleanupPending: boolean }>(
        "/v1/admin/framecraft/delete",
        { id: row.id, revision: row.revision },
      );
      if (result.cleanupPending) {
        message.warning("模板已移除，后台将重试清理 OSS 文件");
      } else {
        message.success(`已删除「${row.name}」`);
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : "删除失败");
    } finally {
      changing.current = false;
      await list.refetch();
    }
  };

  const deleteAction = (row: FrameCraftCloudPackage) => (
    <Popconfirm
      title={`永久删除「${row.name}」？`}
      description={
        row.kind === "pack"
          ? "将删除整包文件。桌面端将无法下载此版本或用它重做任务。"
          : "将删除片段文件。已用它生成的成套模板仍可正常使用。"
      }
      okText="永久删除"
      okButtonProps={{ danger: true }}
      cancelText="取消"
      onConfirm={() => deletePackage(row)}
    >
      <Button type="link" size="small" danger>
        删除
      </Button>
    </Popconfirm>
  );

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
      message.error(err instanceof Error ? err.message : "下载模板文件失败");
    }
  };

  const visibleRows = useMemo(() => {
    const source = view === "packs" ? packs : fragments;
    const q = search.trim().toLowerCase();
    return source.filter((item) => {
      if (statusFilter === "published" && !item.published) return false;
      if (statusFilter === "unpublished" && item.published) return false;
      if (
        view === "fragments" &&
        kindFilter !== "all" &&
        item.kind !== kindFilter
      )
        return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.templateKey.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [view, packs, fragments, search, statusFilter, kindFilter]);

  const publishedPackCount = useMemo(
    () => packs.filter((p) => p.published).length,
    [packs],
  );
  const canCompose =
    enabledFragmentsByKind.cover.length > 0 &&
    enabledFragmentsByKind.body.length > 0;

  const renderPackComposition = (row: FrameCraftCloudPackage) => {
    const from = row.metadata?.composedFrom;
    if (from && Object.keys(from).length > 0) {
      return (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {FRAGMENT_KINDS.map((role) => {
            const ref = from[role];
            if (!ref) {
              if (role === "opening") {
                return (
                  <Tag key={role} style={{ margin: 0 }}>
                    开头：无片头（纯口播）
                  </Tag>
                );
              }
              if (role === "ending") {
                return (
                  <Tag key={role} style={{ margin: 0 }}>
                    结尾：无独立片尾
                  </Tag>
                );
              }
              if (role === "copy") {
                return (
                  <Tag key={role} style={{ margin: 0 }}>
                    文案：沿用片段规则
                  </Tag>
                );
              }
              return null;
            }
            return (
              <Tag key={role} color={KIND_COLORS[role]} style={{ margin: 0 }}>
                {SHORT_ROLE_LABELS[role]}：{ref.name}
                {ref.version ? ` v${ref.version}` : ""}
              </Tag>
            );
          })}
        </div>
      );
    }
    const parts = row.metadata?.parts || {};
    return (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        <Tag
          color={hasRealPart(parts.cover) ? "blue" : "default"}
          style={{ margin: 0 }}
        >
          {hasRealPart(parts.cover) ? "含封面" : "无封面"}
        </Tag>
        <Tag
          color={hasRealPart(parts.opening) ? "orange" : "default"}
          style={{ margin: 0 }}
        >
          {hasRealPart(parts.opening) ? "真人开场" : "无片头（纯口播）"}
        </Tag>
        <Tag color="purple" style={{ margin: 0 }}>
          含中段
        </Tag>
        {hasRealPart(parts.ending) && (
          <Tag color="cyan" style={{ margin: 0 }}>
            含结尾
          </Tag>
        )}
        {hasRealPart(parts.copy) && (
          <Tag color="geekblue" style={{ margin: 0 }}>
            含文案
          </Tag>
        )}
      </div>
    );
  };

  const renderSlotSelect = (
    role: FragmentKind,
    label: string,
    required: boolean,
    placeholder: string,
  ) => {
    const items = enabledFragmentsByKind[role];
    return (
      <Form.Item
        name={role}
        label={
          <Space size={6}>
            <Tag color={KIND_COLORS[role]} style={{ margin: 0 }}>
              {SHORT_ROLE_LABELS[role]}
            </Tag>
            <span>{label}</span>
          </Space>
        }
        rules={required ? [{ required: true, message: `请选择${label}` }] : []}
        extra={
          required && items.length === 0
            ? `暂无已启用的${label}，请先切到「片段模板库」上传并启用。`
            : undefined
        }
      >
        <Select
          allowClear={!required}
          showSearch
          optionFilterProp="label"
          placeholder={placeholder}
          notFoundContent={
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={`暂无已启用的${label}`}
            />
          }
          options={items.map((item) => {
            const canvas = formatCanvas(item.metadata);
            return {
              value: item.id,
              label: `${item.name} (v${item.version}${canvas ? ` · ${canvas}` : ""})`,
            };
          })}
        />
      </Form.Item>
    );
  };

  const editingIsUpload =
    editing === "upload-pack" || editing === "upload-fragment";
  const editingIsFragment =
    editing === "upload-fragment" ||
    (typeof editing === "object" &&
      editing !== null &&
      editing.kind !== "pack");

  return (
    <section
      className="admin-panel admin-table-panel"
      style={{ display: "grid", gap: 16 }}
    >
      <div
        className="admin-section-heading"
        style={{ marginBottom: 0, alignItems: "flex-start" }}
      >
        <div>
          <h2 style={{ margin: 0 }}>
            {view === "packs"
              ? "成套全流程模板（用户可见）"
              : "片段模板库（管理员内部素材）"}
          </h2>
          <p className="admin-secondary" style={{ margin: "4px 0 0" }}>
            {view === "packs"
              ? `桌面端用户只能看到此处已上架的成套模板（当前已上架 ${publishedPackCount} 套）。由管理员从片段库组合打包，或直接上传完整 .zip 整包。`
              : "单个环节的片段模板（封面 / 开头 / 中段 / 结尾 / 文案）仅在此维护，不会直接下发给用户；启用后可在「成套全流程模板」中自由组合。"}
          </p>
        </div>
        <Space wrap>
          {view === "packs" ? (
            <>
              <Button
                icon={<UploadCloud size={15} />}
                onClick={() => openUploadOrEdit("upload-pack")}
              >
                直接上传整套 .zip
              </Button>
              <Button
                type="primary"
                icon={<Layers size={15} />}
                onClick={() => openComposer()}
              >
                组合新成套模板
              </Button>
            </>
          ) : (
            <Button
              type="primary"
              icon={<Plus size={15} />}
              onClick={() => openUploadOrEdit("upload-fragment")}
            >
              上传片段模板 (.yaml / .zip)
            </Button>
          )}
        </Space>
      </div>

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <Segmented
          value={view}
          onChange={(val) => {
            setView(val as "packs" | "fragments");
            setSearch("");
            setStatusFilter("all");
            setKindFilter("all");
          }}
          options={[
            {
              value: "packs",
              label: (
                <Space size={6}>
                  <Package size={14} />
                  <span>成套全流程模板 ({packs.length})</span>
                </Space>
              ),
            },
            {
              value: "fragments",
              label: (
                <Space size={6}>
                  <Puzzle size={14} />
                  <span>片段模板库 ({fragments.length})</span>
                </Space>
              ),
            },
          ]}
        />

        <Space wrap>
          <Input.Search
            allowClear
            placeholder={
              view === "packs"
                ? "搜索成套模板名称或标识…"
                : "搜索片段名称或标识…"
            }
            style={{ width: 240 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {view === "fragments" && (
            <Select
              style={{ width: 130 }}
              value={kindFilter}
              onChange={(val) => setKindFilter(val as "all" | FragmentKind)}
              options={[
                { value: "all", label: "全部环节" },
                ...FRAGMENT_KINDS.map((k) => ({
                  value: k,
                  label: KIND_LABELS[k],
                })),
              ]}
            />
          )}
          <Select
            style={{ width: 130 }}
            value={statusFilter}
            onChange={setStatusFilter}
            options={
              view === "packs"
                ? [
                    { value: "all", label: "全部状态" },
                    { value: "published", label: "已上架" },
                    { value: "unpublished", label: "未上架" },
                  ]
                : [
                    { value: "all", label: "全部状态" },
                    { value: "published", label: "已启用" },
                    { value: "unpublished", label: "已停用" },
                  ]
            }
          />
          <Button
            icon={<RefreshCw size={14} />}
            loading={list.isFetching}
            onClick={() => void list.refetch()}
          >
            刷新
          </Button>
        </Space>
      </div>

      {view === "packs" && !canCompose && !list.isPending && (
        <Alert
          type="info"
          showIcon
          title="如需从零组合新模板，请先准备封面与中段片段"
          description="目前片段库中至少需要各 1 个已启用的「封面片段」和「中段片段」，也可以直接点击右上角上传完整的 .zip 模板包。"
          action={
            <Button size="small" onClick={() => setView("fragments")}>
              前往片段模板库
            </Button>
          }
        />
      )}

      {list.error && (
        <Alert
          type="error"
          showIcon
          title="读取云端模板数据失败"
          description={list.error.message}
        />
      )}

      {view === "packs" ? (
        <Table<FrameCraftCloudPackage>
          rowKey="id"
          loading={list.isPending}
          dataSource={visibleRows}
          locale={{
            emptyText: (
              <Empty description="暂无成套全流程模板，可点击右上角「组合新成套模板」或直接上传 .zip 整包" />
            ),
          }}
          columns={[
            {
              title: "成套模板",
              dataIndex: "name",
              width: 280,
              render: (name: string, row) => {
                const canvas = formatCanvas(row.metadata);
                const composed = row.metadata?.source === "composed";
                return (
                  <div style={{ display: "grid", gap: 4 }}>
                    <Space size={6} wrap>
                      <Package size={14} />
                      <strong>{name}</strong>
                      <Tag color={composed ? "green" : "default"}>
                        {composed ? "后台组合" : "整包上传"}
                      </Tag>
                    </Space>
                    <span style={{ fontSize: 12, color: "#64748b" }}>
                      {row.templateKey}
                      {canvas ? ` · ${canvas}` : ""}
                    </span>
                    {!!row.metadata?.previews?.length && (
                      <span style={{ fontSize: 12, color: "#64748b" }}>
                        随包样板 ·{" "}
                        {[
                          ["cover.jpg", "封面"],
                          ["caption.jpg", "字幕"],
                          ["sample.mp4", "视频"],
                        ]
                          .filter(([file]) =>
                            row.metadata?.previews?.includes(file),
                          )
                          .map(([, label]) => label)
                          .join("、")}
                      </span>
                    )}
                    {row.description && (
                      <span style={{ fontSize: 12, color: "#475569" }}>
                        {row.description}
                      </span>
                    )}
                  </div>
                );
              },
            },
            {
              title: "全流程组成",
              key: "composition",
              render: (_: unknown, row) => renderPackComposition(row),
            },
            {
              title: "文件与大小",
              width: 170,
              render: (_: unknown, row) => (
                <div style={{ fontSize: 12 }}>
                  <div>{row.filename}</div>
                  <div style={{ color: "#64748b" }}>
                    {formatSize(row.bytes)} · v{row.version}
                  </div>
                </div>
              ),
            },
            {
              title: "用户端状态",
              dataIndex: "published",
              width: 110,
              render: (pub: boolean) => (
                <Tag color={pub ? "success" : "default"}>
                  {pub ? "已上架" : "已下架"}
                </Tag>
              ),
            },
            {
              title: "操作",
              width: 250,
              render: (_: unknown, row) => (
                <Space size={4} wrap>
                  {row.metadata?.composedFrom && (
                    <Button
                      type="link"
                      size="small"
                      icon={<CopyPlus size={13} />}
                      onClick={() => openComposer(row)}
                    >
                      重新组合
                    </Button>
                  )}
                  <Button
                    type="link"
                    size="small"
                    onClick={() => openUploadOrEdit(row)}
                  >
                    编辑
                  </Button>
                  <Popconfirm
                    title={
                      row.published
                        ? "下架后，桌面端新任务无法选择此成套模板，历史任务也无法使用此模板重做。确认下架？"
                        : "确认上架给温度家桌面端用户使用？"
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
                  {deleteAction(row)}
                </Space>
              ),
            },
          ]}
        />
      ) : (
        <Table<FrameCraftCloudPackage>
          rowKey="id"
          loading={list.isPending}
          dataSource={visibleRows}
          locale={{
            emptyText: (
              <Empty description="暂无片段模板，点击右上角上传封面、开头、中段、结尾或文案片段" />
            ),
          }}
          columns={[
            {
              title: "片段名称",
              dataIndex: "name",
              render: (name: string, row) => {
                const canvas = formatCanvas(row.metadata);
                return (
                  <div style={{ display: "grid", gap: 4 }}>
                    <Space size={6} wrap>
                      <Puzzle size={14} />
                      <strong>{name}</strong>
                      <Tag color={KIND_COLORS[row.kind] || "default"}>
                        {KIND_LABELS[row.kind] || row.kind}
                      </Tag>
                    </Space>
                    <span style={{ fontSize: 12, color: "#64748b" }}>
                      {row.templateKey}
                      {canvas ? ` · ${canvas}` : ""}
                    </span>
                    {row.description && (
                      <span style={{ fontSize: 12, color: "#475569" }}>
                        {row.description}
                      </span>
                    )}
                  </div>
                );
              },
            },
            {
              title: "文件与大小",
              width: 180,
              render: (_: unknown, row) => (
                <div style={{ fontSize: 12 }}>
                  <div>{row.filename}</div>
                  <div style={{ color: "#64748b" }}>
                    {formatSize(row.bytes)} · v{row.version}
                  </div>
                </div>
              ),
            },
            {
              title: "被组合引用",
              dataIndex: "usedByCount",
              width: 130,
              render: (count?: number) =>
                count && count > 0 ? (
                  <Tag color="blue">已用于 {count} 套模板</Tag>
                ) : (
                  <span style={{ fontSize: 12, color: "#94a3b8" }}>
                    暂未被组合
                  </span>
                ),
            },
            {
              title: "内部状态",
              dataIndex: "published",
              width: 120,
              render: (pub: boolean) => (
                <Tag color={pub ? "success" : "default"}>
                  {pub ? "已启用" : "已停用"}
                </Tag>
              ),
            },
            {
              title: "操作",
              width: 210,
              render: (_: unknown, row) => (
                <Space size={4} wrap>
                  <Button
                    type="link"
                    size="small"
                    onClick={() => openUploadOrEdit(row)}
                  >
                    编辑
                  </Button>
                  <Popconfirm
                    title={
                      row.published
                        ? "停用后，新建组合模板时无法再选用此片段（不影响已生成的成套模板）。确认停用？"
                        : "启用后，可在组合新成套模板时选用此片段。确认启用？"
                    }
                    onConfirm={() => void togglePublish(row)}
                  >
                    <Button type="link" size="small">
                      {row.published ? "停用" : "启用"}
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
                  {deleteAction(row)}
                </Space>
              ),
            },
          ]}
        />
      )}

      {/* 组合新成套模板弹窗 */}
      <Modal
        open={composing}
        title={
          composeSourceName
            ? `重新组合新版本 · 基于「${composeSourceName}」`
            : "组合新成套全流程模板"
        }
        width={720}
        onCancel={() => !composeBusy && setComposing(false)}
        onOk={() => composeForm.submit()}
        confirmLoading={composeBusy}
        okText="打包生成成套模板"
        cancelText="取消"
        destroyOnHidden
      >
        {composeError && (
          <Alert
            type="error"
            showIcon
            title={composeError}
            style={{ marginBottom: 14 }}
          />
        )}

        {/* 实时全流程预览条 */}
        <div
          style={{
            padding: "12px 14px",
            borderRadius: 8,
            background: "rgba(15, 23, 42, 0.035)",
            border: "1px solid rgba(15, 23, 42, 0.08)",
            marginBottom: 16,
            display: "grid",
            gap: 8,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              fontSize: 12,
            }}
          >
            <strong>组装后全流程预览</strong>
            <span style={{ color: "#64748b" }}>
              识别画幅：{composedPreviewCanvas} ·{" "}
              {watchedOpeningId ? "真人开场模式" : "纯口播无片头模式"}
            </span>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Tag
              color={watchedCoverId ? "blue" : "error"}
              style={{ margin: 0 }}
            >
              封面：
              {watchedCoverId
                ? fragmentById.get(watchedCoverId)?.name || "已选"
                : "待选择（必选）"}
            </Tag>
            <ArrowRight size={13} color="#94a3b8" />
            <Tag
              color={watchedOpeningId ? "orange" : "default"}
              style={{ margin: 0 }}
            >
              开头：
              {watchedOpeningId
                ? fragmentById.get(watchedOpeningId)?.name || "已选"
                : "无片头（内置空白）"}
            </Tag>
            <ArrowRight size={13} color="#94a3b8" />
            <Tag
              color={watchedBodyId ? "purple" : "error"}
              style={{ margin: 0 }}
            >
              中段：
              {watchedBodyId
                ? fragmentById.get(watchedBodyId)?.name || "已选"
                : "待选择（必选）"}
            </Tag>
            <ArrowRight size={13} color="#94a3b8" />
            <Tag
              color={watchedEndingId ? "cyan" : "default"}
              style={{ margin: 0 }}
            >
              结尾：
              {watchedEndingId
                ? fragmentById.get(watchedEndingId)?.name || "已选"
                : "无结尾（内置空白）"}
            </Tag>
            <Tag
              color={watchedCopyId ? "geekblue" : "default"}
              style={{ margin: "0 0 0 6px" }}
            >
              文案：
              {watchedCopyId
                ? fragmentById.get(watchedCopyId)?.name || "已选"
                : "沿用片段内嵌规则"}
            </Tag>
          </div>
        </div>

        <Form
          form={composeForm}
          layout="vertical"
          onFinish={(v) => void handleComposeSubmit(v)}
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "0 14px",
            }}
          >
            {renderSlotSelect(
              "cover",
              "封面片段（必选）",
              true,
              "请选择封面片段",
            )}
            {renderSlotSelect(
              "body",
              "中段片段（必选）",
              true,
              "请选择中段片段",
            )}
            {renderSlotSelect(
              "opening",
              "开头片段（可选）",
              false,
              "不选则默认纯口播无片头",
            )}
            {renderSlotSelect(
              "ending",
              "结尾片段（可选）",
              false,
              "不选则默认无独立片尾",
            )}
          </div>
          {renderSlotSelect(
            "copy",
            "独立文案片段（可选）",
            false,
            "不选则自动沿用各阶段片段内嵌文案规则",
          )}

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "2fr 1fr",
              gap: "0 14px",
            }}
          >
            <Form.Item
              name="name"
              label="成套模板名称（用户可见）"
              rules={[
                { required: true, whitespace: true, message: "请输入模板名称" },
                { max: 120, message: "名称不能超过 120 字" },
              ]}
            >
              <Input
                maxLength={120}
                placeholder="例如：短视频带看 · 经纪人开场"
              />
            </Form.Item>
            <Form.Item
              name="version"
              label="版本号"
              rules={[
                { required: true, message: "请输入版本号" },
                {
                  pattern: SEMVER_PATTERN,
                  message: "须为三段数字，如 1.0.0",
                },
              ]}
            >
              <Input maxLength={20} placeholder="1.0.0" />
            </Form.Item>
          </div>

          <Form.Item name="description" label="模板使用说明（用户可见，可选）">
            <Input.TextArea
              rows={2}
              maxLength={500}
              placeholder="简述适合的房源类型、画幅风格或开场提示"
            />
          </Form.Item>

          <Form.Item
            name="published"
            label="生成后立即上架给桌面端用户使用"
            valuePropName="checked"
          >
            <Switch checkedChildren="立即上架" unCheckedChildren="暂不上架" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 上传 / 编辑信息弹窗 */}
      <Modal
        open={Boolean(editing)}
        title={
          editing === "upload-pack"
            ? "直接上传成套模板包 (.zip)"
            : editing === "upload-fragment"
              ? "上传片段模板 (.yaml / .zip)"
              : editingIsFragment
                ? "编辑片段模板信息"
                : "编辑成套模板信息"
        }
        onCancel={() => !busy && setEditing(null)}
        onOk={() =>
          editingIsUpload && uploadFinished
            ? setEditing(null)
            : editForm.submit()
        }
        confirmLoading={busy}
        okText={
          !editingIsUpload
            ? "保存"
            : uploadFinished
              ? "完成"
              : pendingUploads.some((item) => item.status === "failed")
                ? "上传剩余文件"
                : "上传"
        }
        cancelButtonProps={{ disabled: busy }}
        afterClose={() => setQueue([])}
        closable={!busy}
        cancelText="取消"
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
          form={editForm}
          disabled={busy}
          layout="vertical"
          onFinish={(v) => void handleSaveUploadOrEdit(v)}
        >
          {editingIsUpload && (
            <Form.Item
              label={
                editing === "upload-pack"
                  ? "成套模板文件（.zip）"
                  : "片段模板文件（.yaml / .yml / .zip）"
              }
              required
            >
              <Upload.Dragger
                accept={editing === "upload-pack" ? ".zip" : ".yaml,.yml,.zip"}
                multiple
                disabled={busy}
                showUploadList={false}
                fileList={[]}
                beforeUpload={(file) => {
                  if (changing.current) return Upload.LIST_IGNORE;
                  if (file.size > 50 * 1024 * 1024) {
                    message.error(`${file.name} 超过单文件 50 MB 限制`);
                    return Upload.LIST_IGNORE;
                  }
                  const allowed =
                    editing === "upload-pack" ? /\.zip$/i : /\.(zip|ya?ml)$/i;
                  if (!allowed.test(file.name)) {
                    message.error(`${file.name} 的文件格式不适用于当前入口`);
                    return Upload.LIST_IGNORE;
                  }
                  setQueue((entries) => [
                    ...entries,
                    { uid: file.uid, file, status: "pending" },
                  ]);
                  setError("");
                  return Upload.LIST_IGNORE;
                }}
              >
                <p style={{ marginBottom: 6 }}>
                  <UploadCloud size={26} />
                </p>
                <p style={{ margin: 0, fontWeight: 600 }}>
                  {editing === "upload-pack"
                    ? "选择或拖入多个 .zip 整包，按列表顺序上传"
                    : "选择或拖入多个片段文件，按列表顺序上传"}
                </p>
                <p
                  style={{ margin: "4px 0 0", fontSize: 12, color: "#64748b" }}
                >
                  {editing === "upload-pack"
                    ? "每套模板连同样板最多 50 MB。可在下方逐套添加样板，也可直接上传已含 previews/ 附件的 ZIP。"
                    : "单文件不超过 50 MB，仅保存在管理员片段库，不会直接暴露给用户"}
                </p>
              </Upload.Dragger>
              {busy && queue.length > 1 && (
                <div role="status">
                  已处理{" "}
                  {
                    queue.filter(
                      (entry) =>
                        entry.status !== "pending" &&
                        entry.status !== "uploading",
                    ).length
                  }{" "}
                  / {queue.length} 个文件
                </div>
              )}
              {queue.length > 0 && (
                <ol
                  aria-label="模板上传队列"
                  style={{ maxHeight: 240, overflowY: "auto", paddingLeft: 28 }}
                >
                  {queue.map((entry) => (
                    <li
                      key={entry.uid}
                      style={{ paddingBlock: 3, overflowWrap: "anywhere" }}
                    >
                      {entry.file.name}{" "}
                      <Tag
                        color={
                          entry.status === "failed"
                            ? "red"
                            : entry.status === "uploading"
                              ? "blue"
                              : undefined
                        }
                      >
                        {uploadLabels[entry.status]}
                      </Tag>
                      {entry.detail && <span>{entry.detail}</span>}
                      {editing === "upload-pack" &&
                        (entry.status === "pending" ||
                          entry.status === "failed") && (
                          <details>
                            <summary style={{ cursor: "pointer" }}>
                              随包上传样板（可选）
                            </summary>
                            {(
                              [
                                ["cover.jpg", "封面样板", "image/jpeg"],
                                ["caption.jpg", "字幕样板", "image/jpeg"],
                                ["sample.mp4", "样片视频", "video/mp4"],
                              ] as const
                            ).map(([name, label, accept]) => (
                              <div
                                key={name}
                                style={{ display: "block", paddingBlock: 3 }}
                              >
                                <label>
                                  {label}{" "}
                                  {!entry.previews?.[name] && (
                                    <input
                                      type="file"
                                      accept={accept}
                                      disabled={busy}
                                      onChange={(event) => {
                                        const selected =
                                          event.currentTarget.files?.[0];
                                        if (
                                          selected &&
                                          selected.size > 50 * 1024 * 1024
                                        ) {
                                          message.error(
                                            "每套模板连同样板最多 50 MB",
                                          );
                                          event.currentTarget.value = "";
                                          return;
                                        }
                                        if (selected)
                                          setPreviewFile(
                                            entry.uid,
                                            name,
                                            selected,
                                          );
                                      }}
                                    />
                                  )}
                                </label>
                                {entry.previews?.[name] && (
                                  <Button
                                    type="link"
                                    size="small"
                                    onClick={() =>
                                      setPreviewFile(entry.uid, name)
                                    }
                                  >
                                    移除 {entry.previews[name]?.name}
                                  </Button>
                                )}
                              </div>
                            ))}
                          </details>
                        )}
                      {!busy &&
                        (entry.status === "pending" ||
                          entry.status === "failed") && (
                          <Button
                            size="small"
                            type="link"
                            onClick={() =>
                              setQueue((entries) =>
                                entries.filter(
                                  (item) => item.uid !== entry.uid,
                                ),
                              )
                            }
                          >
                            移除
                          </Button>
                        )}
                    </li>
                  ))}
                </ol>
              )}
            </Form.Item>
          )}
          {(!editingIsUpload || queue.length < 2) && (
            <Form.Item
              preserve={false}
              name="name"
              label="显示名称"
              extra={
                editingIsUpload
                  ? "留空则自动读取模板文件内定义的名称"
                  : undefined
              }
            >
              <Input
                maxLength={120}
                placeholder={
                  editingIsFragment
                    ? "例如：竖屏三行房源封面"
                    : "例如：短视频带看 · 经纪人开场"
                }
              />
            </Form.Item>
          )}
          <Form.Item
            name="description"
            label={
              editingIsUpload && queue.length > 1
                ? "模板说明（应用到本批文件）"
                : "模板说明"
            }
          >
            <Input.TextArea
              rows={3}
              maxLength={500}
              placeholder={
                editingIsFragment
                  ? "备注片段用途、画幅或适用场景（仅管理员可见）"
                  : "简述适用场景、画幅比例或使用提示（桌面端用户可见）"
              }
            />
          </Form.Item>
          <Form.Item
            name="published"
            label={
              editingIsFragment
                ? "启用状态（启用后可在组合模板时选用）"
                : "上架状态（上架后桌面端用户可见）"
            }
            valuePropName="checked"
          >
            <Switch
              checkedChildren={editingIsFragment ? "启用" : "上架"}
              unCheckedChildren={editingIsFragment ? "停用" : "下架"}
            />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
