import { recordAction } from "../lib/operationLog";
import { listingCoverRows, usesListingCoverRows } from "../../electron/production/listing-cover-rows.mjs";
import { openingHealthQuery, useOpeningImport } from "./OpeningImport";
import { OwnerContext } from "../lib/owner";
import { readDraft, saveDraft } from "../lib/studioDraft";
import {
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Alert, App, Button, Modal, Segmented, Select, Space } from "antd";
import { ArrowLeft, ArrowRight, Check, Plus, Send } from "lucide-react";
import {
  Link,
  useBlocker,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import type {
  BackgroundMusicSelection,
  PanoramaDraft,
  PanoramaScene,
  PanoramaSegment,
} from "@keagent/shared-types";
import { isLive } from "@keagent/api-client";
import { estimateBatchCost } from "../lib/creditEstimate";
import { creditPricingQuery, creditSummaryQuery } from "../lib/creditSummary";
import { hasDesktopPush } from "../lib/desktopEvents";
import { useVoiceLibrary } from "../lib/voiceLibrary";
import { useWorkspace } from "../lib/workspace";
import { PageHeader } from "./common";
import { openingCaptionQuery } from "./OpeningCaptions";
import { coverHooks } from "../../electron/production/cover-hooks.mjs";
import { portraitPanSpeed } from "../../electron/production/shot-framing.mjs";
import { selectsDefaultTour } from "../../electron/production/panorama-sequence.mjs";
import {
  QuickMusicListenButton,
  useMusicTracks,
  musicGroup,
  BuiltinMusicPicker,
} from "./MusicLibrary";
import { FactoryTaskDetail } from "./FactoryResult";
import { StudioPropertyStep } from "./studio/StudioPropertyStep";
import { StudioShotStep } from "./studio/StudioShotStep";
import {
  DEFAULT_MAX_SHOTS,
  DEFAULT_MIN_SHOTS,
  resolveTemplateShotLimits,
  type TemplateShotLimits,
} from "../lib/templateShotLimits";
import { StudioConfigStep } from "./studio/StudioConfigStep";
import {
  factoryRequest,
  frameCraftAsTemplate,
  frameCraftCanvas,
  frameCraftNeedsCoverImage,
  mixRequest,
  mixTemplate,
  partFor,
  partKinds,
  scriptOptions,
  pairKey,
  templateKey,
  type FactoryAction,
  type FactoryActionResult,
  type FactoryCatalog,
  type FactoryBundle,
  type FactoryDetail,
  type FactoryFrameCraftPackage,
  type FactoryIssue,
  type FactoryList,
  type FactoryOpeningClip,
  type FactoryPair,
  type FactoryProperties,
  type FactoryProperty,
  type FactoryRow,
  type FactoryTemplate,
  type FrameCraftCoverPhoto,
} from "./factoryClient";
import { request } from "./panoramaClient";
import { needsFloorplan, publishedStandardTour, standardTourKey } from "../../electron/production/floorplan-template.mjs";
import "./video-factory.css";
import "./studio/studio-wizard.css";

const newPreviewReasons = () => new Map<string, string>();

function portraitPanOverrides(template?: FactoryTemplate) {
  if (
    template?.config.aspectRatio === "9:16" &&
    template.config.cameraMode !== "spatial"
  )
    return { speed: portraitPanSpeed };
}

function isOrdinaryShortTour(template?: FactoryTemplate) {
  return (
    template?.config.design === "short-tour" &&
    template.config.videoMode === "voiceover"
  );
}

function reviewCoverTitle(draft: PanoramaDraft) {
  if (usesListingCoverRows(draft.templateSnapshot)) {
    const [first, , third] = listingCoverRows(draft);
    return first + "\n" + third;
  }
  const { config, property } = draft;
  if (draft.templateSnapshot?.cover?.imageSource === "listing-frame") {
    return config.coverTitle || "";
  }
  return (
    config.coverTitle ||
    [property.community || property.title, property.sellingPoints?.[0]]
      .filter(Boolean)
      .join("\n")
  );
}

const actionLabels: Partial<Record<FactoryAction, string>> = {
  confirm: "确认文案并入队",
  withdraw: "撤回",
  retry: "重试",
  cancel: "取消任务",
  "room-opening": "改用房源开场",
};

type WizardStep = 1 | 2 | 3 | 4 | 5;

export function PanoramaStudio() {
  const [route] = useSearchParams();
  const owner = useContext(OwnerContext);
  return (
    <StudioWizard
      key={owner + "/" + (route.get("propertyId") || "")}
      owner={owner}
    />
  );
}

type RemakeQuote = NonNullable<FactoryRow["billingEstimate"]>;

function RemakeConfirmation({
  sample,
  busy,
  onCancel,
  onConfirm,
}: {
  sample: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (quote: RemakeQuote) => void;
}) {
  const pricing = useQuery({
    ...creditPricingQuery,
    enabled: !sample,
    refetchOnMount: "always",
  });
  const cost = estimateBatchCost(pricing.data, 1);
  const quote = sample
    ? { estimatedCredits: 0, estimateVersion: "default" }
    : pricing.isSuccess && !pricing.isFetching && cost && pricing.data
      ? {
          estimatedCredits: cost.perTask,
          estimateVersion: pricing.data.version,
        }
      : undefined;
  return (
    <Modal
      open
      title="重新制作这条视频？"
      mask={{ closable: false }}
      cancelText="取消"
      okText={
        quote ? `继续重做（预计 ${quote.estimatedCredits} 积分）` : "继续重做"
      }
      okButtonProps={{ disabled: !quote }}
      confirmLoading={busy}
      cancelButtonProps={{ disabled: busy }}
      closable={!busy}
      keyboard={!busy}
      onCancel={() => {
        if (!busy) onCancel();
      }}
      onOk={() => {
        if (quote) onConfirm(quote);
      }}
    >
      <p>将复制当前任务供你编辑，原作品会保留。</p>
      {sample ? (
        <p>这是本机示例任务，预计消耗 0 积分。</p>
      ) : quote ? (
        <>
          <p>
            重做按新制作 1 条视频计费，预计消耗{" "}
            <strong>{quote.estimatedCredits} 积分</strong>。
          </p>
          <p>确认制作时预占积分，成片成功入库后结算。</p>
        </>
      ) : pricing.isFetching ? (
        <p role="status">正在获取当前账号的制作价格…</p>
      ) : (
        <Alert
          type="warning"
          title="暂时无法获取制作价格"
          action={
            <Button
              data-diag="ui.PanoramaStudio.重新获取"
              size="small"
              onClick={() => void pricing.refetch()}
            >
              重新获取
            </Button>
          }
        />
      )}
    </Modal>
  );
}

function StudioWizard({ owner }: { owner: string }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const initialProperty = params.get("propertyId");
  const initialTaskId = params.get("taskId") || undefined;
  const isFreshCreate = location.pathname === "/studio/create";

  const [draft] = useState(() =>
    initialTaskId || initialProperty || isFreshCreate
      ? undefined
      : readDraft(owner),
  );
  // 兼容旧链接 /studio?view=tasks（无具体 taskId）直接跳转至「作品与发布 · 生产进度」
  useEffect(() => {
    if (params.get("view") === "tasks" && !params.get("taskId")) {
      const target = new URLSearchParams({ tab: "production" });
      const b = params.get("batchId");
      if (b) target.set("batchId", b);
      navigate(`/publish?${target}`, { replace: true });
    }
  }, [params, navigate]);

  const [wizardStep, setWizardStep] = useState<WizardStep>(() => {
    if (initialTaskId) return 4;
    if (initialProperty) return 2;
    return draft?.wizardStep ?? 1;
  });
  useEffect(() => {
    recordAction(`studio_step_${wizardStep}`);
  }, [wizardStep]);

  const { modal, message } = App.useApp();
  const { importClip, repairClip } = useOpeningImport();
  const client = useQueryClient();
  const desktop = !!window.desktop;
  const voices = useVoiceLibrary();
  const { data: workspace } = useWorkspace();

  const [propertyIds, setPropertyIds] = useState<string[]>(() =>
    initialProperty ? [initialProperty] : (draft?.propertyIds ?? []),
  );
  const [legacyTemplateIds, setTemplateIds] = useState<string[]>(
    draft?.legacyTemplateIds ?? [],
  );
  const [chosenMix, setChosenMix] = useState<FactoryBundle | undefined>(
    draft?.chosenMix,
  );
  const [additionalMixes, setAdditionalMixes] = useState<string[]>(
    draft?.additionalMixes ?? [],
  );
  const [templateSourceChoice, setTemplateSourceChoice] = useState<
    "framecraft" | "legacy" | undefined
  >(draft?.templateSource);
  const [selectedFrameCraftId, setSelectedFrameCraftId] = useState<
    string | undefined
  >(draft?.framecraftPackageId);
  const [coverSelection, setCoverSelection] = useState(draft?.framecraftCover);
  const coverQuery = useQuery({
    queryKey: ["framecraft-cover-file", owner, coverSelection?.path],
    queryFn: () =>
      request<FrameCraftCoverPhoto | null>("framecraft-restore-cover", {
        path: coverSelection!.path,
      }),
    enabled: desktop && !!coverSelection,
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  const framecraftCoverPhoto =
    coverQuery.isSuccess &&
    !coverQuery.isFetching &&
    coverQuery.data &&
    coverSelection
      ? { ...coverQuery.data, name: coverSelection.name }
      : null;
  const [knownProperties, setKnownProperties] = useState<
    Record<string, Pick<FactoryProperty, "id" | "title" | "propertyNumber">>
  >({});
  const [voiceId, setVoiceId] = useState<string | undefined>(draft?.voiceId);
  const [musicId, setMusicId] = useState(draft?.musicId ?? "");
  const [musicVolume, setMusicVolume] = useState(draft?.musicVolume ?? 15);
  const [musicDucking, setMusicDucking] = useState(
    draft?.musicDucking ?? !draft?.musicId,
  );
  const backgroundMusic = musicId
    ? { id: musicId, volume: musicVolume, ducking: musicDucking }
    : undefined;
  const [openingDirty, setOpeningDirty] = useState(false);
  const [pacePreset, setPacePreset] = useState<"calm" | "match" | "brisk">(
    draft?.pacePreset ?? "match",
  );
  const [manualRate, setManualRate] = useState<number | undefined>(
    draft?.manualRate,
  );
  const [savedOpeningId, setSavedOpeningId] = useState<string | undefined>(
    draft?.savedOpeningId,
  );
  const [openingFraming, setOpeningFraming] = useState(draft?.openingFraming);
  const [temporaryOpeningId, setTemporaryOpeningId] = useState<
    string | undefined
  >(draft?.temporaryOpeningId);
  const temporaryQuery = useQuery({
    queryKey: ["temporary-opening", owner, temporaryOpeningId],
    enabled: !!temporaryOpeningId && desktop,
    queryFn: () =>
      request<FactoryOpeningClip | null>("opening-clip-get", {
        id: temporaryOpeningId,
      }),
  });
  const temporaryOpening = temporaryQuery.data ?? undefined;
  function setTemporaryOpening(clip?: FactoryOpeningClip) {
    if (clip) client.setQueryData(["temporary-opening", owner, clip.id], clip);
    setTemporaryOpeningId(clip?.id);
  }
  const [excluded, setExcluded] = useState(new Set<string>(draft?.excluded));
  const [sceneIdsByProperty, setSceneIdsByProperty] = useState<
    Record<string, string[]>
  >(draft?.sceneIdsByProperty ?? {});
  const [issues, setIssues] = useState<FactoryIssue[]>([]);
  const submission = useRef<{ signature: string; id: string } | undefined>(
    undefined,
  );

  // 当前核对/渲染任务上下文
  const [batchId, setBatchId] = useState<string | undefined>(
    () => params.get("batchId") || undefined,
  );
  const [detailId, setDetailId] = useState<string | undefined>(initialTaskId);
  const [editingSetup, setEditingSetup] = useState<{
    id: string;
    revision: number;
  }>();
  const [remake, setRemake] = useState<{
    sourceId: string;
    requestId: string;
  }>();
  const [fromPublish, setFromPublish] = useState(
    () =>
      (params.get("from") === "publish" || params.get("view") === "tasks") &&
      !!initialTaskId,
  );
  const [edits, setEdits] = useState<{
    draft: PanoramaDraft;
    segments: PanoramaSegment[];
    scenes: PanoramaScene[];
    reviewRate?: number | "auto";
    voiceVolume?: number;
    backgroundMusic?: BackgroundMusicSelection | null;
    coverTitle?: string;
    coverReason?: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const inFlight = useRef(false);

  const coverTitleChanged =
    edits?.coverTitle !== undefined &&
    edits.coverTitle !== reviewCoverTitle(edits.draft);
  const voiceVolumeChanged =
    edits?.voiceVolume !== undefined &&
    edits.voiceVolume !== (edits.draft.config.voiceVolume ?? 100);
  const backgroundMusicChanged =
    edits?.backgroundMusic !== undefined &&
    JSON.stringify(edits.backgroundMusic ?? null) !==
      JSON.stringify(edits.draft.config.backgroundMusic ?? null);
  const dirty =
    !!edits &&
    (edits.segments.some((s, i) => s.text !== edits.draft.segments[i].text) ||
      edits.scenes.some(
        (scene, i) =>
          scene.yaw !== edits.draft.scenes[i].yaw ||
          (scene.pitch ?? 0) !== (edits.draft.scenes[i].pitch ?? 0) ||
          scene.direction !== edits.draft.scenes[i].direction ||
          scene.spatial?.targetPanoIndex !==
            edits.draft.scenes[i].spatial?.targetPanoIndex,
      ) ||
      edits.reviewRate !== undefined ||
      voiceVolumeChanged ||
      backgroundMusicChanged ||
      coverTitleChanged ||
      (edits.coverReason !== undefined &&
        edits.coverReason !== edits.draft.coverReason));
  const blocker = useBlocker(dirty || openingDirty);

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
    if (!dirty && !openingDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, openingDirty]);

  // 同步外部跳转（例如从工作台或「作品与发布」点击某条待核对任务进入 ?taskId=...）
  const linkedFromPublish =
    params.get("from") === "publish" || params.get("view") === "tasks";
  useEffect(() => {
    if (!initialTaskId) return;
    setEdits(undefined);
    setEditingSetup(undefined);
    setDetailId(initialTaskId);
    setWizardStep(4);
    setFromPublish(linkedFromPublish);
  }, [initialTaskId, linkedFromPublish]);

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
    enabled: desktop && isLive && wizardStep === 4,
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
  const videoPackages = useMemo(
    () =>
      (catalog.data?.framecraftPackages ?? []).filter(
        (pkg) => !pkg.kind || pkg.kind === "pack",
      ),
    [catalog.data?.framecraftPackages],
  );
  const defaultPackageId = videoPackages[0]?.id;
  const editingLegacyReview =
    Boolean(editingSetup) && templateSourceChoice === "legacy";
  useEffect(() => {
    if (!editingLegacyReview && !selectedFrameCraftId && defaultPackageId) {
      setSelectedFrameCraftId(defaultPackageId);
      setTemplateSourceChoice("framecraft");
    }
  }, [editingLegacyReview, selectedFrameCraftId, defaultPackageId]);
  const selectedPackage = videoPackages.find(
    (pkg) => pkg.id === selectedFrameCraftId,
  );
  type SelectionSchema = NonNullable<FactoryFrameCraftPackage["schema"]>;
  const selectionSchemaKey = (pkg?: FactoryFrameCraftPackage) =>
    ["framecraft-selection-schema", owner, pkg?.id, pkg?.sha256] as const;
  const selectionSchema = useQuery({
    queryKey: selectionSchemaKey(selectedPackage),
    queryFn: () =>
      request<SelectionSchema>("framecraft-selection-schema", { packageId: selectedPackage!.id }),
    enabled: desktop && !editingLegacyReview && !!selectedPackage && (
      !frameCraftCanvas(selectedPackage) ||
      (wizardStep >= 2 && selectedPackage.schema?.recommended_items === undefined)
    ),
    staleTime: Infinity,
    retry: false,
  });
  const framecraftPackages = videoPackages.map((pkg) => {
    const inspected = pkg === selectedPackage
      ? selectionSchema.data
      : client.getQueryData<SelectionSchema>(selectionSchemaKey(pkg));
    return inspected ? { ...pkg, schema: { ...pkg.schema, ...inspected } } : pkg;
  });
  const templateSource: "framecraft" | "legacy" = editingLegacyReview
    ? "legacy"
    : "framecraft";
  const usingFrameCraft = templateSource === "framecraft";
  const activeFrameCraftPackage = usingFrameCraft
    ? framecraftPackages.find((pkg) => pkg.id === selectedFrameCraftId)
    : undefined;
  const selectedFrameCraftUnpublished =
    usingFrameCraft &&
    Boolean(selectedFrameCraftId) &&
    !framecraftPackages.some((pkg) => pkg.id === selectedFrameCraftId);
  const activeFrameCraftNeedsCoverImage = frameCraftNeedsCoverImage(
    activeFrameCraftPackage,
  );
  const bundles = library
    ? [...library.recommended, ...library.personal].filter((bundle) =>
        mixTemplate(library.parts, bundle),
      )
    : [];
  const preferred = defaults.data?.defaults?.videoTemplate;
  const defaultBundle =
    [...(library?.recommended || []), ...(library?.personal || [])].find(
      (bundle) =>
        preferred &&
        (bundle.id === preferred.id || bundle.id === "bundle:" + preferred.id),
    ) ||
    (library &&
      library.recommended.find((bundle) =>
        isOrdinaryShortTour(mixTemplate(library.parts, bundle)),
      )) ||
    bundles[0];
  const chosenListed =
    !chosenMix ||
    chosenMix.id === "free-mix" ||
    [...(library?.recommended || []), ...(library?.personal || [])].some(
      (bundle) => templateKey(bundle) === templateKey(chosenMix),
    );
  let currentMix =
    chosenMix || (preferred?.unavailable ? undefined : defaultBundle);
  if (library && currentMix) {
    const parts = { ...currentMix.parts };
    for (const kind of partKinds) {
      const live = partFor(library.parts, currentMix, kind);
      if (live?.available)
        parts[kind] = { id: live.id, version: live.version, name: live.name };
    }
    currentMix = { ...currentMix, parts };
  }
  if (library && !currentMix && !preferred?.unavailable) {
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
  const legacySelectedMixes = currentMix
    ? [currentMix, ...selectedAdditional]
    : [];
  const legacyTemplates = library
    ? legacySelectedMixes.flatMap((bundle) => {
        const t = mixTemplate(library.parts, bundle);
        return t ? [t] : [];
      })
    : catalog.data?.templates || [];
  const legacyAvailable = legacyTemplateIds.filter((key) =>
    legacyTemplates.some((template) => templateKey(template) === key),
  );
  const legacyFallback =
    !library && legacyTemplateIds.length && !legacyAvailable.length
      ? legacyTemplates.find(isOrdinaryShortTour)
      : undefined;
  const legacySelectedIds = library
    ? legacyTemplates.map(templateKey)
    : legacyFallback
      ? [templateKey(legacyFallback)]
      : legacyAvailable;

  const fcTemplates = useMemo(
    () =>
      activeFrameCraftPackage
        ? [frameCraftAsTemplate(activeFrameCraftPackage)]
        : [],
    [activeFrameCraftPackage],
  );
  const selectedMixes = usingFrameCraft ? [] : legacySelectedMixes;
  const templates = usingFrameCraft ? fcTemplates : legacyTemplates;
  const templateIds = usingFrameCraft
    ? fcTemplates.map(templateKey)
    : legacySelectedIds;

  function selectFrameCraft(pkg: FactoryFrameCraftPackage) {
    setTemplateSourceChoice("framecraft");
    setSelectedFrameCraftId(pkg.id);
    setExcluded(new Set());
    setIssues([]);
  }

  async function pickFrameCraftCover() {
    try {
      const picked = await request<FrameCraftCoverPhoto | null>(
        "framecraft-pick-cover",
      );
      if (picked) {
        client.setQueryData(
          ["framecraft-cover-file", owner, picked.path],
          picked,
        );
        setCoverSelection({ path: picked.path, name: picked.name });
        setIssues([]);
      }
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "选择封面底图失败",
      );
    }
  }

  function applyMix(mix: FactoryBundle) {
    if (
      !currentMix ||
      templateKey(currentMix.parts.edit) !== templateKey(mix.parts.edit)
    ) {
      setSavedOpeningId(undefined);
      setTemporaryOpening(undefined);
    }
    setChosenMix(mix);
    setAdditionalMixes((ids) => ids.filter((key) => key !== templateKey(mix)));
    setExcluded(new Set());
    setIssues([]);
  }

  function applySavedMix(mix: FactoryBundle) {
    applyMix(mix);
    setMusicId(mix.backgroundMusic?.id ?? "");
    setMusicVolume(mix.backgroundMusic?.volume ?? 15);
    setMusicDucking(mix.backgroundMusic ? !!mix.backgroundMusic.ducking : true);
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
    currentMix && listingPreview && propertyIds.length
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
  const activeTemplateKeys = new Set(
    pairs.map((pair) =>
      templateKey({ id: pair.templateId, version: pair.version }),
    ),
  );
  const packageKey = activeFrameCraftPackage?.key ?? activeFrameCraftPackage?.templateKey;
  const ordinaryKey = standardTourKey(packageKey);
  const ordinaryEdition = ordinaryKey && publishedStandardTour(ordinaryKey, framecraftPackages);
  const checkFloorplans = Boolean(activeFrameCraftPackage &&
    (needsFloorplan(activeFrameCraftPackage.schema) || ordinaryKey));
  const floorplanPropertyIds = pairs.map((pair) => pair.propertyId);
  const missingPlans = useQuery({
    queryKey: ["property-production-material", "missing-floorplans", owner, floorplanPropertyIds],
    queryFn: () => factoryRequest<string[]>("missing-floorplans", { propertyIds: floorplanPropertyIds }),
    enabled: checkFloorplans && wizardStep === 3 && floorplanPropertyIds.length > 0,
  });
  const missingPlanNames = (missingPlans.data ?? []).map(propertyTitle);
  const floorplanNotice = !checkFloorplans || !floorplanPropertyIds.length ? undefined
    : missingPlans.isError ? "户型图检查失败，请重新检查"
    : missingPlanNames.length ? (floorplanPropertyIds.length === 1
      ? "这套房源没有可用的户型图，请选择普通版模板"
      : `${missingPlanNames.join("、")}没有可用的户型图，请选择普通版模板`)
    : missingPlans.isPending ? "正在检查所选房源的户型图…" : undefined;
  const selectedTemplates = templates.filter(
    (template) =>
      templateIds.includes(templateKey(template)) &&
      (!propertyIds.length || activeTemplateKeys.has(templateKey(template))),
  );

  const remember = useCallback(
    (rows: Pick<FactoryProperty, "id" | "title" | "propertyNumber">[]) => {
      setKnownProperties((current) => {
        let changed = false;
        const next = { ...current };
        for (const p of rows) {
          const prev = current[p.id];
          if (
            !prev ||
            prev.title !== p.title ||
            prev.propertyNumber !== p.propertyNumber
          ) {
            next[p.id] = p;
            changed = true;
          }
        }
        return changed ? next : current;
      });
    },
    [],
  );

  function propertyTitle(id: string) {
    return (
      knownProperties[id]?.title ||
      workspace?.properties.find((p) => p.id === id)?.title ||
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

  function pairTemplate(pair: FactoryPair) {
    return selectedTemplates.find(
      (t) => t.id === pair.templateId && t.version === pair.version,
    );
  }
  const shotProperties = propertyIds.map((id) => {
    const previews = pairs
      .filter((p) => p.propertyId === id)
      .flatMap((p) => {
        const template = pairTemplate(p);
        if (!template || template.config.cameraMode === "spatial") return [];
        return [
          {
            key: templateKey(template),
            name: template.name,
            video: template.config.aspectRatio,
            speed:
              portraitPanOverrides(template)?.speed ?? template.config.speed,
          },
        ];
      });
    return {
      id,
      title: propertyTitle(id),
      previews,
    };
  });
  const activeShotLimits = useMemo<TemplateShotLimits>(() => {
    if (usingFrameCraft) {
      if (activeFrameCraftPackage) {
        return resolveTemplateShotLimits(activeFrameCraftPackage);
      }
      const maxAcross = framecraftPackages.reduce(
        (acc, pkg) => Math.max(acc, resolveTemplateShotLimits(pkg).maxShots),
        DEFAULT_MAX_SHOTS,
      );
      return {
        minShots: DEFAULT_MIN_SHOTS,
        maxShots: maxAcross,
        fixed: DEFAULT_MIN_SHOTS === maxAcross,
      };
    }
    return {
      minShots: DEFAULT_MIN_SHOTS,
      maxShots: DEFAULT_MIN_SHOTS,
      fixed: true,
    };
  }, [usingFrameCraft, activeFrameCraftPackage, framecraftPackages]);

  const { recommendedShots } = activeShotLimits;
  const defaultTour = selectsDefaultTour(activeFrameCraftPackage);
  const step2MinShots =
    recommendedShots !== undefined || wizardStep === 3 || editingSetup
      ? activeShotLimits.minShots
      : Math.min(DEFAULT_MIN_SHOTS, activeShotLimits.minShots);
  const step2MaxShots = usingFrameCraft && recommendedShots === undefined
    ? framecraftPackages.reduce(
        (acc, pkg) => Math.max(acc, resolveTemplateShotLimits(pkg).maxShots),
        activeShotLimits.maxShots,
      )
    : activeShotLimits.maxShots;

  const selectedPropertyCount = shotProperties.filter(
    ({ id }) => defaultTour ? sceneIdsByProperty[id]?.length === 6 :
      (sceneIdsByProperty[id]?.length ?? 0) >= step2MinShots,
  ).length;
  const step3ReadyPropertyCount = shotProperties.filter(
    ({ id }) =>
      defaultTour ? sceneIdsByProperty[id]?.length === 6 :
        (sceneIdsByProperty[id]?.length ?? 0) >= activeShotLimits.minShots,
  ).length;
  const hasTrimmedShotsForActiveTemplate = shotProperties.some(
    ({ id }) =>
      (sceneIdsByProperty[id]?.length ?? 0) > activeShotLimits.maxShots,
  );

  const needsOpeningForBatch = selectedTemplates.some(
    (template) => template.config.videoMode === "avatar",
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
    "使用模板默认音色";

  const openingVideos = useQuery({
    queryKey: ["opening-videos"],
    queryFn: () => request<FactoryOpeningClip[]>("opening-videos"),
    enabled: desktop && needsOpeningForBatch,
  });
  const openingClip =
    temporaryOpening ??
    openingVideos.data?.find(
      (clip) => clip.id === (savedOpeningId ?? temporaryOpeningId),
    );
  const portraitOpeningTemplate = selectedTemplates.find(
    (t) => t.config.videoMode === "avatar" && t.config.aspectRatio === "9:16",
  );
  const openingLayout = useQuery({
    queryKey: ["opening-layout", owner, openingClip?.id],
    queryFn: () =>
      request<{ landscape: boolean }>("opening-clip-layout", {
        id: openingClip!.id,
      }),
    enabled: desktop && !!portraitOpeningTemplate && !!openingClip,
    staleTime: Infinity,
    retry: false,
  });
  const chooseOpeningFit =
    !!portraitOpeningTemplate && openingLayout.data?.landscape === true;
  const openingFit =
    chooseOpeningFit && openingFraming?.id === openingClip?.id
      ? openingFraming?.fit
      : undefined;
  const musicTracks = useMusicTracks(desktop);
  useEffect(() => {
    if (!workspace || !propertyIds.length || wizardStep > 3) return;
    const ids = propertyIds.filter(
      (id) =>
        id === "panorama-cc0-sample" ||
        workspace.properties.some(
          (p) => p.id === id && p.importStatus === "ready",
        ),
    );
    if (ids.length !== propertyIds.length) {
      setPropertyIds(ids);
      setSceneIdsByProperty((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([id]) => ids.includes(id)),
        ),
      );
      if (!ids.length) setWizardStep(1);
    }
  }, [workspace, propertyIds, wizardStep]);
  useEffect(() => {
    if (
      musicTracks.data &&
      musicId &&
      !musicId.startsWith("cloud-") &&
      !musicTracks.data.some((t) => t.id === musicId)
    )
      setMusicId("");
    if (
      openingVideos.data &&
      savedOpeningId &&
      !openingVideos.data.some((t) => t.id === savedOpeningId)
    )
      setSavedOpeningId(undefined);
    if (
      openingVideos.data &&
      temporaryOpeningId &&
      openingVideos.data.some((t) => t.id === temporaryOpeningId)
    ) {
      setSavedOpeningId(temporaryOpeningId);
      setTemporaryOpeningId(undefined);
    }
  }, [
    musicTracks.data,
    musicId,
    openingVideos.data,
    savedOpeningId,
    temporaryOpeningId,
  ]);
  useEffect(() => {
    if (wizardStep === 4 || wizardStep === 5 || initialTaskId || editingSetup)
      return;
    saveDraft(
      owner,
      propertyIds.length
        ? {
            wizardStep,
            propertyIds,
            sceneIdsByProperty,
            legacyTemplateIds,
            chosenMix,
            additionalMixes,
            templateSource: templateSourceChoice,
            framecraftPackageId: selectedFrameCraftId,
            framecraftCover: coverSelection,
            voiceId,
            musicId,
            musicVolume,
            musicDucking,
            savedOpeningId,
            temporaryOpeningId,
            openingFraming,
            manualRate,
            pacePreset,
            excluded: [...excluded],
          }
        : undefined,
    );
  }, [
    owner,
    initialTaskId,
    editingSetup,
    wizardStep,
    propertyIds,
    sceneIdsByProperty,
    legacyTemplateIds,
    chosenMix,
    additionalMixes,
    templateSourceChoice,
    selectedFrameCraftId,
    coverSelection,
    voiceId,
    musicId,
    musicVolume,
    musicDucking,
    savedOpeningId,
    manualRate,
    pacePreset,
    temporaryOpeningId,
    openingFraming,
    excluded,
  ]);
  const selectedMusic = musicTracks.data?.find((track) => track.id === musicId);
  const unitPrice = pricing.isSuccess
    ? estimateBatchCost(pricing.data, 1)?.perTask
    : undefined;

  const detail = useQuery({
    queryKey: ["factory-detail", detailId],
    queryFn: () => factoryRequest<FactoryDetail>("detail", { id: detailId }),
    enabled: desktop && !!detailId,
    retry: false,
    refetchInterval: (query) =>
      !hasDesktopPush() &&
      ["pending", "preparing", "queued", "running", "archiving"].includes(
        query.state.data?.phase || "",
      )
        ? 1200
        : false,
  });

  const listBatchId = detail.data ? detail.data.batchId : batchId;
  const list = useQuery({
    queryKey: ["factory-list", "studio-context", listBatchId, detailId],
    queryFn: () =>
      factoryRequest<FactoryList>("list", {
        batchId: listBatchId,
        page: 1,
        focusId: detailId,
        afterId: detailId,
      }),
    enabled: desktop,
    retry: false,
    refetchInterval: (query) => {
      if (hasDesktopPush()) return false;
      const counts = query.state.data?.counts;
      return counts &&
        (counts.preparing || counts.queued || counts.running || detailId)
        ? 1500
        : 8000;
    },
    placeholderData: keepPreviousData,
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

  const samePhase = focused && loaded && focused.phase === loaded.phase;
  const useFocused =
    samePhase &&
    Number.isFinite(focused.progress) &&
    (!Number.isFinite(loaded.progress) || focused.progress >= loaded.progress);
  const row =
    loaded &&
    (useFocused
      ? {
          ...loaded,
          progress: focused.progress,
          stage: focused.stage ?? loaded.stage,
        }
      : loaded);

  // 自动根据当前任务阶段对齐 Step 4（核对）和 Step 5（渲染与成片）
  useEffect(() => {
    if (!row || wizardStep < 4) return;
    const isStep5Phase = [
      "queued",
      "running",
      "archiving",
      "done",
      "archived",
      "archiveFailed",
    ].includes(row.phase);
    if (isStep5Phase && wizardStep === 4) {
      setWizardStep(5);
    } else if (
      ["pending", "preparing", "review"].includes(row.phase) &&
      wizardStep === 5
    ) {
      setWizardStep(4);
    }
  }, [row, wizardStep]);

  const segments = edits?.segments || row?.draft?.segments || [];
  const scenes = edits?.scenes || row?.draft?.scenes || [];
  const coverTitle =
    edits?.coverTitle ?? (row?.draft ? reviewCoverTitle(row.draft) : "");
  const coverReason = edits?.coverReason ?? (row?.draft && usesListingCoverRows(row.draft.templateSnapshot)
    ? listingCoverRows(row.draft)[1] : row?.draft?.coverReason) ?? "";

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

  function navigateToReview(id: string, replace = false) {
    const next = new URLSearchParams(params);
    next.delete("view");
    next.set("taskId", id);
    if (fromPublish) next.set("from", "publish");
    setParams(next, { replace });
  }

  function openTaskInCanvas(id: string) {
    if (inFlight.current || id === detailId) return;
    navigateToReview(id);
  }

  function startNewWizard() {
    const reset = () => {
      saveDraft(owner);
      setPropertyIds([]);
      setSceneIdsByProperty({});
      setTemplateIds(
        preferred && !preferred.unavailable ? [templateKey(preferred)] : [],
      );
      setChosenMix(undefined);
      setAdditionalMixes([]);
      setTemplateSourceChoice(undefined);
      setSelectedFrameCraftId(undefined);
      setCoverSelection(undefined);
      setVoiceId(undefined);
      setMusicId("");
      setMusicVolume(15);
      setMusicDucking(true);
      setSavedOpeningId(undefined);
      setTemporaryOpening(undefined);
      setOpeningFraming(undefined);
      setExcluded(new Set());
      setBatchId(undefined);
      setManualRate(undefined);
      setPacePreset("match");
      setOpeningDirty(false);
      setPreviewReasons(newPreviewReasons());
      submission.current = undefined;
      setEditingSetup(undefined);
      setEdits(undefined);
      setDetailId(undefined);
      setFromPublish(false);
      setIssues([]);
      setWizardStep(1);
      setParams((current) => {
        current.delete("view");
        current.delete("taskId");
        current.delete("review");
        current.delete("propertyId");
        current.delete("batchId");
        current.delete("from");
        return current;
      });
    };
    if (!dirty) {
      reset();
      return;
    }
    modal.confirm({
      title: "当前核对修改尚未保存",
      content: "开始新建下一批视频将离开当前任务，是否继续？",
      okText: "继续新建",
      cancelText: "留在当前页",
      onOk: reset,
    });
  }

  function backToSetup(step: WizardStep) {
    if (!row?.draft || row.phase !== "review" || busy) return;
    const { config, property } = row.draft;
    const setup = row.setup;
    setEditingSetup({ id: row.id, revision: row.draft.revision });
    submission.current = undefined;
    setPropertyIds([property.id]);
    setSceneIdsByProperty({
      [property.id]: setup?.sceneIds ?? sceneIdsByProperty[property.id] ?? [],
    });
    setTemplateIds([
      templateKey({
        id: config.templateId,
        version: row.templateVersion ?? "1",
      }),
    ]);
    const fcPkgId =
      config.framecraftPackageId ||
      (config.templateId.startsWith("fc-") ? config.templateId : undefined);
    if (fcPkgId) {
      setTemplateSourceChoice("framecraft");
      setSelectedFrameCraftId(fcPkgId);
      const savedCover =
        config.framecraftCoverImage || setup?.framecraftCoverImage;
      if (savedCover && savedCover !== framecraftCoverPhoto?.path) {
        const name = savedCover.split(/[\\/]/).pop() || "已选封面底图";
        setCoverSelection({ path: savedCover, name });
      }
      if (!savedCover) setCoverSelection(undefined);
      setChosenMix(undefined);
    } else {
      setTemplateSourceChoice("legacy");
      const parts = row.draft.templateSnapshot?.parts;
      const mix =
        setup?.mix ??
        (parts && {
          id: "free-mix",
          name: "当前任务搭配",
          version: "1.0.0",
          parts,
        });
      setChosenMix(
        mix ? { ...mix, name: mix.name || row.templateName } : undefined,
      );
    }
    setAdditionalMixes([]);
    setExcluded(new Set());
    setIssues([]);
    setVoiceId(config.voice || undefined);
    const effectiveMusic =
      edits?.backgroundMusic === null
        ? undefined
        : (edits?.backgroundMusic ?? config.backgroundMusic);
    setMusicId(effectiveMusic?.id ?? "");
    setMusicVolume(effectiveMusic?.volume ?? 15);
    setMusicDucking(effectiveMusic?.ducking ?? true);
    setManualRate(setup?.manualRate);
    setPacePreset(setup?.pacePreset ?? "match");
    const activeOpeningId = config.openingVideo || undefined;
    const savedClip = activeOpeningId
      ? openingVideos.data?.find((clip) => clip.id === activeOpeningId)
      : undefined;
    setSavedOpeningId(savedClip?.id);
    setTemporaryOpeningId(savedClip ? undefined : activeOpeningId);
    setOpeningFraming(
      activeOpeningId
        ? {
            id: activeOpeningId,
            fit:
              config.openingFit ??
              (config.design === "short-tour" ? "cover" : "contain"),
          }
        : undefined,
    );
    setOpeningDirty(false);
    setWizardStep(step);
  }

  async function selectRepairedOpening(selected: FactoryOpeningClip) {
    if (openingVideos.data?.some((v) => v.id === openingClip?.id)) {
      await openingVideos.refetch();
      setSavedOpeningId(selected.id);
      setTemporaryOpening(undefined);
    } else {
      setSavedOpeningId(undefined);
      setTemporaryOpening(selected);
    }
    setIssues([]);
  }

  async function create() {
    const selectedImages = Object.fromEntries(
      shotProperties.map(({ id }) => [id, sceneIdsByProperty[id]]),
    );
    let selectedOpening = needsOpeningForBatch ? openingClip : undefined;
    if (
      selectedOpening &&
      (await client.fetchQuery(openingHealthQuery(selectedOpening.id)))
    ) {
      const selected = await repairClip(selectedOpening.id);
      if (!selected) return;
      await selectRepairedOpening(selected);
      selectedOpening = selected;
    }
    const openingClipId = selectedOpening?.id;
    let openingCaptions: FactoryOpeningClip["captions"];
    if (selectedOpening) {
      const options = openingCaptionQuery(selectedOpening);
      openingCaptions =
        client.getQueryData<FactoryOpeningClip["captions"]>(options.queryKey) ??
        selectedOpening.captions;
      if (
        !openingCaptions &&
        client.getQueryState(options.queryKey)?.status !== "error"
      )
        openingCaptions = await client
          .fetchQuery(options)
          .catch(() => undefined);
    }
    const mixes =
      !usingFrameCraft && library
        ? selectedMixes
            .filter((mix) => activeTemplateKeys.has(templateKey(mix)))
            .map(mixRequest)
        : undefined;
    const fcCoverPath =
      usingFrameCraft && activeFrameCraftNeedsCoverImage
        ? framecraftCoverPhoto?.path
        : undefined;
    const submittedPairs = pairs.map((pair) => {
      const cr = previewReasons.get(pairKey(pair));
      const template = pairTemplate(pair);
      const overrides = usingFrameCraft
        ? undefined
        : portraitPanOverrides(template);
      const rate =
        template?.config.videoMode === "avatar" && openingClipId
          ? manualRate
          : undefined;
      return {
        ...pair,
        ...(fcCoverPath ? { framecraftCoverImage: fcCoverPath } : {}),
        ...(cr ? { coverReason: cr } : {}),
        ...(overrides || rate !== undefined
          ? {
              renderOverrides: {
                ...overrides,
                ...(rate !== undefined && { rate }),
              },
            }
          : {}),
      };
    });
    const reviewEdits =
      editingSetup && dirty && edits
        ? {
            texts: edits.segments.map((segment) => segment.text),
            cameras: edits.scenes.map(
              ({ id, yaw, pitch, direction, spatial }) => ({
                id,
                yaw,
                pitch,
                direction,
                targetPanoIndex: spatial?.targetPanoIndex,
              }),
            ),
            coverTitle: edits.coverTitle,
            coverReason: edits.coverReason,
            reviewRate: needsOpeningForBatch ? edits.reviewRate : undefined,
          }
        : undefined;
    const signature = JSON.stringify([
      submittedPairs,
      pacePreset,
      selectedImages,
      voiceId,
      openingClipId,
      openingCaptions,
      openingFit,
      backgroundMusic,
      mixes,
      fcCoverPath,
      editingSetup,
      reviewEdits,
    ]);
    if (submission.current?.signature !== signature)
      submission.current = { signature, id: crypto.randomUUID() };
    const submit = (replaceScript?: boolean) =>
      factoryRequest<{
        batchId?: string;
        taskId?: string;
        requiresRegeneration?: boolean;
        issues: FactoryIssue[];
      }>("create", {
        requestId: submission.current!.id,
        ...(editingSetup && {
          editReview: { ...editingSetup, replaceScript, edits: reviewEdits },
        }),
        pairs: submittedPairs,
        pacePreset,
        ...(mixes ? { mixes } : {}),
        ...(fcCoverPath ? { framecraftCoverImage: fcCoverPath } : {}),
        sceneIdsByProperty: selectedImages,
        voiceId,
        openingVideo: openingClipId,
        openingCaptions,
        openingFit,
        ...(backgroundMusic ? { backgroundMusic } : {}),
      });
    let result = await submit();
    if (result.requiresRegeneration) {
      const yes = await modal.confirm({
        title: "按新文案模板重写口播？",
        content:
          "重写会替换当前口播，包括手动修改的文字。两种选择都会应用本次导演配置。",
        okText: "重写口播",
        cancelText: "保留当前口播",
        keyboard: false,
        mask: { closable: false },
      });
      result = await submit(yes === true);
    }
    setIssues(result.issues);
    if (editingSetup && result.taskId) {
      const updated = await factoryRequest<FactoryDetail>("detail", {
        id: result.taskId,
      });
      client.setQueryData(["factory-detail", result.taskId], updated);
      setEdits(undefined);
      setBatchId(result.batchId);
      setDetailId(result.taskId);
      setEditingSetup(undefined);
      submission.current = undefined;
      setWizardStep(4);
      await refresh();
      return;
    }
    if (!result.batchId) return;
    saveDraft(owner);
    setWizardStep(4);
    void message.success(
      "已创建 " + pairs.length + " 条任务，正在进入生成前统一核对台",
    );
    submission.current = undefined;
    setPreviewReasons(newPreviewReasons());
    setBatchId(result.batchId);
    setFromPublish(false);
    await refresh();
    try {
      const createdList = await factoryRequest<FactoryList>("list", {
        batchId: result.batchId,
        page: 1,
      });
      const firstRow = createdList.rows[0];
      if (firstRow) {
        setEdits(undefined);
        setDetailId(firstRow.id);
        setWizardStep(4);
      }
    } catch {
      navigate(
        `/publish?tab=production&batchId=${encodeURIComponent(result.batchId)}`,
      );
    }
  }

  async function importOpening(files?: File[]) {
    const selected = await importClip(files);
    if (!selected) return;
    setSavedOpeningId(undefined);
    setTemporaryOpening(selected);
    setIssues([]);
  }

  async function regenerateScript() {
    if (!row) return;
    setRegenerating(true);
    try {
      const updated = await factoryRequest<FactoryDetail>("regenerate-script", {
        id: row.id,
      });
      client.setQueryData<FactoryDetail>(["factory-detail", row.id], updated);
      setEdits((current) => {
        if (!updated.draft) return undefined;
        const hasLocalCover =
          current?.coverTitle !== undefined ||
          current?.coverReason !== undefined;
        if (
          !hasLocalCover &&
          current?.reviewRate === undefined &&
          current?.voiceVolume === undefined &&
          current?.backgroundMusic === undefined
        )
          return undefined;
        return {
          draft: updated.draft,
          segments: updated.draft.segments,
          scenes: updated.draft.scenes,
          reviewRate: current?.reviewRate,
          voiceVolume: current?.voiceVolume,
          backgroundMusic: current?.backgroundMusic,
          coverTitle: current?.coverTitle,
          coverReason: current?.coverReason,
        };
      });
      await refresh();
      void message.success("文案已更新，请核对后开始制作");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("未知的工厂操作")) {
        throw new Error(
          "当前客户端需要重启以完成更新，请先退出温度家并重新打开后再点击重新生成文案",
        );
      }
      throw error;
    } finally {
      setRegenerating(false);
    }
  }

  async function save() {
    const draft = edits?.draft || row?.draft;
    if (!draft || !dirty) return draft;
    const nextConfig = {
      ...draft.config,
      ...(coverTitleChanged ? { coverTitle } : {}),
    };
    if (voiceVolumeChanged) {
      const nextVoiceVol = edits?.voiceVolume ?? 100;
      if (nextVoiceVol === 100) {
        delete nextConfig.voiceVolume;
      } else {
        nextConfig.voiceVolume = nextVoiceVol;
      }
    }
    if (backgroundMusicChanged) {
      if (edits?.backgroundMusic) {
        nextConfig.backgroundMusic = edits.backgroundMusic;
      } else {
        delete nextConfig.backgroundMusic;
      }
    }
    const saved = await request<PanoramaDraft>("save", {
      id: draft.id,
      revision: draft.revision,
      reviewRate: edits?.reviewRate,
      ...(edits?.coverReason !== undefined ? { coverReason } : {}),
      config: nextConfig,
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
    remakeRequest?: { requestId: string; billingEstimate: RemakeQuote },
  ) {
    const results = await factoryRequest<FactoryActionResult[]>("act", {
      action,
      rows,
      ...(remakeRequest && { remake: remakeRequest }),
      ...(action === "confirm" &&
        pricing.data &&
        unitPrice !== undefined && {
          billingEstimate: {
            estimatedCredits: unitPrice,
            estimateVersion: pricing.data.version,
          },
        }),
    });
    const copied = results.find((result) => result.createdId);
    if (copied?.createdId) {
      setEdits(undefined);
      setRemake(undefined);
      setBatchId(undefined);
      setDetailId(copied.createdId);
      setWizardStep(4);
      const next = new URLSearchParams(params);
      next.delete("batchId");
      next.delete("view");
      next.set("taskId", copied.createdId);
      if (fromPublish) next.set("from", "publish");
      setParams(next);
    }
    const failed = results.filter((result) => !result.ok);
    if (["confirm", "retry", "withdraw", "cancel"].includes(action))
      void client.invalidateQueries({ queryKey: creditSummaryQuery.queryKey });
    await refresh();
    if (failed.length && action === "confirm") void pricing.refetch();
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
                  ?.propertyTitle || row?.propertyTitle}
                ：{failure.error}
              </li>
            ))}
          </ul>
        ),
      });
    else
      void message.success(
        action === "confirm"
          ? "已确认并开始渲染 " + results.length + " 条视频"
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
    if (action === "confirm" || action === "cancel") {
      const allFailed =
        action === "cancel" &&
        selected.every(
          (item) => item.phase === "failed" || item.phase === "archiveFailed",
        );
      const hasArchiveFailed =
        allFailed && selected.some((item) => item.phase === "archiveFailed");
      modal.confirm({
        title: allFailed
          ? selected.length === 1
            ? "放弃这条失败任务？"
            : `放弃这 ${selected.length} 条失败任务？`
          : label + "（" + selected.length + " 条）",
        content:
          action === "confirm"
            ? "确认后将按顺序自动渲染视频。"
            : allFailed
              ? hasArchiveFailed
                ? "其中包含本地已出片但归档失败的任务。放弃后将移入「已取消」历史并清除失败提醒，原报错记录会保留，后续仍可在历史中重试。"
                : "放弃后将移入「已取消」历史并清除失败提醒，原报错记录会保留，后续仍可在历史中重试。"
              : "取消所选任务，同批其他任务继续执行。",
        okText: allFailed ? "确认放弃" : label,
        cancelText: "返回",
        okButtonProps: allFailed ? { danger: true } : undefined,
        onOk: submit,
      });
    } else void submit();
  }

  async function confirmNext() {
    if (!row) return;
    const draft = await save();
    if (
      !draft ||
      !(await act("confirm", [{ id: row.id, revision: draft.revision }]))
    )
      return;
    setEdits(undefined);
    if (row.batchId) {
      const result = await factoryRequest<FactoryList>("list", {
        batchId: row.batchId,
        page: 1,
        afterId: row.id,
      });
      if (result.nextReviewId && result.nextReviewId !== row.id) {
        navigateToReview(result.nextReviewId, true);
        return;
      }
    }
    setDetailId(row.id);
    setWizardStep(5);
  }

  const currentRows = list.data?.rows || [];
  const activeQueueCount =
    (list.data?.counts.preparing ?? 0) +
    (list.data?.counts.review ?? 0) +
    (list.data?.counts.queued ?? 0) +
    (list.data?.counts.running ?? 0);

  const voiceSelect = (
    <div style={{ display: "grid", gap: 6 }}>
      <Select
        aria-label="批次音色"
        style={{ width: "100%" }}
        allowClear
        showSearch
        optionFilterProp="label"
        placeholder={voiceSummary}
        value={voiceId}
        disabled={busy}
        onChange={(value) => {
          recordAction("factory_voice_select");
          setVoiceId(value);
          setIssues([]);
        }}
        options={voiceOptions}
      />
      <div className="studio-voice-assist-bar">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span className="voice-waveform-strip" aria-hidden="true">
            {[8, 16, 11, 19, 13, 9].map((h, idx) => (
              <span key={idx} style={{ height: h }} />
            ))}
          </span>
          <span className="muted">专属声纹让讲房更有信任感</span>
        </span>
        <Link to="/style?tab=voices" className="text-link">
          去复刻我的专属声音 →
        </Link>
      </div>
    </div>
  );

  const musicQuickMode = !musicId
    ? "none"
    : musicVolume <= 22
      ? "soft"
      : "upbeat";

  const musicSelect = (
    <div
      className="factory-music-controls"
      style={{ display: "grid", gap: 10 }}
    >
      <Segmented
        size="small"
        value={musicQuickMode}
        disabled={busy}
        options={[
          { label: "轻柔伴奏（推荐）", value: "soft" },
          { label: "明快节奏", value: "upbeat" },
          { label: "不配音乐", value: "none" },
        ]}
        onChange={(mode) => {
          recordAction("factory_music_select");
          setIssues([]);
          if (mode === "none") {
            setMusicId("");
            return;
          }
          const tracks = musicTracks.data ?? [];
          if (mode === "soft") {
            if (!musicId && tracks[0]) setMusicId(tracks[0].id);
            setMusicVolume(15);
            setMusicDucking(true);
          } else {
            if (!musicId && (tracks[1] || tracks[0])) {
              setMusicId((tracks[1] ?? tracks[0]).id);
            }
            setMusicVolume(30);
            setMusicDucking(true);
          }
        }}
      />
      <div className="factory-music-options">
        <Select
          aria-label="选择背景音乐"
          showSearch={{ optionFilterProp: "label" }}
          value={musicId}
          style={{ flex: 1, minWidth: 180 }}
          disabled={busy}
          loading={musicTracks.isLoading}
          options={[
            { value: "", label: "不使用背景音乐" },
            ...(musicId && !selectedMusic
              ? [{ value: musicId, label: "所选曲目不可用", disabled: true }]
              : []),
            ...[
              ...new Set((musicTracks.data ?? []).map((t) => musicGroup(t))),
            ].map((label) => ({
              label,
              options: (musicTracks.data ?? [])
                .filter((track) => musicGroup(track) === label)
                .map((track) => ({
                  value: track.id,
                  label: track.name,
                })),
            })),
          ]}
          onChange={(id) => {
            recordAction("factory_music_select");
            setMusicId(id);
            setIssues([]);
          }}
        />
        <BuiltinMusicPicker
          tracks={musicTracks.data || []}
          disabled={busy}
          onSelect={(id) => {
            recordAction("factory_music_select");
            setMusicId(id);
            setIssues([]);
          }}
        />
        <Link to="/style?tab=music" className="text-link">
          管理音乐库
        </Link>
      </div>
      {selectedMusic && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "7px 11px",
            borderRadius: 10,
            background: "var(--surface-elevated)",
            border: "1px solid var(--line)",
            fontSize: 13,
          }}
        >
          <span className="muted">
            可在下一步审阅时调整配乐音量并试听
          </span>
          <QuickMusicListenButton track={selectedMusic} disabled={busy} />
        </div>
      )}
    </div>
  );

  const step3Blockers: string[] = [];
  const blockerCodes: Parameters<typeof recordAction>[0][] = [];
  const block = (code: Parameters<typeof recordAction>[0], text: string) => {
    step3Blockers.push(text);
    blockerCodes.push(code);
  };
  if (usingFrameCraft) {
    if (floorplanNotice)
      block("blocked_factory_template", floorplanNotice);
    if (selectedFrameCraftUnpublished)
      block(
        "blocked_factory_template",
        "所选成套模板已下架，请重新选择其他上架模板",
      );
    else if (!activeFrameCraftPackage)
      block("blocked_factory_template", "请先选择一套已上架的全流程模板");
    else if (activeFrameCraftNeedsCoverImage && !framecraftCoverPhoto?.path)
      block("blocked_factory_template", "请先选择一张封面底图后再提交");
  } else if (
    (!chosenMix && preferred?.unavailable) ||
    !chosenListed ||
    (library && currentMix && !mixTemplate(library.parts, currentMix))
  )
    block("blocked_factory_template", "所选搭配或模板没有上架版本，请重新选择");
  if (!pairs.length) block("blocked_factory_pairs", "请先选择房源与视频模板");
  if (pairs.length > 200) block("blocked_factory_batch", "单批最多 200 条视频");
  if (step3ReadyPropertyCount !== shotProperties.length)
    block(
      "blocked_factory_shots",
      defaultTour
        ? `请返回第 2 步，每套房源需选择 6 张图片（已满足 ${step3ReadyPropertyCount}/${shotProperties.length} 套）`
        : `请先在第 2 步为每套房源选满至少 ${activeShotLimits.minShots} 个镜头（当前 ${step3ReadyPropertyCount}/${shotProperties.length} 套）`,
    );
  if (musicId && !selectedMusic)
    block("blocked_factory_music", "所选背景音乐不可用");
  if (needsOpeningForBatch && (!openingClip || openingDirty))
    block(
      "blocked_factory_opening",
      "当前为真人开场模式，请先选择或上传开场视频并确认字幕",
    );
  if (portraitOpeningTemplate && openingClip && desktop) {
    if (openingLayout.isPending)
      block("blocked_factory_layout", "正在读取开场画幅");
    else if (openingLayout.isError)
      block("blocked_factory_layout", "请重新读取开场画幅");
    else if (chooseOpeningFit && !openingFit)
      block("blocked_factory_layout", "请预览并选择横屏开场的显示方式");
  }

  const visibleBlocker = wizardStep === 3 ? blockerCodes[0] : undefined;
  useEffect(() => {
    if (visibleBlocker) recordAction(visibleBlocker);
  }, [visibleBlocker]);

  const batchRowsForCanvas =
    row?.batchId && currentRows.length
      ? currentRows.filter((item) => item.batchId === row.batchId)
      : undefined;
  const hasNextReview =
    !!row?.batchId &&
    !list.isPlaceholderData &&
    !!list.data?.nextReviewId &&
    list.data.nextReviewId !== detailId;

  const activeRailStep = wizardStep >= 4 ? 4 : wizardStep;
  const railSteps: {
    step: 1 | 2 | 3 | 4;
    title: string;
    sub: string;
    canJump: boolean;
  }[] = [
    {
      step: 1,
      title: "甄选房源",
      sub: propertyIds.length
        ? `已选 ${propertyIds.length} 套`
        : "选择拍摄房源",
      canJump: wizardStep <= 3 || (wizardStep === 4 && row?.phase === "review"),
    },
    {
      step: 2,
      title: "实景取景",
      sub:
        shotProperties.length === 1
          ? (() => {
              const count =
                sceneIdsByProperty[shotProperties[0].id]?.length ?? 0;
              return count >= step2MinShots
                ? `已选 ${count} 幕`
                : `${count}/${step2MinShots} 幕待选`;
            })()
          : shotProperties.length > 1
            ? `${selectedPropertyCount}/${shotProperties.length} 套已达 ${step2MinShots} 幕`
            : step2MaxShots > step2MinShots
              ? `点选 ${step2MinShots}~${step2MaxShots} 幕空间`
              : `点选 ${step2MinShots} 幕空间`,
      canJump:
        (propertyIds.length > 0 && wizardStep <= 3) ||
        (wizardStep === 4 && row?.phase === "review"),
    },
    {
      step: 3,
      title: "声画定调",
      sub:
        (usingFrameCraft ? activeFrameCraftPackage?.name : currentMix?.name) ||
        "风格与讲房音色",
      canJump:
        (propertyIds.length > 0 &&
          selectedPropertyCount === shotProperties.length &&
          wizardStep <= 3) ||
        (wizardStep === 4 && row?.phase === "review"),
    },
    {
      step: 4,
      title: "审阅成片",
      sub:
        row?.phase === "done" || row?.phase === "archived"
          ? "成片已就绪"
          : wizardStep >= 4
            ? "审稿与本机合成"
            : "免费审稿后合成",
      canJump:
        !!detailId &&
        (wizardStep >= 4 ||
          (!!editingSetup &&
            selectedPropertyCount === shotProperties.length &&
            !step3Blockers.length)),
    },
  ];

  return (
    <div className="video-factory wizard-studio-page">
      {remake && row?.id === remake.sourceId && (
        <RemakeConfirmation
          key={remake.requestId}
          sample={
            !!(
              row.draft?.sample ||
              row.job?.sample ||
              row.propertyId === "panorama-cc0-sample"
            )
          }
          busy={busy}
          onCancel={() => setRemake(undefined)}
          onConfirm={(billingEstimate) =>
            void run(async () => {
              await act("copy", [{ id: row.id }], {
                requestId: remake.requestId,
                billingEstimate,
              });
            })
          }
        />
      )}
      <PageHeader
        title="影像工坊"
        description="四步把 3D 实景化作带本人嗓音的讲房短片；中途切换页面会自动为你保留当前草稿。"
        actions={
          <Space wrap>
            {desktop && wizardStep <= 3 && propertyIds.length > 0 && (
              <Button
                data-diag="ui.PanoramaStudio.清空草稿"
                disabled={busy || openingDirty}
                onClick={startNewWizard}
              >
                清空草稿
              </Button>
            )}
            <Button
              data-diag="ui.PanoramaStudio.作品与发布"
              icon={<Send size={15} />}
              onClick={() =>
                navigate(
                  activeQueueCount > 0 ? "/publish?tab=production" : "/publish",
                )
              }
            >
              作品与发布
              {activeQueueCount > 0 ? ` (${activeQueueCount} 进行中)` : ""}
            </Button>
          </Space>
        }
      />

      {!desktop ? (
        <Alert
          showIcon
          type="info"
          title="请在本地桌面客户端制作视频"
          description="网页预览模式仅用于查看房源与记录，视频选景、制作与封面合成需在 温度家 桌面客户端中完成。"
          action={<Link to="/properties">管理房源与素材</Link>}
        />
      ) : (
        <>
          {list.data?.storageError && (
            <Alert
              type="error"
              showIcon
              title={list.data.storageError}
              description="电脑磁盘空间不足，请清理空间后点击重试继续制作。"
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
                  data-diag="ui.PanoramaStudio.重新加载"
                  size="small"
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

          {/* 4 步全画布纯粹影像工坊 */}
          <div className="wizard-shell">
            {/* 顶部交互式 4 步导轨 */}
            <nav className="wizard-step-rail" aria-label="影像工坊四步流程">
              {railSteps.map((item) => {
                const isDone =
                  item.step < activeRailStep ||
                  (item.step === 4 &&
                    (row?.phase === "done" || row?.phase === "archived"));
                const isActive = item.step === activeRailStep;
                return (
                  <button
                    key={item.step}
                    type="button"
                    disabled={!item.canJump && !isActive}
                    className={`wizard-rail-node${isActive ? " is-active" : ""}${isDone ? " is-done" : ""}`}
                    onClick={() => {
                      if (!item.canJump || busy) return;
                      if (wizardStep === 4 && item.step < 4)
                        backToSetup(item.step);
                      else if (
                        editingSetup &&
                        wizardStep < 4 &&
                        item.step === 4
                      )
                        void run(create);
                      else setWizardStep(item.step);
                    }}
                  >
                    <span className="wizard-rail-num">
                      {isDone && !isActive ? <Check size={14} /> : item.step}
                    </span>
                    <span className="wizard-rail-copy">
                      <strong>{item.title}</strong>
                      <small>{item.sub}</small>
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* Step 1：挑选房源 */}
            {wizardStep === 1 && (
              <StudioPropertyStep
                selectedIds={propertyIds}
                inventory={workspace?.properties ?? []}
                disabled={busy}
                onProperties={remember}
                onChange={(ids) => {
                  recordAction("factory_selected", ids.length);
                  setPropertyIds(ids);
                  setIssues([]);
                }}
              />
            )}

            {/* Step 2：导播台弹性多镜选景 */}
            {wizardStep === 2 && (
              <StudioShotStep
                properties={shotProperties}
                value={sceneIdsByProperty}
                minShots={step2MinShots}
                maxShots={step2MaxShots}
                recommendedShots={recommendedShots}
                defaultTour={defaultTour}
                disabled={busy}
                onChange={(next) => {
                  setSceneIdsByProperty(next);
                  setIssues([]);
                }}
              />
            )}

            {/* Step 3：导演配置台 */}
            {wizardStep === 3 && (
              <>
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
                      <Button
                        data-diag="ui.PanoramaStudio.移除这些组合"
                        size="small"
                        onClick={() => exclude(issues)}
                      >
                        移除这些组合
                      </Button>
                    }
                  />
                )}
                <StudioConfigStep
                  floorplanNotice={floorplanNotice}
                  floorplanAction={floorplanNotice && (missingPlans.isError ? (
                    <Button disabled={busy} onClick={() => void missingPlans.refetch()}>重新检查</Button>
                  ) : missingPlanNames.length > 0 && ordinaryEdition ? (
                    <Button type="primary" disabled={busy} onClick={() => selectFrameCraft(ordinaryEdition)}>切换到普通版</Button>
                  ) : undefined)}
                  framecraftPackages={framecraftPackages}
                  templateSource={templateSource}
                  selectedFrameCraftId={activeFrameCraftPackage?.id}
                  selectedFrameCraftUnpublished={selectedFrameCraftUnpublished}
                  onSelectFrameCraft={selectFrameCraft}
                  framecraftCoverPhoto={framecraftCoverPhoto}
                  onPickFrameCraftCover={() => void pickFrameCraftCover()}
                  onClearFrameCraftCover={() => {
                    setCoverSelection(undefined);
                    setIssues([]);
                  }}
                  library={library}
                  templates={legacyTemplates}
                  selectedTemplateIds={legacySelectedIds}
                  onLegacyTemplatesChange={(ids) => {
                    setTemplateIds(ids);
                    setIssues([]);
                  }}
                  currentMix={currentMix && { ...currentMix, backgroundMusic }}
                  onMixApply={applySavedMix}
                  onRefreshCatalog={() => void catalog.refetch()}
                  refreshingCatalog={catalog.isFetching}
                  property={firstProperty}
                  previewReason={previewReason}
                  sceneIds={
                    firstProperty && sceneIdsByProperty[firstProperty.id]
                  }
                  disabled={busy}
                  voiceSelect={voiceSelect}
                  musicSelect={musicSelect}
                  needsOpening={needsOpeningForBatch}
                  openingVideos={openingVideos.data}
                  openingVideosLoading={openingVideos.isPending}
                  openingVideosError={openingVideos.isError}
                  onRefetchOpeningVideos={() => void openingVideos.refetch()}
                  savedOpeningId={savedOpeningId}
                  temporaryOpening={temporaryOpening}
                  openingClip={openingClip}
                  openingDirty={openingDirty}
                  onOpeningDirtyChange={setOpeningDirty}
                  onOpeningRepaired={selectRepairedOpening}
                  onSelectSavedOpening={(id) => {
                    setSavedOpeningId(id);
                    setTemporaryOpening(undefined);
                    setIssues([]);
                  }}
                  onImportOpening={(files) =>
                    void run(() => importOpening(files))
                  }
                  onStoreTemporaryOpening={
                    temporaryOpening &&
                    openingClip &&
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
                  landscapeAvatar={
                    !portraitOpeningTemplate &&
                    avatarTemplate?.config.aspectRatio === "16:9"
                  }
                  framingRequired={chooseOpeningFit}
                  openingFit={openingFit}
                  previewFit={
                    chooseOpeningFit
                      ? (openingFit ?? "contain")
                      : (portraitOpeningTemplate ?? avatarTemplate)?.config
                            .design === "short-tour"
                        ? "cover"
                        : "contain"
                  }
                  onOpeningFit={(fit) =>
                    openingClip &&
                    setOpeningFraming({ id: openingClip.id, fit })
                  }
                  onRetryLayout={
                    portraitOpeningTemplate && openingLayout.isError
                      ? () => void openingLayout.refetch()
                      : undefined
                  }
                  equationText={`${propertyIds.length} 套房源 × ${templateIds.length} 搭配 = ${pairs.length} 条视频`}
                />
              </>
            )}

            {/* Step 4 & Step 5：生成前统一核对台 / AI 渲染剧场 / 成片放映厅（全画布直接渲染，无弹窗！） */}
            {(wizardStep === 4 || wizardStep === 5) && (
              <section className="wizard-canvas-step flagship-glass">
                <div className="wizard-step-header">
                  <div>
                    <h2>
                      {wizardStep === 4
                        ? "审阅讲房文稿与封面 · 确认后开始合成"
                        : row?.phase === "done" || row?.phase === "archived"
                          ? "成片试映厅"
                          : "正在为你合成讲房短片"}
                    </h2>
                    <p className="muted">
                      {wizardStep === 4
                        ? "右侧真机预演舱实时呈现封面排版，核对标题与口播字数合适后点击开始制作。"
                        : "本机引擎自动完成配音对齐、运镜与归档，成片可直接一键发至微信视频号。"}
                    </p>
                  </div>
                  <Space wrap>
                    {fromPublish && (
                      <Button
                        data-diag="ui.PanoramaStudio.返回作品与发布"
                        icon={<ArrowLeft size={14} />}
                        onClick={() => navigate("/publish?tab=production")}
                      >
                        返回作品与发布
                      </Button>
                    )}
                    <Button
                      data-diag="ui.PanoramaStudio.新建下一批视频"
                      icon={<Plus size={14} />}
                      onClick={startNewWizard}
                    >
                      新建下一批视频
                    </Button>
                  </Space>
                </div>

                {row ? (
                  <FactoryTaskDetail
                    row={row}
                    reviewPriceLoading={pricing.isFetching}
                    reviewCost={row.draft?.sample || row.sample ? 0 : unitPrice}
                    onBack={() => backToSetup(3)}
                    onRefreshPrice={() => void pricing.refetch()}
                    reviewing={row.phase === "review"}
                    segments={segments}
                    scenes={scenes}
                    coverTitle={coverTitle}
                    coverReason={coverReason}
                    reviewRate={edits?.reviewRate}
                    onReviewRate={(rate) => {
                      const draft = row.draft;
                      if (!draft) return;
                      const unchanged =
                        rate === "auto"
                          ? draft.automaticNarration?.matched
                          : rate === draft.config.rate;
                      setEdits((current) => ({
                        ...current,
                        draft: current?.draft || draft,
                        segments: current?.segments || draft.segments,
                        scenes: current?.scenes || draft.scenes,
                        reviewRate: unchanged ? undefined : rate,
                      }));
                    }}
                    reviewVoiceVolume={
                      edits?.voiceVolume ?? row.draft?.config.voiceVolume ?? 100
                    }
                    onReviewVoiceVolume={(nextVol) => {
                      const draft = row.draft;
                      if (!draft) return;
                      const orig = draft.config.voiceVolume ?? 100;
                      setEdits((current) => ({
                        ...current,
                        draft: current?.draft || draft,
                        segments: current?.segments || draft.segments,
                        scenes: current?.scenes || draft.scenes,
                        voiceVolume: nextVol === orig ? undefined : nextVol,
                      }));
                    }}
                    reviewBackgroundMusic={
                      edits?.backgroundMusic === null
                        ? null
                        : (edits?.backgroundMusic ??
                          row.draft?.config.backgroundMusic ??
                          null)
                    }
                    onReviewBackgroundMusic={(nextMusic) => {
                      const draft = row.draft;
                      if (!draft) return;
                      const orig = draft.config.backgroundMusic ?? null;
                      const same =
                        JSON.stringify(nextMusic ?? null) ===
                        JSON.stringify(orig);
                      setEdits((current) => ({
                        ...current,
                        draft: current?.draft || draft,
                        segments: current?.segments || draft.segments,
                        scenes: current?.scenes || draft.scenes,
                        backgroundMusic: same ? undefined : nextMusic,
                      }));
                    }}
                    dirty={dirty}
                    busy={busy}
                    regenerating={regenerating}
                    batchRows={batchRowsForCanvas}
                    hasNextReview={hasNextReview}
                    onRegenerateScript={() => void run(regenerateScript)}
                    onSelectTask={openTaskInCanvas}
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
                        segments: (current?.segments || draft.segments).map(
                          (s) => (s.id === id ? { ...s, text } : s),
                        ),
                        scenes: current?.scenes || draft.scenes,
                      }));
                    }}
                    onCamera={(id, camera) => {
                      if (!row.draft) return;
                      const draft = row.draft;
                      setEdits((current) => ({
                        ...current,
                        draft: current?.draft || draft,
                        segments: current?.segments || draft.segments,
                        scenes: (current?.scenes || draft.scenes).map(
                          (scene) =>
                            scene.id === id ? { ...scene, ...camera } : scene,
                        ),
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
                        ...(usesListingCoverRows(draft.templateSnapshot) && { coverTitle, coverReason }),
                        ...changes,
                      }));
                    }}
                    onSave={() =>
                      void run(async () => {
                        await save();
                        await refresh();
                        void message.success("核对修改已保存");
                      })
                    }
                    onConfirm={() => void run(confirmNext)}
                    onAct={(action) => {
                      if (action === "copy") {
                        setRemake((current) =>
                          current?.sourceId === row.id
                            ? current
                            : {
                                sourceId: row.id,
                                requestId: crypto.randomUUID(),
                              },
                        );
                        return;
                      }
                      if (action === "withdraw") {
                        void run(async () => {
                          if (await act(action, [row])) setWizardStep(4);
                        });
                        return;
                      }
                      bulk(action, [row], actionLabels[action] || action);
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
                    action={
                      <Button
                        data-diag="ui.PanoramaStudio.重试"
                        onClick={() => void detail.refetch()}
                      >
                        重试
                      </Button>
                    }
                  />
                ) : (
                  <div className="wizard-loading-box">
                    <p className="muted">正在读取任务详情…</p>
                  </div>
                )}
              </section>
            )}

            {/* 底部常驻粘性推进栏（Steps 1–3） */}
            {wizardStep <= 3 && (
              <div className="wizard-sticky-footer">
                <div className="wizard-footer-summary">
                  {wizardStep === 1 && (
                    <span>
                      已选 <strong>{propertyIds.length}</strong> 套房源
                      {propertyIds.length === 0 && " · 请先点击上方房源卡片"}
                    </span>
                  )}
                  {wizardStep === 2 && (
                    <span>
                      取景进度：
                      <strong>
                        {selectedPropertyCount} / {shotProperties.length}
                      </strong>{" "}
                      套已达 {step2MinShots} 幕
                      {step2MaxShots > step2MinShots &&
                        selectedPropertyCount === shotProperties.length &&
                        `（可下一步，或继续加选至 ${step2MaxShots} 幕）`}
                    </span>
                  )}
                  {wizardStep === 3 && (
                    <div className="wizard-footer-meta">
                      <span>
                        本次将制作 <strong>{pairs.length}</strong> 条房源短片
                      </span>
                      {step3Blockers.length > 0 ? (
                        <span className="wizard-footer-blocker">
                          {step3Blockers[0]}
                        </span>
                      ) : (
                        <span className="wizard-footer-free-note">
                          {hasTrimmedShotsForActiveTemplate && !defaultTour
                            ? `当前风格固定采用前 ${activeShotLimits.maxShots} 幕画面合成（草稿保留全部已选） · `
                            : ""}
                          此步仅免费生成文字初稿，下一步确认无误后才预扣积分
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <Space>
                  {wizardStep > 1 && (
                    <Button
                      data-diag="ui.PanoramaStudio.上一步"
                      size="large"
                      disabled={busy}
                      icon={<ArrowLeft size={15} />}
                      onClick={() =>
                        setWizardStep((s) => Math.max(1, s - 1) as WizardStep)
                      }
                    >
                      上一步
                    </Button>
                  )}
                  {wizardStep === 1 && (
                    <Button
                      type="primary"
                      size="large"
                      disabled={!propertyIds.length}
                      onClick={() => setWizardStep(2)}
                    >
                      下一步：实景取景 <ArrowRight size={15} />
                    </Button>
                  )}
                  {wizardStep === 2 && (
                    <Button
                      type="primary"
                      size="large"
                      disabled={
                        !shotProperties.length ||
                        selectedPropertyCount !== shotProperties.length
                      }
                      onClick={() => setWizardStep(3)}
                    >
                      下一步：声画定调 <ArrowRight size={15} />
                    </Button>
                  )}
                  {wizardStep === 3 && (
                    <Button
                      type="primary"
                      size="large"
                      loading={busy && !!submission.current}
                      disabled={
                        busy || step3Blockers.length > 0 || !catalog.data
                      }
                      onClick={() => void run(create)}
                    >
                      {editingSetup
                        ? "应用配置并返回审阅"
                        : `免费生成 ${pairs.length} 条文稿，进入审阅`}{" "}
                      <ArrowRight size={15} />
                    </Button>
                  )}
                </Space>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
