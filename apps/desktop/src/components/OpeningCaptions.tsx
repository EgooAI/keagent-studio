import { recordAction } from "../lib/operationLog";
import { ListingCoverPreview } from "@keagent/theme/listing-cover";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ReactNode, RefObject } from "react";
import { Alert, App, Button, Input, Popconfirm, Space } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { OpeningCaption } from "@keagent/shared-types";
import type { FactoryOpeningClip } from "./factoryClient";
import {
  openingHealthQuery,
  openingIssueText,
  useOpeningImport,
} from "./OpeningImport";
import { request } from "./panoramaClient";
import { IncidentUpload } from "./DiagnosticUpload";
import { useOpeningPlayback } from "./useOpeningPlayback";
import { playExclusiveAudio, releaseAudio } from "./MusicLibrary";
import { Play } from "lucide-react";
import { openingCaptionLines } from "../../electron/production/opening-caption-lines.mjs";
import style from "../../electron/production/opening-caption-style.json";
import "./opening-captions.css";

export const openingCaptionQuery = (clip: FactoryOpeningClip) => ({
  queryKey: ["opening-captions", clip.id],
  queryFn: () => request<OpeningCaption[]>("opening-captions", { id: clip.id }),
  initialData: clip.captions,
  retry: false as const,
  staleTime: Infinity,
});

export function OpeningPreview({
  url,
  name,
  captions = [],
  landscape = false,
  fit = "contain",
  coverRows,
  framecraftListing,
  coverOverlay,
  player,
  onActive,
  errorAction,
  listenToOpening = false,
}: {
  url?: string;
  name: string;
  captions?: OpeningCaption[];
  landscape?: boolean;
  fit?: "contain" | "cover";
  coverRows?: [string, string, string];
  framecraftListing?: boolean | "tour";
  coverOverlay?: {
    design: "short-tour" | "standard" | "classic";
    line1: string;
    line2?: string;
    facts?: string;
    brandColor?: string;
  };
  player?: RefObject<HTMLVideoElement | null>;
  onActive?: (index: number) => void;
  errorAction?: ReactNode;
  listenToOpening?: boolean;
}) {
  const local = useRef<HTMLVideoElement>(null);
  const ref = player ?? local;
  const [playError, setPlayError] = useState("");
  const [time, setTime] = useState(0);
  const failure = useOpeningPlayback(ref, url);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let frame = 0;
    function update(_: number, meta: VideoFrameCallbackMetadata) {
      setTime(meta.mediaTime);
      frame = video!.requestVideoFrameCallback(update);
    }
    frame = video.requestVideoFrameCallback(update);
    return () => {
      video.cancelVideoFrameCallback(frame);
      releaseAudio(video);
    };
  }, [url, ref]);
  const index = captions.findIndex((c) => time >= c.start && time < c.end);
  useEffect(() => {
    onActive?.(index);
  }, [index, onActive]);
  const cue = captions[index];
  const visibleCue =
    cue ??
    (time === 0 && (coverRows || coverOverlay) ? captions[0] : undefined);
  const preview = (
    <div className={"opening-preview" + (landscape ? " is-landscape" : "")}>
      <video
        style={{ objectFit: fit }}
        src={url}
        aria-label={name}
        ref={ref}
        controls
        onPlay={(event) => {
          playExclusiveAudio(event.currentTarget);
          setPlayError("");
        }}
        controlsList="nofullscreen"
        disablePictureInPicture
        preload="metadata"
        onSeeked={(e) => setTime(e.currentTarget.currentTime)}
      />
      {coverRows && (
        <ListingCoverPreview
          customRows={coverRows}
          framecraftListing={framecraftListing}
          landscape={landscape}
          overlayOnly
        />
      )}
      {!coverRows && coverOverlay && coverOverlay.line1 && (
        <div
          className={`cover-render-overlay ${
            coverOverlay.design === "short-tour"
              ? "is-short-tour"
              : "is-standard"
          }`}
          style={
            {
              "--cover-brand": coverOverlay.brandColor || "#FFD447",
              paddingBottom: "30%",
            } as CSSProperties
          }
        >
          {coverOverlay.design !== "short-tour" &&
            coverOverlay.design !== "classic" && (
              <span className="cover-overlay-badge">温度家 · 实景看房</span>
            )}
          <span className="cover-overlay-line1">{coverOverlay.line1}</span>
          {coverOverlay.design === "short-tour" && coverOverlay.line2 && (
            <span className="cover-overlay-line2">{coverOverlay.line2}</span>
          )}
          {coverOverlay.facts && (
            <span className="cover-overlay-facts">{coverOverlay.facts}</span>
          )}
        </div>
      )}
      {visibleCue && (
        <span
          className="opening-subtitle"
          style={{
            bottom: style.bottom * 100 + "%",
            fontSize: (style.fontSize / style.reference) * 100 + "cqmin",
            WebkitTextStrokeWidth:
              ((style.outline * 2) / style.reference) * 100 + "cqmin",
          }}
        >
          {openingCaptionLines(visibleCue.text, landscape ? 16 / 9 : 9 / 16)}
        </span>
      )}
    </div>
  );
  return (
    <>
      {preview}
      {listenToOpening && (
        <Button
          disabled={!url}
          onClick={async () => {
            const video = ref.current;
            if (!video) return;
            try {
              video.currentTime = 0;
              await video.play();
            } catch {
              setPlayError("开头暂时无法播放，请检查原片后重试。");
            }
          }}
        >
          试听开头
        </Button>
      )}
      {playError && <small role="alert">{playError}</small>}
      {failure && (
        <Alert
          type="warning"
          showIcon
          title={
            failure.noFrame
              ? "开场已开始播放，但还没有显示画面"
              : "这段开场暂时无法播放"
          }
          action={
            <Space wrap>
              {errorAction}
              {failure.id && (
                <IncidentUpload key={failure.id} id={failure.id} />
              )}
            </Space>
          }
        />
      )}
    </>
  );
}

