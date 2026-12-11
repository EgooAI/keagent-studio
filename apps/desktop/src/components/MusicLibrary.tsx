import { usePreviewPlayback } from "./MediaPreview";
import { MediaDrop, importMedia } from "./MediaDrop";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Input,
  Modal,
  Popconfirm,
  Select,
  Tag,
  Space,
} from "antd";
import {
  Edit3,
  FolderPlus,
  Music2,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { request } from "./panoramaClient";
import "../pages/style-hub.css";

type MusicTrack = {
  id: string;
  name: string;
  duration: number;
  builtin?: boolean;
  cloud?: boolean;
  style?: string;
  scene?: string;
  category?: string;
  url: string;
};

export function musicGroup(track: MusicTrack) {
  return track.cloud
    ? ["云端曲库", track.style, track.scene].filter(Boolean).join(" · ")
    : track.builtin
      ? "内置音乐"
      : track.category || "未分类";
}

export function useMusicTracks(enabled: boolean) {
  return useQuery({
    queryKey: ["background-music"],
    queryFn: () => request<MusicTrack[]>("music-tracks"),
    enabled,
  });
}

let mediaIntent = 0;
export function reserveAudioPlayback() {
  const intent = ++mediaIntent;
  playing?.pause();
  return () => intent === mediaIntent;
}

let playing: HTMLMediaElement | null = null;
export function playExclusiveAudio(element: HTMLMediaElement) {
  mediaIntent++;
  if (playing !== element) playing?.pause();
  playing = element;
}
export function releaseAudio(element: HTMLMediaElement | null) {
  if (element && playing === element) {
    element.pause();
    playing = null;
  }
}

export function QuickMusicListenButton({
  track,
  disabled,
}: {
  track: MusicTrack;
  disabled?: boolean;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const preview = usePreviewPlayback("audio", track.url, track.id);

  useEffect(() => {
    const el = audio.current;
    setIsPlaying(false);
    return () => {
      releaseAudio(el);
    };
  }, [track.id, track.url, preview.attempt]);

  const toggle = () => {
    const el = audio.current;
    if (!el) return;
    if (isPlaying && !el.paused) {
      el.pause();
      releaseAudio(el);
      setIsPlaying(false);
      return;
    }
    el.volume = 0.35;
    el.currentTime = 0;
    playExclusiveAudio(el);
    void el.play().catch(() => {
      setIsPlaying(false);
    });
  };

  return (
    <>
      <Button size="small" disabled={disabled} onClick={toggle}>
        {isPlaying ? "停止试听" : "试听曲风"}
      </Button>
      <audio
        key={preview.attempt}
        ref={audio}
        src={preview.url}
        preload="none"
        aria-label={`试听 ${track.name}`}
        style={{ display: "none" }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          releaseAudio(audio.current);
        }}
        onError={(event) => {
          setIsPlaying(false);
          void preview.failed(event.currentTarget.error?.code);
        }}
      />
    </>
  );
}

export function MusicPreview({
  track,
  volume = 100,
}: {
  track: MusicTrack;
  volume?: number;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const preview = usePreviewPlayback("audio", track.url, track.id);
  useEffect(() => {
    if (audio.current) audio.current.volume = volume / 100;
  }, [volume, preview.attempt]);
  useEffect(() => {
    const element = audio.current;
    return () => {
      if (playing === element) {
        element?.pause();
        playing = null;
      }
    };
  }, [preview.attempt, track.url]);
  return (
    <>
      <audio
        key={preview.attempt}
        ref={audio}
        style={{ width: 244, maxWidth: "100%" }}
        src={preview.url}
        autoPlay={preview.attempt > 0}
        controls
        preload="none"
        aria-label={`试听 ${track.name}`}
        onPlay={(event) => {
          playExclusiveAudio(event.currentTarget);
        }}
        onEnded={(event) => {
          if (playing === event.currentTarget) playing = null;
        }}
        onError={(event) =>
          void preview.failed(event.currentTarget.error?.code)
        }
      />
      {preview.message && (
        <small role="status">
          {preview.message}{" "}
          <button
            data-diag="ui.MusicLibrary.重试试听"
            type="button"
            onClick={preview.retry}
          >
            重试试听
          </button>
        </small>
      )}
    </>
  );
}

function BuiltinTracks({
  tracks,
  onSelect,
  onRefresh,
  refreshing,
  heading,
}: {
  tracks: MusicTrack[];
  onSelect?: (id: string) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  heading?: string;
}) {
  const [style, setStyle] = useState("");
  const [scene, setScene] = useState("");
  const builtins = tracks.filter((t) => t.builtin);
  const styles = [
    ...new Set(builtins.map((t) => t.style).filter((v): v is string => !!v)),
  ];
  const scenes = [
    ...new Set(builtins.map((t) => t.scene).filter((v): v is string => !!v)),
  ];
  const visibleTracks = builtins.filter(
    (t) => (!style || t.style === style) && (!scene || t.scene === scene),
  );
  return (
    <section className="music-studio-section">
      <div className="music-section-bar">
        {heading && (
          <h3>
            <Sparkles size={15} aria-hidden="true" />
            {heading}
          </h3>
        )}
        <Space wrap size={8}>
          <Select
            aria-label="内置音乐风格"
            virtual={false}
            style={{ minWidth: 120 }}
            value={style}
            onChange={setStyle}
            options={[
              { value: "", label: "全部风格" },
              ...styles.map((value) => ({ value, label: value })),
            ]}
          />
          <Select
            aria-label="内置音乐场景"
            virtual={false}
            style={{ minWidth: 120 }}
            value={scene}
            onChange={setScene}
            options={[
              { value: "", label: "全部场景" },
              ...scenes.map((value) => ({ value, label: value })),
            ]}
          />
          {onRefresh && (
            <Button
              data-diag="ui.MusicLibrary.刷新曲库"
              icon={<RefreshCw size={13} />}
              loading={refreshing}
              onClick={onRefresh}
            >
              刷新曲库
            </Button>
          )}
        </Space>
      </div>
      {!visibleTracks.length && <p className="muted">当前筛选下没有曲目</p>}
      <div className="music-track-list">
        {visibleTracks.map((track) => (
          <div className="settings-music-row" key={track.id}>
            <div className="music-track-info">
              <span className="music-track-icon" aria-hidden="true">
                <Music2 size={15} />
              </span>
              <div className="music-track-text">
                <div className="music-track-title-row">
                  <strong>{track.name}</strong>
                </div>
                <small>
                  {track.style
                    ? [
                        track.style,
                        track.scene,
                        track.duration.toFixed(1) + " 秒",
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : track.duration.toFixed(1) + " 秒"}
                </small>
              </div>
            </div>
            <div className="music-track-controls">
              <MusicPreview track={track} />
              {onSelect && (
                <Button
                  data-diag="ui.MusicLibrary.选用"
                  type="primary"
                  size="small"
                  autoInsertSpace={false}
                  onClick={() => onSelect(track.id)}
                >
                  选用
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function BuiltinMusicPicker({
  tracks,
  onSelect,
  disabled,
}: {
  tracks: MusicTrack[];
  onSelect: (id: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        data-diag="ui.MusicLibrary.试听选曲"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        试听选曲
      </Button>
      <Modal
        title="试听内置曲库"
        open={open}
        onCancel={() => setOpen(false)}
        footer={null}
        width={740}
        destroyOnHidden
      >
        <BuiltinTracks
          tracks={tracks}
          onSelect={(id) => {
            onSelect(id);
            setOpen(false);
          }}
        />
      </Modal>
    </>
  );
}

export function MusicLibrary() {
  const { message } = App.useApp();
  const desktop = !!window.desktop;
  const tracks = useMusicTracks(desktop);
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      const latest = await request<MusicTrack[]>("music-tracks", {
        refresh: true,
      });
      queryClient.setQueryData(["background-music"], latest);
    } catch (e) {
      void message.error(e instanceof Error ? e.message : "云端曲库刷新失败");
    } finally {
      setRefreshing(false);
    }
  }

  const categories = useQuery({
    queryKey: ["music-categories"],
    queryFn: () => request<string[]>("music-categories"),
    enabled: desktop,
  });
  const [filter, setFilter] = useState("全部");
  const [collection, setCollection] = useState<{
    previous?: string;
    name: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    category: string;
  }>();

  async function change(
    method:
      | "music-import"
      | "music-rename"
      | "music-remove"
      | "music-category-change",
    input?: unknown,
    files?: File[],
  ) {
    setBusy(true);
    try {
      if (method === "music-import") {
        const result = await importMedia<{
          imported: MusicTrack[];
          skipped: number;
          failed: { file: string; reason: string }[];
        }>(method, files, input);
        const summary =
          "已导入 " +
          result.imported.length +
          " 首音乐，跳过 " +
          result.skipped +
          " 首重复";
        if (result.failed.length)
          void message.warning(
            summary +
              "，失败 " +
              result.failed.length +
              " 首：" +
              result.failed[0].file +
              " · " +
              result.failed[0].reason,
          );
        else if (result.imported.length || result.skipped)
          void message.success(summary);
      } else await request(method, input);
      if (method === "music-rename") setEditing(undefined);
      if (method === "music-category-change") {
        const nextChange = input as { name?: string };
        setFilter(nextChange.name?.trim() || "全部");
        setCollection(undefined);
      }
      await Promise.all([tracks.refetch(), categories.refetch()]);
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "操作失败，请重试",
      );
    } finally {
      setBusy(false);
    }
  }

  const userTracks = tracks.data?.filter((track) => !track.builtin) ?? [];
  const names = [
    ...new Set([
      ...(categories.data ?? []),
      ...userTracks.flatMap((t) => (t.category ? [t.category] : [])),
    ]),
  ];
  const activeCategory = names.includes(filter) ? filter : undefined;
  const visibleUserTracks = userTracks.filter(
    (track) => filter === "全部" || (track.category || "未分类") === filter,
  );

  return (
    <>
      <header className="style-section-head">
        <div className="style-section-title-group">
          <h2>背景音乐库</h2>
          <p>
            支持 MP3、WAV、M4A、AAC、FLAC、OGG 和 WebM（50 MB
            以内）；人声讲解时会自动柔和压低配乐，保存后可在同账号云端同步。
          </p>
        </div>
      </header>

      {desktop ? (
        <MediaDrop
          label="或拖入一首或多首音乐直接入库"
          multiple
          disabled={busy}
          onFiles={(files) =>
            void change("music-import", { category: activeCategory }, files)
          }
        >
          <div className="media-drop-actions">
            <Button
              data-diag="ui.MusicLibrary.上传音乐"
              type="primary"
              icon={<Upload size={14} />}
              loading={busy}
              onClick={() =>
                void change("music-import", { category: activeCategory })
              }
            >
              上传音乐
            </Button>
          </div>
        </MediaDrop>
      ) : (
        <Alert type="info" showIcon title="请在桌面客户端管理背景音乐" />
      )}

      {tracks.isLoading && <p role="status">正在读取背景音乐库…</p>}
      {tracks.isError && (
        <Alert
          type="error"
          showIcon
          title="背景音乐库读取失败"
          action={
            <Button
              data-diag="ui.MusicLibrary.重试"
              onClick={() => void tracks.refetch()}
            >
              重试
            </Button>
          }
        />
      )}

      {tracks.isSuccess && (
        <div className="music-studio-sections">
          <BuiltinTracks
            heading="内置音乐"
            tracks={tracks.data}
            refreshing={refreshing}
            onRefresh={() => void refresh()}
          />

          <section className="music-studio-section">
            <div className="music-section-bar">
              <h3>
                <Music2 size={15} aria-hidden="true" />
                我的音乐
              </h3>
              <Space wrap size={8}>
                <Select
                  aria-label="筛选音乐合集"
                  style={{ minWidth: 120 }}
                  value={filter}
                  onChange={setFilter}
                  disabled={busy}
                  options={["全部", ...names, "未分类"].map((value) => ({
                    value,
                  }))}
                />
                <Button
                  data-diag="ui.MusicLibrary.新建合集"
                  icon={<FolderPlus size={14} />}
                  disabled={busy}
                  onClick={() => setCollection({ name: "" })}
                >
                  新建合集
                </Button>
                {activeCategory && (
                  <>
                    <Button
                      data-diag="ui.MusicLibrary.合集改名"
                      disabled={busy}
                      onClick={() =>
                        setCollection({
                          previous: activeCategory,
                          name: activeCategory,
                        })
                      }
                    >
                      合集改名
                    </Button>
                    <Popconfirm
                      title="删除合集并将其中的曲目移到未分类？"
                      okText="删除合集"
                      cancelText="取消"
                      onConfirm={() =>
                        change("music-category-change", {
                          action: "remove",
                          previous: activeCategory,
                        })
                      }
                    >
                      <Button danger disabled={busy}>
                        删除合集
                      </Button>
                    </Popconfirm>
                  </>
                )}
              </Space>
            </div>

            {userTracks.length === 0 ? (
              <div className="voice-empty-surface">
                <p className="muted">
                  上传自己的音乐后，即可在影像工坊创作时选用。
                </p>
              </div>
            ) : (
              <div className="music-track-list">
                {visibleUserTracks.map((track) => (
                  <div className="settings-music-row" key={track.id}>
                    <div className="music-track-info">
                      <span className="music-track-icon" aria-hidden="true">
                        <Music2 size={15} />
                      </span>
                      <div className="music-track-text">
                        <div className="music-track-title-row">
                          <strong>{track.name}</strong>
                          <Tag>{track.category || "未分类"}</Tag>
                        </div>
                        <small>{track.duration.toFixed(1)} 秒</small>
                      </div>
                    </div>
                    <div className="music-track-controls">
                      <MusicPreview track={track} />
                      <Space wrap size={6}>
                        <Button
                          data-diag="ui.MusicLibrary.改名 / 分类"
                          size="small"
                          icon={<Edit3 size={13} />}
                          disabled={busy}
                          autoInsertSpace={false}
                          onClick={() =>
                            setEditing({
                              id: track.id,
                              name: track.name,
                              category: track.category || "",
                            })
                          }
                        >
                          改名 / 分类
                        </Button>
                        <Popconfirm
                          title="从音乐库移除这首音乐？"
                          description="已创建的任务仍可使用这首音乐。"
                          okText="移除"
                          cancelText="取消"
                          onConfirm={() =>
                            change("music-remove", { id: track.id })
                          }
                        >
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<Trash2 size={13} />}
                            disabled={busy}
                            autoInsertSpace={false}
                          >
                            移除
                          </Button>
                        </Popconfirm>
                      </Space>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      <Modal
        title={collection?.previous ? "合集改名" : "新建合集"}
        open={!!collection}
        onCancel={() => setCollection(undefined)}
        confirmLoading={busy}
        okText="保存"
        cancelText="取消"
        okButtonProps={{
          disabled:
            !collection?.name.trim() ||
            collection.name.trim() === collection.previous,
        }}
        onOk={() =>
          void change("music-category-change", {
            ...collection,
            action: collection?.previous ? "rename" : "create",
          })
        }
      >
        <Input
          data-diag-change="edit.MusicLibrary.合集名称"
          aria-label="合集名称"
          value={collection?.name}
          maxLength={30}
          onChange={(e) =>
            collection && setCollection({ ...collection, name: e.target.value })
          }
        />
      </Modal>
      <Modal
        title="修改曲目名称"
        open={!!editing}
        onCancel={() => setEditing(undefined)}
        okText="保存"
        cancelText="取消"
        confirmLoading={busy}
        okButtonProps={{
          disabled: !editing?.name.trim(),
          autoInsertSpace: false,
        }}
        onOk={() => void change("music-rename", editing)}
      >
        <div style={{ display: "grid", gap: 10 }}>
          <div>
            <label
              htmlFor="settings-music-name"
              style={{ display: "block", marginBottom: 6, fontWeight: 600 }}
            >
              曲目名称
            </label>
            <Input
              id="settings-music-name"
              value={editing?.name ?? ""}
              maxLength={80}
              onChange={(event) =>
                setEditing(
                  (current) =>
                    current && { ...current, name: event.target.value },
                )
              }
            />
          </div>
          <div>
            <label
              htmlFor="settings-music-category"
              style={{ display: "block", marginBottom: 6, fontWeight: 600 }}
            >
              所属合集
            </label>
            <Select
              id="settings-music-category"
              style={{ width: "100%" }}
              value={editing?.category}
              options={[
                { value: "", label: "未分类" },
                ...names.map((value) => ({ value, label: value })),
              ]}
              onChange={(category) =>
                editing && setEditing({ ...editing, category })
              }
            />
          </div>
        </div>
      </Modal>
    </>
  );
}
