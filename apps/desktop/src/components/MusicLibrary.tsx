import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
import { request } from "./panoramaClient";

type MusicTrack = {
  id: string;
  name: string;
  duration: number;
  builtin?: boolean;
  category?: string;
  url: string;
};

export function useMusicTracks(enabled: boolean) {
  return useQuery({
    queryKey: ["background-music"],
    queryFn: () => request<MusicTrack[]>("music-tracks"),
    enabled,
  });
}

let playing: HTMLAudioElement | null = null;
export function playExclusiveAudio(element: HTMLAudioElement) {
  if (playing !== element) playing?.pause();
  playing = element;
}
export function releaseAudio(element: HTMLAudioElement | null) {
  if (element && playing === element) {
    element.pause();
    playing = null;
  }
}

export function MusicPreview({
  track,
  volume = 100,
}: {
  track: MusicTrack;
  volume?: number;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (audio.current) audio.current.volume = volume / 100;
  }, [volume]);
  useEffect(() => {
    const element = audio.current;
    return () => {
      if (playing === element) {
        element?.pause();
        playing = null;
      }
    };
  }, []);
  return (
    <>
      <audio
        ref={audio}
        style={{ width: 260, maxWidth: "100%" }}
        src={track.url}
        controls
        preload="none"
        aria-label={`试听 ${track.name}`}
        onPlay={(event) => {
          playExclusiveAudio(event.currentTarget);
        }}
        onEnded={(event) => {
          if (playing === event.currentTarget) playing = null;
        }}
        onError={() => setFailed(true)}
        onCanPlay={() => setFailed(false)}
      />
      {failed && (
        <small role="status">无法播放此曲目。请检查本机音乐文件。</small>
      )}
    </>
  );
}

export function MusicLibrary() {
  const { message } = App.useApp();
  const desktop = !!window.desktop;
  const tracks = useMusicTracks(desktop);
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
  ) {
    setBusy(true);
    try {
      if (method === "music-import") {
        const result = await request<{
          imported: MusicTrack[];
          skipped: number;
          failed: { file: string; reason: string }[];
        }>(method, input);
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
        const change = input as { name?: string };
        setFilter(change.name?.trim() || "全部");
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
  return (
    <>
      <h2>背景音乐库</h2>
      <p className="muted">
        添加 MP3 或 WAV（50 MB
        以内）。保存的音乐可在同一账号的个人云素材库中同步。
      </p>
      {desktop ? (
        <Button
          type="primary"
          loading={busy}
          onClick={() =>
            void change("music-import", { category: activeCategory })
          }
        >
          上传音乐
        </Button>
      ) : (
        <Alert type="info" showIcon title="请在桌面客户端管理背景音乐" />
      )}
      {tracks.isLoading && <p role="status">正在读取背景音乐库…</p>}
      {tracks.isError && (
        <Alert
          type="error"
          showIcon
          title="背景音乐库读取失败"
          action={<Button onClick={() => void tracks.refetch()}>重试</Button>}
        />
      )}
      {tracks.isSuccess && (
        <>
          <h3 className="settings-music-heading">内置音乐</h3>
          <div className="settings-music-list">
            {tracks.data
              .filter((track) => track.builtin)
              .map((track) => (
                <div className="settings-music-row" key={track.id}>
                  <div>
                    <strong>{track.name}</strong>
                    <small>{track.duration.toFixed(1)} 秒</small>
                  </div>
                  <MusicPreview track={track} />
                </div>
              ))}
          </div>
          <h3 className="settings-music-heading">我的音乐</h3>
          <Space wrap>
            <Select
              aria-label="筛选音乐合集"
              value={filter}
              onChange={setFilter}
              disabled={busy}
              options={["全部", ...names, "未分类"].map((value) => ({ value }))}
            />
            <Button disabled={busy} onClick={() => setCollection({ name: "" })}>
              新建合集
            </Button>
            {activeCategory && (
              <>
                <Button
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
                  <Button disabled={busy}>删除合集</Button>
                </Popconfirm>
              </>
            )}
          </Space>
          {userTracks.length === 0 && (
            <p className="muted">上传自己的音乐后，即可在新建视频时选择。</p>
          )}
          <div className="settings-music-list">
            {userTracks
              .filter(
                (track) =>
                  filter === "全部" || (track.category || "未分类") === filter,
              )
              .map((track) => (
                <div className="settings-music-row" key={track.id}>
                  <div>
                    <strong>{track.name}</strong>{" "}
                    <Tag>{track.category || "未分类"}</Tag>
                    <small>{track.duration.toFixed(1)} 秒</small>
                  </div>
                  <MusicPreview track={track} />
                  <Space wrap>
                    <Button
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
                      onConfirm={() => change("music-remove", { id: track.id })}
                    >
                      <Button disabled={busy} autoInsertSpace={false}>
                        移除
                      </Button>
                    </Popconfirm>
                  </Space>
                </div>
              ))}
          </div>
        </>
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
        <label htmlFor="settings-music-name">曲目名称</label>
        <Input
          id="settings-music-name"
          value={editing?.name ?? ""}
          maxLength={80}
          onChange={(event) =>
            setEditing(
              (current) => current && { ...current, name: event.target.value },
            )
          }
        />
        <label htmlFor="settings-music-category">所属合集</label>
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
      </Modal>
    </>
  );
}
