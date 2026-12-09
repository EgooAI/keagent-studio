import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Segmented,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, BookOpen, Plus, RefreshCw } from "lucide-react";
import { serviceRequest } from "@keagent/api-client";
import type { Resource, ResourceType, VideoMode } from "@keagent/shared-types";
import type {
  ProductionTemplatePreview,
  ProductionTemplateRecipe,
  CatalogTemplate,
  CoverTemplate,
  TemplateBundle,
} from "@keagent/shared-types";
import {
  defaultProduction,
  ProductionTemplateEditor,
  ProductionPreview,
  ProductionTemplateRules,
} from "./ProductionTemplateEditor";
import {
  BundleEditor,
  CatalogNav,
  CatalogRules,
  CatalogSummary,
  CoverEditor,
  catalogSections,
  defaultCover,
  type CatalogSection,
} from "./TemplateCatalog";
import {
  listPagination,
  useAdminAction,
  useAdminList,
  useAdminParams,
} from "./admin-api";
import AdminFrameCraft from "./AdminFrameCraft";

export const resourceTypeLabels: Record<
  ResourceType | CatalogTemplate["kind"],
  string
> = {
  bundle: "推荐搭配",
  edit: "剪辑模板",
  script: "文案模板",
  video: "视频模板",
  style: "风格模板",
  cover: "封面模板",
  subtitle: "字幕模板",
  prompt: "文案提示词模板",
};
const modeLabels: Record<VideoMode, string> = {
  voiceover: "纯口播",
  avatar: "经纪人露脸",
};
type TemplateMetadata = Pick<
  Resource,
  "name" | "description" | "category" | "version"
>;
type Values = TemplateMetadata & Pick<Resource, "production" | "definition">;
type FormValues = TemplateMetadata & {
  production: ProductionTemplateRecipe;
  cover: CoverTemplate;
  parts: TemplateBundle["parts"];
};
const catalogTypes = {
  bundle: "video",
  edit: "style",
  cover: "cover",
  script: "prompt",
} as const;
const resourceState = (r: Resource) =>
  r.published ? "已上架" : r.publishedOnce ? "已下架" : "草稿";
const isLocked = (r: Resource) => r.published || !!r.publishedOnce;

