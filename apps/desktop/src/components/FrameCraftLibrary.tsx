import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Modal,
  Popconfirm,
  Space,
  Tag,
} from "antd";
import {
  CheckCircle2,
  Cloud,
  Eye,
  Layers,
  RefreshCw,
  SquarePlay,
  Trash2,
  Upload,
} from "lucide-react";
import {
  frameCraftHasCover,
  type FactoryFrameCraftPackage,
} from "./factoryClient";
import { request } from "./panoramaClient";
import {
  FrameCraftTemplateSamples,
  TemplateSampleCover,
} from "./FrameCraftTemplateSamples";

interface FrameCraftSchema {
  key: string;
  kind: "pack" | "cover" | "opening" | "body" | "ending";
  name: string;
  cover_source?: NonNullable<
    FactoryFrameCraftPackage["schema"]
  >["cover_source"];
  parts?: Record<string, string>;
  canvas?: { width_px: number; height_px: number; fps: number };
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
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [importing, setImporting] = useState(false);
  const [samplePackage, setSamplePackage] =
    useState<FrameCraftPackageItem | null>(null);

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
        description="请在温度家桌面客户端中同步、导入与查看 FrameCraft 模板包。"
      />
    );
  }

  const data = statusQuery.data;
  const runtime = data?.runtime;
  const packages = (data?.packages || []).filter((pkg) => pkg.kind === "pack");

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
            成套模板包；制作视频请前往「影像工坊」统一创建。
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
                    key="studio"
                    type="link"
                    size="small"
                    icon={<SquarePlay size={13} />}
                    onClick={() => navigate("/studio")}
                  >
                    去影像工坊使用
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
    </div>
  );
}
