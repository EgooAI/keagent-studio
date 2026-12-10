import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Segmented, Spin } from "antd";
import { request } from "./panoramaClient";

const baseTabs = [
  { value: "cover", label: "封面样板" },
  { value: "caption", label: "字幕样板" },
  { value: "video", label: "样片视频" },
];

export function useTemplateAttachments(packageId?: string) {
  return useQuery({
    queryKey: ["framecraft-attached-samples", packageId],
    queryFn: () =>
      request<{ coverUrl?: string; captionUrl?: string; videoUrl?: string }>(
        "framecraft-attached-samples",
        { packageId },
      ),
    enabled: !!packageId,
    staleTime: Infinity,
    retry: false,
  });
}

export function TemplateSampleCover({
  packageId,
  hasCover,
}: {
  packageId: string;
  hasCover: boolean;
}) {
  const attached = useTemplateAttachments(packageId);
  const sample = useQuery({
    queryKey: ["framecraft-sample-cover", packageId],
    queryFn: () =>
      request<{ coverUrl: string }>("framecraft-preview", {
        packageId,
        coverOnly: true,
        property: { community: "示例小区" },
        copy: {
          cover_title: "看看窗边的采光",
          cover_subtitle: "建面89㎡ · 两室一厅",
        },
      }),
    enabled: attached.isSuccess && !attached.data.coverUrl && hasCover,
    staleTime: Infinity,
    retry: false,
  });
  if (attached.data?.coverUrl)
    return (
      <img
        src={attached.data.coverUrl}
        alt="模板封面样板"
        className="template-sample-media"
      />
    );
  if (!hasCover) return <Empty description="当前模板不包含单独封面" />;
  if (sample.isError)
    return (
      <Alert
        type="error"
        message={sample.error.message}
        action={<Button onClick={() => void sample.refetch()}>重试</Button>}
      />
    );
  if (!sample.data) return <Spin aria-label="正在生成封面样板" />;
  return (
    <img
      src={sample.data.coverUrl}
      alt="模板封面样板"
      className="template-sample-media"
    />
  );
}

export function FrameCraftTemplateSamples({
  packageId,
  openingPreview,
  activeTab,
  onTabChange,
  children,
}: {
  packageId?: string;
  openingPreview?: ReactNode;
  activeTab?: string;
  onTabChange?: (tab: string) => void;
  children: ReactNode;
}) {
  const [internalTab, setInternalTab] = useState("cover");
  const rawTab = activeTab ?? internalTab;
  const tab = !openingPreview && rawTab === "opening" ? "cover" : rawTab;

  const setTab = (next: string) => {
    setInternalTab(next);
    onTabChange?.(next);
  };

  useEffect(() => {
    if (!openingPreview && rawTab === "opening") {
      setInternalTab("cover");
      onTabChange?.("cover");
    }
  }, [openingPreview, rawTab, onTabChange]);

  const tabs = openingPreview
    ? [
        { value: "cover", label: "封面样板" },
        { value: "opening", label: "开场预演" },
        { value: "caption", label: "字幕样板" },
        { value: "video", label: "样片视频" },
      ]
    : baseTabs;

  const attached = useTemplateAttachments(packageId);
  const included =
    tab === "video" ? attached.data?.videoUrl : attached.data?.captionUrl;
  const samples = useQuery({
    queryKey: ["framecraft-template-samples", packageId],
    queryFn: () =>
      request<{ videoUrl: string; captionUrl: string | null }>(
        "framecraft-samples",
        { packageId },
      ),
    enabled:
      attached.isSuccess &&
      tab !== "cover" &&
      tab !== "opening" &&
      !included,
    retry: false,
    staleTime: Infinity,
  });
  if (!packageId) return <>{children}</>;
  return (
    <div className="template-sample-gallery">
      <Segmented
        block
        size="small"
        aria-label="模板样板"
        value={tab}
        options={tabs}
        onChange={(val) => setTab(String(val))}
      />
      {tab === "opening" && openingPreview ? (
        openingPreview
      ) : attached.isError ? (
        <Alert
          type="error"
          message="读取模板样板失败"
          description={attached.error.message}
          action={
            <Button size="small" onClick={() => void attached.refetch()}>
              重试
            </Button>
          }
        />
      ) : !attached.data ? (
        <Spin aria-label="正在读取模板样板" />
      ) : tab === "cover" ? (
        children
      ) : !included && samples.isError ? (
        <Alert
          type="error"
          message="样片生成失败"
          description={samples.error.message}
          action={
            <Button size="small" onClick={() => void samples.refetch()}>
              重试
            </Button>
          }
        />
      ) : !included && !samples.data ? (
        <div role="status" className="template-sample-status">
          <Spin />
          <span>正在用此模板制作样片，首次生成需要一点时间。</span>
        </div>
      ) : tab === "video" ? (
        <video
          key={included || samples.data?.videoUrl}
          controls
          playsInline
          preload="metadata"
          aria-label="样片视频"
          src={included || samples.data?.videoUrl}
          className="template-sample-media"
        />
      ) : included || samples.data?.captionUrl ? (
        <img
          src={included || samples.data?.captionUrl || undefined}
          alt="样片中的字幕效果"
          className="template-sample-media"
        />
      ) : (
        <Empty description="这部样片中没有可见字幕" />
      )}
    </div>
  );
}