export function OpeningCaptions({
  clip,
  auto = false,
  landscape = false,
  fit,
  disabled = false,
  onStore,
  onDirtyChange,
  onRepaired,
}: {
  clip: FactoryOpeningClip;
  auto?: boolean;
  landscape?: boolean;
  fit?: "contain" | "cover";
  disabled?: boolean;
  onStore?: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onRepaired: (clip: FactoryOpeningClip) => Promise<void>;
}) {
  const client = useQueryClient();
  const { message } = App.useApp();
  const { repairClip } = useOpeningImport();
  const health = useQuery(openingHealthQuery(clip.id));
  const options = openingCaptionQuery(clip);
  const result = useQuery({
    ...options,
    enabled: auto && health.isSuccess && !health.data,
    retryOnMount: false,
  });
  const [draft, setDraft] = useState<OpeningCaption[]>();
  const [regrouped, setRegrouped] = useState<string>();
  const [busy, setBusy] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const cues = result.data;
  const rows = draft ?? cues;
  const baseline = useRef<OpeningCaption[] | undefined>(undefined);
  const [active, setActive] = useState(-1);
  const dirty = !!draft;
  useEffect(() => {
    onDirtyChange?.(dirty || busy);
    return () => onDirtyChange?.(false);
  }, [dirty, busy, onDirtyChange]);
  function changeText(i: number, text: string) {
    if (!rows) return;
    if (!draft) baseline.current = cues;
    setDraft(rows.map((row, index) => (index === i ? { ...row, text } : row)));
  }
  async function action(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      void message.error(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  async function save(next: OpeningCaption[]) {
    recordAction("opening_caption_save", next.length);
    const saved = await request<OpeningCaption[]>("opening-captions-save", {
      id: clip.id,
      previous: draft ? baseline.current : cues,
      texts: next.map((cue) => cue.text),
    });
    client.setQueryData(options.queryKey, saved);
    setDraft(undefined);
    await client.invalidateQueries({ queryKey: ["opening-videos"] });
  }
  const pending = busy || result.isFetching || disabled;
  const issue = health.data;
  if (health.isPending) return <p role="status">正在检查开场视频…</p>;
  if (health.error)
    return (
      <Alert
        type="error"
        showIcon
        title="开场视频暂时无法读取"
        description={health.error.message}
        action={
          <Button
            data-diag="ui.OpeningCaptions.重试"
            onClick={() => void health.refetch()}
          >
            重试
          </Button>
        }
      />
    );
  const warning = issue && (
    <Alert
      type="warning"
      showIcon
      title={openingIssueText(issue)}
      description={
        issue.kind === "damaged" && issue.usable < 2
          ? "开场至少需要 2 秒，请重新导入完整原片。"
          : undefined
      }
      action={
        (issue.kind === "tail" || issue.usable >= 2) && (
          <Button
            disabled={pending || dirty}
            onClick={() =>
              void action(async () => {
                const selected = await repairClip(clip.id);
                if (selected) {
                  await onRepaired(selected);
                  if (selected.id === clip.id) await health.refetch();
                }
              })
            }
          >
            {issue.kind === "tail" ? "选择开场结束位置" : "试听可播放片段"}
          </Button>
        )
      }
    />
  );
  if (issue?.kind === "damaged") return warning;
  return (
    <div className="opening-caption-editor">
      {warning}
      <div className="opening-caption-layout">
        <div className="opening-caption-media">
          <OpeningPreview
            url={clip.url}
            name={clip.name}
            captions={rows}
            landscape={landscape}
            player={player}
            fit={fit}
            onActive={setActive}
          />
        </div>
        <div className="opening-transcript">
          <div className="opening-transcript-heading">
            <strong>识别出的字幕</strong>
            {dirty && (
              <Space size="small">
                <Button
                  data-diag="ui.OpeningCaptions.撤销修改"
                  size="small"
                  disabled={pending}
                  onClick={() => setDraft(undefined)}
                >
                  撤销修改
                </Button>
                <Button
                  data-diag="ui.OpeningCaptions.保存字幕"
                  type="primary"
                  size="small"
                  loading={busy}
                  disabled={pending}
                  onClick={() => void action(() => save(draft!))}
                >
                  保存字幕
                </Button>
              </Space>
            )}
          </div>
          {!!rows?.length && (
            <div className="opening-cue-list">
              {rows.map((cue, i) => (
                <div
                  key={i}
                  className={active === i ? "is-current" : undefined}
                >
                  <div className="opening-cue-time">
                    <Button
                      type="text"
                      size="small"
                      aria-label={`试听第 ${i + 1} 句`}
                      icon={<Play size={13} />}
                      onClick={() => {
                        if (player.current) {
                          player.current.currentTime = cue.start;
                          void player.current.play().catch(() => {});
                        }
                      }}
                    >
                      {cue.start.toFixed(2)} – {cue.end.toFixed(2)} 秒
                    </Button>
                  </div>
                  <Input.TextArea
                    aria-label={`第 ${i + 1} 句字幕`}
                    autoSize={{ minRows: 1, maxRows: 4 }}
                    maxLength={100}
                    disabled={pending}
                    value={cue.text}
                    onChange={(e) => changeText(i, e.target.value)}
                  />
                </div>
              ))}
            </div>
          )}
          {result.isFetching && <span role="status">正在识别开场原声…</span>}
          {result.error && (
            <Alert
              type="warning"
              showIcon
              title="开场字幕识别失败"
              description={result.error.message}
            />
          )}
          {cues && !cues.length && (
            <span className="muted">不添加新字幕（保持原片）</span>
          )}
          <Space wrap>
            {!cues?.length && (
              <Button
                disabled={pending}
                onClick={() =>
                  void action(async () => {
                    if (!cues) {
                      await result.refetch({ throwOnError: true });
                      return;
                    }
                    const next = await request<OpeningCaption[]>(
                      "opening-captions",
                      { id: clip.id, retry: true },
                    );
                    client.setQueryData(options.queryKey, next);
                    await client.invalidateQueries({
                      queryKey: ["opening-videos"],
                    });
                  })
                }
              >
                {result.error ? "重试识别" : cues ? "启用原声字幕" : "识别字幕"}
              </Button>
            )}
            {clip.needsWordTiming &&
              regrouped !== clip.id &&
              !!cues?.length && (
                <Popconfirm
                  title="重新识别并断句？"
                  description="将根据原声生成新字幕，替换这段视频已校对的文字。"
                  okText="重新识别"
                  cancelText="取消"
                  disabled={pending || dirty}
                  onConfirm={() =>
                    action(async () => {
                      const next = await request<OpeningCaption[]>(
                        "opening-captions",
                        { id: clip.id, regroup: true, previous: cues },
                      );
                      client.setQueryData(options.queryKey, next);
                      setRegrouped(clip.id);
                      await client.invalidateQueries({
                        queryKey: ["opening-videos"],
                      });
                    })
                  }
                >
                  <Button disabled={pending || dirty} loading={busy}>
                    重新识别并断句
                  </Button>
                </Popconfirm>
              )}
            {(!cues || cues.length > 0) && (
              <Button
                data-diag="ui.OpeningCaptions.使用原片字幕"
                disabled={pending || dirty}
                onClick={() => void action(() => save([]))}
              >
                不添加字幕（保持原片）
              </Button>
            )}
            {onStore && (
              <Button
                data-diag="ui.OpeningCaptions.存入视频库"
                disabled={pending || dirty || !cues}
                onClick={() => void action(onStore)}
              >
                存入视频库
              </Button>
            )}
          </Space>
        </div>
      </div>
    </div>
  );
}
