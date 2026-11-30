import { useEffect, useMemo, useRef, useState } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Modal,
  Pagination,
  Select,
  Space,
  Table,
  Tabs,
  Tooltip,
} from "antd";
import {
  ChevronDown,
  ChevronUp,
  Clapperboard,
  House,
  Pause,
  Play,
  Search,
} from "lucide-react";
import {
  Link,
  useBlocker,
  useNavigate,
  useLocation,
  useSearchParams,
} from "react-router-dom";
import type {
  PanoramaDraft,
  PanoramaScene,
  PanoramaSegment,
} from "@keagent/shared-types";
import { isLive } from "@keagent/api-client";
import {
  estimateBatchCost,
  estimateBreakdownText,
  estimateSummaryText,
  ESTIMATED_CHARS_PER_VIDEO,
} from "../lib/creditEstimate";
import { creditPricingQuery } from "../lib/creditSummary";
import { useVoiceLibrary } from "../lib/voiceLibrary";
import { useWorkspace } from "../lib/workspace";
import { PageHeader, formatDate } from "./common";
import { OpeningCaptions, openingCaptionQuery } from "./OpeningCaptions";
import { FactoryPicker } from "./FactoryPicker";
import { FactoryImagePicker } from "./FactoryImagePicker";
import { coverHooks } from "../../electron/production/cover-hooks.mjs";
import { FactoryMixComposer } from "./FactoryMixComposer";
import { MusicPreview, useMusicTracks } from "./MusicLibrary";
import {
  FactoryRenderSettings,
  renderKeys,
  renderOverrides,
  renderSettingsError,
  type RenderEdits,
  type RenderSettings,
} from "./FactoryRenderSettings";
import { FactoryPhaseTag, FactoryTaskDetail } from "./FactoryResult";
import {
  factoryRequest,
  mixRequest,
  mixTemplate,
  partFor,
  scriptOptions,
  pairKey,
  phaseLabel,
  templateKey,
  type FactoryAction,
  type FactoryActionResult,
  type FactoryCatalog,
  type FactoryBundle,
  type FactoryDetail,
  type FactoryIssue,
  type FactoryList,
  type FactoryOpeningClip,
  type FactoryPair,
  type FactoryProperties,
  type FactoryProperty,
  type FactoryRow,
  type FactoryTemplate,
} from "./factoryClient";
import { request, stageNames } from "./panoramaClient";
import "./video-factory.css";

const newPreviewReasons = () => new Map<string, string>();
const defaultBatchRenderEdits: RenderEdits = { speed: "25" };

function isOrdinaryShortTour(template?: FactoryTemplate) {
  return (
    template?.config.design === "short-tour" &&
    template.config.videoMode === "voiceover"
  );
}

const tabs = [
  ["all", "全部"],
  ["preparing", "准备中"],
  ["review", "待审核"],
  ["queued", "排队"],
  ["running", "制作中"],
  ["done", "完成"],
  ["failed", "失败"],
  ["canceled", "取消"],
];

function reviewCoverTitle(draft: PanoramaDraft) {
  const { config, property } = draft;
  return (
    config.coverTitle ||
    [property.community || property.title, property.sellingPoints?.[0]]
      .filter(Boolean)
      .join("\n")
  );
}

function TaskStep({ row }: { row: FactoryRow }) {
  if (row.phase !== "running") {
    return row.error ? (
      <Tooltip title={row.error}>
        <span>{row.error}</span>
      </Tooltip>
    ) : (
      "—"
    );
  }

  const stage = (row.stage && stageNames[row.stage]) || "检查配置";
  const progress = Number.isFinite(row.progress)
    ? Math.max(0, Math.min(100, row.progress))
    : undefined;
  return (
    <div className="factory-task-step">
      <span>
        {stage}
        {progress !== undefined && ` ${progress}%`}
      </span>
      <progress
        className="factory-task-progress"
        aria-label={`${row.propertyTitle}的制作进度`}
        max={100}
        value={progress}
      />
    </div>
  );
}

const actions: {
  action: FactoryAction;
  label: string;
  matches: (row: FactoryRow) => boolean;
}[] = [
  {
    action: "confirm",
    label: "确认文案并入队",
    matches: (row) => row.phase === "review",
  },
  {
    action: "withdraw",
    label: "撤回",
    matches: (row) => row.phase === "queued" && !row.started,
  },
  {
    action: "retry",
    label: "重试",
    matches: (row) =>
      ["failed", "archiveFailed", "canceled"].includes(row.phase),
  },
  {
    action: "cancel",
    label: "取消任务",
    matches: (row) =>
      ["pending", "preparing", "review", "queued", "running"].includes(
        row.phase,
      ),
  },
];

