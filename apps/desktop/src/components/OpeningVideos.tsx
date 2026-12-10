import { useCallback, useState } from "react";
import { Alert, Button, Empty, Popconfirm } from "antd";
import { ChevronDown, ChevronRight } from "lucide-react";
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

      <h2>开场视频库</h2>
      <p className="muted">
        开场视频可保存到个人素材库，制作视频时选用。支持 2–30 秒、50 MB 以内的
        MP4、MOV 或 MKV
        视频；开启云同步后会自动同步到云端，字幕识别仅提交视频原声。
      </p>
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
        label="或拖入开场视频"
        disabled={!window.desktop || crud.busy || dirty}
        onFiles={(files) => void crud.uploadOrCrop(undefined, files)}
      >
        <Button
          data-diag="ui.OpeningVideos.上传并保存视频"
          type="primary"
          loading={crud.busy && !crud.renaming && !crud.cropping}
          disabled={!window.desktop || crud.busy || dirty}
          onClick={() => void crud.uploadOrCrop()}
        >
          上传并保存视频
        </Button>
        <Button
          data-diag="ui.OpeningVideos.从视频截取开头"
          disabled={!window.desktop || crud.busy || dirty}
          onClick={() => crud.setCropping(true)}
        >
          从视频截取开头
        </Button>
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
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无开场视频"
        />
      )}
      {clips.length > 0 && filtered.length === 0 && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="没有匹配的开场视频，换个关键词或筛选条件试试"
        />
      )}
      {!!filtered.length && (
        <div className="opening-library">
          {filtered.map((clip) => (
            <section
              key={clip.id}
              className="opening-library-item"
              aria-label={clip.name}
            >
              <header>
                <h3>
                  <button
                    type="button"
                    className="opening-library-toggle"
                    aria-expanded={expanded === clip.id}
                    aria-controls={
                      expanded === clip.id
                        ? "opening-panel-" + clip.id
                        : undefined
                    }
                    disabled={crud.busy || dirty}
                    onClick={() =>
                      setExpanded(expanded === clip.id ? undefined : clip.id)
                    }
                  >
                    {expanded === clip.id ? (
                      <ChevronDown size={16} aria-hidden />
                    ) : (
                      <ChevronRight size={16} aria-hidden />
                    )}
                    <span title={clip.name}>{clip.name}</span>
                  </button>
                </h3>
                <p>{clip.duration.toFixed(1)} 秒</p>
                <Button
                  data-diag="ui.OpeningVideos.改名"
                  size="small"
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
                  disabled={crud.busy || (dirty && expanded === clip.id)}
                >
                  <Button
                    type="text"
                    size="small"
                    aria-label={"移除 " + clip.name}
                    disabled={crud.busy || (dirty && expanded === clip.id)}
                  >
                    移除
                  </Button>
                </Popconfirm>
              </header>
              {expanded === clip.id && (
                <div
                  className="opening-library-panel"
                  id={"opening-panel-" + clip.id}
                >
                  <Button
                    data-diag="ui.OpeningVideos.导出原声 WAV"
                    disabled={crud.busy || dirty}
                    onClick={() => void crud.exportOriginalWav(clip.id)}
                  >
                    提取原声（用于复刻声音）
                  </Button>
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
          ))}
        </div>
      )}
    </>
  );
}
