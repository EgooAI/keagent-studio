import { useCallback, useState } from "react";
import { Alert, Button, Empty, Popconfirm, Space } from "antd";
import {
  AudioLines,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Edit3,
  Scissors,
  Trash2,
  Upload,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { OpeningCaption } from "@keagent/shared-types";
import type { FactoryOpeningClip } from "./factoryClient";
import { MediaDrop } from "./MediaDrop";
import { OpeningCaptions } from "./OpeningCaptions";
import {
  OpeningCropModal,
  OpeningFilterBar,
  OpeningRenameModal,
  useOpeningClipFilter,
  useOpeningLibraryCrud,
} from "./OpeningLibraryShared";
import { request } from "./panoramaClient";
import "../pages/style-hub.css";

export function OpeningVideos() {
  const queryClient = useQueryClient();
  const [uploaded, setUploaded] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const videos = useQuery({
    queryKey: ["opening-videos"],
    queryFn: () => request<FactoryOpeningClip[]>("opening-videos"),
    enabled: !!window.desktop,
  });

  const crud = useOpeningLibraryCrud({
    onChanged: async () => {
      await videos.refetch();
    },
    onImported: (clip) => {
      setUploaded(clip.id);
      setExpanded(clip.id);
    },
    onRemoved: (id) => {
      if (expanded === id) setExpanded(undefined);
    },
  });

  const getCaptions = useCallback(
    (clip: FactoryOpeningClip) =>
      queryClient.getQueryData<OpeningCaption[]>([
        "opening-captions",
        clip.id,
      ]) ?? clip.captions,
    [queryClient],
  );

  const clips = videos.data ?? [];
  const { keyword, setKeyword, filter, setFilter, counts, filtered } =
    useOpeningClipFilter(clips, getCaptions);

  return (
    <>
      <OpeningRenameModal
        renaming={crud.renaming}
        busy={crud.busy}
        onChange={crud.setRenaming}
        onCancel={() => crud.setRenaming(undefined)}
        onSave={() => void crud.saveRename()}
      />
      <OpeningCropModal
        open={crud.cropping}
        busy={crud.busy}
        seconds={crud.cropSeconds}
        onSecondsChange={crud.setCropSeconds}
        onCancel={() => crud.setCropping(false)}
        onSubmit={(sec, files) => void crud.uploadOrCrop(sec, files)}
      />

      <header className="style-section-head">
        <div className="style-section-title-group">
          <h2>开场视频库</h2>
          <p>
            支持 2–30 秒、50 MB 以内的 MP4 / MOV / MKV
            视频；开启云同步后会自动同步到云端，字幕识别仅提交视频原声。
          </p>
        </div>
      </header>

      {!window.desktop && (
        <Alert type="info" showIcon title="请在桌面客户端管理开场视频" />
      )}
      {videos.error && (
        <Alert
          type="error"
          showIcon
          title="视频库读取失败"
          description={videos.error.message}
          action={
            <Button
              data-diag="ui.OpeningVideos.重试"
              onClick={() => void videos.refetch()}
            >
              重试
            </Button>
          }
        />
      )}

      <MediaDrop
        label="支持直接拖入 MP4 / MOV / MKV 开场视频"
        disabled={!window.desktop || crud.busy || dirty}
        onFiles={(files) => void crud.uploadOrCrop(undefined, files)}
      >
        <div className="media-drop-actions">
          <Button
            data-diag="ui.OpeningVideos.上传并保存视频"
            type="primary"
            icon={<Upload size={14} />}
            loading={crud.busy && !crud.renaming && !crud.cropping}
            disabled={!window.desktop || crud.busy || dirty}
            onClick={() => void crud.uploadOrCrop()}
          >
            上传并保存视频
          </Button>
          <Button
            data-diag="ui.OpeningVideos.从视频截取开头"
            icon={<Scissors size={14} />}
            disabled={!window.desktop || crud.busy || dirty}
            onClick={() => crud.setCropping(true)}
          >
            从视频截取开头
          </Button>
        </div>
      </MediaDrop>

      {clips.length > 3 && (
        <OpeningFilterBar
          keyword={keyword}
          onKeywordChange={setKeyword}
          filter={filter}
          onFilterChange={setFilter}
          counts={counts}
        />
      )}

      {videos.isSuccess && !clips.length && (
        <div className="voice-empty-surface">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无开场视频"
          />
        </div>
      )}
      {clips.length > 0 && filtered.length === 0 && (
        <div className="voice-empty-surface">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="没有匹配的开场视频，换个关键词或筛选条件试试"
          />
        </div>
      )}
      {!!filtered.length && (
        <div className="opening-library">
          {filtered.map((clip) => {
            const isExpanded = expanded === clip.id;
            const captionsReady = Array.isArray(getCaptions(clip));
            return (
              <section
                key={clip.id}
                className={`opening-library-item${isExpanded ? " is-expanded" : ""}`}
                aria-label={clip.name}
              >
                <header>
                  <h3>
                    <button
                      type="button"
                      className="opening-library-toggle"
                      aria-expanded={isExpanded}
                      aria-controls={
                        isExpanded ? "opening-panel-" + clip.id : undefined
                      }
                      disabled={crud.busy || dirty}
                      onClick={() =>
                        setExpanded(isExpanded ? undefined : clip.id)
                      }
                    >
                      {isExpanded ? (
                        <ChevronDown size={16} aria-hidden />
                      ) : (
                        <ChevronRight size={16} aria-hidden />
                      )}
                      <span className="opening-clip-icon" aria-hidden="true">
                        <Clapperboard size={15} />
                      </span>
                      <span title={clip.name}>{clip.name}</span>
                    </button>
                  </h3>
                  <div className="opening-clip-meta">
                    <span
                      className={`opening-clip-status${captionsReady ? " is-ready" : ""}`}
                    >
                      {captionsReady ? "字幕已就绪" : "展开校对字幕"}
                    </span>
                    <p className="opening-clip-duration">
                      {clip.duration.toFixed(1)} 秒
                    </p>
                  </div>
                  <Space size={4}>
                    <Button
                      data-diag="ui.OpeningVideos.改名"
                      size="small"
                      icon={<Edit3 size={13} />}
                      disabled={crud.busy || dirty}
                      onClick={() =>
                        crud.setRenaming({ id: clip.id, name: clip.name })
                      }
                    >
                      改名
                    </Button>
                    <Popconfirm
                      title="从账号视频库移除这段视频？"
                      okText="移除"
                      cancelText="取消"
                      onConfirm={() => crud.removeClip(clip.id)}
                      disabled={crud.busy || (dirty && isExpanded)}
                    >
                      <Button
                        type="text"
                        size="small"
                        danger
                        icon={<Trash2 size={13} />}
                        aria-label={"移除 " + clip.name}
                        disabled={crud.busy || (dirty && isExpanded)}
                      >
                        移除
                      </Button>
                    </Popconfirm>
                  </Space>
                </header>
                {isExpanded && (
                  <div
                    className="opening-library-panel"
                    id={"opening-panel-" + clip.id}
                  >
                    <div className="opening-panel-toolbar">
                      <span className="muted" style={{ fontSize: 13 }}>
                        可在下方预览画面并逐句校对开场字幕，或提取原声用于复刻专属音色。
                      </span>
                      <Button
                        data-diag="ui.OpeningVideos.导出原声 WAV"
                        size="small"
                        icon={<AudioLines size={14} />}
                        disabled={crud.busy || dirty}
                        onClick={() => void crud.exportOriginalWav(clip.id)}
                      >
                        提取原声（用于复刻声音）
                      </Button>
                    </div>
                    <OpeningCaptions
                      clip={clip}
                      auto={uploaded === clip.id}
                      onRepaired={async (selected) => {
                        await videos.refetch();
                        setUploaded(selected.id);
                        setExpanded(selected.id);
                      }}
                      onDirtyChange={setDirty}
                    />
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