export function PanoramaStudio() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const creating = params.has("view")
    ? params.get("view") === "create"
    : location.pathname.endsWith("/create") || params.has("propertyId");
  function changeView(view: string) {
    setParams((current) => {
      current.set("view", view);
      return current;
    });
  }
  const navigate = useNavigate();
  const initialProperty = params.get("propertyId");
  const { modal, message } = App.useApp();
  const client = useQueryClient();
  const desktop = !!window.desktop;
  const voices = useVoiceLibrary();
  const { data: workspace } = useWorkspace();
  const [propertyIds, setPropertyIds] = useState<string[]>(() =>
    initialProperty ? [initialProperty] : [],
  );
  const [legacyTemplateIds, setTemplateIds] = useState<string[]>([]);
  const [chosenMix, setChosenMix] = useState<FactoryBundle>();
  const [additionalMixes, setAdditionalMixes] = useState<string[]>([]);
  const [knownProperties, setKnownProperties] = useState<
    Record<string, Pick<FactoryProperty, "id" | "title" | "propertyNumber">>
  >({});
  const [voiceId, setVoiceId] = useState<string>();
  const [batchRenderEdits, setBatchRenderEdits] =
    useState<RenderEdits>(defaultBatchRenderEdits);
  const [musicId, setMusicId] = useState("");
  const [musicVolume, setMusicVolume] = useState(15);
  const backgroundMusic = musicId
    ? { id: musicId, volume: musicVolume }
    : undefined;
  const [openingDirty, setOpeningDirty] = useState(false);
  const [savedOpeningId, setSavedOpeningId] = useState<string>();
  const [temporaryOpening, setTemporaryOpening] =
    useState<FactoryOpeningClip>();
  const [excluded, setExcluded] = useState(new Set<string>());
  const [expanded, setExpanded] = useState(false);
  const [pairPage, setPairPage] = useState(1);
  const [picker, setPicker] = useState<"property" | "template">();
  const [imagePicker, setImagePicker] = useState(false);
  const [sceneIdsByProperty, setSceneIdsByProperty] = useState<
    Record<string, string[]>
  >({});
  const [issues, setIssues] = useState<FactoryIssue[]>([]);
  const submission = useRef<{ signature: string; id: string } | undefined>(
    undefined,
  );
  const [search, setSearch] = useState("");
  const [batchId, setBatchId] = useState<string | undefined>(
    () => params.get("batchId") || undefined,
  );
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<FactoryRow[]>([]);
  const [detailId, setDetailId] = useState<string | undefined>(
    () => params.get("taskId") || undefined,
  );
  const [reviewing, setReviewing] = useState(false);
  const detailTrigger = useRef<HTMLElement>(null);
  const taskList = useRef<HTMLElement>(null);
  const [edits, setEdits] = useState<{
    draft: PanoramaDraft;
    segments: PanoramaSegment[];
    scenes: PanoramaScene[];
    coverTitle?: string;
    coverReason?: string;
    renderSettings: RenderEdits;
  }>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [wide, setWide] = useState(
    () => window.matchMedia("(min-width: 1400px)").matches,
  );
  const coverTitleChanged =
    edits?.coverTitle !== undefined &&
    edits.coverTitle !== reviewCoverTitle(edits.draft);
  const dirty =
    !!edits &&
    (edits.segments.some((s, i) => s.text !== edits.draft.segments[i].text) ||
      edits.scenes.some(
        (scene, i) =>
          scene.yaw !== edits.draft.scenes[i].yaw ||
          scene.direction !== edits.draft.scenes[i].direction ||
          scene.spatial?.targetPanoIndex !==
            edits.draft.scenes[i].spatial?.targetPanoIndex,
      ) ||
      coverTitleChanged ||
      (edits.coverReason !== undefined &&
        edits.coverReason !== edits.draft.coverReason) ||
      renderKeys.some(
        (key) =>
          edits.renderSettings[key] !== undefined &&
          (edits.renderSettings[key]?.trim() === "" ||
            Number(edits.renderSettings[key]) !== edits.draft.config[key]),
      ));
  const blocker = useBlocker(dirty || openingDirty);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1400px)");
    const update = () => setWide(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    const dialog = modal.confirm({
      title: "任务修改尚未保存",
      content: "离开页面会丢弃本次修改。",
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

  const catalog = useQuery({
    queryKey: ["factory-catalog"],
    queryFn: () => factoryRequest<FactoryCatalog>("catalog"),
    enabled: desktop,
    retry: false,
    staleTime: 60_000,
    refetchInterval: (query) =>
      (query.state.data?.catalogRefreshSeconds ?? 60) * 1000,
    refetchOnMount: "always",
  });
  useEffect(() => {
    if (!desktop || client.getQueryData(["factory-catalog"])) return;
    let active = true;
    void factoryRequest<FactoryCatalog | null>("catalog", { cachedOnly: true })
      .then((cached) => {
        if (active && cached)
          client.setQueryData<FactoryCatalog>(
            ["factory-catalog"],
            (current) => current ?? cached,
          );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [client, desktop]);
  const pricing = useQuery({
    ...creditPricingQuery,
    enabled: desktop && isLive,
  });
  const defaults = useQuery({
    queryKey: ["factory-preferences"],
    queryFn: () => factoryRequest<FactoryProperties>("properties", { page: 1 }),
    enabled: desktop,
    retry: false,
    staleTime: 30_000,
  });
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current || !defaults.data || !catalog.data) return;
    initialized.current = true;
    const preferred = defaults.data.defaults?.videoTemplate;
    if (
      preferred &&
      catalog.data.templates.some(
        (t) => templateKey(t) === templateKey(preferred),
      )
    )
      setTemplateIds((current) =>
        current.length ? current : [templateKey(preferred)],
      );
    setKnownProperties((current) => ({
      ...Object.fromEntries(defaults.data.rows.map((row) => [row.id, row])),
      ...current,
    }));
  }, [defaults.data, catalog.data]);
  const library = catalog.data?.library;
  const bundles = library
    ? [...library.recommended, ...library.personal].filter((bundle) =>
        mixTemplate(library.parts, bundle),
      )
    : [];
  const preferred = defaults.data?.defaults?.videoTemplate;
  const defaultBundle =
    bundles.find(
      (bundle) =>
        bundle.version === preferred?.version &&
        (bundle.id === preferred.id || bundle.id === "bundle:" + preferred.id),
    ) ||
    (library &&
      library.recommended.find((bundle) =>
        isOrdinaryShortTour(mixTemplate(library.parts, bundle)),
      )) ||
    bundles[0];
  const chosenAvailable =
    !!library &&
    !!chosenMix &&
    !!mixTemplate(library.parts, chosenMix) &&
    (chosenMix.id === "free-mix" ||
      bundles.some((bundle) => templateKey(bundle) === templateKey(chosenMix)));
  let currentMix = chosenAvailable ? chosenMix : defaultBundle;
  useEffect(() => {
    if (!library || !chosenMix || chosenAvailable) return;
    setChosenMix(undefined);
    setBatchRenderEdits(defaultBatchRenderEdits);
    setSavedOpeningId(undefined);
    setTemporaryOpening(undefined);
    setExcluded(new Set());
    setIssues([]);
    setPairPage(1);
  }, [library, chosenMix, chosenAvailable]);
  if (library && !currentMix) {
    const edit = library.parts.find(
      (p) =>
        p.available && p.kind === "edit" && scriptOptions(library, p).length,
    );
    const script = edit && scriptOptions(library, edit)[0];
    const cover = library.parts.find((p) => p.available && p.kind === "cover");
    if (edit && script && cover) {
      currentMix = {
        id: "free-mix",
        name: "自由搭配",
        version: "1.0.0",
        parts: { edit, script, cover },
      };
    }
  }
  const additionalBundles = bundles.filter(
    (bundle) => bundle.id !== currentMix?.id,
  );
  const selectedAdditional = additionalBundles.filter((bundle) =>
    additionalMixes.includes(templateKey(bundle)),
  );
  const selectedMixes = currentMix ? [currentMix, ...selectedAdditional] : [];
  const templates = library
    ? selectedMixes.flatMap((bundle) => {
        const t = mixTemplate(library.parts, bundle);
        return t ? [t] : [];
      })
    : catalog.data?.templates || [];
  const legacyAvailable = legacyTemplateIds.filter((key) =>
    templates.some((template) => templateKey(template) === key),
  );
  const legacyFallback =
    !library && legacyTemplateIds.length && !legacyAvailable.length
      ? templates.find(isOrdinaryShortTour)
      : undefined;
  const templateIds = library
    ? templates.map(templateKey)
    : legacyFallback
      ? [templateKey(legacyFallback)]
      : legacyAvailable;
  function applyMix(mix: FactoryBundle) {
    if (
      !currentMix ||
      templateKey(currentMix.parts.edit) !== templateKey(mix.parts.edit)
    ) {
      setBatchRenderEdits(defaultBatchRenderEdits);
      setSavedOpeningId(undefined);
      setTemporaryOpening(undefined);
    }
    setChosenMix(mix);
    setAdditionalMixes((ids) => ids.filter((key) => key !== templateKey(mix)));
    setExcluded(new Set());
    setIssues([]);
    setPairPage(1);
  }
  function applySavedMix(mix: FactoryBundle) {
    applyMix(mix);
    setMusicId(mix.backgroundMusic?.id ?? "");
    setMusicVolume(mix.backgroundMusic?.volume ?? 15);
  }
  async function saveMix(mix: FactoryBundle, name: string) {
    const saved = await factoryRequest<FactoryBundle>("save-mix", {
      ...mixRequest(mix),
      name,
      ...(backgroundMusic ? { backgroundMusic } : {}),
    });
    await client.cancelQueries({ queryKey: ["factory-catalog"] });
    client.setQueryData<FactoryCatalog>(["factory-catalog"], (previous) =>
      previous?.library
        ? {
            ...previous,
            library: {
              ...previous.library,
              personal: [
                saved,
                ...previous.library.personal.filter((b) => b.id !== saved.id),
              ],
            },
          }
        : previous,
    );
    applySavedMix(saved);
    void client.invalidateQueries({ queryKey: ["factory-catalog"] });
    void message.success("已保存到我的搭配");
  }
  const [previewReasons, setPreviewReasons] = useState(newPreviewReasons);
  const listingPreview =
    currentMix &&
    library &&
    partFor(library.parts, currentMix, "cover")?.cover?.imageSource ===
      "listing-frame";
  const previewKey =
    listingPreview && propertyIds.length
      ? pairKey({
          propertyId: propertyIds[0],
          templateId: currentMix.id,
          version: currentMix.version,
        })
      : "";
  const firstProperty = workspace?.properties.find(
    (p) => p.id === propertyIds[0],
  );
  const hooks = coverHooks(firstProperty);
  const previewReason =
    previewReasons.get(previewKey) ??
    hooks.find((h) => ![...previewReasons.values()].includes(h)) ??
    hooks[0];
  if (previewKey && firstProperty && !previewReasons.has(previewKey))
    setPreviewReasons(new Map(previewReasons).set(previewKey, previewReason));
  const propertyName =
    firstProperty?.community ||
    knownProperties[propertyIds[0]]?.title ||
    firstProperty?.title;
  const selectedHomes = useMemo(() => {
    const byId = new Map(workspace?.properties.map((p) => [p.id, p]));
    return propertyIds.map((id) => byId.get(id) ?? knownProperties[id]);
  }, [workspace?.properties, knownProperties, propertyIds]);
  const templateName = templates.find(
    (t) => templateKey(t) === templateIds[0],
  )?.name;
  const voiceOptions = catalog.data?.managedVoices
    ? [
        ...(voices.data?.publicVoices || []),
        ...(voices.data?.voices || []).filter(
          (voice) => voice.status === "ready" && voices.data?.cloneEnabled,
        ),
      ].map((voice) => ({
        value: voice.id,
        label: voice.name + " · " + voice.language,
      }))
    : (catalog.data?.voices || []).map((voice) => ({
        value: voice.name,
        label: voice.name + " · " + voice.language,
      }));
  const pairs = useMemo(
    () =>
      propertyIds.flatMap((propertyId) =>
        templateIds
          .map((key) => {
            const [templateId, version] = JSON.parse(key) as [string, string];
            return { propertyId, templateId, version };
          })
          .filter((pair) => !excluded.has(pairKey(pair))),
      ),
    [propertyIds, templateIds, excluded],
  );
  const hasExcludedPairs =
    pairs.length < propertyIds.length * templateIds.length;
  const activeTemplateKeys = new Set(
    pairs.map((pair) =>
      templateKey({ id: pair.templateId, version: pair.version }),
    ),
  );
  const selectedTemplates = templates.filter(
    (template) =>
      templateIds.includes(templateKey(template)) &&
      (!propertyIds.length || activeTemplateKeys.has(templateKey(template))),
  );
  const spatialBatch =
    selectedTemplates.length > 0 &&
    selectedTemplates.every(
      (template) => template.config.cameraMode === "spatial",
    );
  const batchRenderDefaults: Partial<RenderSettings> = Object.fromEntries(
    renderKeys.flatMap((key) => {
      const value = selectedTemplates[0]?.config[key];
      return value !== undefined &&
        selectedTemplates.every((template) => template.config[key] === value)
        ? [[key, value]]
        : [];
    }),
  );
  const imageProperties = [
    ...new Set(pairs.map((pair) => pair.propertyId)),
  ].map((id) => ({ id, title: propertyTitle(id) }));
  const selectedPropertyCount = imageProperties.filter(
    ({ id }) => sceneIdsByProperty[id]?.length === 6,
  ).length;
  const needsOpeningForBatch = selectedTemplates.some(
    (template) => template.config.videoMode === "avatar",
  );
  const hasAgentNarration = selectedTemplates.some(
    ({ config }) =>
      config.videoMode === "avatar" &&
      config.design === "short-tour" &&
      config.cameraMode !== "spatial",
  );
  const avatarTemplate = selectedTemplates.find(
    (template) => template.config.videoMode === "avatar",
  );
  const preferredVoice =
    defaults.data?.defaults?.voiceId ||
    (avatarTemplate && voices.data?.cloneEnabled
      ? voices.data.voices.find(
          (v) =>
            v.status === "ready" &&
            v.language === avatarTemplate.config.language,
        )?.id
      : undefined);
  const voiceSummary =
    voiceOptions.find((v) => v.value === (voiceId || preferredVoice))?.label ||
    voiceId ||
    (hasExcludedPairs ? "已调整组合" : "使用模板默认音色");
  const openingVideos = useQuery({
    queryKey: ["opening-videos"],
    queryFn: () => request<FactoryOpeningClip[]>("opening-videos"),
    enabled: desktop && needsOpeningForBatch,
  });
  const openingClip =
    temporaryOpening ??
    openingVideos.data?.find((clip) => clip.id === savedOpeningId);
  const musicTracks = useMusicTracks(desktop && creating);
  const selectedMusic = musicTracks.data?.find((track) => track.id === musicId);
  const costEstimate = useMemo(
    () => estimateBatchCost(pricing.data, pairs.length),
    [pricing.data, pairs.length],
  );
  const filters = {
    search,
    batchId,
    status: status === "all" ? undefined : status,
  };
  const list = useQuery({
    queryKey: ["factory-list", filters, page, detailId],
    queryFn: () =>
      factoryRequest<FactoryList>("list", {
        ...filters,
        page,
        focusId: detailId,
      }),
    enabled: desktop,
    retry: false,
    refetchInterval: 2500,
    placeholderData: keepPreviousData,
  });
  const detail = useQuery({
    queryKey: ["factory-detail", detailId],
    queryFn: () => factoryRequest<FactoryDetail>("detail", { id: detailId }),
    enabled: desktop && !!detailId,
    retry: false,
  });
  const focused =
    list.data?.focused?.id === detailId ? list.data?.focused : undefined;
  const loaded = detail.data;
  const refetchDetail = detail.refetch;
  useEffect(() => {
    if (
      focused &&
      loaded &&
      (focused.phase !== loaded.phase || focused.revision !== loaded.revision)
    )
      void refetchDetail();
  }, [
    focused?.id,
    focused?.phase,
    focused?.revision,
    loaded?.id,
    loaded?.phase,
    loaded?.revision,
    refetchDetail,
  ]);
  const row =
    loaded &&
    (focused
      ? {
          ...loaded,
          progress: focused.progress,
          stage: focused.stage,
        }
      : loaded);
  const detailPane = useRef<HTMLElement>(null);
  useEffect(() => {
    if (wide && !reviewing && loaded?.id)
      detailPane.current?.focus({ preventScroll: true });
  }, [wide, reviewing, loaded?.id]);
  const segments = edits?.segments || row?.draft?.segments || [];
  const scenes = edits?.scenes || row?.draft?.scenes || [];
  const coverTitle =
    edits?.coverTitle ?? (row?.draft ? reviewCoverTitle(row.draft) : "");
  const coverReason = edits?.coverReason ?? row?.draft?.coverReason ?? "";
  const taskRenderEdits = edits?.renderSettings || {};
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["factory-list"] }),
      client.invalidateQueries({ queryKey: ["factory-detail"] }),
    ]);
  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "操作失败，请重试",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  function switchDetail(id?: string, review = false, trigger?: HTMLElement) {
    if (inFlight.current || (id === detailId && review === reviewing)) return;
    const change = () => {
      if (trigger) detailTrigger.current = trigger;
      setEdits(undefined);
      setDetailId(id);
      setReviewing(review);
      if (!id) restoreDetailFocus();
    };
    if (!dirty) {
      change();
      return;
    }
    modal.confirm({
      title: "任务修改尚未保存",
      content: "可返回保存修改，或放弃修改后切换任务。",
      okText: "放弃修改",
      cancelText: "返回编辑",
      onOk: change,
    });
  }
  function restoreDetailFocus() {
    requestAnimationFrame(() => {
      const trigger = detailTrigger.current;
      (trigger?.isConnected ? trigger : taskList.current)?.focus({
        preventScroll: true,
      });
    });
  }
  function remember(
    rows: Pick<FactoryProperty, "id" | "title" | "propertyNumber">[],
  ) {
    setKnownProperties((current) => ({
      ...current,
      ...Object.fromEntries(rows.map((p) => [p.id, p])),
    }));
  }
  function propertyTitle(id: string) {
    return (
      knownProperties[id]?.title ||
      (firstProperty?.id === id && firstProperty.title) ||
      id
    );
  }
  function pairTitle(pair: FactoryPair) {
    return (
      propertyTitle(pair.propertyId) +
      " · " +
      (templates.find(
        (t) => t.id === pair.templateId && t.version === pair.version,
      )?.name || pair.templateId)
    );
  }
  function exclude(rows: FactoryPair[]) {
    setExcluded((current) => new Set([...current, ...rows.map(pairKey)]));
    setIssues([]);
  }
  async function create() {
    const overrides = renderOverrides(batchRenderEdits, spatialBatch);
    const selectedImages = Object.fromEntries(
      imageProperties.map(({ id }) => [id, sceneIdsByProperty[id]]),
    );
    const openingClipId = needsOpeningForBatch ? openingClip?.id : undefined;
    const agentNarration = hasAgentNarration;
    let openingCaptions;
    if (openingClipId && openingClip) {
      const options = openingCaptionQuery(openingClip);
      if (client.getQueryState(options.queryKey)?.status === "error")
        throw new Error("请重试开场字幕识别，或选择使用原片字幕");
      openingCaptions = await client.fetchQuery(options);
    }
    const mixes = library
      ? selectedMixes
          .filter((mix) => activeTemplateKeys.has(templateKey(mix)))
          .map(mixRequest)
      : undefined;
    const submittedPairs = pairs.map((pair) => {
      const coverReason = previewReasons.get(pairKey(pair));
      return coverReason ? { ...pair, coverReason } : pair;
    });
    const signature = JSON.stringify([
      submittedPairs,
      selectedImages,
      voiceId,
      openingClipId,
      openingCaptions,
      agentNarration,
      backgroundMusic,
      overrides,
      mixes,
    ]);
    if (submission.current?.signature !== signature)
      submission.current = { signature, id: crypto.randomUUID() };
    const result = await factoryRequest<{
      batchId?: string;
      issues: FactoryIssue[];
    }>("create", {
      requestId: submission.current.id,
      pairs: submittedPairs,
      ...(mixes ? { mixes } : {}),
      sceneIdsByProperty: selectedImages,
      voiceId,
      openingVideo: openingClipId,
      openingCaptions,
      ...(agentNarration ? { agentNarration } : {}),
      ...(backgroundMusic ? { backgroundMusic } : {}),
      ...(costEstimate && pricing.data
        ? {
            billingEstimate: {
              estimatedCredits: costEstimate.perTask,
              estimateVersion: pricing.data.version,
            },
          }
        : {}),
      ...(Object.keys(overrides).length ? { renderOverrides: overrides } : {}),
    });
    setIssues(result.issues);
    if (!result.batchId) return;
    void message.success("已创建 " + pairs.length + " 条视频任务");
    submission.current = undefined;
    setPreviewReasons(newPreviewReasons());
    setPropertyIds([]);
    setSceneIdsByProperty({});
    setBatchRenderEdits(defaultBatchRenderEdits);
    setSavedOpeningId(undefined);
    setTemporaryOpening(undefined);
    setMusicId("");
    setMusicVolume(15);
    setExcluded(new Set());
    setPairPage(1);
    setBatchId(result.batchId);
    setStatus("all");
    setSearch("");
    setPage(1);
    setSelection([]);
    changeView("tasks");
    await refresh();
  }
  async function importOpening() {
    const selected = await request<FactoryOpeningClip | null>(
      "opening-clip-import",
    );
    if (!selected) return;
    setSavedOpeningId(undefined);
    setTemporaryOpening(selected);
    setIssues([]);
  }
  async function save() {
    const draft = edits?.draft || row?.draft;
    if (!draft || !dirty) return draft;
    const saved = await request<PanoramaDraft>("save", {
      id: draft.id,
      revision: draft.revision,
      ...(edits?.coverReason !== undefined ? { coverReason } : {}),
      config: {
        ...draft.config,
        ...renderOverrides(
          taskRenderEdits,
          draft.config.cameraMode === "spatial",
        ),
        ...(coverTitleChanged ? { coverTitle } : {}),
      },
      segments,
      scenes,
    });
    client.setQueryData<FactoryDetail>(
      ["factory-detail", detailId],
      (current) =>
        current && {
          ...current,
          config: saved.config,
          draft: saved,
          revision: saved.revision,
        },
    );
    setEdits(undefined);
    return saved;
  }
  async function act(
    action: FactoryAction,
    rows: { id: string; revision?: number }[],
  ) {
    const results = await factoryRequest<FactoryActionResult[]>("act", {
      action,
      rows,
    });
    const copied = results.find((result) => result.createdId);
    if (copied) {
      setReviewing(false);
      setDetailId(copied.createdId);
    }
    const failed = results.filter((result) => !result.ok);
    setSelection((selected) =>
      selected.filter(
        (item) => !results.some((result) => result.id === item.id && result.ok),
      ),
    );
    await refresh();
    if (failed.length)
      modal.warning({
        title:
          "成功 " +
          (results.length - failed.length) +
          " 条，失败 " +
          failed.length +
          " 条",
        content: (
          <ul className="factory-errors">
            {failed.map((failure) => (
              <li key={failure.id}>
                {list.data?.rows.find((value) => value.id === failure.id)
                  ?.propertyTitle ||
                  selection.find((value) => value.id === failure.id)
                    ?.propertyTitle ||
                  row?.propertyTitle}
                ：{failure.error}
              </li>
            ))}
          </ul>
        ),
      });
    else
      void message.success(
        action === "confirm"
          ? "已确认 " + results.length + " 条文案并入队"
          : "已处理 " + results.length + " 条任务",
      );
    return failed.length === 0;
  }
  function bulk(action: FactoryAction, selected: FactoryRow[], label: string) {
    if (dirty && selected.some((value) => value.id === detailId)) {
      void message.warning("请先保存当前任务修改，再对这条任务执行操作");
      return;
    }
    const submit = () =>
      run(async () => {
        for (let i = 0; i < selected.length; i += 200)
          await act(action, selected.slice(i, i + 200));
      });
    if (action === "confirm" || action === "cancel")
      modal.confirm({
        title: label + "（" + selected.length + " 条）",
        content:
          action === "confirm" ? (
            <>
              确认后将按顺序自动制作视频。
              {selected.some((item) => item.coverReason) && (
                <>
                  <p>请核对这些视频的封面第二行短句。</p>
                  <ul className="factory-errors">
                    {selected
                      .filter((item) => item.coverReason)
                      .map((item) => (
                        <li key={item.id}>
                          {item.propertyTitle} · {item.coverReason}
                        </li>
                      ))}
                  </ul>
                </>
              )}
            </>
          ) : (
            "取消所选任务，同批其他任务继续执行。"
          ),
        okText: label,
        cancelText: "返回",
        onOk: submit,
      });
    else void submit();
  }
  async function confirmNext() {
    if (!row) return;
    const draft = await save();
    if (
      !draft ||
      !(await act("confirm", [{ id: row.id, revision: draft.revision }]))
    )
      return;
    const result = await factoryRequest<FactoryList>("list", {
      ...filters,
      page,
      afterId: row.id,
    });
    setEdits(undefined);
    setDetailId(result.nextReviewId);
    if (!result.nextReviewId) {
      setReviewing(false);
      restoreDetailFocus();
    }
  }
  function filter(next: () => void) {
    next();
    setSelection([]);
    setPage(1);
  }

  const currentRows = list.data?.rows || [];
  const selectedRows = selection.map(
    (value) => currentRows.find((current) => current.id === value.id) || value,
  );
  const shownPairs = pairs.slice((pairPage - 1) * 8, pairPage * 8);
  const voiceSelect = (
    <Select
      aria-label="批次音色"
      className="factory-config-select"
      allowClear
      showSearch
      optionFilterProp="label"
      placeholder={voiceSummary}
      value={voiceId}
      disabled={busy}
      onChange={(value) => {
        setVoiceId(value);
        setIssues([]);
      }}
      options={voiceOptions}
    />
  );
  const musicSelect = creating && (
    <div className="factory-music-controls">
      <div className="factory-music-options">
        <Select
          aria-label="选择背景音乐"
          value={musicId}
          className="factory-music-select"
          disabled={busy}
          loading={musicTracks.isLoading}
          options={[
            { value: "", label: "不使用背景音乐" },
            ...(musicId && !selectedMusic
              ? [{ value: musicId, label: "所选曲目不可用", disabled: true }]
              : []),
            ...["内置音乐", "我的音乐"].map((label, index) => ({
              label,
              options: (musicTracks.data ?? [])
                .filter((track) => !!track.builtin === (index === 0))
                .map((track) => ({
                  value: track.id,
                  label: track.name,
                })),
            })),
          ]}
          onChange={(id) => {
            setMusicId(id);
            setIssues([]);
          }}
        />
        <Link to="/settings/music">管理背景音乐库</Link>
        {musicTracks.isError && (
          <Button type="link" onClick={() => void musicTracks.refetch()}>
            重新加载音乐
          </Button>
        )}
      </div>
      {musicId && !selectedMusic && musicTracks.isSuccess && (
        <p role="status">所选曲目已从音乐库移除，请重新选择。</p>
      )}
      {selectedMusic && (
        <div className="factory-music-preview">
          <MusicPreview
            key={selectedMusic.id}
            track={selectedMusic}
            volume={musicVolume}
          />
          <label>
            音乐音量 {musicVolume}%
            <input
              type="range"
              min={1}
              max={30}
              value={musicVolume}
              disabled={busy}
              aria-label="音乐音量"
              aria-valuetext={`${musicVolume}%`}
              onChange={(event) => setMusicVolume(Number(event.target.value))}
            />
          </label>
          <small className="muted">应用于本批所有视频</small>
        </div>
      )}
    </div>
  );
  const detailPanel = row ? (
    <FactoryTaskDetail
      row={row}
      reviewing={reviewing}
      segments={segments}
      scenes={scenes}
      coverTitle={coverTitle}
      coverReason={coverReason}
      renderSettings={taskRenderEdits}
      dirty={dirty}
      busy={busy}
      onClose={wide && !reviewing ? () => switchDetail() : undefined}
      billingPath={
        isLive
          ? `/settings/credits?${new URLSearchParams({ taskId: row.id })}`
          : undefined
      }
      onEdit={(id, text) => {
        if (!row.draft) return;
        const draft = row.draft;
        setEdits((current) => ({
          ...current,
          draft: current?.draft || draft,
          segments: (current?.segments || draft.segments).map((s) =>
            s.id === id ? { ...s, text } : s,
          ),
          scenes: current?.scenes || draft.scenes,
          renderSettings: current?.renderSettings || {},
        }));
      }}
      onCamera={(id, camera) => {
        if (!row.draft) return;
        const draft = row.draft;
        setEdits((current) => ({
          ...current,
          draft: current?.draft || draft,
          segments: current?.segments || draft.segments,
          scenes: (current?.scenes || draft.scenes).map((scene) =>
            scene.id === id ? { ...scene, ...camera } : scene,
          ),
          renderSettings: current?.renderSettings || {},
        }));
      }}
      onEditCover={(changes) => {
        if (!row.draft) return;
        const draft = row.draft;
        setEdits((current) => ({
          ...current,
          draft: current?.draft || draft,
          segments: current?.segments || draft.segments,
          scenes: current?.scenes || draft.scenes,
          ...changes,
          renderSettings: current?.renderSettings || {},
        }));
      }}
      onRenderSettings={(renderSettings) => {
        if (!row.draft) return;
        const draft = row.draft;
        setEdits((current) => ({
          ...current,
          draft: current?.draft || draft,
          segments: current?.segments || draft.segments,
          scenes: current?.scenes || draft.scenes,
          renderSettings,
        }));
      }}
      onSave={() =>
        void run(async () => {
          await save();
          await refresh();
          void message.success("文案和镜头设置已保存");
        })
      }
      onConfirm={() => void run(confirmNext)}
      onAct={(action) => {
        if (action === "withdraw") {
          void run(async () => {
            if (await act(action, [row])) setReviewing(true);
          });
          return;
        }
        bulk(
          action,
          [row],
          actions.find((item) => item.action === action)?.label ||
            (action === "room-opening" ? "改用房源开场" : action),
        );
      }}
      onExport={(action) =>
        void run(async () => {
          if (await action()) void message.success("视频已下载");
        })
      }
    />
  ) : detail.error ? (
    <Alert
      type="error"
      showIcon
      title={detail.error.message}
      action={<Button onClick={() => void detail.refetch()}>重试</Button>}
    />
  ) : (
    <p className="muted" role="status">
      正在读取任务详情…
    </p>
  );

  const inlineDetail = wide && !!detailId && !reviewing;
  return (
    <div
      className={
        desktop
          ? `video-factory factory-desktop-view ${creating ? "factory-create-view" : "factory-tasks-view"}`
          : "video-factory"
      }
    >
      <PageHeader
        title="AI 视频工厂"
        description={
          creating && library
            ? undefined
            : "选择房源、模板和展示图片，确认文案后制作视频。"
        }
        actions={
          <Space>
            {desktop && (!creating || !library) && (
              <Button
                disabled={!list.data || busy}
                icon={
                  list.data?.paused ? <Play size={15} /> : <Pause size={15} />
                }
                onClick={() =>
                  void run(async () => {
                    await factoryRequest(
                      list.data?.paused ? "resume" : "pause",
                    );
                    await refresh();
                  })
                }
              >
                {list.data?.paused ? "恢复队列" : "暂停队列"}
              </Button>
            )}
            <Button onClick={() => navigate("/publish")}>发布中心</Button>
          </Space>
        }
      />
      {!desktop ? (
        <Alert
          showIcon
          type="info"
          title="请在桌面客户端制作视频"
          action={<Link to="/properties">管理房源与素材</Link>}
        />
      ) : (
        <>
          {list.data?.storageError && (
            <Alert
              type="error"
              showIcon
              title={list.data.storageError}
              description="请检查本机存储，再恢复队列。"
            />
          )}
          {!!list.data?.interrupted && (
            <Alert
              showIcon
              type="warning"
              title={
                list.data.interrupted + " 条任务在上次退出或登录中断时暂停"
              }
              description="恢复队列后继续处理，待审核文案仍需确认。"
            />
          )}
          {(catalog.error || list.error) && (
            <Alert
              showIcon
              type={list.error || !catalog.data ? "error" : "warning"}
              title={
                list.error?.message ||
                (catalog.data
                  ? "暂未同步云端模板，正在显示本机缓存"
                  : catalog.error?.message)
              }
              action={
                <Button
                  onClick={() => {
                    void catalog.refetch();
                    void list.refetch();
                  }}
                >
                  重新加载
                </Button>
              }
            />
          )}
          <Tabs
            className="workspace-tabs"
            activeKey={creating ? "create" : "tasks"}
            onChange={changeView}
            items={[
              { key: "tasks", label: "制作任务" },
              { key: "create", label: "新建视频" },
            ]}
          />
          <section
            className={
              library
                ? "factory-composer factory-mix-composer"
                : "panel factory-composer"
            }
            aria-label="批量配置"
            hidden={!creating}
          >
            {library ? (
              <FactoryMixComposer
                library={library}
                current={currentMix && { ...currentMix, backgroundMusic }}
                onChange={applyMix}
                onApply={applySavedMix}
                onSave={saveMix}
                onRefresh={() => void catalog.refetch()}
                refreshing={catalog.isFetching}
                property={firstProperty}
                previewReason={previewReason}
                sceneIds={firstProperty && sceneIdsByProperty[firstProperty.id]}
                disabled={busy}
                voiceSelect={voiceSelect}
                musicSelect={musicSelect}
              />
            ) : (
              <>
                <div className="compose-intro">
                  <h2>新建一批视频</h2>
                  <p className="muted">
                    每套房源按所选模板生成独立任务。选择 6
                    个机位镜头并排序，确认文案后制作视频。
                  </p>
                </div>
                <div className="factory-compose-picks">
                  <div className="compose-field">
                    <h3>房源</h3>
                    <div className="compose-field-controls">
                      <Button
                        icon={<House size={16} />}
                        disabled={busy}
                        onClick={() => setPicker("property")}
                      >
                        {propertyIds.length
                          ? "房源 " + propertyIds.length + " 套"
                          : "选择房源"}
                      </Button>
                      {propertyName && (
                        <span
                          className="compose-selection-summary"
                          title={propertyName}
                        >
                          {propertyName}
                          {propertyIds.length > 1 && " 等"}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="compose-field">
                    <h3>视频模板</h3>
                    <div className="compose-field-controls">
                      <Button
                        icon={<Clapperboard size={16} />}
                        disabled={busy || catalog.isPending}
                        onClick={() => setPicker("template")}
                      >
                        {templateIds.length
                          ? "模板 " + templateIds.length + " 个"
                          : "选择视频模板"}
                      </Button>
                      {templateName && (
                        <span
                          className="compose-selection-summary"
                          title={templateName}
                        >
                          {templateName}
                          {templateIds.length > 1 && " 等"}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="compose-field">
                    <h3>音色与组合</h3>
                    <div className="compose-field-controls">
                      <span
                        className="compose-selection-summary"
                        title={voiceSummary}
                      >
                        {voiceSummary}
                      </span>
                      <Button
                        type="text"
                        aria-expanded={expanded}
                        disabled={busy}
                        icon={
                          expanded ? (
                            <ChevronUp size={15} />
                          ) : (
                            <ChevronDown size={15} />
                          )
                        }
                        onClick={() => setExpanded(!expanded)}
                      >
                        {expanded ? "收起配置" : "配置与组合"}
                      </Button>
                    </div>
                  </div>
                </div>
              </>
            )}
            {(!library || expanded) && selectedTemplates.length > 0 && (
              <div className="factory-compose-note factory-compose-parameters">
                <h3>本批制作参数</h3>
                <p className="muted">
                  {selectedTemplates.length === 1
                    ? `未修改项沿用「${selectedTemplates[0].name} · ${selectedTemplates[0].version}」，调整仅用于本批任务。`
                    : "自定义值用于本批所有模板；未修改的项分别沿用各模板默认值。"}
                  {selectedTemplates.some(
                    (template) => template.config.cameraMode === "spatial",
                  ) && "空间走动只使用配音语速，平移速度仅用于图片镜头。"}
                </p>
                <FactoryRenderSettings
                  scope="批次"
                  defaults={batchRenderDefaults}
                  edits={batchRenderEdits}
                  spatial={spatialBatch}
                  disabled={busy}
                  resetDisabled={!Object.keys(batchRenderEdits).length}
                  onChange={(value) => {
                    setBatchRenderEdits(value);
                    setIssues([]);
                  }}
                  onReset={() => {
                    setBatchRenderEdits({});
                    setIssues([]);
                  }}
                />
              </div>
            )}
            {!library && imageProperties.length > 0 && (
              <div className="factory-compose-note factory-compose-images">
                <Space wrap>
                  <Button disabled={busy} onClick={() => setImagePicker(true)}>
                    选择视频图片
                  </Button>
                  <span>
                    每套选满 6 个镜头 · 已选 {selectedPropertyCount} /{" "}
                    {imageProperties.length} 套
                  </span>
                </Space>
              </div>
            )}
            {needsOpeningForBatch && (
              <div className="factory-compose-note">
                <strong>开场视频（必选）</strong>
                <Space wrap>
                  <Select
                    aria-label="选择已保存的开场视频"
                    placeholder="选择已保存的视频"
                    style={{ width: 240 }}
                    value={savedOpeningId}
                    options={openingVideos.data?.map((clip) => ({
                      value: clip.id,
                      label: `${clip.name} · ${clip.duration.toFixed(1)} 秒`,
                    }))}
                    loading={openingVideos.isPending}
                    notFoundContent="视频库暂无视频"
                    disabled={busy || openingDirty}
                    onChange={(id) => {
                      setSavedOpeningId(id);
                      setTemporaryOpening(undefined);
                      setIssues([]);
                    }}
                  />
                  <Button
                    disabled={busy || openingDirty}
                    onClick={() => void run(importOpening)}
                  >
                    {temporaryOpening ? "更换临时视频" : "临时上传"}
                  </Button>
                  <Link to="/settings/appearance">管理开场视频库</Link>
                </Space>
                {temporaryOpening ? (
                  <div>
                    本次使用 {temporaryOpening.name} ·{" "}
                    {temporaryOpening.duration.toFixed(1)} 秒
                  </div>
                ) : (
                  <div>
                    支持 2–30 秒、50 MB 以内的
                    MP4。临时上传仅用于本次制作，识别时仅将原声音轨发送至阿里云百炼。
                  </div>
                )}
                {openingClip && (
                  <OpeningCaptions
                    key={openingClip.id}
                    onDirtyChange={setOpeningDirty}
                    clip={openingClip}
                    auto
                    disabled={busy}
                    landscape={
                      selectedTemplates.find(
                        (t) => t.config.videoMode === "avatar",
                      )?.config.aspectRatio === "16:9"
                    }
                    onStore={
                      temporaryOpening &&
                      !openingVideos.data?.some((v) => v.id === openingClip.id)
                        ? async () => {
                            await request("opening-video-save", {
                              id: openingClip.id,
                            });
                            await openingVideos.refetch();
                            void message.success("已存入开场视频库");
                          }
                        : undefined
                    }
                  />
                )}
                {openingVideos.isError && (
                  <Alert
                    type="error"
                    showIcon
                    title="视频库读取失败"
                    action={
                      <Button
                        size="small"
                        onClick={() => void openingVideos.refetch()}
                      >
                        重试
                      </Button>
                    }
                  />
                )}
              </div>
            )}
            {!library && !templates.length && catalog.isSuccess && (
              <div className="factory-compose-note">
                暂无已上架的视频模板。
                <Button
                  type="link"
                  size="small"
                  onClick={() => void catalog.refetch()}
                >
                  刷新模板
                </Button>
              </div>
            )}
            {pairs.length > 200 && (
              <Alert
                showIcon
                type="warning"
                title="单批最多 200 条，请减少组合或分批生成。"
              />
            )}
            {issues.length > 0 && (
              <Alert
                showIcon
                type="warning"
                title={issues.length + " 个组合需要调整"}
                description={
                  <ul className="factory-errors">
                    {issues.map((issue) => (
                      <li key={pairKey(issue)}>
                        {issue.propertyTitle && issue.templateName
                          ? issue.propertyTitle + " · " + issue.templateName
                          : pairTitle(issue)}
                        ：{issue.error}
                      </li>
                    ))}
                  </ul>
                }
                action={
                  <Button size="small" onClick={() => exclude(issues)}>
                    移除这些组合
                  </Button>
                }
              />
            )}
            {expanded && (
              <div className="factory-compose-expanded">
                <Space wrap>
                  {library && additionalBundles.length > 0 && (
                    <label>
                      本批追加搭配{" "}
                      <Select
                        mode="multiple"
                        allowClear
                        className="factory-config-select"
                        aria-label="本批追加搭配"
                        placeholder="选择其他搭配"
                        value={selectedAdditional.map(templateKey)}
                        disabled={busy}
                        options={additionalBundles.map((bundle) => ({
                          value: templateKey(bundle),
                          label: bundle.name,
                        }))}
                        onChange={(ids) => {
                          setAdditionalMixes(ids);
                          setExcluded(new Set());
                          setIssues([]);
                          setPairPage(1);
                        }}
                      />
                    </label>
                  )}
                  {!library && <label>音色 {voiceSelect}</label>}
                  <Link to="/properties">管理房源素材</Link>
                  {!!excluded.size && (
                    <Button
                      size="small"
                      disabled={busy}
                      onClick={() => {
                        setExcluded(new Set());
                        setPairPage(1);
                      }}
                    >
                      恢复移除的组合
                    </Button>
                  )}
                </Space>
                {pairs.length > 0 && (
                  <>
                    <ul className="factory-pair-list">
                      {shownPairs.map((pair) => (
                        <li key={pairKey(pair)}>
                          <span>{pairTitle(pair)}</span>
                          <Button
                            size="small"
                            type="text"
                            disabled={busy}
                            aria-label={"移除 " + pairTitle(pair)}
                            onClick={() => {
                              exclude([pair]);
                              if (shownPairs.length === 1)
                                setPairPage(Math.max(1, pairPage - 1));
                            }}
                          >
                            移除
                          </Button>
                        </li>
                      ))}
                    </ul>
                    <Pagination
                      size="small"
                      current={pairPage}
                      total={pairs.length}
                      pageSize={8}
                      onChange={setPairPage}
                      showSizeChanger={false}
                      hideOnSinglePage
                    />
                  </>
                )}
              </div>
            )}
            {creating && !library && (
              <div className="factory-compose-note">
                <strong>背景音乐</strong>
                {musicSelect}
              </div>
            )}
            {selectedHomes.length === 1 && (
              <p className="property-number-review">
                房源号 {selectedHomes[0]?.propertyNumber || "未提供"}
              </p>
            )}
            {selectedHomes.length > 1 && (
              <details className="property-number-review">
                <summary>核对已选房源号（{selectedHomes.length} 套）</summary>
                <ul>
                  {selectedHomes.map((p, i) => (
                    <li key={propertyIds[i]}>
                      {p?.propertyNumber || "房源号未提供"} ·{" "}
                      {p?.title || "房源信息待更新"}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="factory-compose-submit">
              {library && (
                <div className="mix-batch-inputs">
                  <strong>
                    <House size={18} />
                    本批房源
                  </strong>
                  <span>已选 {propertyIds.length} 套</span>
                  <Button disabled={busy} onClick={() => setPicker("property")}>
                    选择房源
                  </Button>
                  <Button
                    disabled={busy || !imageProperties.length}
                    onClick={() => setImagePicker(true)}
                  >
                    选择图片
                  </Button>
                  {imageProperties.length > 0 && (
                    <small>
                      选图 {selectedPropertyCount}/{imageProperties.length}
                    </small>
                  )}
                  <Button
                    type="text"
                    size="small"
                    aria-expanded={expanded}
                    onClick={() => setExpanded(!expanded)}
                  >
                    批次设置{" "}
                    {expanded ? (
                      <ChevronUp size={14} />
                    ) : (
                      <ChevronDown size={14} />
                    )}
                  </Button>
                </div>
              )}
              {(!library || propertyIds.length > 0) && (
                <span className="factory-equation">
                  {propertyIds.length} {library ? "套房源" : "套"} ×{" "}
                  {templateIds.length} {library ? "个搭配" : "个"}
                  {hasExcludedPairs ? " · 保留" : " ="}{" "}
                  <strong>{pairs.length}</strong> 条
                </span>
              )}
              {costEstimate && (
                <Tooltip
                  title={`${estimateSummaryText(costEstimate)}。按每条约 ${ESTIMATED_CHARS_PER_VIDEO} 字估算；实际按生成文案的千字数计费，供应商失败会退回。`}
                >
                  <span className="factory-cost-estimate">
                    <strong>预计消耗约 {costEstimate.total} 积分</strong>
                    <small>
                      {pairs.length > 1 && `每条 ${costEstimate.perTask}：`}
                      {estimateBreakdownText(costEstimate)}
                    </small>
                  </span>
                </Tooltip>
              )}
              <Button
                type="primary"
                loading={busy && !!submission.current}
                disabled={
                  busy ||
                  !pairs.length ||
                  !!renderSettingsError(batchRenderEdits, spatialBatch) ||
                  (!!musicId && !selectedMusic) ||
                  pairs.length > 200 ||
                  selectedPropertyCount !== imageProperties.length ||
                  (needsOpeningForBatch && (!openingClip || openingDirty)) ||
                  !catalog.data
                }
                onClick={() => void run(create)}
              >
                {library && !pairs.length
                  ? "生成文案"
                  : `生成 ${pairs.length} 条文案`}
              </Button>
            </div>
          </section>
          <section
            ref={taskList}
            tabIndex={-1}
            className="panel factory-queue"
            aria-label="视频任务"
            hidden={creating}
          >
            <div
              className="factory-queue-tabs"
              role="group"
              aria-label="按状态筛选"
            >
              {tabs.map(([id, label]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={status === id}
                  onClick={() => filter(() => setStatus(id))}
                >
                  {label}
                  <span>{list.data?.counts[id] || 0}</span>
                </button>
              ))}
            </div>
            <div className="factory-queue-toolbar">
              <div className="factory-queue-filters">
                <Input
                  aria-label="搜索视频任务"
                  placeholder="搜索房源号、标题或模板"
                  prefix={<Search size={15} />}
                  value={search}
                  allowClear
                  maxLength={120}
                  onChange={(e) => filter(() => setSearch(e.target.value))}
                />
                <Select
                  aria-label="筛选批次"
                  placeholder="全部批次"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  className="factory-batch-filter"
                  value={batchId}
                  onChange={(value) => filter(() => setBatchId(value))}
                  options={(list.data?.batches || []).map((batch) => ({
                    value: batch.id,
                    label:
                      formatDate(batch.createdAt) + " · " + batch.count + " 条",
                  }))}
                />
                {isLive && batchId && (
                  <Link
                    to={`/settings/credits?${new URLSearchParams({ batchId })}`}
                  >
                    查看批次账单
                  </Link>
                )}
              </div>
              {!!selection.length && (
                <Space wrap>
                  <span>已选 {selection.length} 条</span>
                  {actions.map(({ action, label, matches }) => {
                    const eligible = selectedRows.filter(matches);
                    return (
                      eligible.length > 0 && (
                        <Button
                          key={action}
                          size="small"
                          type={action === "confirm" ? "primary" : "default"}
                          disabled={busy}
                          onClick={() => bulk(action, eligible, label)}
                        >
                          {label} {eligible.length} 条
                        </Button>
                      )
                    );
                  })}
                  <Button
                    size="small"
                    type="text"
                    onClick={() => setSelection([])}
                  >
                    清空
                  </Button>
                </Space>
              )}
            </div>
            <div
              className={
                inlineDetail
                  ? "factory-workbench has-detail"
                  : "factory-workbench"
              }
            >
              <Table<FactoryRow>
                className="factory-task-table"
                size="small"
                rowKey="id"
                dataSource={currentRows}
                loading={list.isPending}
                scroll={{
                  x: inlineDetail ? 610 : 850,
                  y: "max(240px, calc(100vh - 340px))",
                }}
                rowClassName={(value) =>
                  value.id === detailId ? "factory-active-row" : ""
                }
                rowSelection={{
                  preserveSelectedRowKeys: true,
                  selectedRowKeys: selection.map((item) => item.id),
                  onChange: (_, selected) => setSelection(selected),
                  getCheckboxProps: (value) => ({
                    "aria-label": "选择 " + value.propertyTitle,
                  }),
                }}
                pagination={{
                  size: "small",
                  pageSize: 50,
                  showSizeChanger: false,
                  current: list.data?.page || 1,
                  total: list.data?.total || 0,
                  onChange: setPage,
                  showTotal: (total) => "共 " + total + " 条",
                }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        search || batchId || status !== "all"
                          ? "没有符合筛选条件的任务"
                          : "选好房源和模板后，生成的任务会出现在这里"
                      }
                    />
                  ),
                }}
                columns={[
                  {
                    title: "房源",
                    ellipsis: true,
                    render: (_, value) => (
                      <div className="factory-task-identity">
                        <Tooltip
                          title={[
                            value.propertyTitle,
                            value.propertyNumber,
                            formatDate(value.createdAt),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          <button
                            type="button"
                            className="factory-row-title"
                            onClick={(event) =>
                              switchDetail(
                                value.id,
                                value.phase === "review",
                                event.currentTarget,
                              )
                            }
                          >
                            {value.propertyTitle}
                          </button>
                        </Tooltip>
                        {value.propertyNumber && (
                          <small className="factory-task-number">
                            房源号：{value.propertyNumber}
                          </small>
                        )}
                      </div>
                    ),
                  },
                  {
                    title: "模板",
                    ellipsis: true,
                    width: inlineDetail ? 104 : "16%",
                    render: (_, value) => (
                      <Tooltip
                        title={
                          value.templateName +
                          " · " +
                          (value.templateVersion || "")
                        }
                      >
                        {value.templateName}
                      </Tooltip>
                    ),
                  },
                  {
                    title: "状态",
                    width: inlineDetail ? 108 : "16%",
                    render: (_, value) => (
                      <FactoryPhaseTag phase={value.phase} />
                    ),
                  },
                  {
                    title: "当前步骤",
                    width: inlineDetail ? 116 : "19%",
                    ellipsis: true,
                    render: (_, value) => <TaskStep row={value} />,
                  },
                  {
                    title: "操作",
                    width: inlineDetail ? 70 : 94,
                    render: (_, value) => (
                      <Button
                        type="link"
                        size="small"
                        onClick={(event) =>
                          switchDetail(
                            value.id,
                            value.phase === "review",
                            event.currentTarget,
                          )
                        }
                      >
                        {value.phase === "review"
                          ? "审核"
                          : [
                                "done",
                                "archiving",
                                "archived",
                                "archiveFailed",
                              ].includes(value.phase)
                            ? "看成片"
                            : "详情"}
                      </Button>
                    ),
                  },
                ]}
              />
              {inlineDetail && (
                <aside
                  ref={detailPane}
                  className="factory-detail-pane"
                  tabIndex={-1}
                  aria-label="当前任务"
                >
                  {detailPanel}
                </aside>
              )}
            </div>
          </section>
          {!wide && !reviewing && (
            <Drawer
              title="任务详情"
              classNames={{ body: "factory-task-drawer" }}
              open={!!detailId}
              onClose={() => switchDetail()}
              size={460}
              destroyOnHidden
            >
              {detailPanel}
            </Drawer>
          )}
          <Modal
            centered
            width={880}
            title="审核文案"
            open={reviewing && !!detailId}
            className="factory-review-modal"
            classNames={{ body: "workbench-form-body factory-review-body" }}
            closable={!busy}
            keyboard={!busy}
            mask={{ closable: false }}
            onCancel={() => switchDetail()}
            footer={null}
            afterOpenChange={(open) => {
              if (!open && !detailId) restoreDetailFocus();
            }}
          >
            {reviewing && detailPanel}
          </Modal>
          {picker && (
            <FactoryPicker
              key={picker}
              kind={picker}
              templates={templates}
              value={picker === "property" ? propertyIds : templateIds}
              inventory={workspace?.properties ?? []}
              onProperties={remember}
              onClose={() => setPicker(undefined)}
              onConfirm={(ids) => {
                if (picker === "property") setPropertyIds(ids);
                else setTemplateIds(ids);
                setIssues([]);
                setPairPage(1);
                setPicker(undefined);
              }}
            />
          )}
          {imagePicker && imageProperties.length > 0 && (
            <FactoryImagePicker
              videoAspectRatio={
                selectedTemplates.length &&
                selectedTemplates.every(
                  (t) =>
                    t.config.aspectRatio ===
                    selectedTemplates[0].config.aspectRatio,
                )
                  ? selectedTemplates[0].config.aspectRatio
                  : "mixed"
              }
              properties={imageProperties}
              value={sceneIdsByProperty}
              onClose={() => setImagePicker(false)}
              onConfirm={(value) => {
                setSceneIdsByProperty(value);
                setImagePicker(false);
                setIssues([]);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
