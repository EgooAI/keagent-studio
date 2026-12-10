import { useState } from "react";
import { App, Input, InputNumber, Modal, Segmented } from "antd";
import { Search } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { OpeningCaption } from "@keagent/shared-types";
import type { FactoryOpeningClip } from "./factoryClient";
import { MediaDrop } from "./MediaDrop";
import { useOpeningImport } from "./OpeningImport";
import { request } from "./panoramaClient";

export type OpeningDurationFilter = "all" | "ready" | "short" | "long";

export function useOpeningLibraryCrud(options?: {
  onChanged?: () => void | Promise<void>;
  onImported?: (clip: FactoryOpeningClip) => void | Promise<void>;
  onRemoved?: (id: string) => void;
}) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { importClip } = useOpeningImport();
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const [cropping, setCropping] = useState(false);
  const [cropSeconds, setCropSeconds] = useState<number | null>(10);

  async function notifyChanged() {
    await queryClient.invalidateQueries({ queryKey: ["opening-videos"] });
    await options?.onChanged?.();
  }

  async function uploadOrCrop(cropSec?: number, files?: File[]) {
    setBusy(true);
    try {
      const clip = await importClip(files, {
        saveToLibrary: true,
        seconds: cropSec,
      });
      if (!clip) return undefined;
      setCropping(false);
      await notifyChanged();
      await options?.onImported?.(clip);
      return clip;
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "上传开场视频失败",
      );
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function saveRename() {
    if (!renaming || !renaming.name.trim()) return false;
    setBusy(true);
    try {
      await request("opening-video-rename", {
        id: renaming.id,
        name: renaming.name.trim(),
      });
      setRenaming(undefined);
      await notifyChanged();
      void message.success("已更新片头名称");
      return true;
    } catch (error) {
      void message.error(error instanceof Error ? error.message : "改名失败");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function removeClip(id: string) {
    setBusy(true);
    try {
      await request("opening-video-remove", { id });
      options?.onRemoved?.(id);
      await notifyChanged();
      void message.success("已从片头库移除");
      return true;
    } catch (error) {
      void message.error(error instanceof Error ? error.message : "移除失败");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function exportOriginalWav(id: string) {
    setBusy(true);
    try {
      if (await request("opening-original-export", { id })) {
        void message.success("已导出开场原声，可用于声音复刻");
      }
    } catch (error) {
      void message.error(error instanceof Error ? error.message : "导出失败");
    } finally {
      setBusy(false);
    }
  }

  return {
    busy,
    renaming,
    setRenaming,
    cropping,
    setCropping,
    cropSeconds,
    setCropSeconds,
    uploadOrCrop,
    saveRename,
    removeClip,
    exportOriginalWav,
  };
}

export function OpeningRenameModal({
  renaming,
  busy,
  onChange,
  onCancel,
  onSave,
}: {
  renaming?: { id: string; name: string };
  busy: boolean;
  onChange: (next: { id: string; name: string }) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <Modal
      title="修改开场视频名称"
      open={!!renaming}
      confirmLoading={busy}
      okText="保存"
      cancelText="取消"
      okButtonProps={{ disabled: !renaming?.name.trim() }}
      onCancel={onCancel}
      onOk={onSave}
    >
      <p className="muted" style={{ marginTop: 0 }}>
        建议改成「穿搭 + 适用房源」方便快速查找，例如：西装-通用好房开场.mp4
      </p>
      <Input
        data-diag-change="edit.OpeningVideos.开场视频名称"
        aria-label="开场视频名称"
        maxLength={80}
        value={renaming?.name}
        onChange={(e) =>
          renaming && onChange({ ...renaming, name: e.target.value })
        }
        onPressEnter={onSave}
      />
    </Modal>
  );
}

export function OpeningCropModal({
  open,
  busy,
  seconds,
  onSecondsChange,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  busy: boolean;
  seconds: number | null;
  onSecondsChange: (val: number | null) => void;
  onCancel: () => void;
  onSubmit: (seconds: number, files?: File[]) => void;
}) {
  const invalid = seconds === null || seconds < 2 || seconds > 30;
  return (
    <Modal
      title="从视频截取开头"
      open={open}
      onCancel={onCancel}
      confirmLoading={busy}
      okText="选择视频并截取"
      cancelText="取消"
      okButtonProps={{ disabled: invalid }}
      onOk={() => seconds !== null && onSubmit(seconds)}
    >
      <MediaDrop
        label="或拖入要截取的视频"
        disabled={busy || invalid}
        onFiles={(files) => seconds !== null && onSubmit(seconds, files)}
      >
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span>从视频起点保留的秒数</span>
          <InputNumber
            aria-label="开场时长（秒）"
            min={2}
            max={30}
            step={0.1}
            value={seconds}
            onChange={onSecondsChange}
          />
        </label>
      </MediaDrop>
    </Modal>
  );
}

export function useOpeningClipFilter(
  clips: FactoryOpeningClip[],
  getCaptions: (clip: FactoryOpeningClip) => OpeningCaption[] | undefined,
  getSearchText?: (clip: FactoryOpeningClip, cues?: OpeningCaption[]) => string,
) {
  const [keyword, setKeyword] = useState("");
  const [filter, setFilter] = useState<OpeningDurationFilter>("all");

  const ordered = clips.slice().reverse();

  let ready = 0;
  let short = 0;
  let long = 0;
  for (const clip of ordered) {
    if (Array.isArray(getCaptions(clip))) ready += 1;
    if (clip.duration <= 6) short += 1;
    else long += 1;
  }
  const counts = { all: ordered.length, ready, short, long };

  const q = keyword.trim().toLowerCase();
  const filtered = ordered.filter((clip) => {
    const cues = getCaptions(clip);
    if (filter === "ready" && !Array.isArray(cues)) return false;
    if (filter === "short" && clip.duration > 6) return false;
    if (filter === "long" && clip.duration <= 6) return false;
    if (!q) return true;
    const hay = (
      getSearchText
        ? getSearchText(clip, cues)
        : `${clip.name} ${(cues ?? []).map((c) => c.text).join(" ")}`
    ).toLowerCase();
    return hay.includes(q);
  });

  return { keyword, setKeyword, filter, setFilter, counts, filtered };
}

export function OpeningFilterBar({
  keyword,
  onKeywordChange,
  filter,
  onFilterChange,
  counts,
}: {
  keyword: string;
  onKeywordChange: (value: string) => void;
  filter: OpeningDurationFilter;
  onFilterChange: (value: OpeningDurationFilter) => void;
  counts: { all: number; ready: number; short: number; long: number };
}) {
  return (
    <div
      className="studio-drawer-toolbar"
      style={{ display: "flex", flexWrap: "wrap", gap: 10, margin: "12px 0" }}
    >
      <Input
        allowClear
        prefix={<Search size={15} />}
        placeholder="按台词或名称搜索，如：南北通透、学区、急售、西装…"
        value={keyword}
        onChange={(e) => onKeywordChange(e.target.value)}
        style={{ flex: 1, minWidth: 220 }}
      />
      <Segmented
        value={filter}
        onChange={(val) => onFilterChange(val as OpeningDurationFilter)}
        options={[
          { label: `全部 (${counts.all})`, value: "all" },
          { label: `字幕就绪 (${counts.ready})`, value: "ready" },
          { label: `短开场 ≤6s (${counts.short})`, value: "short" },
          { label: `详讲 >6s (${counts.long})`, value: "long" },
        ]}
      />
    </div>
  );
}
