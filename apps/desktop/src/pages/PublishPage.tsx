import { HashtagInput } from "../components/HashtagInput";
import { PreviewVideo } from "../components/MediaPreview";
import { rememberHashtags } from "../lib/hashtagHistory";
import { OwnerContext } from "../lib/owner";
import { useContext } from "react";
import { creditPricingQuery } from "../lib/creditSummary";
import { useExperimentalFeatures } from "../lib/experimentalFeatures";
import { useEffect, useRef, useState } from "react";
import { Link, useBlocker, useParams, useSearchParams } from "react-router-dom";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Dropdown,
  Empty,
  Form,
  Input,
  Modal,
  Pagination,
  Progress,
  Radio,
  Segmented,
  Select,
  Space,
  Tag,
  Tooltip,
  type MenuProps,
} from "antd";
import { ArrowLeft, ChevronDown, Film, RotateCcw, Send } from "lucide-react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  artifactExchange,
  isLive,
  ServiceRequestError,
} from "@keagent/api-client";
import {
  channelsShortTitleIssue,
  douyinRecordLabel,
  formatDouyinSchedule,
  validateDouyinInput,
  validatePublishSchedule,
  publishPlatformLabels,
  type PublishPlatform,
  type ArtifactReviewState,
  type DouyinPublishRecord,
} from "@keagent/shared-types";
import { ChannelsCopyFields } from "../components/ChannelsCopyFields";
import { PageHeader } from "../components/common";
import PublishExecutionSteps from "../components/PublishExecutionSteps";
import DouyinVerificationNotice from "../components/DouyinVerificationNotice";
import {
  PublishWorkbench,
  reviewLabels,
  type PublishDetailOpenRequest,
  type PublishDetailSurface,
} from "../components/PublishWorkbench";
import { artifactMedia } from "../lib/artifactMedia";
import {
  publishPlatformOptions,
  douyinApi,
  douyinDesktop,
  desktopPublishingAvailable,
  publishingMessage,
  publishingFailureText,
  publishVerificationCode,
  publishVerificationLabel,
  useDouyinDesktop,
} from "../lib/douyin";
import DemoPublishPage, {
  PublishDetailPage as DemoPublishDetail,
} from "./DemoPublishPage";

export default function PublishPage() {
  return isLive ? (
    <PublishWorkbench
      detail={(id, platform, surface, openRequest) => (
        <ArtifactPublishDetail
          key={`${id}-${platform}`}
          artifactId={id}
          defaultPlatform={platform}
          surface={surface}
          openRequest={openRequest}
        />
      )}
    />
  ) : (
    <DemoPublishPage />
  );
}
export function PublishDetailPage() {
  const { productionTaskId: artifactId = "" } = useParams();
  return isLive ? (
    <ArtifactPublishDetail key={artifactId} artifactId={artifactId} />
  ) : (
    <DemoPublishDetail />
  );
}
interface EditValues {
  platforms: PublishPlatform[];
  title: string;
  description: string;
  hashtags: string[];
  accountIds: Partial<Record<PublishPlatform, string>>;
  timing: "immediate" | "scheduled";
  scheduleTime?: string;
}
const beijingSeconds = (value: string) => Date.parse(value + "+08:00") / 1000;

function canCorrectChannelsResult(record?: DouyinPublishRecord) {
  return (
    record?.platform === "channels" &&
    record.state === "accepted" &&
    (record.resultSource === "manual" || !record.scheduledAt)
  );
}

function ChannelsSchedule({
  id,
  value = "",
  onChange,
}: {
  id?: string;
  value?: string;
  onChange?: (value: string) => void;
}) {
  const [day, hour] = value.split("T");
  const now = Date.now() / 1000;
  const options = Array.from({ length: 24 }, (_, index) => {
    const time = String(index).padStart(2, "0") + ":00";
    return {
      value: time,
      label: time,
      disabled: !!validatePublishSchedule(
        "channels",
        beijingSeconds(day + "T" + time),
        now,
      ),
    };
  });
  return (
    <div className="channels-schedule-picker">
      <Input
        id={id}
        type="date"
        aria-label="预约日期（北京时间）"
        min={formatDouyinSchedule(
          (Math.floor((now + 7200) / 3600) + 1) * 3600,
        ).slice(0, 10)}
        max={formatDouyinSchedule(now + 14 * 86400).slice(0, 10)}
        value={day}
        onChange={(event) => {
          const date = event.target.value;
          const next = date + "T" + hour;
          onChange?.(
            date &&
              hour &&
              !validatePublishSchedule("channels", beijingSeconds(next), now)
              ? next
              : date,
          );
        }}
      />
      <Select
        aria-label="预约整点"
        placeholder="整点"
        disabled={day ? undefined : true}
        value={hour || undefined}
        options={options}
        onChange={(time: string) => onChange?.(day + "T" + time)}
      />
    </div>
  );
}

