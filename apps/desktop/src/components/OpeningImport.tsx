import { Alert, App, Radio, Space } from "antd";
import { useRef, useState } from "react";
import { IncidentUpload } from "./DiagnosticUpload";
import { useOpeningPlayback } from "./useOpeningPlayback";
import { importMedia } from "./MediaDrop";
import type { FactoryOpeningClip } from "./factoryClient";
import { request } from "./panoramaClient";

export type OpeningIssue =
  | { kind: "tail"; video: number; audio: number; canKeep: boolean }
  | { kind: "damaged"; usable: number };
export const openingHealthQuery = (id: string) => ({
  queryKey: ["opening-health", id],
  queryFn: () => request<OpeningIssue | null>("opening-clip-health", { id }),
  retry: false as const,
});
type Review = OpeningIssue & {
  token: string;
  url: string;
  trimUrl?: string;
  duration: number;
};
type ImportResult = FactoryOpeningClip | { review: Review } | null;
type Choice = "recover" | "keep" | "trim";

export function openingIssueText(issue: OpeningIssue) {
  return issue.kind === "tail"
    ? `画面在 ${issue.video.toFixed(1)} 秒结束，原声持续到 ${issue.audio.toFixed(1)} 秒。`
    : `视频中途损坏，前 ${issue.usable.toFixed(1)} 秒可以连续播放。`;
}

function ReviewPlayer({
  review,
  initial,
  onChoice,
}: {
  review: Review;
  initial: Choice;
  onChoice: (choice: Choice) => void;
}) {
  const [choice, setChoice] = useState(initial);
  const video = useRef<HTMLVideoElement>(null);
  const url = choice === "trim" ? review.trimUrl : review.url;
  const failure = useOpeningPlayback(video, url);
  return (
    <div>
      <p>{openingIssueText(review)}</p>
      {review.kind === "tail" && (
        <Radio.Group
          value={choice}
          onChange={(event) => {
            setChoice(event.target.value);
            onChoice(event.target.value);
          }}
        >
          <Space orientation="vertical">
            <Radio value="keep" disabled={!review.canKeep}>
              保留尾音，最后一帧停留到原声结束
              {!review.canKeep && "（超过 30 秒）"}
            </Radio>
            <Radio value="trim" disabled={!review.trimUrl}>
              按画面结束时间裁齐原声{!review.trimUrl && "（画面不足 2 秒）"}
            </Radio>
          </Space>
        </Radio.Group>
      )}
      <video
        controls
        preload="metadata"
        aria-label="开场处理效果试听"
        ref={video}
        src={url}
        style={{
          display: "block",
          width: "100%",
          maxHeight: 320,
          marginTop: 12,
        }}
      />
      {failure && (
        <Alert
          type="warning"
          title="开场试听暂时无法显示画面"
          action={failure.id && <IncidentUpload id={failure.id} />}
        />
      )}
    </div>
  );
}

export function useOpeningImport() {
  const { modal } = App.useApp();
  async function resolve(result: ImportResult, operationId: string) {
    if (!result || !("review" in result)) return result;
    const { review } = result;
    let choice: Choice =
      review.kind === "damaged" ? "recover" : review.canKeep ? "keep" : "trim";
    const accepted = await modal.confirm({
      title:
        review.kind === "damaged"
          ? "保留可播放的开场片段？"
          : "选择开场结束位置",
      width: 540,
      content: (
        <ReviewPlayer
          review={review}
          initial={choice}
          onChoice={(value) => {
            choice = value;
          }}
        />
      ),
      okText: review.kind === "damaged" ? "使用可播放片段" : "使用这个开场",
      cancelText: "取消",
    });
    return request<FactoryOpeningClip | null>("opening-review-finish", {
      operationId,
      token: review.token,
      choice: accepted ? choice : "cancel",
    });
  }
  async function run(action: (operationId: string) => Promise<ImportResult>) {
    const operationId = crypto.randomUUID();
    try {
      return await resolve(await action(operationId), operationId);
    } catch (error) {
      modal.error({
        title: "开场视频处理失败",
        content: (
          <Space orientation="vertical">
            <span>
              {error instanceof Error ? error.message : "开场视频无法处理"}
            </span>
            <IncidentUpload operationId={operationId} />
          </Space>
        ),
      });
      return null;
    }
  }
  return {
    importClip: async (
      files?: File[],
      input?: { saveToLibrary?: boolean; seconds?: number },
    ) =>
      run((operationId) =>
        importMedia<ImportResult>("opening-clip-import", files, {
          ...input,
          operationId,
        }),
      ),
    repairClip: async (id: string) =>
      run((operationId) =>
        request<ImportResult>("opening-clip-repair", { id, operationId }),
      ),
  };
}