export default function ResourcesPanel() {
  const { modal } = App.useApp();
  const { params, setParams } = useAdminParams();
  const tab = params.get("catalog");
  const templateId = params.get("templateId");
  const isLegacyMode =
    Boolean(templateId) || Boolean(tab && Object.hasOwn(catalogSections, tab));
  const section: CatalogSection =
    tab && Object.hasOwn(catalogSections, tab)
      ? (tab as CatalogSection)
      : "bundle";
  const legacy = section === "legacy";
  const sectionInfo = catalogSections[section];
  const createLabel = legacy ? "新建模板草稿" : "新建" + sectionInfo.label;
  const query = useAdminList("resources", legacy ? undefined : section);
  const { busy, run } = useAdminAction();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [preview, setPreview] = useState<ProductionTemplatePreview>();
  const [creating, setCreating] = useState<Resource | true>();
  const [dirty, setDirty] = useState(false);
  const versionId = params.get("versionId");
  const updating = params.get("update") === "1";
  const history = useQuery({
    queryKey: ["admin", "resource-versions", templateId],
    enabled: !!templateId,
    queryFn: () =>
      serviceRequest<Resource[]>(
        `/v1/admin/resources/versions?id=${encodeURIComponent(templateId!)}`,
      ),
  });
  const versions = history.data || [];
  const enabled = versions.filter((version) => version.published);
  const draft = updating && versions.find((version) => !isLocked(version));
  const selected =
    draft ||
    versions.find((version) => version.id === (versionId || templateId)) ||
    versions[0];
  const newVersion = updating && !!selected && isLocked(selected);
  const readOnly = !!selected && isLocked(selected) && !newVersion;

  function navigateEditor(patch: Record<string, string | undefined>) {
    const navigate = () => {
      setDirty(false);
      setParams(patch, false);
    };
    if (dirty) {
      modal.confirm({
        title: "放弃未保存的更改？",
        okText: "放弃更改",
        cancelText: "继续编辑",
        onOk: navigate,
      });
    } else navigate();
  }
  function openEditor(resource: Resource, update = false) {
    navigateEditor({
      templateId: resource.id,
      versionId: undefined,
      update: update ? "1" : undefined,
    });
  }
  async function save(
    values: Values,
    source?: Resource,
    createVersion = false,
  ) {
    let savedId: string | undefined;
    const saved = await run(async () => {
      const result = await serviceRequest<{ id: string }>(
        "/v1/admin/resources",
        {
          ...values,
          type: values.definition
            ? catalogTypes[values.definition.kind]
            : "video",
          ...(values.production
            ? { compatibleModes: [values.production.config.videoMode] }
            : {}),
          ...(source && !createVersion
            ? { id: source.id }
            : { versionOf: source?.id, published: false }),
          name: values.name.trim(),
          category: values.category.trim(),
          version: values.version.trim(),
          thumbnail: source?.thumbnail || "",
          sizeMb: source?.sizeMb || 0,
        },
      );
      savedId = result.id;
    }, "模板草稿已保存");
    if (!saved) return;
    setDirty(false);
    if (source) {
      setParams({ versionId: savedId, update: undefined }, false);
    } else {
      setCreating(undefined);
      if (values.definition)
        setParams(
          {
            catalog: values.definition.kind,
            templateId: savedId,
            versionId: undefined,
            update: undefined,
          },
          false,
        );
    }
  }
  async function showPreview(resource: Resource) {
    await run(async () => {
      const plan = await serviceRequest<
        ProductionTemplatePreview | { needsImages: boolean }
      >(
        `/v1/admin/resources/preview?id=${encodeURIComponent(resource.id)}&plan=1`,
      );
      if ("segments" in plan) {
        setPreview(plan);
        return;
      }
      const images = plan.needsImages
        ? await Promise.all(
            [1, 2].map(async (index) => {
              const response = await fetch(`/media/interior-${index}.jpg`);
              if (!response.ok) throw new Error("无法读取模板预览图片");
              const blob = await response.blob();
              const jpeg = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () =>
                  resolve(String(reader.result).split(",")[1]);
                reader.onerror = () =>
                  reject(new Error("无法读取模板预览图片"));
                reader.readAsDataURL(blob);
              });
              return {
                id: `preview-${index}`,
                kind: "photo",
                room: `图片 ${index}`,
                jpeg,
              };
            }),
          )
        : undefined;
      const result = await serviceRequest<ProductionTemplatePreview>(
        "/v1/admin/resources/preview",
        { id: resource.id, images },
      );
      setPreview(result);
    }, "");
  }
  function toggle(resource: Resource, publish: boolean) {
    modal.confirm({
      title: publish ? "启用这个模板版本？" : "停用这个模板版本？",
      content: (
        <>
          <p>
            {resource.name} · {resource.version}
          </p>
          <p>
            {resource.definition
              ? publish
                ? "启用此版本后，可在对应的公共目录中选用。同一模板的其他版本将停用。"
                : "此版本会从可选目录中移除。若模板没有其他上架版本，使用它的搭配将提示重新选择。"
              : publish
                ? "新建任务和重新制作将使用此版本。同一模板的其他版本会停用。"
                : "停用后，新任务无法选择此版本。已有草稿和成片可继续查看。"}
          </p>
        </>
      ),
      okText: publish ? "确认启用" : "确认停用",
      cancelText: "取消",
      onOk: async () => {
        const saved = await run(
          () =>
            serviceRequest("/v1/admin/resources", {
              id: resource.id,
              published: publish,
            }),
          publish ? "模板版本已启用" : "模板版本已停用",
        );
        if (!saved) throw new Error("保存失败，请重试");
      },
    });
  }
  function deleteTemplate(resource: Resource) {
    const page = query.data;
    modal.confirm({
      title: `删除「${resource.name}」？`,
      content: resource.definition
        ? "该模板的所有版本都会从公共目录移除。使用该模板的搭配需要重新选择。"
        : "删除后，模板的所有版本都会从目录移除，新任务将无法选择。已有任务的版本记录会保留。",
      okText: "确认删除",
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: async () => {
        const deleted = await run(
          () =>
            serviceRequest("/v1/admin/resources/delete", { id: resource.id }),
          "模板已删除",
        );
        if (!deleted) throw new Error("删除失败，请重试");
        if (page && page.offset > 0 && page.items.length === 1) {
          setParams(
            { offset: String(Math.max(0, page.offset - page.limit)) },
            false,
          );
        }
      },
    });
  }
  return (
    <>
      {templateId ? (
        <section
          className="admin-panel"
          aria-labelledby="admin-template-editor"
        >
          <div className="admin-section-heading">
            <div>
              <h2 id="admin-template-editor">{selected?.name || "模板版本"}</h2>
              {selected && (
                <p className="admin-secondary">
                  {enabled.length
                    ? `已启用版本 ${enabled.map((version) => version.version).join("、")}`
                    : "当前没有启用的版本"}
                </p>
              )}
            </div>
            <Button
              icon={<ArrowLeft size={14} />}
              disabled={busy}
              onClick={() =>
                navigateEditor({
                  templateId: undefined,
                  versionId: undefined,
                  update: undefined,
                })
              }
            >
              返回模板目录
            </Button>
          </div>
          {history.isPending && <Skeleton active />}
          {history.error && (
            <Alert
              type="error"
              showIcon
              title="版本记录读取失败"
              description={history.error.message}
              action={
                <Button onClick={() => void history.refetch()}>重试</Button>
              }
            />
          )}
          {selected && (
            <>
              <h3 className="admin-template-versions-heading">版本记录</h3>
              <div className="admin-toolbar admin-template-version-toolbar">
                <Space wrap>
                  <Select
                    aria-label="查看模板版本"
                    value={newVersion ? undefined : selected.id}
                    placeholder="正在编辑新版本"
                    style={{ width: 240 }}
                    virtual={false}
                    disabled={busy}
                    onChange={(id) =>
                      navigateEditor({ versionId: id, update: undefined })
                    }
                    options={versions.map((version) => ({
                      value: version.id,
                      label: `${version.version} · ${resourceState(version)}`,
                    }))}
                  />
                  {!newVersion && (
                    <Button
                      disabled={busy || dirty}
                      onClick={() => void showPreview(selected)}
                    >
                      预览校验
                    </Button>
                  )}
                </Space>
                {!newVersion && (
                  <Space wrap>
                    {readOnly && (
                      <Button
                        disabled={busy}
                        onClick={() => navigateEditor({ update: "1" })}
                      >
                        更新版本
                      </Button>
                    )}
                    {readOnly && selected.definition?.kind === "bundle" && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          setCreating({
                            ...selected,
                            name: selected.name.slice(0, 110) + "（副本）",
                            version: "1.0.0",
                          })
                        }
                      >
                        复制搭配
                      </Button>
                    )}
                    {selected.published && (
                      <Button
                        disabled={busy}
                        onClick={() => toggle(selected, false)}
                      >
                        停用版本
                      </Button>
                    )}
                    {(!selected.published || enabled.length > 1) && (
                      <Button
                        type="primary"
                        disabled={busy || dirty || !selected.previewed}
                        onClick={() => toggle(selected, true)}
                      >
                        启用版本
                      </Button>
                    )}
                  </Space>
                )}
              </div>
              <h3 className="admin-template-versions-heading">
                {newVersion
                  ? "编辑新版本"
                  : readOnly
                    ? "版本内容"
                    : "编辑版本草稿"}
              </h3>
              {!newVersion && (
                <p className="admin-secondary admin-notice">
                  内部编号{" "}
                  <Typography.Text copyable>{selected.id}</Typography.Text>
                </p>
              )}
              {newVersion && (
                <p className="admin-secondary admin-notice">
                  基于 {selected.version} 版编辑。保存草稿后可预览并启用。
                </p>
              )}
              {!newVersion && !readOnly && (dirty || !selected.previewed) && (
                <p className="admin-secondary admin-notice">
                  {dirty
                    ? "保存更改后可以预览或启用此版本。"
                    : "完成预览校验后即可启用此版本。"}
                </p>
              )}
              <ResourceForm
                key={`${selected.id}:${newVersion}:${readOnly}`}
                section={selected.definition?.kind || "legacy"}
                source={selected}
                newVersion={newVersion}
                readOnly={readOnly}
                versions={versions}
                busy={busy}
                onDirty={() => setDirty(true)}
                onSave={(values) => void save(values, selected, newVersion)}
              />
            </>
          )}
        </section>
      ) : !isLegacyMode ? (
        <>
          <div style={{ marginBottom: 14 }}>
            <Segmented
              value="packages"
              onChange={(val) => {
                if (val === "compat") {
                  setParams({
                    catalog: "bundle",
                    q: undefined,
                    state: undefined,
                  });
                }
              }}
              options={[
                { label: "模板包管理（新版 .zip / .yaml）", value: "packages" },
                { label: "旧版兼容模板", value: "compat" },
              ]}
            />
          </div>
          <AdminFrameCraft />
        </>
      ) : (
        <>
          <div
            style={{
              marginBottom: 14,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <Segmented
              value="compat"
              onChange={(val) => {
                if (val === "packages") {
                  setParams({
                    catalog: undefined,
                    templateId: undefined,
                    versionId: undefined,
                    update: undefined,
                    q: undefined,
                    state: undefined,
                  });
                }
              }}
              options={[
                { label: "模板包管理（新版 .zip / .yaml）", value: "packages" },
                { label: "旧版兼容模板", value: "compat" },
              ]}
            />
            <span className="admin-secondary" style={{ fontSize: 12 }}>
              仅供兼容旧版历史任务使用，新模板请统一通过新版压缩包上传。
            </span>
          </div>
          <CatalogNav
            current={section}
            onSelect={(catalog) =>
              setParams({ catalog, q: undefined, state: undefined })
            }
          />
          <section
            className="admin-panel admin-table-panel"
            aria-labelledby="admin-template-list"
          >
            <div className="admin-section-heading">
              <div>
                <h2 id="admin-template-list">{sectionInfo.label}</h2>
                <p className="admin-secondary">{sectionInfo.description}</p>
              </div>
              <Button
                type="primary"
                icon={<Plus size={16} />}
                onClick={() => setCreating(true)}
              >
                {createLabel}
              </Button>
            </div>
            <div className="admin-toolbar">
              <Space wrap>
                <Input.Search
                  key={params.get("q") || ""}
                  defaultValue={params.get("q") || ""}
                  placeholder="搜索模板名称或分类"
                  aria-label="搜索模板"
                  allowClear
                  onSearch={(q) => setParams({ q })}
                  style={{ width: 260 }}
                />
                <Select
                  aria-label="上架状态"
                  value={params.get("state") || ""}
                  style={{ width: 130 }}
                  onChange={(state) => setParams({ state })}
                  options={[
                    { value: "", label: "全部状态" },
                    { value: "draft", label: "草稿" },
                    { value: "published", label: "已上架" },
                    { value: "unpublished", label: "已下架" },
                  ]}
                />
              </Space>
              <Space wrap>
                {legacy ? (
                  <Button
                    type="link"
                    onClick={() =>
                      setParams({
                        catalog: "bundle",
                        q: undefined,
                        state: undefined,
                      })
                    }
                  >
                    返回新版目录
                  </Button>
                ) : (
                  <Button
                    type="text"
                    onClick={() =>
                      setParams({
                        catalog: "legacy",
                        q: undefined,
                        state: undefined,
                      })
                    }
                  >
                    旧版完整模板
                  </Button>
                )}
                <Button
                  icon={<BookOpen size={14} />}
                  onClick={() => setRulesOpen(true)}
                >
                  {legacy ? "添加规则" : "管理规则"}
                </Button>
                <Button
                  icon={<RefreshCw size={14} />}
                  onClick={() => void query.refetch()}
                  loading={query.isFetching}
                >
                  刷新
                </Button>
              </Space>
            </div>
            {query.error && (
              <Alert
                className="admin-notice"
                type="error"
                showIcon
                title="模板目录读取失败"
                description={query.error.message}
                action={
                  <Button onClick={() => void query.refetch()}>重试</Button>
                }
              />
            )}
            <Table<Resource>
              rowKey="id"
              loading={query.isPending && !query.error}
              dataSource={query.data?.items || []}
              scroll={{ x: 1000 }}
              pagination={listPagination(query.data, params, setParams)}
              locale={{
                emptyText: (
                  <Empty description="没有符合条件的模板。可调整筛选，或新建模板草稿。" />
                ),
              }}
              columns={[
                {
                  title: "模板",
                  key: "name",
                  render: (_, r) => (
                    <div className="admin-user-cell">
                      <Button
                        type="link"
                        className="admin-text-button"
                        onClick={() => openEditor(r)}
                      >
                        {r.name}
                      </Button>
                      <span className="admin-secondary">
                        {r.category || "未分类"}
                      </span>
                    </div>
                  ),
                },
                {
                  title: "版本",
                  dataIndex: "version",
                  width: 100,
                  render: (value: string) => (
                    <code className="admin-code">v{value}</code>
                  ),
                },
                {
                  title: legacy
                    ? "适用模式"
                    : section === "bundle"
                      ? "搭配内容"
                      : "模板内容",
                  key: "contents",
                  render: (_, r) =>
                    r.definition ? (
                      <CatalogSummary definition={r.definition} />
                    ) : (
                      r.compatibleModes.map((m) => modeLabels[m]).join("、") ||
                      "未设置"
                    ),
                },
                {
                  title: "状态",
                  key: "state",
                  width: 100,
                  render: (_, r) => (
                    <Tag
                      color={
                        r.published
                          ? "green"
                          : r.publishedOnce
                            ? "orange"
                            : "blue"
                      }
                    >
                      {resourceState(r)}
                    </Tag>
                  ),
                },
                {
                  title: "操作",
                  key: "actions",
                  align: "right",
                  width: 230,
                  render: (_, r) => (
                    <Space className="admin-row-actions" size={4}>
                      <Button
                        type="link"
                        disabled={busy}
                        onClick={() => openEditor(r, true)}
                      >
                        更新版本
                      </Button>
                      <Button
                        type="link"
                        disabled={busy}
                        onClick={() => void showPreview(r)}
                      >
                        预览校验
                      </Button>
                      <Button
                        type="link"
                        danger
                        disabled={busy}
                        onClick={() => deleteTemplate(r)}
                      >
                        删除模板
                      </Button>
                    </Space>
                  ),
                },
              ]}
            />
          </section>
        </>
      )}
      <Modal
        title={typeof creating === "object" ? "复制为新搭配" : createLabel}
        open={!!creating}
        onCancel={() => setCreating(undefined)}
        okText="保存草稿"
        cancelText="取消"
        okButtonProps={{ htmlType: "submit", form: "new-template" }}
        confirmLoading={busy}
        closable={!busy}
        maskClosable={!busy}
        centered={!legacy}
        styles={
          legacy
            ? undefined
            : {
                body: {
                  maxHeight: "calc(100dvh - 150px)",
                  overflowY: "auto",
                  padding: "4px 4px 0 0",
                },
              }
        }
        destroyOnHidden
        width={760}
      >
        <ResourceForm
          section={typeof creating === "object" ? "bundle" : section}
          source={typeof creating === "object" ? creating : undefined}
          formId="new-template"
          busy={busy}
          onSave={(values) => void save(values)}
        />
      </Modal>
      <Drawer
        rootClassName="admin-detail-drawer"
        title={legacy ? "视频模板添加规则" : "公共模板管理规则"}
        open={rulesOpen}
        onClose={() => setRulesOpen(false)}
        width={640}
      >
        {legacy ? <ProductionTemplateRules /> : <CatalogRules />}
      </Drawer>
      <Drawer
        rootClassName="admin-detail-drawer"
        title="制作模板预览校验"
        open={!!preview}
        onClose={() => setPreview(undefined)}
        width={640}
      >
        {preview && <ProductionPreview value={preview} />}
      </Drawer>
    </>
  );
}