function ArtifactPublishDetail({
  artifactId,
  defaultPlatform = "channels",
  surface,
  openRequest,
}: {
  artifactId: string;
  defaultPlatform?: PublishPlatform;
  surface?: PublishDetailSurface;
  openRequest?: PublishDetailOpenRequest;
}) {
  const pricing = useQuery(creditPricingQuery);
  const { enableDouyin } = useExperimentalFeatures();
  const [searchParams, setSearchParams] = useSearchParams();
  const quickPublishRequested = searchParams.get("quickPublish") === "1";
  const embedded = !!surface;
  const client = useQueryClient();
  const { message, modal } = App.useApp();
  const desktop = useDouyinDesktop(!embedded);
  const artifactKey = ["douyin", "artifact", artifactId];
  const artifact = useQuery({
    queryKey: artifactKey,
    queryFn: () => artifactExchange.getArtifact(artifactId),
  });
  const accounts = useQuery({
    queryKey: ["douyin", "accounts"],
    queryFn: douyinApi.accounts,
  });
  const [recordsPlatform, setRecordsPlatform] = useState(defaultPlatform);
  const [recordOffset, setRecordOffset] = useState(0);
  const [detailTab, setDetailTab] = useState<"preview" | "records">(() =>
    openRequest?.intent === "records" ? "records" : "preview",
  );
  const records = useQuery({
    queryKey: ["douyin", "records", artifactId, recordsPlatform, recordOffset],
    queryFn: () => douyinApi.records(artifactId, recordOffset, recordsPlatform),
    refetchInterval: 5000,
  });
  const assetIds = Object.values(artifact.data?.assets || {}).filter(Boolean);
  const assetQueries = useQueries({
    queries: assetIds.map((id) => ({
      queryKey: ["douyin", "asset", artifactId, id],
      queryFn: () => artifactExchange.getAsset(id),
    })),
  });
  const assetRows = assetQueries.flatMap((query) =>
    query.data ? [query.data] : [],
  );
  const videoMetadata =
    assetQueries[assetIds.indexOf(artifact.data?.assets.video || "")];
  const owner = useContext(OwnerContext);
  const [form] = Form.useForm<EditValues>();
  const values = Form.useWatch([], form) as EditValues | undefined;
  const platforms = values?.platforms ?? [defaultPlatform];
  const dual = platforms.length > 1;
  const platform = platforms.includes("channels") ? "channels" : "douyin";
  const platformName = publishPlatformLabels[platform];
  const channels = platform === "channels";
  const showMultiPlatform =
    enableDouyin || defaultPlatform === "douyin" || !channels;
  const [shortTitle, setShortTitle] = useState<string>();
  const [configurationRevision, setConfigurationRevision] = useState<number>();
  const configuring = configurationRevision !== undefined;
  const [dirty, setDirty] = useState(false);
  const blocker = useBlocker(dirty);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const resultFocus = useRef<HTMLElement>(null);
  const inFlight = useRef(false);
  const [unplayableAt, setUnplayableAt] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string }>();
  const [reconciling, setReconciling] = useState<DouyinPublishRecord>();
  const attempts = useRef(
    new Map<PublishPlatform, { signature: string; key: string }>(),
  );
  const [submitted, setSubmitted] = useState<PublishPlatform[]>([]);
  const [autoOpenAfterApprove, setAutoOpenAfterApprove] = useState(false);
  const handledOpenNonce = useRef<number>(undefined);
  const [pendingDirectConfigure, setPendingDirectConfigure] = useState(
    () => openRequest?.intent === "configure",
  );
  useEffect(() => {
    if (!openRequest || handledOpenNonce.current === openRequest.nonce) return;
    handledOpenNonce.current = openRequest.nonce;
    if (openRequest.intent === "records") {
      setPendingDirectConfigure(false);
      setRecordsPlatform(defaultPlatform);
      setRecordOffset(0);
      setDetailTab("records");
    } else if (openRequest.intent === "configure") {
      setDetailTab("preview");
      setPendingDirectConfigure(true);
    } else {
      setPendingDirectConfigure(false);
      setDetailTab("preview");
    }
  }, [openRequest, defaultPlatform]);
  useEffect(() => {
    if (
      !enableDouyin &&
      defaultPlatform !== "douyin" &&
      recordsPlatform !== "channels"
    ) {
      setRecordsPlatform("channels");
    }
  }, [enableDouyin, defaultPlatform, recordsPlatform]);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    const dialog = modal.confirm({
      className: "publish-dialog publish-confirm-dialog",
      centered: true,
      title: "本次发布文案尚未提交",
      okText: "放弃并离开",
      cancelText: "继续编辑",
      onOk: () => blocker.proceed(),
      onCancel: () => blocker.reset(),
    });
    return () => dialog.destroy();
  }, [blocker, modal]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function closeConfiguration() {
    if (inFlight.current) return;
    if (dirty)
      modal.confirm({
        className: "publish-dialog publish-confirm-dialog",
        centered: true,
        title: "放弃本次发布修改？",
        okText: "放弃修改",
        cancelText: "继续编辑",
        onOk: () => {
          attempts.current.clear();
          resetConfiguration();
        },
      });
    else resetConfiguration();
  }

  function resetConfiguration() {
    setDirty(false);
    setShortTitle(undefined);
    setConfigurationRevision(undefined);
    setError(undefined);
  }
  useEffect(() => {
    setRecordOffset(0);
  }, [artifactId]);
  useEffect(() => {
    attempts.current.clear();
  }, [artifactId, artifact.data?.review.revision]);
  const current = artifact.data;
  const browserOpen =
    desktop.data?.tabs.some(
      (tab) =>
        tab.platform !== "channels" &&
        tab.accountId === desktop.data?.activeAccountId,
    ) ?? false;
  const localRecord = desktop.data?.activeRecord;
  const active = localRecord
    ? (records.data?.items.find(
        (record) =>
          record.id === localRecord.id && record.resultSource === "manual",
      ) ?? localRecord)
    : localRecord;
  const queue = desktop.data?.queue;
  const isExecuting = (state: string) =>
    state === "running" || state === "submitting";
  const rows = queue?.rows ?? [];
  const currentTasks = [
    ...rows.filter(
      (row) => row.kind !== "message" && row.artifactId === artifactId,
    ),
    ...(active?.artifactId === artifactId ? [active] : []),
  ];
  const artifactInUse = currentTasks.some((task) => isExecuting(task.state));
  const inQueue = (target: PublishPlatform) =>
    currentTasks.some(
      (task) =>
        (task.platform ?? "douyin") === target &&
        (task.state === "queued" || isExecuting(task.state)),
    );
  const pendingPlatforms = platforms.filter(
    (p) => !inQueue(p) && !submitted.includes(p),
  );
  const alreadyInQueue = pendingPlatforms.length === 0;
  const deviceExecuting =
    (active && isExecuting(active.state)) ||
    rows.some((row) => isExecuting(row.state));
  const invalid = values
    ? validateDouyinInput({
        platform,
        ...(channels && shortTitle !== undefined && { shortTitle }),
        title: values.title || "",
        description: values.description || "",
        hashtags: values.hashtags || [],
      })
    : undefined;
  const shortTitleIssue = channels && channelsShortTitleIssue(shortTitle);
  const scheduled = values?.timing === "scheduled";
  const scheduledAt = values?.scheduleTime?.includes("T")
    ? beijingSeconds(values.scheduleTime)
    : undefined;
  const scheduleIssue =
    scheduled && scheduledAt !== undefined
      ? validatePublishSchedule(platform, scheduledAt)
      : undefined;
  const publishAction = dual
    ? "同时发布到视频号和抖音"
    : deviceExecuting || queue?.paused
      ? "加入发布队列"
      : scheduled
        ? scheduledAt && !scheduleIssue
          ? `预约 ${formatDouyinSchedule(scheduledAt).slice(5)} 发布`
          : "确认定时发布"
        : `立即发布到${platformName}`;
  const deviceId = desktop.data?.deviceId;
  const publishingAccounts = (target: PublishPlatform) =>
    (accounts.data?.items ?? []).filter(
      (account) =>
        (account.platform ?? "douyin") === target &&
        !account.unboundAt &&
        account.deviceId === deviceId,
    );
  const accountReady = pendingPlatforms.every((p) =>
    publishingAccounts(p).some(
      (account) =>
        account.id === values?.accountIds?.[p] &&
        account.loginStatus === "logged_in",
    ),
  );
  const local =
    !!deviceId &&
    assetRows.length > 0 &&
    assetRows.length === assetIds.length &&
    assetRows.every(
      (asset) =>
        asset.location.deviceId === deviceId &&
        asset.availability.state === "available",
    );
  const video = videoMetadata?.data;
  const canPreview =
    !!desktop.data?.resolverAvailable &&
    !!deviceId &&
    video?.location.deviceId === deviceId &&
    video.availability.state === "available";
  const previewKey = ["douyin-preview", artifactId, deviceId];
  const preview = useQuery({
    queryKey: previewKey,
    queryFn: () =>
      douyinDesktop<{ video: string; cover: string }>("preview", {
        artifactId,
        videoOnly: true,
      }),
    enabled: detailTab === "preview" && canPreview,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const coverKey = ["douyin-original-cover", artifactId, deviceId];
  const coverMetadata = assetRows.find((asset) => asset.kind === "cover");
  const cover = useQuery({
    queryKey: coverKey,
    queryFn: () =>
      douyinDesktop<{ cover: string }>("preview", {
        artifactId,
        coverOnly: true,
        originalOnly: true,
      }),
    enabled:
      detailTab === "preview" &&
      canPreview &&
      coverMetadata?.location.deviceId === deviceId &&
      coverMetadata?.availability.state === "available",
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const originalCover =
    coverMetadata?.availability.state === "available" && cover.data?.cover;
  const assetsReadyForPublish = !!local && !!originalCover;
  const playbackFailed = unplayableAt === preview.dataUpdatedAt;
  const previewError = preview.isError
    ? publishingMessage(preview.error)
    : undefined;
  const previewSource =
    canPreview && !preview.isError
      ? preview.data && {
          ...preview.data,
          cover: originalCover || preview.data.cover,
        }
      : undefined;
  const approved = current?.review.state === "approved";
  const reviewRevision = current?.review.revision;
  const handoffQuery = useQuery({
    queryKey: ["douyin-handoff", artifactId, deviceId, reviewRevision],
    queryFn: () =>
      artifactExchange.createHandoff({
        requestKey: `review-${artifactId}-${reviewRevision}`,
        artifactId,
        expectedReviewRevision: reviewRevision!,
      }),
    enabled:
      detailTab === "preview" &&
      !!previewSource &&
      assetsReadyForPublish &&
      !playbackFailed &&
      approved,
    staleTime: Infinity,
    retry: false,
  });
  const handoff = handoffQuery.data;
  async function act(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (error) {
      const code =
        error instanceof ServiceRequestError ? error.code : undefined;
      if (configuring && code === publishVerificationCode)
        attempts.current.delete(platform);
      setError({ message: publishingMessage(error, platform), code });
    } finally {
      void client.invalidateQueries({ queryKey: ["douyin"] });
      inFlight.current = false;
      setBusy(false);
    }
  }
  function openPublishConfiguration(targetRevision: number) {
    if (!current) return;
    const hasLoggedInDouyin = publishingAccounts("douyin").some(
      (acc) => acc.loginStatus === "logged_in",
    );
    const targetPlat: PublishPlatform =
      !enableDouyin && !(defaultPlatform === "douyin" && hasLoggedInDouyin)
        ? "channels"
        : defaultPlatform;
    const loggedInTarget = publishingAccounts(targetPlat).filter(
      (acc) => acc.loginStatus === "logged_in",
    );
    attempts.current.clear();
    setSubmitted([]);
    form.resetFields();
    form.setFieldsValue({
      platforms: [targetPlat],
      title: current.content.title,
      description: current.content.script,
      hashtags: [],
      ...(loggedInTarget.length === 1
        ? { accountIds: { [targetPlat]: loggedInTarget[0].id } }
        : {}),
    });
    setError(undefined);
    setConfigurationRevision(targetRevision);
  }

  function approveAndConfigure() {
    if (!current) return;
    void act(async () => {
      const updated = await artifactExchange.reviewArtifact({
        id: current.id,
        expectedRevision: current.review.revision,
        state: "approved",
      });
      client.setQueryData(artifactKey, updated);
      setAutoOpenAfterApprove(true);
    });
  }

  function review(state: ArtifactReviewState) {
    modal.confirm({
      className: "publish-dialog publish-confirm-dialog",
      centered: true,
      title: state === "approved" ? "确认成片验收通过？" : "撤回成片验收？",
      content:
        state === "approved"
          ? "请确认已检查视频、封面与最终文案。通过后即可配置发布。"
          : "撤回后，尚未最终提交的发布操作会重新检查并停止。",
      okText: state === "approved" ? "验收通过" : "撤回验收",
      cancelText: "取消",
      onOk: () =>
        act(async () => {
          const updated = await artifactExchange.reviewArtifact({
            id: current!.id,
            expectedRevision: current!.review.revision,
            state,
          });
          client.setQueryData(artifactKey, updated);
        }),
    });
  }
  async function start(edit: EditValues) {
    if (!handoff) return;
    const scheduledAt =
      edit.timing === "scheduled"
        ? beijingSeconds(edit.scheduleTime || "")
        : undefined;
    const results: string[] = [];
    const completed: PublishPlatform[] = [];
    let failed = false;
    for (const target of edit.platforms) {
      const name = publishPlatformLabels[target];
      if (inQueue(target) || submitted.includes(target)) {
        results.push(name + "已提交，跳过重复入队");
        continue;
      }
      const input = {
        handoffId: handoff.id,
        accountId: edit.accountIds[target]!,
        platform: target,
        title: edit.title,
        description: edit.description || "",
        hashtags: edit.hashtags || [],
        ...(target === "channels" &&
          shortTitle !== undefined && { shortTitle }),
        scheduledAt,
      };
      try {
        const issue =
          validateDouyinInput(input) ||
          (scheduledAt !== undefined &&
            validatePublishSchedule(target, scheduledAt));
        if (issue) throw new Error(issue);
        const signature = JSON.stringify(input);
        let attempt = attempts.current.get(target);
        if (!attempt || attempt.signature !== signature) {
          attempt = { signature, key: crypto.randomUUID() };
          attempts.current.set(target, attempt);
        }
        const result = await douyinApi.start({
          ...input,
          requestKey: attempt.key,
        });
        if (result.state === "failed" || result.state === "canceled") {
          attempts.current.delete(target);
          throw new Error(
            result.errorCode
              ? publishingFailureText(result.errorCode, result.state, target)
              : douyinRecordLabel(result),
          );
        }
        completed.push(target);
        rememberHashtags(owner, input.hashtags);
        results.push(
          (dual ? name + "：" : "") +
            (result.state === "queued"
              ? "已加入发布队列"
              : douyinRecordLabel(result)),
        );
      } catch (error) {
        if (!dual) throw error;
        if (
          error instanceof ServiceRequestError &&
          error.code === "ALREADY_QUEUED"
        ) {
          completed.push(target);
          results.push(name + "已在队列或等待核对，已跳过");
        } else {
          failed = true;
          results.push(name + "提交失败：" + publishingMessage(error, target));
        }
      }
    }
    if (failed) {
      setSubmitted((previous) => [...new Set([...previous, ...completed])]);
      setError({ message: results.join("；") });
      return;
    }
    resetConfiguration();
    setRecordsPlatform(completed[0] ?? platform);
    setRecordOffset(0);
    setDetailTab("records");
    message.info(results.join("；"));
  }
  async function openCreatorManage(record: DouyinPublishRecord) {
    await douyinDesktop("browser.action", {
      accountId: record.accountId,
      action: "manage",
    });
  }
  const correctingAccepted = canCorrectChannelsResult(reconciling);
  function saveReconciliation(published: boolean) {
    if (!reconciling) return;
    void act(async () => {
      await douyinApi.reconcile(
        reconciling.id,
        published,
        published ? reconciling.url : undefined,
        correctingAccepted && !published,
      );
      setReconciling(undefined);
      if (!published)
        message.success("已保存核对结果，可返回「预览验收」重新配置发布。");
    });
  }
  const canConfigure =
    !!current &&
    !!handoff &&
    !!previewSource &&
    assetsReadyForPublish &&
    !playbackFailed &&
    approved;
  // A configuration that was opened for a different review must be closed and reopened.
  const canSubmit =
    canConfigure && !alreadyInQueue && configurationRevision === reviewRevision;

  useEffect(() => {
    if (
      autoOpenAfterApprove &&
      canConfigure &&
      current?.review.revision !== undefined
    ) {
      setAutoOpenAfterApprove(false);
      openPublishConfiguration(current.review.revision);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenAfterApprove, canConfigure, current?.review.revision]);

  useEffect(() => {
    if (!pendingDirectConfigure || !current) return;
    if (
      !approved ||
      playbackFailed ||
      preview.isError ||
      videoMetadata?.isError ||
      handoffQuery.isError ||
      (video && deviceId && !canPreview)
    ) {
      setPendingDirectConfigure(false);
      return;
    }
    if (!canConfigure || busy || artifactInUse) return;
    setPendingDirectConfigure(false);
    openPublishConfiguration(current.review.revision);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pendingDirectConfigure,
    current?.id,
    current?.review.revision,
    approved,
    canConfigure,
    playbackFailed,
    preview.isError,
    videoMetadata?.isError,
    handoffQuery.isError,
    video,
    deviceId,
    canPreview,
    busy,
    artifactInUse,
  ]);

  useEffect(() => {
    if (
      !quickPublishRequested ||
      !current ||
      !previewSource ||
      !assetsReadyForPublish ||
      playbackFailed ||
      busy ||
      artifactInUse
    )
      return;
    if (approved && !canConfigure) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("quickPublish");
        return next;
      },
      { replace: true },
    );
    if (approved && canConfigure) {
      openPublishConfiguration(current.review.revision);
    } else if (!approved) {
      approveAndConfigure();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    quickPublishRequested,
    current?.id,
    approved,
    canConfigure,
    previewSource,
    assetsReadyForPublish,
    playbackFailed,
    busy,
    artifactInUse,
  ]);

  if (!current) {
    const status = (
      <>
        {!embedded && <PageHeader title="成片与发布" />}
        {artifact.error ? (
          <Alert type="error" title={publishingMessage(artifact.error)} />
        ) : (
          <p>正在读取成片…</p>
        )}
      </>
    );
    return surface ? surface(status, false) : status;
  }
  let previewStatus = "正在加载视频预览…";
  if (previewError) previewStatus = previewError;
  else if (
    !desktopPublishingAvailable() ||
    desktop.data?.resolverAvailable === false ||
    desktop.isError ||
    videoMetadata?.isError
  )
    previewStatus = "暂时无法预览成片";
  else if (video && deviceId && !canPreview)
    previewStatus =
      video.location.deviceId === deviceId
        ? "本机视频文件已移动或丢失，请点击「更多 → 恢复视频文件」重新找回"
        : "该成片保存在其他电脑上，请点击「更多 → 取回已同步成片」后再预览发布";
  const restoreLabels = {
    video: "恢复视频文件",
    cover: "恢复封面文件",
    subtitle: "恢复字幕文件",
  };
  const recoveryItems = window.desktop?.artifactMedia
    ? assetRows.map((asset) => ({
        key: asset.id,
        label: restoreLabels[asset.kind],
        disabled: busy || artifactInUse || asset.location.deviceId !== deviceId,
        onClick: () =>
          void act(async () => {
            await artifactMedia.restore(asset.id);
            await Promise.all([
              client.invalidateQueries({
                queryKey: ["douyin", "asset", artifactId],
              }),
              client.resetQueries({ queryKey: previewKey, exact: true }),
              client.resetQueries({ queryKey: coverKey, exact: true }),
            ]);
            message.success("文件已检查并恢复可用");
          }),
      }))
    : [];
  const moreItems: MenuProps["items"] = [
    ...(!local && window.desktop
      ? [
          {
            key: "cloud",
            label: "从个人云库取回到本机发布",
            disabled: busy,
            onClick: () =>
              void act(async () => {
                await window.desktop!.request("library.publish", [
                  { kind: "film", id: current.source.taskId },
                ]);
                await client.invalidateQueries({ queryKey: ["douyin"] });
                await client.resetQueries({ queryKey: coverKey, exact: true });
                await client.resetQueries({
                  queryKey: previewKey,
                  exact: true,
                });
                message.success("已取回成片，可以使用本机平台账号发布");
              }),
          },
        ]
      : []),
    ...(approved
      ? [
          {
            key: "withdraw",
            label: "撤回验收",
            icon: <RotateCcw size={15} aria-hidden="true" />,
            disabled: busy || artifactInUse,
            onClick: () => review("pending"),
          },
        ]
      : []),
    ...(approved && recoveryItems.length ? [{ type: "divider" as const }] : []),
    ...recoveryItems,
  ];
  const content = (
    <div
      className={embedded ? "publish-artifact is-embedded" : "publish-artifact"}
    >
      {embedded ? (
        <div className="publish-detail-heading">
          <h2>{current.content.title}</h2>
        </div>
      ) : (
        <>
          <Link className="back-link" to="/publish">
            <ArrowLeft size={16} aria-hidden="true" /> 返回作品与发布
          </Link>
          <PageHeader title={current.content.title} />
        </>
      )}
      {!desktopPublishingAvailable() && (
        <Alert
          type="info"
          title="请使用桌面客户端接收文件、管理账号并发布。网页版可以查看成片与记录。"
        />
      )}
      {desktopPublishingAvailable() &&
        desktop.data?.resolverAvailable === false && (
          <Alert
            type="info"
            title="视频预览与发布功能暂未就绪"
            description="当前可先查看视频标题和记录，请稍后重试或重启温度家后再发布。"
          />
        )}
      {error && !configuring && !reconciling && (
        <Alert
          type="error"
          title="操作未完成"
          description={error.message}
          closable
          onClose={() => setError(undefined)}
        />
      )}
      {videoMetadata?.error && (
        <Alert type="error" title={publishingMessage(videoMetadata.error)} />
      )}
      <Segmented
        className="publish-detail-tabs"
        value={detailTab}
        onChange={setDetailTab}
        options={[
          { value: "preview", label: "预览验收" },
          { value: "records", label: "发布记录" },
        ]}
      />
      <div className="douyin-publish-layout" hidden={detailTab === "records"}>
        <section
          className="panel publish-preview-card"
          hidden={detailTab !== "preview"}
        >
          <div className="douyin-video-preview obsidian-pod">
            {previewSource ? (
              <PreviewVideo
                key={preview.dataUpdatedAt}
                src={previewSource.video}
                poster={
                  originalCover ||
                  (cover.isFetching ? undefined : previewSource.cover)
                }
                onPlaybackChange={(success) =>
                  setUnplayableAt(success ? undefined : preview.dataUpdatedAt)
                }
                onRetry={() => void preview.refetch()}
              />
            ) : (
              <div className="publish-preview-placeholder">
                <div role="status">
                  <Film size={34} aria-hidden="true" />
                  <span>{previewStatus}</span>
                </div>
                {((canPreview && previewError) || videoMetadata?.isError) && (
                  <Button
                    data-diag="ui.PublishPage.重新加载预览"
                    size="small"
                    loading={preview.isFetching}
                    onClick={() =>
                      void (videoMetadata?.isError
                        ? videoMetadata.refetch()
                        : preview.refetch())
                    }
                  >
                    重新加载预览
                  </Button>
                )}
              </div>
            )}
          </div>
          {previewSource &&
            !originalCover &&
            !cover.isFetching &&
            !assetQueries.some((q) => q.isFetching) && (
              <p role="status">
                原封面暂时不可用，当前使用视频首帧预览。可在「更多」中恢复发布素材。
              </p>
            )}
          <div className="publish-preview-actions">
            <Tag color={approved ? "green" : "gold"}>
              {reviewLabels[current.review.state]}
            </Tag>
            <div className="publish-review-actions">
              {approved ? (
                <Tooltip
                  title={
                    !canConfigure && !busy
                      ? playbackFailed
                        ? "视频播放异常，请先恢复或重新检查视频文件"
                        : !previewSource || !assetsReadyForPublish
                          ? "本机成片文件暂不可用，请先在「更多」中恢复文件"
                          : "正在准备成片信息，请稍候"
                      : undefined
                  }
                >
                  <Button
                    data-diag="ui.PublishPage.配置发布"
                    key="configure"
                    ref={returnFocus}
                    type="primary"
                    aria-label="配置发布"
                    aria-busy={handoffQuery.isFetching}
                    loading={handoffQuery.isFetching}
                    disabled={!canConfigure || busy}
                    onClick={() =>
                      openPublishConfiguration(current.review.revision)
                    }
                  >
                    {enableDouyin ? "配置发布" : "发至微信视频号"}
                  </Button>
                </Tooltip>
              ) : (
                <Tooltip
                  title={
                    !busy &&
                    (!previewSource ||
                      !assetsReadyForPublish ||
                      playbackFailed ||
                      artifactInUse)
                      ? artifactInUse
                        ? "该成片正在发布或处理中，请稍候"
                        : playbackFailed
                          ? "视频暂时无法播放，请先恢复视频文件"
                          : "请等待视频预览加载完成后再审阅发布"
                      : undefined
                  }
                >
                  <Space size={8} wrap>
                    <Button
                      data-diag="ui.PublishPage.一键审阅并发视频号"
                      key="approve-and-publish"
                      type="primary"
                      loading={
                        busy || autoOpenAfterApprove || handoffQuery.isFetching
                      }
                      disabled={
                        !previewSource ||
                        !assetsReadyForPublish ||
                        playbackFailed ||
                        busy ||
                        artifactInUse
                      }
                      onClick={approveAndConfigure}
                    >
                      满意，发至微信视频号
                    </Button>
                    <Button
                      data-diag="ui.PublishPage.验收通过"
                      key="approve"
                      disabled={
                        !previewSource ||
                        !assetsReadyForPublish ||
                        playbackFailed ||
                        busy ||
                        artifactInUse
                      }
                      onClick={() => review("approved")}
                    >
                      验收通过
                    </Button>
                  </Space>
                </Tooltip>
              )}
              {!!moreItems.length && (
                <Dropdown trigger={["click"]} menu={{ items: moreItems }}>
                  <Button
                    icon={<ChevronDown size={14} aria-hidden="true" />}
                    iconPlacement="end"
                    autoInsertSpace={false}
                    aria-haspopup="menu"
                    disabled={busy}
                  >
                    更多
                  </Button>
                </Dropdown>
              )}
            </div>
          </div>
          {approved && previewSource && handoffQuery.isError && (
            <Alert
              type="warning"
              showIcon
              title="暂时无法准备发布"
              description={publishingMessage(handoffQuery.error)}
              action={
                <Button
                  data-diag="ui.PublishPage.重试准备"
                  size="small"
                  onClick={() => void handoffQuery.refetch()}
                >
                  重试准备
                </Button>
              }
            />
          )}
        </section>
      </div>
      {active?.artifactId === artifactId &&
        (active.platform ?? "douyin") === recordsPlatform && (
          <section
            className="panel douyin-result"
            hidden={detailTab !== "records"}
          >
            <h3>{douyinRecordLabel(active)}</h3>
            <Progress
              percent={active.progress}
              status={active.state === "failed" ? "exception" : undefined}
            />
          </section>
        )}
      <section
        ref={resultFocus}
        tabIndex={-1}
        className="panel douyin-result publish-record-panel"
        hidden={detailTab !== "records"}
      >
        <h2>这份成片的发布记录</h2>
        <DouyinVerificationNotice
          waits={desktop.data?.douyinVerificationWaits?.filter(
            (wait) =>
              !!surface &&
              recordsPlatform === "douyin" &&
              (wait.requestKey
                ? localRecord?.artifactId === artifactId &&
                  localRecord.requestKey === wait.requestKey
                : queue?.rows.some(
                    (row) =>
                      row.artifactId === artifactId &&
                      row.accountId === wait.accountId,
                  )),
          )}
        />
        {showMultiPlatform && (
          <Segmented<PublishPlatform>
            aria-label="记录平台"
            value={recordsPlatform}
            options={publishPlatformOptions}
            onChange={(value) => {
              setRecordsPlatform(value);
              setRecordOffset(0);
            }}
          />
        )}
        {queue?.rows.some(
          (row) =>
            row.artifactId === artifactId &&
            (row.platform ?? "douyin") === recordsPlatform &&
            row.state === "queued",
        ) && (
          <Alert
            showIcon
            type="info"
            title="已加入发布队列"
            description={
              queue?.paused
                ? "队列恢复后会继续执行。"
                : "轮到这份成片时会自动提交。"
            }
          />
        )}
        {records.error && (
          <Alert type="error" title={publishingMessage(records.error)} />
        )}
        <p className="muted">
          平台回执表示提交成功，作品审核与上线状态请在对应平台的作品管理页查看。
        </p>
        {!records.data?.items.length && <Empty description="暂无发布记录" />}
        {records.data?.items.map((record) => (
          <article className="douyin-record" key={record.id}>
            <Space wrap className="publish-record-heading">
              <Tag
                color={
                  record.errorCode === publishVerificationCode
                    ? "warning"
                    : record.state === "accepted"
                      ? "green"
                      : record.state === "unknown"
                        ? "orange"
                        : "default"
                }
              >
                {record.errorCode === publishVerificationCode
                  ? publishVerificationLabel(record.platform)
                  : douyinRecordLabel(record)}
              </Tag>
              <Tag>{publishPlatformLabels[record.platform ?? "douyin"]}</Tag>
              <span>{record.title}</span>
              <small>
                {new Date(record.createdAt).toLocaleString("zh-CN")}
              </small>
              {record.resultSource === "manual" && <Tag>用户人工核对</Tag>}
            </Space>
            {record.scheduledAt && (
              <p>
                预约时间 {formatDouyinSchedule(record.scheduledAt)}（北京时间）
              </p>
            )}
            {record.url &&
              record.platform !== "channels" &&
              douyinRecordLabel(record) !== "已排期" && (
                <p>
                  <a
                    href={record.url}
                    onClick={(event) => {
                      if (desktopPublishingAvailable()) {
                        event.preventDefault();
                        void act(async () => {
                          await douyinDesktop("browser.action", {
                            accountId: record.accountId,
                            action: "post",
                            recordId: record.id,
                          });
                        });
                      }
                    }}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {record.url}
                  </a>
                </p>
              )}
            {record.errorCode && (
              <p className="error-text">
                {publishingFailureText(
                  record.errorCode,
                  record.state,
                  record.platform,
                )}
              </p>
            )}
            {record.errorCode === publishVerificationCode &&
              record.platform !== "channels" && (
                <Button
                  data-diag="ui.PublishPage.打开 账号浏览器"
                  disabled={busy || !deviceId || record.deviceId !== deviceId}
                  onClick={() =>
                    void act(() =>
                      douyinDesktop("account.open", {
                        purpose: "verification",
                        accountId: record.accountId,
                      }),
                    )
                  }
                >
                  打开{publishPlatformLabels[record.platform ?? "douyin"]}
                  账号浏览器
                </Button>
              )}
            {(record.state === "unknown" ||
              canCorrectChannelsResult(record) ||
              douyinRecordLabel(record) === "已排期") && (
              <Space>
                <Button
                  disabled={
                    !desktopPublishingAvailable() ||
                    (record.platform === "channels" &&
                      record.deviceId !== deviceId)
                  }
                  onClick={() => void act(() => openCreatorManage(record))}
                >
                  {record.state === "unknown"
                    ? "打开创作者中心核对"
                    : record.platform === "channels"
                      ? "打开视频号助手作品管理"
                      : `去${publishPlatformLabels[record.platform ?? "douyin"]}管理`}
                </Button>
                <Button
                  data-diag="ui.PublishPage.记录核对结果"
                  disabled={
                    !deviceId ||
                    (record.deviceId !== deviceId && !record.remoteReconcile)
                  }
                  onClick={() => {
                    setError(undefined);
                    setReconciling(record);
                  }}
                >
                  {canCorrectChannelsResult(record)
                    ? "纠正发布结果"
                    : "记录核对结果"}
                </Button>
              </Space>
            )}
            <PublishExecutionSteps record={record} />
          </article>
        ))}
        {(records.data?.total || 0) > 20 && (
          <Pagination
            current={recordOffset / 20 + 1}
            pageSize={20}
            showSizeChanger={false}
            total={records.data?.total}
            onChange={(page) => setRecordOffset((page - 1) * 20)}
          />
        )}
      </section>
    </div>
  );
  return (
    <>
      {surface
        ? surface(content, configuring || !!reconciling || browserOpen)
        : content}
      <Modal
        centered
        forceRender
        width={1060}
        classNames={{ body: "workbench-form-body" }}
        className="publish-dialog publish-dualtone-dialog"
        title="配置发布"
        open={configuring && !browserOpen}
        closable={!busy}
        keyboard={!busy}
        mask={{ closable: false }}
        onCancel={closeConfiguration}
        cancelText="取消"
        okText={publishAction}
        confirmLoading={busy}
        okButtonProps={{
          "aria-label": publishAction,
          disabled:
            busy ||
            !canSubmit ||
            !accountReady ||
            !!invalid ||
            (scheduled && (!scheduledAt || !!scheduleIssue)),
        }}
        onOk={() => form.submit()}
        afterOpenChange={(open) => {
          if (!open) {
            const target =
              detailTab === "records"
                ? resultFocus.current
                : returnFocus.current;
            target?.focus({ preventScroll: embedded });
          }
        }}
      >
        <div className="publish-dualtone-shell">
          <aside
            className="publish-dualtone-obsidian obsidian-pod"
            aria-hidden="true"
          >
            <div className="cinema-phone-halo" />
            <div className="publish-dualtone-phone">
              {previewSource?.cover ? (
                <img src={previewSource.cover} alt="" />
              ) : (
                <div className="publish-dualtone-empty">
                  <Film size={28} />
                </div>
              )}
              <div className="publish-dualtone-phone-overlay">
                <span>@{channels ? "微信视频号主页预览" : "主页作品预览"}</span>
                <strong>
                  {shortTitle?.trim() ||
                    values?.title?.trim() ||
                    current.content.title}
                </strong>
              </div>
            </div>
            <div className="publish-dualtone-credit">
              成功发布消耗{" "}
              <strong>
                {pricing.data
                  ? pricing.data.prices.video_publish * platforms.length
                  : "…"}
              </strong>{" "}
              积分（失败不扣费）
            </div>
          </aside>

          <div className="publish-dualtone-form">
            {!showMultiPlatform && (
              <div className="channels-focus-banner">
                <Send size={15} aria-hidden="true" />
                <span>
                  发布至 <strong>微信视频号</strong> ·
                  后台静默投递，如需扫码验证将及时提示
                </span>
              </div>
            )}
            {showMultiPlatform && (
              <>
                <p style={{ margin: "0 0 10px", fontSize: 13 }}>
                  成功发布将消耗{" "}
                  {pricing.data
                    ? pricing.data.prices.video_publish * platforms.length
                    : "…"}{" "}
                  积分（每平台 {pricing.data?.prices.video_publish ?? "…"}{" "}
                  积分，按实际发布成功扣费）。
                </p>
                <p className="muted publish-config-notice">
                  <Send size={17} aria-hidden="true" />
                  <span>
                    {channels
                      ? "视频号将在后台提交。如需微信视频号管理员扫码验证，工作台会及时提示。"
                      : "发布时会打开抖音浏览器，如需验证，请在窗口内完成。可见范围、下载权限和同步选项沿用页面当前设置。成片封面将上传为抖音竖封面。"}
                  </span>
                </p>
              </>
            )}
            <Form
              className="publish-config-fields"
              form={form}
              layout="vertical"
              disabled={busy}
              onFinish={(edit) => {
                if (
                  canSubmit &&
                  accountReady &&
                  !invalid &&
                  (!scheduled || (scheduledAt && !scheduleIssue))
                )
                  void act(() => start(edit));
              }}
              initialValues={{
                platforms: [
                  !enableDouyin && defaultPlatform !== "douyin"
                    ? "channels"
                    : defaultPlatform,
                ],
                hashtags: [],
                description: "",
                timing: "immediate",
              }}
              onValuesChange={(changed) => {
                if (changed.platforms) {
                  const time = form.getFieldValue("scheduleTime");
                  if (
                    time &&
                    changed.platforms.includes("channels") &&
                    !time.endsWith(":00")
                  )
                    form.setFieldValue("scheduleTime", time.slice(0, 10));
                  else if (
                    time &&
                    !changed.platforms.includes("channels") &&
                    !time.includes("T")
                  )
                    form.setFieldValue("scheduleTime", undefined);
                  setError(undefined);
                }
                setDirty(true);
              }}
            >
              <Form.Item
                name="platforms"
                hidden={!showMultiPlatform}
                normalize={(next, previous) => (next.length ? next : previous)}
                label="发布平台"
                className="channels-config-platform"
              >
                <Checkbox.Group options={publishPlatformOptions} />
              </Form.Item>
              <div>
                <Form.Item
                  name="title"
                  label={
                    dual ? "标题 / 描述首行" : channels ? "描述首行" : "标题"
                  }
                  extra={
                    channels
                      ? "显示在视频左下角第 1 行，刷视频时最先露出"
                      : undefined
                  }
                  rules={[
                    {
                      required: true,
                      message: channels ? "请输入描述首行" : "请输入标题",
                    },
                  ]}
                >
                  <Input showCount />
                </Form.Item>
                <Form.Item
                  name="description"
                  label={channels ? "补充正文" : "正文"}
                  extra={
                    channels
                      ? "紧跟首行显示，点「展开」看房源详情（留空则不填）"
                      : undefined
                  }
                >
                  <Input.TextArea
                    data-diag-change={
                      channels
                        ? "edit.PublishPage.补充正文"
                        : "edit.PublishPage.正文"
                    }
                    rows={channels ? 3 : 5}
                    showCount
                  />
                </Form.Item>
                <Form.Item
                  name="hashtags"
                  label="话题"
                  extra={
                    channels
                      ? "自动排在文案末尾，用于进入同城与话题推荐池"
                      : undefined
                  }
                >
                  <HashtagInput disabled={busy} />
                </Form.Item>
                {channels && (
                  <ChannelsCopyFields
                    title={values?.title || ""}
                    description={values?.description || ""}
                    hashtags={values?.hashtags || []}
                    shortTitle={shortTitle}
                    disabled={busy}
                    onShortTitleChange={(value) => {
                      setShortTitle(value);
                      setDirty(true);
                    }}
                  />
                )}
              </div>
              <div>
                {platforms.map((target) => (
                  <div key={target}>
                    <Form.Item
                      name={["accountIds", target]}
                      label={
                        dual
                          ? publishPlatformLabels[target] + "账号"
                          : "发布账号"
                      }
                      rules={[
                        {
                          required: pendingPlatforms.includes(target),
                          message:
                            "请选择" + publishPlatformLabels[target] + "账号",
                        },
                      ]}
                    >
                      <Select
                        placeholder={
                          "选择当前设备的" +
                          publishPlatformLabels[target] +
                          "账号"
                        }
                        disabled={busy || !pendingPlatforms.includes(target)}
                        options={publishingAccounts(target).map((account) => ({
                          value: account.id,
                          disabled: account.loginStatus !== "logged_in",
                          label:
                            account.name +
                            (account.loginStatus !== "logged_in"
                              ? "（需登录）"
                              : ""),
                        }))}
                      />
                    </Form.Item>
                    <p className="publish-config-account-link">
                      <Link to="/settings/platforms">
                        添加或重新登录{publishPlatformLabels[target]}账号
                      </Link>
                    </p>
                  </div>
                ))}
                <Form.Item name="timing" label="发布时间">
                  <Radio.Group
                    options={[
                      { value: "immediate", label: "立即发布" },
                      { value: "scheduled", label: "定时发布" },
                    ]}
                  />
                </Form.Item>
                {scheduled && (
                  <Form.Item
                    name="scheduleTime"
                    label={
                      channels ? "预约日期（北京时间）" : "预约时间（北京时间）"
                    }
                    preserve={false}
                    extra={
                      channels
                        ? "可选超过 2 小时、14 天内的整点。"
                        : "请选择 2 小时后至 14 天内的时间。"
                    }
                    rules={[{ required: true, message: "请选择预约时间" }]}
                  >
                    {channels ? (
                      <ChannelsSchedule />
                    ) : (
                      <Input type="datetime-local" />
                    )}
                  </Form.Item>
                )}
                {previewSource?.cover &&
                  (channels ? (
                    <figure className="channels-cover-preview">
                      <img src={previewSource.cover} alt="成片竖版封面" />
                      <figcaption>个人主页卡片 · 3:4</figcaption>
                    </figure>
                  ) : (
                    scheduled && (
                      <img
                        className="douyin-cover-thumbnail"
                        src={previewSource.cover}
                        alt="预约发布封面"
                      />
                    )
                  ))}
              </div>
              {invalid && invalid !== shortTitleIssue && (
                <Alert type="warning" title={invalid} />
              )}
              {scheduleIssue && <Alert type="warning" title={scheduleIssue} />}
              {configuring &&
                error &&
                (error.code === publishVerificationCode ? (
                  <Alert
                    type="warning"
                    showIcon
                    title={publishVerificationLabel(platform)}
                    description={publishingFailureText(
                      publishVerificationCode,
                      "failed",
                      platform,
                    )}
                    action={
                      platform !== "channels" && (
                        <Button
                          data-diag="ui.PublishPage.打开 账号浏览器"
                          size="small"
                          disabled={busy || !values?.accountIds?.[platform]}
                          onClick={() => {
                            const accountId = values?.accountIds?.[platform];
                            if (accountId)
                              void act(() =>
                                douyinDesktop("account.open", { accountId }),
                              );
                          }}
                        >
                          打开{platformName}账号浏览器
                        </Button>
                      )
                    }
                  />
                ) : (
                  <Alert
                    type="error"
                    showIcon
                    title={error.message}
                    action={
                      (error.code === "ARTIFACT_ALREADY_SUBMITTED" ||
                        error.code === "OUTCOME_UNRESOLVED") && (
                        <Button
                          size="small"
                          onClick={() => {
                            resetConfiguration();
                            setRecordsPlatform(platform);
                            setRecordOffset(0);
                            setDetailTab("records");
                          }}
                        >
                          查看发布记录
                        </Button>
                      )
                    }
                  />
                ))}
              {configuring && !canSubmit && (
                <Alert
                  type="warning"
                  showIcon
                  title={
                    alreadyInQueue
                      ? `该成片已加入${platformName}发布队列。`
                      : "发布条件已变化，请返回详情检查验收和本机文件。"
                  }
                />
              )}
            </Form>
          </div>
        </div>
      </Modal>
      <Modal
        className="publish-dialog publish-reconcile-dialog"
        centered
        title={correctingAccepted ? "纠正视频号发布结果" : "记录人工核对结果"}
        open={!!reconciling && !browserOpen}
        closable={!busy}
        keyboard={!busy}
        mask={{ closable: false }}
        onCancel={() => setReconciling(undefined)}
        footer={
          <Space>
            <Button
              data-diag="ui.PublishPage.确认未发布"
              danger
              disabled={busy}
              onClick={() => saveReconciliation(false)}
            >
              确认未发布
            </Button>
            {!correctingAccepted && (
              <Button
                data-diag="ui.PublishPage.确认已发布"
                type="primary"
                disabled={busy}
                onClick={() => saveReconciliation(true)}
              >
                确认已发布
              </Button>
            )}
          </Space>
        }
      >
        {error && <Alert type="error" title={error.message} />}
        <p>
          请先在
          {reconciling?.platform === "channels"
            ? "视频号助手"
            : "抖音创作者中心"}
          核对作品状态。
          {reconciling?.platform === "channels"
            ? "确认该账号没有这条已提交的作品，也没有有效预约后，再点「确认未发布」。"
            : reconciling?.scheduledAt
              ? "预约仍有效时，请关闭此窗口。"
              : ""}
        </p>
      </Modal>
    </>
  );
}
