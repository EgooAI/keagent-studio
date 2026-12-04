import { MediaDrop } from "./MediaDrop";
import { useOpeningImport } from "./OpeningImport";
import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
} from "antd";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { FactoryOpeningClip } from "./factoryClient";
import { OpeningCaptions } from "./OpeningCaptions";
import { request } from "./panoramaClient";

export function OpeningVideos() {
  const { message } = App.useApp();
  const { importClip } = useOpeningImport();
  const [cropping, setCropping] = useState(false);
  const [seconds, setSeconds] = useState<number | null>(10);
  const [uploaded, setUploaded] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string }>();
  const videos = useQuery({
    queryKey: ["opening-videos"],
    queryFn: () => request<FactoryOpeningClip[]>("opening-videos"),
    enabled: !!window.desktop,
  });

  async function update(id?: string, cropSeconds?: number, files?: File[]) {
    setBusy(true);
    try {
      if (editing) {
        await request("opening-video-rename", editing);
        setEditing(undefined);
      } else if (id) {
        await request("opening-video-remove", { id });
        if (expanded === id) setExpanded(undefined);
      } else {
        const clip = await importClip(files, {
          saveToLibrary: true,
          seconds: cropSeconds,
        });
        if (!clip) return;
        setCropping(false);
        setUploaded(clip.id);
        setExpanded(clip.id);
      }
      await videos.refetch();
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "操作失败，请重试",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal
        title="修改开场视频名称"
        open={!!editing}
        confirmLoading={busy}
        okText="保存"
        cancelText="取消"
        okButtonProps={{ disabled: !editing?.name.trim() }}
        onCancel={() => setEditing(undefined)}
        onOk={() => void update()}
      >
        <Input
          data-diag-change="edit.OpeningVideos.开场视频名称"
          aria-label="开场视频名称"
          maxLength={80}
          value={editing?.name}
          onChange={(e) =>
            editing && setEditing({ ...editing, name: e.target.value })
          }
        />
      </Modal>
      <h2>开场视频库</h2>
      <p className="muted">
        开场视频可保存到个人素材库，制作时手动选择。支持 2–30 秒、50 MB 以内的
        MP4、MOV 或
        MKV。配置云存储后，已保存的视频会同步；字幕识别仅将原声音轨提交至阿里云百炼。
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
        disabled={!window.desktop || busy || dirty}
        onFiles={(files) => void update(undefined, undefined, files)}
      >
        <Button
          data-diag="ui.OpeningVideos.上传并保存视频"
          type="primary"
          loading={busy && !editing && !cropping}
          disabled={!window.desktop || busy || dirty}
          onClick={() => void update()}
        >
          上传并保存视频
        </Button>
        <Button
          data-diag="ui.OpeningVideos.从视频截取开头"
          disabled={!window.desktop || busy || dirty}
          onClick={() => setCropping(true)}
        >
          从视频截取开头
        </Button>
      </MediaDrop>
      <Modal
        title="从视频截取开头"
        open={cropping}
        onCancel={() => setCropping(false)}
        confirmLoading={busy}
        okText="选择视频并截取"
        okButtonProps={{
          disabled: seconds === null || seconds < 2 || seconds > 30,
        }}
        onOk={() => seconds !== null && void update(undefined, seconds)}
      >
        <MediaDrop
          label="或拖入要截取的视频"
          disabled={busy || seconds === null || seconds < 2 || seconds > 30}
          onFiles={(files) =>
            void update(undefined, seconds ?? undefined, files)
          }
        >
          <label>
            从视频起点保留的秒数{" "}
            <InputNumber
              aria-label="开场时长（秒）"
              min={2}
              max={30}
              step={0.1}
              value={seconds}
              onChange={setSeconds}
            />
          </label>
        </MediaDrop>
      </Modal>
      {videos.isSuccess && !videos.data.length && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无开场视频"
        />
      )}
      {!!videos.data?.length && (
        <div className="opening-library">
          {videos.data
            .slice()
            .reverse()
            .map((clip) => (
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
                      disabled={busy || dirty}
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
                    disabled={busy || dirty}
                    onClick={() => setEditing({ id: clip.id, name: clip.name })}
                  >
                    改名
                  </Button>
                  <Popconfirm
                    title="从账号视频库移除这段视频？"
                    okText="移除"
                    cancelText="取消"
                    onConfirm={() => update(clip.id)}
                    disabled={busy || (dirty && expanded === clip.id)}
                  >
                    <Button
                      type="text"
                      size="small"
                      aria-label={"移除 " + clip.name}
                      disabled={busy || (dirty && expanded === clip.id)}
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
                      disabled={busy || dirty}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          if (
                            await request("opening-original-export", {
                              id: clip.id,
                            })
                          )
                            void message.success(
                              "已导出开场原声，可用于声音复刻",
                            );
                        } catch (error) {
                          void message.error(
                            error instanceof Error ? error.message : "导出失败",
                          );
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      导出原声 WAV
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