function ResourceForm({
  section,
  source,
  newVersion = false,
  readOnly = false,
  versions = [],
  formId,
  busy,
  onDirty,
  onSave,
}: {
  section: CatalogSection;
  source?: Resource;
  newVersion?: boolean;
  readOnly?: boolean;
  versions?: Resource[];
  formId?: string;
  busy: boolean;
  onDirty?: () => void;
  onSave: (values: Values) => void;
}) {
  let production = source?.production || defaultProduction;
  const definition = source?.definition;
  if (definition?.kind === "edit") {
    production = {
      ...defaultProduction,
      config: { ...defaultProduction.config, ...definition.config },
    };
  } else if (definition?.kind === "script") {
    const config = {
      ...defaultProduction.config,
      language: definition.language,
    };
    production =
      "phrases" in definition
        ? {
            schemaVersion: 1,
            config: { ...config, cameraMode: undefined, ...definition.phrases },
          }
        : { ...defaultProduction, config, scriptRules: definition.scriptRules };
  }
  if (!readOnly && production.schemaVersion === 1) {
    const { openingTemplate, sceneTemplate, closingTemplate, ...config } =
      production.config;
    production = {
      ...defaultProduction,
      config,
      scriptRules: {
        ...defaultProduction.scriptRules,
        opening: openingTemplate,
        scene: sceneTemplate,
        closing: closingTemplate,
      },
    };
  }
  return (
    <Form<FormValues>
      name={formId || "template-version"}
      id={formId}
      className={readOnly ? "admin-template-readonly" : undefined}
      layout="vertical"
      initialValues={{
        name: source?.name || "",
        description: source?.description || "",
        category: source?.category || "通用",
        version: newVersion ? "" : source?.version || "1.0.0",
        compatibleModes: source?.compatibleModes,
        production,
        cover: definition?.kind === "cover" ? definition : defaultCover,
        parts: definition?.kind === "bundle" ? definition.parts : undefined,
      }}
      disabled={busy || readOnly}
      onValuesChange={onDirty}
      onFinish={({
        name,
        description,
        category,
        version,
        production: recipe,
        cover,
        parts,
      }) => {
        const meta = { name, description, category, version };
        if (section === "legacy") {
          if (recipe.schemaVersion === 1)
            return onSave({ ...meta, production: recipe });
          const { opening, ...production } = recipe;
          return onSave({ ...meta, production });
        }
        let definition: CatalogTemplate;
        switch (section) {
          case "edit": {
            const { language, ...config } = recipe.config;
            definition = { kind: "edit", config };
            break;
          }
          case "script": {
            if (recipe.schemaVersion !== 2) return;
            definition = {
              kind: "script",
              language: recipe.config.language,
              scriptRules: recipe.scriptRules.narrationOnly
                ? { narrationOnly: true, overall: recipe.scriptRules.overall }
                : recipe.scriptRules,
            };
            break;
          }
          case "cover":
            definition = { ...cover, kind: "cover" };
            break;
          case "bundle":
            definition = { kind: "bundle", parts };
            break;
        }
        onSave({ ...meta, definition });
      }}
    >
      <div
        className={section === "legacy" ? undefined : "admin-template-metadata"}
      >
        <Form.Item
          name="name"
          label="模板名称"
          rules={[{ required: true, whitespace: true, max: 120 }]}
        >
          <Input maxLength={120} />
        </Form.Item>
        <Form.Item
          name="category"
          label="分类"
          rules={[{ required: true, whitespace: true, max: 80 }]}
        >
          <Input maxLength={80} />
        </Form.Item>
        <Form.Item
          name="version"
          label="版本号"
          rules={[
            { required: true, whitespace: true, max: 40 },
            {
              pattern: /^[1-9][0-9]{0,3}\.[0-9]{1,4}\.[0-9]{1,4}$/,
              message: "制作模板请使用 1.0.0 格式的版本号",
            },
            {
              validator: (_, value: string) =>
                versions.some(
                  (version) =>
                    (newVersion || version.id !== source?.id) &&
                    version.version === value?.trim(),
                )
                  ? Promise.reject(new Error("此模板已使用该版本号"))
                  : Promise.resolve(),
            },
          ]}
        >
          <Input placeholder="例如 1.0.0" maxLength={40} />
        </Form.Item>
      </div>
      {readOnly && section === "legacy" && (
        <Form.Item
          name="compatibleModes"
          label="适用视频模式"
          rules={[
            {
              required: true,
              type: "array",
              min: 1,
              message: "至少选择一种视频模式",
            },
          ]}
        >
          <Select
            mode="multiple"
            options={Object.entries(modeLabels).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        </Form.Item>
      )}
      <Form.Item name="description" label="适用说明" rules={[{ max: 4000 }]}>
        <Input.TextArea rows={2} maxLength={4000} showCount />
      </Form.Item>
      {section === "cover" ? (
        <CoverEditor />
      ) : section === "bundle" ? (
        <BundleEditor readOnly={readOnly} disabled={busy} />
      ) : (
        <ProductionTemplateEditor section={section} />
      )}
      {!formId && !readOnly && (
        <Button type="primary" htmlType="submit" loading={busy}>
          保存草稿
        </Button>
      )}
    </Form>
  );
}
