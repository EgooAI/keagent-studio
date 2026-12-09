import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tag,
} from "antd";
import {
  CheckCircle2,
  Cloud,
  Download,
  Eye,
  Film,
  Image as ImageIcon,
  Layers,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import {
  frameCraftHasCover,
  frameCraftNeedsCoverImage,
  frameCraftAutoCoverHint,
  type FactoryFrameCraftPackage,
} from "./factoryClient";
import { request } from "./panoramaClient";
import {
  FrameCraftTemplateSamples,
  TemplateSampleCover,
  useTemplateAttachments,
} from "./FrameCraftTemplateSamples";
import { useWorkspace } from "../lib/workspace";

interface FrameCraftSchema {
  key: string;
  kind: "pack" | "cover" | "opening" | "body" | "ending";
  name: string;
  cover_source?: NonNullable<
    FactoryFrameCraftPackage["schema"]
  >["cover_source"];
  parts?: Record<string, string>;
  canvas?: { width_px: number; height_px: number; fps: number };
  inputs?: Record<string, { label: string; type: string }>;
  params?: Record<string, { label: string; type: string; default: unknown }>;
  copy_plan?: Record<string, unknown>;
}

interface FrameCraftPackageItem {
  id: string;
  source?: "cloud" | "builtin" | "local";
  builtin: boolean;
  cloud?: boolean;
  filename: string;
  key: string;
  kind: "pack" | "cover" | "opening" | "body" | "ending";
  name: string;
  description?: string;
  schema: FrameCraftSchema | null;
  importedAt?: string;
}

interface FrameCraftRenderRecord {
  id: string;
  packageId: string;
  packageName: string;
  key: string;
  kind: string;
  duration: number;
  frames: number;
  fps: number;
  videoUrl?: string;
  coverUrl?: string;
  createdAt: string;
}

interface FrameCraftStatus {
  runtime: {
    available: boolean;
    mode: string | null;
    command: string | null;
    label: string;
    ffmpeg: string | null;
    ffprobe: string | null;
    encoder: string;
  };
  packages: FrameCraftPackageItem[];
  renders: FrameCraftRenderRecord[];
  openingVideos?: Array<{ id: string; name: string; duration: number }>;
}

const KIND_LABELS: Record<string, string> = {
  pack: "成套全流程模板",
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

export function FrameCraftLibrary({
  embedded = false,
}: {
  embedded?: boolean;
}) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data: workspace } = useWorkspace();

  const [importing, setImporting] = useState(false);
  const [samplePackage, setSamplePackage] =
    useState<FrameCraftPackageItem | null>(null);
  const [testingPkg, setTestingPkg] = useState<FrameCraftPackageItem | null>(
    null,
  );
  const needsCoverImage = frameCraftNeedsCoverImage(testingPkg ?? undefined);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(
    "panorama-cc0-sample",
  );
  const [selectedOpeningId, setSelectedOpeningId] = useState<string>("");
  const [coverPhoto, setCoverPhoto] = useState<{
    path: string;
    url: string;
    name: string;
  } | null>(null);
  const [community, setCommunity] = useState("科技大学家属院");
  const [coverTitle, setCoverTitle] = useState("厨房带窗，连着阳台");
  const [coverSubtitle, setCoverSubtitle] = useState("建面53㎡ · 两室一厅");
  const [bodyCopy, setBodyCopy] = useState(
    "带你看科技大学家属院这套建面53平的两室一厅，客厅和卧室采光通透，厨房带窗连着阳台，格局方正实用。",
  );
  const [generatingCopy, setGeneratingCopy] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [materialPreview, setPreviewRes] = useState<{
    coverUrl?: string;
    frameUrl?: string;
    frames: number;
    fps: number;
  } | null>(null);
  const [renderRes, setRenderRes] = useState<FrameCraftRenderRecord | null>(
    null,
  );

  const layoutPhoto = needsCoverImage ? coverPhoto?.path : undefined;
  const attachments = useTemplateAttachments(testingPkg?.id);
  const bundledCover = layoutPhoto ? undefined : attachments.data?.coverUrl;
  const samplePreview = useQuery({
    queryKey: ["framecraft-library-cover-example", testingPkg?.id, layoutPhoto],
    queryFn: () =>
      request<{ coverUrl: string; frameUrl?: string }>("framecraft-preview", {
        packageId: testingPkg!.id,
        coverOnly: true,
        coverImagePath: layoutPhoto,
        property: { community: "示例小区" },
        copy: {
          cover_title: "跟着镜头看户型",
          cover_subtitle: "建面89㎡ · 两室一厅",
        },
      }),
    enabled:
      !!testingPkg &&
      frameCraftHasCover(testingPkg) &&
      attachments.isSuccess &&
      !bundledCover,
    staleTime: 120_000,
    retry: false,
  });
  const previewRes =
    materialPreview ??
    (bundledCover
      ? { coverUrl: bundledCover, frameUrl: undefined }
      : samplePreview.data);
  const statusQuery = useQuery({
    queryKey: ["framecraft-status"],
    queryFn: () => request<FrameCraftStatus>("framecraft-status", {}),
    enabled: Boolean(window.desktop),
    retry: false,
  });

  if (!window.desktop) {
    return (
      <Alert
        type="info"
        showIcon
        title="模板引擎仅在桌面端可用"
        description="请在温度家桌面客户端中导入和运行 FrameCraft 模板包。"
      />
    );
  }

  const data = statusQuery.data;
  const runtime = data?.runtime;
  const packages = (data?.packages || []).filter((pkg) => pkg.kind === "pack");
  const renders = data?.renders || [];
  const openingVideos = data?.openingVideos || [];
  const properties = workspace?.properties || [];

  const handleRefresh = async () => {
    try {
      const fresh = await request<FrameCraftStatus>("framecraft-status", {
        refresh: true,
      });
      queryClient.setQueryData(["framecraft-status"], fresh);
      message.success("已同步最新云端与本机模板包");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "刷新失败");
    }
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      const imported = await request<FrameCraftPackageItem | null>(
        "framecraft-import",
        {},
      );
      if (imported) {
        message.success(`已导入模板包「${imported.name}」`);
        await queryClient.invalidateQueries({
          queryKey: ["framecraft-status"],
        });
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : "导入模板包失败");
    } finally {
      setImporting(false);
    }
  };

  const handleRemove = async (id: string, name: string) => {
    try {
      await request("framecraft-remove", { id });
      message.success(`已移除模板包「${name}」`);
      await queryClient.invalidateQueries({ queryKey: ["framecraft-status"] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : "移除失败");
    }
  };

  const openTester = (pkg: FrameCraftPackageItem) => {
    setTestingPkg(pkg);
    setSelectedOpeningId(openingVideos[0]?.id || "");
    setPreviewRes(null);
    setRenderRes(null);
    const firstProp = properties[0];
    if (firstProp) {
      setSelectedPropertyId(firstProp.id);
      if (firstProp.community || firstProp.title) {
        setCommunity(firstProp.community || firstProp.title);
      }
      const sub = [
        firstProp.areaSqm > 0 ? `建面${firstProp.areaSqm}㎡` : "",
        firstProp.layout || "",
      ]
        .filter(Boolean)
        .join(" · ");
      if (sub) setCoverSubtitle(sub);
    } else {
      setSelectedPropertyId("panorama-cc0-sample");
    }
  };

  const handlePickCover = async () => {
    try {
      const picked = await request<{
        path: string;
        url: string;
        name: string;
      } | null>("framecraft-pick-cover", {});
      if (picked) {
        setCoverPhoto(picked);
        setPreviewRes(null);
        message.success(`已选择封面底图：${picked.name}`);
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : "选择底图失败");
    }
  };

  const handleGenerateAiCopy = async () => {
    if (!testingPkg) return;
    setGeneratingCopy(true);
    try {
      const chosenProp = properties.find((p) => p.id === selectedPropertyId);
      const res = await request<{ copy?: Record<string, string> }>(
        "framecraft-ai-copy",
        {
          packageId: testingPkg.id,
          property: {
            community,
            title: chosenProp?.title || community,
            areaSqm: chosenProp?.areaSqm || 0,
            layout: chosenProp?.layout || coverSubtitle,
            sellingPoints: chosenProp?.sellingPoints || [coverTitle],
            description: chosenProp?.description || "",
          },
        },
      );
      if (res?.copy) {
        if (res.copy.cover_title) setCoverTitle(res.copy.cover_title);
        if (res.copy.cover_subtitle) setCoverSubtitle(res.copy.cover_subtitle);
        if (res.copy.body) setBodyCopy(res.copy.body);
        message.success("已按模板文案规则由云端 AI 生成初稿");
      }
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : "云端 AI 生成文案失败",
      );
    } finally {
      setGeneratingCopy(false);
    }
  };

  const buildRequestPayload = () => {
    return {
      packageId: testingPkg!.id,
      targetKind: "pack" as const,
      propertyId: selectedPropertyId || undefined,
      openingVideoId: selectedOpeningId || undefined,
      coverImagePath: needsCoverImage ? coverPhoto?.path : undefined,
      property: {
        community,
        verified_facts: [community, coverSubtitle, coverTitle, bodyCopy].filter(
          Boolean,
        ),
      },
      copy: {
        cover_title: coverTitle,
        cover_subtitle: coverSubtitle,
        body: bodyCopy,
      },
      autoVoice: true,
    };
  };

  const handlePreview = async () => {
    if (!testingPkg) return;
    setPreviewing(true);
    try {
      const res = await request<{
        coverUrl?: string;
        frameUrl?: string;
        frames: number;
        fps: number;
      }>("framecraft-preview", {
        ...buildRequestPayload(),
        coverOnly: needsCoverImage && !coverPhoto,
      });
      setPreviewRes(res);
      message.success("画面预览已生成");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "预览失败");
    } finally {
      setPreviewing(false);
    }
  };

  const handleRender = async () => {
    if (!testingPkg) return;
    if (needsCoverImage && !coverPhoto) {
      message.warning("请先点击「选择封面底图」传入一张封面照片");
      return;
    }
    setRendering(true);
    setRenderRes(null);
    try {
      const res = await request<FrameCraftRenderRecord>(
        "framecraft-render",
        buildRequestPayload(),
      );
      setRenderRes(res);
      message.success("成品已生成");
      await queryClient.invalidateQueries({ queryKey: ["framecraft-status"] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : "生成失败");
    } finally {
      setRendering(false);
    }
  };

  const handleExportFile = async (
    renderId: string,
    kind: "video" | "cover",
  ) => {
    try {
      const res = await request<{ canceled: boolean; path?: string }>(
        "framecraft-export-file",
        { renderId, kind },
      );
      if (!res.canceled) {
        message.success("已保存到本地");
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : "导出失败");
    }
  };

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: embedded ? 17 : 20 }}>
            成套全流程模板
          </h2>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            自动同步管理后台上架的成套全流程模板包，也支持导入本地完整 .zip
            成套模板包。
          </p>
        </div>
        <Space>
          <Button
            icon={<RefreshCw size={14} />}
            loading={statusQuery.isFetching}
            onClick={() => void handleRefresh()}
          >
            同步云端模板
          </Button>
          <Button
            type="primary"
            icon={<Upload size={14} />}
            loading={importing}
            disabled={!runtime?.available}
            onClick={() => void handleImport()}
          >
            导入本地成套模板 (.zip)
          </Button>
        </Space>
      </div>

      {statusQuery.error ? (
        <Alert
          type="error"
          showIcon
          title="读取模板引擎状态失败"
          description={statusQuery.error.message}
        />
      ) : runtime ? (
        <Alert
          type={runtime.available ? "success" : "warning"}
          showIcon
          icon={runtime.available ? <CheckCircle2 size={16} /> : undefined}
          title={
            runtime.available
              ? `渲染引擎已就绪 · ${runtime.label}`
              : "未检测到 FrameCraft 渲染引擎"
          }
          description={
            runtime.available
              ? `视频编码器：${runtime.encoder} · 媒体工具：${runtime.ffmpeg ? "已复用温度家内置 FFmpeg" : "系统默认 FFmpeg"}`
              : "请先运行 pnpm prepare:framecraft 或设置 FRAMECRAFT_ENGINE_PATH。"
          }
        />
      ) : null}

      <div style={{ display: "grid", gap: 10 }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>
          可用成套模板 ({packages.length})
        </h3>
        {packages.length === 0 ? (
          <Empty description="暂无可用的成套全流程模板，请等待管理员在后台组合并上架，或导入本地完整 .zip 成套模板包" />
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
              gap: 12,
            }}
          >
            {packages.map((pkg) => (
              <Card
                key={pkg.id}
                size="small"
                title={
                  <Space size={6}>
                    {pkg.source === "cloud" ? (
                      <Cloud size={14} />
                    ) : (
                      <Layers size={14} />
                    )}
                    <span>{pkg.name}</span>
                  </Space>
                }
                extra={
                  <Tag color={KIND_COLORS[pkg.kind] || "default"}>
                    {KIND_LABELS[pkg.kind] || pkg.kind}
                  </Tag>
                }
                actions={[
                  <Button
                    key="samples"
                    type="link"
                    size="small"
                    icon={<Eye size={13} />}
                    disabled={!runtime?.available}
                    onClick={() => setSamplePackage(pkg)}
                  >
                    查看样板
                  </Button>,
                  <Button
                    key="test"
                    type="link"
                    size="small"
                    icon={<Play size={13} />}
                    disabled={!runtime?.available}
                    onClick={() => openTester(pkg)}
                  >
                    用素材制作
                  </Button>,
                  ...(pkg.source === "cloud"
                    ? [
                        <span
                          key="cloud"
                          className="muted"
                          style={{ fontSize: 12 }}
                        >
                          云端下发
                        </span>,
                      ]
                    : pkg.builtin
                      ? [
                          <span
                            key="builtin"
                            className="muted"
                            style={{ fontSize: 12 }}
                          >
                            内置默认
                          </span>,
                        ]
                      : [
                          <Popconfirm
                            key="del"
                            title={`确定移除本地模板包「${pkg.name}」吗？`}
                            onConfirm={() =>
                              void handleRemove(pkg.id, pkg.name)
                            }
                          >
                            <Button
                              type="link"
                              danger
                              size="small"
                              icon={<Trash2 size={13} />}
                            >
                              移除
                            </Button>
                          </Popconfirm>,
                        ]),
                ]}
              >
                <div style={{ fontSize: 12, display: "grid", gap: 4 }}>
                  <div className="muted">版本标识：{pkg.key}</div>
                  {pkg.description && (
                    <div style={{ color: "var(--ant-color-text-secondary)" }}>
                      {pkg.description}
                    </div>
                  )}
                  {pkg.schema?.canvas && (
                    <div className="muted">
                      默认画幅：{pkg.schema.canvas.width_px}×
                      {pkg.schema.canvas.height_px} · {pkg.schema.canvas.fps}fps
                    </div>
                  )}
                  <div className="muted">来源文件：{pkg.filename}</div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      {renders.length > 0 && (
        <div style={{ display: "grid", gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>
            最近生成成品 ({renders.length})
          </h3>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
              gap: 12,
            }}
          >
            {renders.slice(0, 8).map((rec) => (
              <Card
                key={rec.id}
                size="small"
                title={rec.packageName}
                extra={
                  <Tag color={KIND_COLORS[rec.kind] || "default"}>
                    {KIND_LABELS[rec.kind] || rec.kind}
                  </Tag>
                }
              >
                <div style={{ display: "grid", gap: 8 }}>
                  {rec.videoUrl ? (
                    <video
                      src={rec.videoUrl}
                      poster={rec.coverUrl}
                      controls
                      style={{
                        width: "100%",
                        maxHeight: 180,
                        borderRadius: 6,
                        background: "#0f172a",
                      }}
                    />
                  ) : rec.coverUrl ? (
                    <img
                      src={rec.coverUrl}
                      alt={rec.packageName}
                      style={{
                        width: "100%",
                        maxHeight: 180,
                        objectFit: "contain",
                        borderRadius: 6,
                        background: "#0f172a",
                      }}
                    />
                  ) : null}
                  <Space wrap>
                    {rec.videoUrl && (
                      <Button
                        size="small"
                        icon={<Download size={12} />}
                        onClick={() => void handleExportFile(rec.id, "video")}
                      >
                        保存视频
                      </Button>
                    )}
                    {rec.coverUrl && (
                      <Button
                        size="small"
                        icon={<ImageIcon size={12} />}
                        onClick={() => void handleExportFile(rec.id, "cover")}
                      >
                        保存封面
                      </Button>
                    )}
                  </Space>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      <Modal
        open={!!samplePackage}
        title={samplePackage?.name}
        footer={null}
        onCancel={() => setSamplePackage(null)}
        destroyOnHidden
      >
        {samplePackage && (
          <FrameCraftTemplateSamples
            key={samplePackage.id}
            packageId={samplePackage.id}
          >
            <TemplateSampleCover
              packageId={samplePackage.id}
              hasCover={frameCraftHasCover(samplePackage)}
            />
          </FrameCraftTemplateSamples>
        )}
      </Modal>

      <Modal
        open={Boolean(testingPkg)}
        title={`用素材制作 · ${testingPkg?.name || ""}`}
        width={780}
        onCancel={() => setTestingPkg(null)}
        footer={null}
        destroyOnHidden
      >
        {testingPkg && (
          <div style={{ display: "grid", gap: 14 }}>
            {frameCraftHasCover(testingPkg) && (
              <Alert
                type="info"
                showIcon
                title={
                  needsCoverImage
                    ? "请选择一张照片作为封面底图"
                    : frameCraftAutoCoverHint(testingPkg)
                }
              />
            )}

            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                房源 VR 素材来源
              </div>
              <Select
                style={{ width: "100%" }}
                value={selectedPropertyId}
                options={[
                  { value: "panorama-cc0-sample", label: "内置示例全景房源" },
                  ...properties.map((p) => ({
                    value: p.id,
                    label: p.community || p.title || p.id,
                  })),
                ]}
                onChange={(id) => {
                  setSelectedPropertyId(id);
                  const found = properties.find((p) => p.id === id);
                  if (found) {
                    setCommunity(found.community || found.title || "");
                    const sub = [
                      found.areaSqm > 0 ? `建面${found.areaSqm}㎡` : "",
                      found.layout || "",
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    if (sub) setCoverSubtitle(sub);
                  }
                }}
              />
            </div>

            {openingVideos.length > 0 && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                  开场视频（可选，来自「开场视频库」）
                </div>
                <Select
                  allowClear
                  style={{ width: "100%" }}
                  placeholder="不使用开场视频（仅中段带看）"
                  value={selectedOpeningId || undefined}
                  options={openingVideos.map((v) => ({
                    value: v.id,
                    label: `${v.name}${v.duration ? ` (${v.duration.toFixed(1)}s)` : ""}`,
                  }))}
                  onChange={(val) => setSelectedOpeningId(val || "")}
                />
              </div>
            )}

            {needsCoverImage && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: 10,
                  borderRadius: 8,
                  border: "1px solid var(--ant-color-border)",
                }}
              >
                {coverPhoto?.url ? (
                  <img
                    src={coverPhoto.url}
                    alt="已选封面底图"
                    style={{
                      width: 56,
                      height: 56,
                      objectFit: "cover",
                      borderRadius: 6,
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: 56,
                      height: 56,
                      borderRadius: 6,
                      background: "rgba(148,163,184,0.15)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <ImageIcon size={20} />
                  </div>
                )}
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>
                    封面底图（显式传图）
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {coverPhoto ? coverPhoto.name : "尚未选择本地图片"}
                  </div>
                </div>
                <Button
                  icon={<Upload size={14} />}
                  onClick={() => void handlePickCover()}
                >
                  {coverPhoto ? "更换封面底图" : "选择封面底图"}
                </Button>
              </div>
            )}

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <span style={{ fontWeight: 600, fontSize: 13 }}>房源文案</span>
              <Button
                size="small"
                icon={<Sparkles size={13} />}
                loading={generatingCopy}
                onClick={() => void handleGenerateAiCopy()}
              >
                云端 AI 按模板规则写稿
              </Button>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 10,
              }}
            >
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                  小区名称
                </div>
                <Input
                  value={community}
                  onChange={(e) => setCommunity(e.target.value)}
                />
              </div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                  建面与户型（封面副标题）
                </div>
                <Input
                  value={coverSubtitle}
                  onChange={(e) => setCoverSubtitle(e.target.value)}
                />
              </div>
            </div>

            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                封面主标题 / 核心卖点
              </div>
              <Input
                value={coverTitle}
                onChange={(e) => setCoverTitle(e.target.value)}
              />
            </div>

            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                中段口播正文
              </div>
              <Input.TextArea
                rows={3}
                value={bodyCopy}
                onChange={(e) => setBodyCopy(e.target.value)}
              />
            </div>

            <Space>
              <Button
                icon={<Eye size={14} />}
                loading={previewing}
                disabled={rendering}
                onClick={() => void handlePreview()}
              >
                刷新预览画面
              </Button>
              <Button
                type="primary"
                icon={<Film size={14} />}
                loading={rendering}
                disabled={previewing}
                onClick={() => void handleRender()}
              >
                立即生成成品
              </Button>
            </Space>

            {!materialPreview && samplePreview.isFetching && (
              <span>正在生成封面预览…</span>
            )}
            {!materialPreview && samplePreview.isError && (
              <Alert
                type="warning"
                showIcon
                title="封面预览生成失败"
                description={samplePreview.error.message}
                action={
                  <Button
                    size="small"
                    onClick={() => void samplePreview.refetch()}
                  >
                    重试
                  </Button>
                }
              />
            )}
            {previewRes && (previewRes.coverUrl || previewRes.frameUrl) && (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns:
                    previewRes.coverUrl && previewRes.frameUrl
                      ? "1fr 1fr"
                      : "1fr",
                  gap: 10,
                }}
              >
                {previewRes.coverUrl && (
                  <Card
                    size="small"
                    title={
                      !materialPreview && bundledCover
                        ? "模板自带封面样板"
                        : (!materialPreview ||
                              (needsCoverImage && !coverPhoto)) &&
                            !layoutPhoto
                          ? "封面预览（示例底图）"
                          : "封面预览"
                    }
                  >
                    <img
                      src={previewRes.coverUrl}
                      alt="封面预览"
                      style={{
                        width: "100%",
                        maxHeight: 280,
                        objectFit: "contain",
                        background: "#0f172a",
                        borderRadius: 6,
                      }}
                    />
                  </Card>
                )}
                {previewRes.frameUrl && (
                  <Card size="small" title="视频首帧预览">
                    <img
                      src={previewRes.frameUrl}
                      alt="视频帧预览"
                      style={{
                        width: "100%",
                        maxHeight: 280,
                        objectFit: "contain",
                        background: "#0f172a",
                        borderRadius: 6,
                      }}
                    />
                  </Card>
                )}
              </div>
            )}

            {renderRes && (
              <Card
                size="small"
                title={`已生成成品（${KIND_LABELS[renderRes.kind] || renderRes.kind}）`}
              >
                <div style={{ display: "grid", gap: 10 }}>
                  {renderRes.videoUrl ? (
                    <video
                      src={renderRes.videoUrl}
                      poster={renderRes.coverUrl}
                      controls
                      autoPlay
                      style={{
                        width: "100%",
                        maxHeight: 320,
                        borderRadius: 8,
                        background: "#0f172a",
                      }}
                    />
                  ) : renderRes.coverUrl ? (
                    <img
                      src={renderRes.coverUrl}
                      alt="生成的封面图"
                      style={{
                        width: "100%",
                        maxHeight: 320,
                        objectFit: "contain",
                        borderRadius: 8,
                        background: "#0f172a",
                      }}
                    />
                  ) : null}
                  <Space>
                    {renderRes.videoUrl && (
                      <Button
                        type="primary"
                        size="small"
                        icon={<Download size={13} />}
                        onClick={() =>
                          void handleExportFile(renderRes.id, "video")
                        }
                      >
                        保存 MP4 视频
                      </Button>
                    )}
                    {renderRes.coverUrl && (
                      <Button
                        size="small"
                        icon={<ImageIcon size={13} />}
                        onClick={() =>
                          void handleExportFile(renderRes.id, "cover")
                        }
                      >
                        保存 JPG 封面
                      </Button>
                    )}
                  </Space>
                </div>
              </Card>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
