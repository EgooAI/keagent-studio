import { expect, test, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { createInitialWorkspace } from "../../packages/api-client/src/fixtures";
import type {
  BeikeDetailResult,
  BeikeSearchResult,
} from "../../packages/shared-types/src/beike";

async function fixture(
  page: Page,
  large = false,
  withRoomFixture = false,
  withBundles = false,
  cachedBundles = false,
) {
  const catalog = JSON.parse(
    readFileSync("services/cloud/video_templates_legacy.json", "utf8"),
  );
  await page.addInitScript(
    ({
      workspace,
      catalog,
      large,
      withRoomFixture,
      withBundles,
      cachedBundles,
    }) => {
      const property = {
        id: "panorama-cc0-sample",
        propertyNumber: "TEST-PANORAMA-001",
        title: "内置测试房源 · 全景素材",
        community: "内置全景测试样例",
        city: "测试素材",
        district: "独立场景",
        priceCents: 0,
        areaSqm: 0,
        layout: "",
        description: "两个独立 CC0 场景，不代表同一套或真实在售房源。",
        sellingPoints: [],
        image: "/media/panoramas/lebombo.jpg",
        images: [
          "/media/panoramas/lebombo.jpg",
          "/media/panoramas/hotel_room.jpg",
        ],
        videoCount: 0,
        importStatus: "ready" as const,
        lastVerifiedAt: "",
        sample: true,
      };
      workspace.properties = [
        property,
        {
          ...property,
          id: "user-property",
          title: "本人房源联调测试",
          city: "北京市",
          propertyNumber: "101140860601",
          sample: false,
          layout: "2室1厅",
          areaSqm: 95,
          details: { orientation: "南" },
        },
      ];
      if (withRoomFixture) {
        const source = catalog[0];
        catalog.push({
          ...source,
          id: "uploaded-opening-tour",
          name: "经纪人开场测试模板",
          production: {
            ...source.production,
            config: {
              ...source.production.config,
              videoMode: "avatar",
              design: "short-tour",
            },
            opening: { prompt: "自然中景", location: { source: "property" } },
          },
        });
      }
      if (large) {
        const first = workspace.properties[1];
        workspace.properties = Array.from({ length: 1000 }, (_, i) => ({
          ...first,
          id: "batch-property-" + i,
          importStatus: i === 902 ? "incomplete" : "ready",
          title: "测试房源 " + (i + 1),
          propertyNumber: "SH" + (100 + i),
          layout: i % 2 ? "3室2厅" : "2室1厅",
          areaSqm: i === 901 ? 90 : 80,
          priceCents: i >= 900 ? 500_000_000 : 400_000_000,
        }));
        const template = catalog[0];
        catalog.push(
          ...Array.from({ length: 100 - catalog.length }, (_, i) => ({
            ...template,
            id: "test-template-" + i,
            name: "测试模板 " + (i + 1),
          })),
        );
      }
      let finishCatalog: () => void = () => {};
      const catalogReady = new Promise<void>((resolve) => {
        finishCatalog = resolve;
      });
      const state = {
        finishCatalog,
        workspace,
        catalog,
        aiConfigured: false,
        beikeResult: undefined as BeikeSearchResult | undefined,
        beikeDetail: undefined as BeikeDetailResult | undefined,
        beikeBrowserDetail: undefined as BeikeDetailResult | undefined,
        beikeLoggedIn:
          JSON.parse(sessionStorage.getItem("test-beike-record") || "null")
            ?.loggedIn ?? true,
        beikeVrUrl: "",
        beikeVrError: "",
        beikeVrWait: undefined as Promise<void> | undefined,
        failNextPropertyNumber: "",
        vrFragments: [] as { index: number; face: string; url: string }[],
        failNextVrImport: false,
        imageProgress: {},
        vrJobs: {} as Record<
          string,
          { phase: string; completed: number; total: number; error?: string }
        >,
        vrDownloadWait: undefined as Promise<void> | undefined,
        spatialImports: new Set<string>(),
        publicVoices: [
          { id: "public-zh", name: "公共讲解音色", language: "zh-CN" },
        ],
        voiceCloneEnabled: false,
        creditPricing: { version: "v1", prices: { video_produce: 180 } } as
          { version: string; prices: Record<string, number> } | undefined,
        calls: [] as { method: string; input: any }[],
        retiredParts: [] as string[],
        rows: [] as any[],
        batches: [] as { id: string; createdAt: string; count: number }[],
        propertyMaterials: {} as Record<
          string,
          { scenes: any[]; references: any[] }
        >,
        openingVideos: JSON.parse(
          sessionStorage.getItem("opening-videos") || "[]",
        ),
      };
      const mixParts = (["edit", "cover", "script"] as const).flatMap((kind) =>
        (kind === "script" ? [0, 1, 2, 3, 4] : [0, 1]).map((i) => ({
          id: kind + i,
          version: "1.0.0",
          name: {
            edit: ["短视频带看", "经纪人开场"],
            cover: ["醒目大标题", "品牌信息栏"],
            script: [
              "短视频带看口播",
              "逐室讲解",
              "经纪人随口聊",
              "聊聊业主为什么卖",
              "帮买家拿个主意",
            ],
          }[kind][i],
          kind,
          available: true,
          ...(kind === "edit"
            ? {
                config: {
                  ...catalog[0].production.config,
                  aspectRatio: "9:16",
                  design: "short-tour",
                  videoMode: i ? "avatar" : "voiceover",
                },
              }
            : {}),
          ...(kind === "cover"
            ? {
                cover: {
                  kind,
                  design: i ? "standard" : "short-tour",
                  brandColor: "#FFD447",
                  imageSource: i ? "last" : "listing-frame",
                  titleSource: "opening",
                  showFacts: !i,
                },
              }
            : {}),
          ...(kind === "script"
            ? { language: "zh-CN", narration: i >= 2 }
            : {}),
        })),
      );
      const ref = (id: string) => {
        const { version, name } = mixParts.find((p) => p.id === id)!;
        return { id, name, version };
      };
      const recommended = [0, 1].map((i) => ({
        id: "bundle-" + i,
        name: i ? "短视频带看 · 经纪人开场" : "短视频带看",
        version: "1.0.0",
        parts: {
          edit: ref("edit" + i),
          cover: ref("cover0"),
          script: ref(i ? "script2" : "script0"),
        },
      }));
      const tourIds = [
        "standard-tour",
        "short-tour-vision-v1-1",
        "short-tour-avatar",
        "uploaded-opening-tour",
        "spatial-tour-avatar",
      ];
      const packs = tourIds.flatMap((id) => {
        const t = catalog.find((item: any) => item.id === id);
        if (!t) return [];
        const opening = t.production.config.videoMode === "avatar";
        return [
          {
            id: "fc-" + id,
            name: t.name,
            version: t.version,
            kind: "pack",
            schema: {
              canvas: { width_px: 1080, height_px: 1920 },
              recommended_items: 6,
              parts: {
                cover: "cover.yaml",
                ...(opening && { opening: "opening.yaml" }),
              },
              cover_source: { mode: "timeline_frame", at_ms: 0 },
            },
          },
        ];
      });
      Object.assign(window, {
        factorySettingsTest: state,
        desktop: {
          platform: "win32",
          mode: "test",
          request: async (method: string, args: any[] = []) => {
            if (method === "session")
              return {
                userId: "test-owner",
                sessionId: "test-session",
                name: "联调测试",
                email: "fixture@example.test",
                role: "user",
              };
            if (method === "panorama.completed-outputs")
              return [
                {
                  taskId: "local-only",
                  revision: 1,
                  propertyId: "user-property",
                },
                { taskId: "shared", revision: 1, propertyId: "user-property" },
              ];
            if (method === "artifact.list")
              return {
                ok: true,
                data: {
                  items: [
                    {
                      id: "shared-artifact",
                      source: {
                        producer: "panorama",
                        taskId: "shared",
                        revision: 1,
                      },
                      content: { property: { id: "user-property" } },
                    },
                  ],
                  total: 1,
                },
              };
            if (method === "douyin.cloud" && args[0] === "records/list") {
              const items = args[1].offset
                ? [{ artifactId: "shared-artifact", state: "accepted" }]
                : [{ artifactId: "shared-artifact", state: "failed" }];
              return { ok: true, data: { items, total: 2 } };
            }
            if (method === "getWorkspace")
              return structuredClone(state.workspace);
            if (method === "credits.pricing" && state.creditPricing)
              return { ok: true, data: state.creditPricing };
            if (
              method === "credits.activity" &&
              state.rows.some((r) => r.billingEstimate)
            )
              return {
                ok: true,
                data: { items: [], totalSpent: 0, hasMore: false },
              };
            if (method === "voice.list")
              return {
                voices: [],
                publicVoices: state.publicVoices,
                cloneEnabled: state.voiceCloneEnabled,
                cloudEnabled: true,
              };
            if (method === "panorama.capabilities")
              return {
                templates: state.catalog.map((t: any) => ({
                  ...t,
                  opening: t.production.config.openingTemplate,
                  scene: t.production.config.sceneTemplate,
                  closing: t.production.config.closingTemplate,
                })),
                defaultConfig: {
                  templateId: "standard-tour",
                  ttsProvider: "bailian",
                  voice: "",

                  scriptProvider: "template",
                  ...catalog[0].production.config,
                },
                ffmpeg: true,
                ffprobe: true,
                managedVoices: true,
                bailianTts: true,
                ai: state.aiConfigured,
                beike: false,
                voices: [],
              };
            if (method === "panorama.state")
              return {
                drafts: [],
                jobs: [],
                properties: [],
                templates: [],
                imageTasks: [],
              };
            if (method === "panorama.property-image-progress")
              return structuredClone(state.imageProgress);
            if (method === "panorama.property-vr-status")
              return state.vrJobs[args[0].propertyId] ?? null;
            if (method === "panorama.source-restore") {
              await (state as { materialReadWait?: Promise<void> })
                .materialReadWait;
              const propId = args[0]?.propertyId;
              const custom = (state.propertyMaterials ??= {})[propId];
              return {
                vrFragments: state.vrFragments,
                scenes:
                  custom?.scenes ??
                  (state.spatialImports.has(propId)
                    ? [
                        {
                          id: "vr-0",
                          room: "VR 客厅",
                          category: "panorama",
                          url: "/media/interior-1.jpg",
                        },
                      ]
                    : []),
                references: custom?.references ?? [],
              };
            }
            state.calls.push({ method, input: args[0] });
            const beikeReady = !!(state.beikeResult || state.beikeDetail);
            if (method === "beikeCli.status")
              return {
                available: beikeReady,
                configured: beikeReady,
                reason: beikeReady ? "ready" : "not_configured",
              };
            if (method === "beikeCli.search") return state.beikeResult;
            if (method === "beikeCli.detail") return state.beikeDetail;
            if (method === "beikeBrowser.detail") {
              if (args[0]?.loginFirst) state.beikeLoggedIn = true;
              if (!state.beikeLoggedIn) return { requiresLogin: true };
            }
            if (method === "beikeBrowser.vr") {
              await state.beikeVrWait;
              if (state.beikeVrError) throw new Error(state.beikeVrError);
              if (!state.beikeVrUrl)
                throw new Error("贝壳详情页显示该房源暂无 VR 看房。");
              return state.beikeVrUrl;
            }
            if (method === "beikeBrowser.detail")
              return (
                state.beikeBrowserDetail ?? {
                  city: args[0].city,
                  houses: [],
                  returned: 0,
                  browserLookup: "absent",
                }
              );
            if (method === "beikeBrowser.record")
              return JSON.parse(
                sessionStorage.getItem("test-beike-record") || "null",
              );
            if (method === "beikeBrowser.login") state.beikeLoggedIn = true;
            if (
              method === "beikeBrowser.login" ||
              method === "beikeBrowser.check"
            ) {
              const record = {
                loggedIn: state.beikeLoggedIn,
                accountName: state.beikeLoggedIn ? "13****89" : null,
                checkedAt: "2026-11-28T09:00:00.000Z",
              };
              sessionStorage.setItem(
                "test-beike-record",
                JSON.stringify(record),
              );
              return record;
            }
            const input = args[0] || {};
            if (method === "createProperty") {
              if (
                state.failNextPropertyNumber &&
                input.propertyNumber === state.failNextPropertyNumber
              ) {
                state.failNextPropertyNumber = "";
                throw new Error("模拟保存失败");
              }
              const saved = {
                ...property,
                ...input,
                id: beikeReady
                  ? "beike-" + input.propertyNumber
                  : "new-property",
                importStatus: "incomplete",
                sample: false,
              };
              workspace.properties.push(saved);
              return structuredClone(saved);
            }
            if (method === "updateProperty") {
              const saved = workspace.properties.find((p) => p.id === args[0])!;
              return structuredClone(Object.assign(saved, args[1]));
            }
            if (method === "panorama.property-beike-images")
              return Object.fromEntries(
                ["floorplan", "interior", "community"].map((group) => [
                  group,
                  {
                    found: input[group].length,
                    saved: input[group].length,
                    failed: 0,
                  },
                ]),
              );
            if (method === "panorama.property-floorplans")
              return { found: 1, added: 1 };
            if (method === "panorama.property-vr-import") {
              const saved = workspace.properties.find(
                (p) => p.id === input.propertyId,
              );
              if (
                !/^https:\/\/(realsee\.cn|open\.realsee\.com)\//.test(
                  saved?.details?.vrUrl ?? "",
                )
              )
                throw new Error("不支持的 VR 链接");
              if (input.background) {
                const id = input.propertyId;
                if (state.failNextVrImport) {
                  state.failNextVrImport = false;
                  if (saved) saved.importStatus = "import_failed";
                  return (state.vrJobs[id] = {
                    phase: "failed",
                    completed: 0,
                    total: 0,
                    error: "模拟导入超时",
                  });
                }
                state.vrJobs[id] = {
                  phase: "downloading",
                  completed: 1,
                  total: 5,
                };
                void Promise.resolve(state.vrDownloadWait).then(() => {
                  state.spatialImports.add(id);
                  if (saved) saved.importStatus = "ready";
                  state.vrJobs[id] = {
                    phase: "succeeded",
                    completed: 1,
                    total: 1,
                  };
                });
                return state.vrJobs[id];
              }
              if (state.failNextVrImport) {
                state.failNextVrImport = false;
                throw new Error("模拟导入超时");
              }
              state.spatialImports.add(input.propertyId);
              return { count: 1 };
            }
            if (method === "panorama.opening-clip-health") return null;
            if (method === "panorama.opening-clip-layout")
              return { landscape: false };
            if (method === "panorama.opening-clip-layout")
              return { landscape: false };
            if (method === "panorama.opening-clip-get")
              return (
                state.openingVideos.find(
                  (clip: { id: string }) => clip.id === input.id,
                ) ??
                JSON.parse(
                  sessionStorage.getItem("opening-asset-" + input.id) || "null",
                )
              );
            if (method === "panorama.opening-clip-import") {
              const index = state.openingVideos.length + 1;
              const clip = {
                id: (input?.saveToLibrary ? String(index) : "a").repeat(64),
                name: input?.saveToLibrary
                  ? `保存的开场${index}.mp4`
                  : "临时开场.mp4",
                duration: 3,
                url: "/media/test-opening.mp4",
              };
              sessionStorage.setItem(
                "opening-asset-" + clip.id,
                JSON.stringify(clip),
              );
              if (input?.saveToLibrary) {
                state.openingVideos.push(clip);
                sessionStorage.setItem(
                  "opening-videos",
                  JSON.stringify(state.openingVideos),
                );
              }
              return clip;
            }
            if (method === "panorama.preview-opening-transition")
              return {
                url: sessionStorage.getItem("fixture-preview-stems")
                  ? "/media/preview-stems.wav"
                  : "/media/transition-fixture.mp3",
                liveMix: Boolean(
                  sessionStorage.getItem("fixture-preview-stems") &&
                  input.liveMix,
                ),
                rate:
                  typeof input.reviewRate === "number"
                    ? input.reviewRate
                    : 1.35,
                openingDuration: input.openingId ? 3 : 0,
              };
            if (method === "panorama.opening-captions")
              return JSON.parse(
                sessionStorage.getItem("captions-" + input.id) ||
                  '[{"start":0.8,"end":2,"text":"今天看房"}]',
              );
            if (method === "panorama.opening-captions-save") {
              const captions = input.texts.map((text: string, i: number) => ({
                ...input.previous[i],
                text,
              }));
              sessionStorage.setItem(
                "captions-" + input.id,
                JSON.stringify(captions),
              );
              return captions;
            }
            if (method === "panorama.opening-videos")
              return state.openingVideos;
            if (method === "panorama.music-categories")
              return JSON.parse(
                sessionStorage.getItem("fixture-categories") ?? "[]",
              );
            if (method === "panorama.music-category-change") {
              const cats: string[] = JSON.parse(
                sessionStorage.getItem("fixture-categories") ?? "[]",
              );
              sessionStorage.setItem(
                "fixture-categories",
                JSON.stringify([
                  ...cats.filter((c) => c !== input.previous),
                  ...(input.name ? [input.name] : []),
                ]),
              );
              return null;
            }
            if (method.startsWith("panorama.music-")) {
              const tracks = JSON.parse(
                sessionStorage.getItem("music-tracks") || "[]",
              );
              const url = "/media/bgm-test.mp3";
              if (method === "panorama.music-tracks") {
                return [
                  {
                    id: "warm-v1",
                    name: "暖意",
                    duration: 45.2,
                    builtin: true,
                    url,
                  },
                  {
                    id: "bright-v1",
                    name: "晴日",
                    duration: 34.3,
                    builtin: true,
                    url,
                  },
                  {
                    id: "calm-v1",
                    name: "静庭",
                    duration: 53.3,
                    builtin: true,
                    url,
                  },
                  ...tracks,
                ];
              }
              const track = {
                id: "a".repeat(64) + ".mp3",
                name: "我的试听",
                category: input?.category,
                duration: 45.2,
                url,
              };
              const next =
                method === "panorama.music-import"
                  ? [track]
                  : method === "panorama.music-remove"
                    ? tracks.filter(
                        (track: { id: string }) => track.id !== input.id,
                      )
                    : tracks.map((track: { id: string }) =>
                        track.id === input.id
                          ? { ...track, name: input.name }
                          : track,
                      );
              sessionStorage.setItem("music-tracks", JSON.stringify(next));
              return method === "panorama.music-import"
                ? { imported: [track], skipped: 0, failed: [] }
                : track;
            }
            if (method === "panorama.property-import") {
              const propId = input.propertyId;
              const kind = input.kind ?? "panorama";
              const store = ((state.propertyMaterials ??= {})[propId] ??= {
                scenes: state.spatialImports.has(propId)
                  ? [
                      {
                        id: "vr-0",
                        room: "VR 客厅",
                        category: "panorama",
                        url: "/media/interior-1.jpg",
                      },
                    ]
                  : [],
                references: [],
              });
              const seq = store.scenes.length + store.references.length + 1;
              if (kind === "panorama") {
                store.scenes.push({
                  id: `pano-${seq}`,
                  room: `全景房间 ${seq}`,
                  description: "",
                  category: "panorama",
                  url: "/media/interior-1.jpg",
                });
              } else {
                const category = kind === "still" ? "photo" : "floorplan";
                store.references.push({
                  id: `ref-${seq}`,
                  room:
                    category === "floorplan"
                      ? `三室户型图 ${seq}`
                      : `小区实拍 ${seq}`,
                  description: "",
                  category,
                  url: "/media/interior-2.jpg",
                });
              }
              return {
                count: store.scenes.length + store.references.length,
              };
            }
            if (method === "panorama.property-material-update") {
              const store = (state.propertyMaterials ??= {})[input.propertyId];
              if (!store) throw new Error("未找到该房源素材");
              let updated: any;
              store.scenes = store.scenes.map((item: any) => {
                if (item.id !== input.id) return item;
                updated = {
                  ...item,
                  ...(input.room !== undefined ? { room: input.room } : {}),
                  ...(input.description !== undefined
                    ? { description: input.description }
                    : {}),
                };
                return updated;
              });
              store.references = store.references.map((item: any) => {
                if (item.id !== input.id) return item;
                updated = {
                  ...item,
                  ...(input.room !== undefined ? { room: input.room } : {}),
                  ...(input.description !== undefined
                    ? { description: input.description }
                    : {}),
                  ...(input.category !== undefined
                    ? { category: input.category }
                    : {}),
                };
                return updated;
              });
              if (!updated) throw new Error("未找到该房源素材");
              return { item: updated };
            }
            if (method === "panorama.property-material-remove") {
              const store = (state.propertyMaterials ??= {})[input.propertyId];
              if (!store) throw new Error("未找到该房源素材");
              store.scenes = store.scenes.filter(
                (item: any) => item.id !== input.id,
              );
              store.references = store.references.filter(
                (item: any) => item.id !== input.id,
              );
              return {
                removedId: input.id,
                empty:
                  store.scenes.length === 0 && store.references.length === 0,
              };
            }
            if (method === "panorama.opening-video-rename") {
              state.openingVideos = state.openingVideos.map((clip: any) =>
                clip.id === input.id ? { ...clip, name: input.name } : clip,
              );
              sessionStorage.setItem(
                "opening-videos",
                JSON.stringify(state.openingVideos),
              );
              return null;
            }
            if (method === "panorama.opening-video-remove") {
              state.openingVideos = state.openingVideos.filter(
                (clip: any) => clip.id !== input.id,
              );
              sessionStorage.setItem(
                "opening-videos",
                JSON.stringify(state.openingVideos),
              );
              return null;
            }
            if (method === "panorama.framecraft-selection-schema")
              return {
                canvas: { width_px: 1920, height_px: 1080 },
                recommended_items: null,
                ...JSON.parse(sessionStorage.getItem("fixture-selection-schemas") || "{}")[input.packageId],
              };
            if (method === "panorama.framecraft-canvas")
              return { width_px: 1920, height_px: 1080 };
            if (
              method === "panorama.framecraft-pick-cover" ||
              method === "panorama.framecraft-restore-cover"
            )
              return {
                path: "fixture/cover.jpg",
                name: "客厅底图.jpg",
                url: "/media/interior-1.jpg",
              };
            if (method === "panorama.framecraft-preview")
              return { coverUrl: "/media/interior-1.jpg" };
            if (method === "panorama.framecraft-attached-samples")
              return input.packageId === "fc-upload"
                ? {
                    coverUrl: "/media/interior-3.jpg",
                    videoUrl: "/media/demo-property.mp4",
                  }
                : {};
            if (method === "panorama.framecraft-samples")
              return {
                videoUrl: "/media/demo-property.mp4",
                captionUrl:
                  input.packageId === "fc-auto"
                    ? "/media/interior-2.jpg"
                    : null,
              };
            if (method === "panorama.factory-catalog") {
              if (input?.cachedOnly && !cachedBundles) return null;
              if (cachedBundles && !input?.cachedOnly) await catalogReady;
              return {
                framecraftPackages: JSON.parse(
                  sessionStorage.getItem("fixture-framecraft-packages") ??
                    JSON.stringify(
                      cachedBundles
                        ? input?.cachedOnly
                          ? [packs[1]]
                          : [{ ...packs[0], name: "门店新搭配" }]
                        : packs,
                    ),
                ),
                ...(withBundles
                  ? {
                      library: {
                        recommended:
                          cachedBundles && !input?.cachedOnly
                            ? [{ ...recommended[1], name: "门店新搭配" }]
                            : recommended,
                        parts: mixParts.map((part) => ({
                          ...part,
                          available: !state.retiredParts.includes(part.id),
                        })),
                        personal: JSON.parse(
                          sessionStorage.getItem("saved-mixes") || "[]",
                        ),
                      },
                    }
                  : {}),
                templates: state.catalog.map((t: any) => ({
                  ...t,
                  config: t.production.config,
                  opening: t.production.opening ? "minimax" : undefined,
                })),
                ffmpeg: true,
                ffprobe: true,
                managedVoices: true,
                voices: [],
              };
            }
            if (method === "panorama.factory-save-mix") {
              const saved = {
                id: "mine-1",
                name: input.name,
                version: "1.0.0",
                backgroundMusic: input.backgroundMusic,
                parts: Object.fromEntries(
                  Object.entries(input.parts).map(([k, v]) => [
                    k,
                    ref((v as { id: string }).id),
                  ]),
                ),
              };
              sessionStorage.setItem("saved-mixes", JSON.stringify([saved]));
              return saved;
            }
            if (method === "panorama.factory-cover-image")
              return input.last
                ? "/media/interior-2.jpg"
                : "/media/interior-1.jpg";
            if (method === "panorama.factory-properties") {
              const matched = state.workspace.properties.filter(
                (p) =>
                  (input.exactNumber === undefined ||
                    (!!input.exactNumber &&
                      p.propertyNumber === input.exactNumber)) &&
                  (input.material !== "ready" ||
                    p.importStatus === "ready" ||
                    p.sample) &&
                  (!input.search ||
                    [p.title, p.community, p.propertyNumber].some((v) =>
                      v?.includes(input.search),
                    )) &&
                  (!input.district || p.district === input.district) &&
                  (!input.community || p.community === input.community) &&
                  (!input.layouts || input.layouts.includes(p.layout)) &&
                  (input.minPrice == null ||
                    p.priceCents / 1_000_000 >= input.minPrice) &&
                  (input.maxPrice == null ||
                    p.priceCents / 1_000_000 <= input.maxPrice) &&
                  (input.minArea == null || p.areaSqm >= input.minArea) &&
                  (input.maxArea == null || p.areaSqm <= input.maxArea) &&
                  (!input.selectedIds || input.selectedIds.includes(p.id)),
              );
              if (input.all)
                return {
                  rows: matched
                    .filter((p) => p.importStatus === "ready")
                    .map(({ id, title, propertyNumber }) => ({
                      id,
                      title,
                      propertyNumber,
                    })),
                };
              const offset = ((input.page || 1) - 1) * 20;
              return {
                rows: matched.slice(offset, offset + 20),
                total: matched.length,
                page: input.page || 1,
                districts: ["独立场景"],
                defaults: state.workspace.profile.defaults,
              };
            }
            if (method === "panorama.factory-missing-floorplans")
              return input.propertyIds.filter((id: string) => id === "user-property");
            if (method === "panorama.factory-list") {
              const activePhases = [
                "pending",
                "preparing",
                "queued",
                "running",
              ];
              const groups: Record<string, string[]> = {
                actionable: [
                  ...activePhases,
                  "failed",
                  "archiveFailed",
                  "review",
                ],
                active_running: activePhases,
                preparing: ["pending", "preparing"],
                failed: ["failed", "archiveFailed"],
                done: ["done", "archived", "archiving"],
              };
              const rows = state.rows.filter(
                (row) =>
                  (!input.batchId || row.batchId === input.batchId) &&
                  (!input.status ||
                    (groups[input.status] ?? [input.status]).includes(
                      row.phase,
                    )),
              );
              const page = input.page || 1;
              return {
                rows: rows.slice((page - 1) * 50, page * 50),
                total: rows.length,
                page,
                batches: state.batches,
                paused: false,
                interrupted: 0,
                focused: state.rows.find((row) => row.id === input.focusId),
                counts: {
                  all: state.rows.length,
                  queued: state.rows.filter((row) => row.phase === "queued")
                    .length,
                  review: state.rows.filter((row) => row.phase === "review")
                    .length,
                },
                nextReviewId: rows.find(
                  (row) => row.phase === "review" && row.id !== input.afterId,
                )?.id,
              };
            }
            if (method === "panorama.factory-review-shot") {
              const row = state.rows.find((r) => r.draft?.id === input.draftId);
              if (row?.config.cameraMode === "spatial")
                return {
                  points: [
                    { index: 0, position: [0, 0, 0] },
                    { index: 1, position: [2, 0, 3] },
                    { index: 2, position: [-3, 0, 2] },
                  ],
                  clips: [],
                };
              return {
                pano: {
                  kind: "equirect",
                  url:
                    (state as any).reviewPanorama ||
                    "/media/panoramas/hotel_room.jpg",
                },
              };
            }
            if (method === "panorama.factory-materials") {
              if ((state as any).materialError)
                throw new Error("素材读取失败，请重试");
              const views = (id: string) =>
                ["前方", "后方", "左侧", "右侧"].map((label, i) => ({
                  id: id + ":" + ["front", "back", "left", "right"][i],
                  label,
                  url: "/media/panoramas/hotel_room.jpg",
                }));
              if (input.stationId)
                return {
                  views: views(input.stationId),
                  ...(input.includeCube
                    ? {
                        pano: {
                          kind: "equirect",
                          url: "/media/panoramas/hotel_room.jpg",
                        },
                      }
                    : {}),
                };
              return {
                scenes: Array.from(
                  { length: (state as any).materialCount ?? 2 },
                  (_, i) => ({
                    id: `${input.propertyId}-scene-${i + 1}`,
                    room: `空间 ${i + 1}`,
                    views: views(`${input.propertyId}-scene-${i + 1}`),
                    url:
                      i % 2
                        ? "/media/panoramas/hotel_room.jpg"
                        : "/media/panoramas/lebombo.jpg",
                  }),
                ),
              };
            }
            if (method === "panorama.factory-shot-preview")
              return { url: "/media/panoramas/hotel_room.jpg" };
            if (
              method === "panorama.factory-download-shot" ||
              method === "panorama.factory-download-shots"
            )
              return { saved: true, count: input.shotIds?.length ?? 1 };
            if (method === "panorama.factory-create") {
              if (input.editReview) {
                const row = state.rows.find(
                  (r) => r.id === input.editReview.id,
                );
                const changed =
                  input.pairs[0].templateId !== row.draft.config.templateId;
                if (
                  changed &&
                  typeof input.editReview.replaceScript !== "boolean"
                )
                  return { requiresRegeneration: true, issues: [] };
                row.draft.config.templateId = input.pairs[0].templateId;
                if (input.pairs[0].templateId.startsWith("fc-")) {
                  row.draft.config.framecraftPackageId =
                    input.pairs[0].templateId;
                }
                row.draft.config.openingVideo = input.openingVideo;
                if (input.backgroundMusic) {
                  row.draft.config.backgroundMusic = input.backgroundMusic;
                } else {
                  delete row.draft.config.backgroundMusic;
                }
                row.config = row.draft.config;
                row.openingVideoUrl = input.openingVideo
                  ? "/media/test-opening.mp4"
                  : undefined;
                const edits = input.editReview.edits;
                if (edits?.texts)
                  row.draft.segments.forEach(
                    (segment: { text: string }, i: number) => {
                      segment.text = edits.texts[i];
                    },
                  );
                if (edits?.coverTitle !== undefined)
                  row.draft.config.coverTitle = edits.coverTitle;
                if (edits?.coverReason !== undefined)
                  row.draft.coverReason = edits.coverReason;
                if (changed && input.editReview.replaceScript)
                  row.draft.segments[0].text = "这是按新模板重写的口播。";
                row.revision = ++row.draft.revision;
                return { batchId: row.batchId, taskId: row.id, issues: [] };
              }
              state.rows = input.pairs.map((pair: any, i: number) => {
                const p = state.workspace.properties.find(
                  (item) => item.id === pair.propertyId,
                )!;
                const t =
                  state.catalog.find(
                    (item: any) => "fc-" + item.id === pair.templateId,
                  ) ??
                  state.catalog.find(
                    (item: any) => item.id === pair.templateId,
                  ) ??
                  state.catalog[0];
                const id = "review-" + i;
                const config = {
                  ...t.production.config,
                  ...(pair.templateId.startsWith("fc-") && {
                    framecraftPackageId: pair.templateId,
                  }),
                  templateId: pair.templateId,
                  ...(input.openingVideo &&
                    t.production.config.videoMode === "avatar" && {
                      rate: 1.43,
                      pace: {
                        baseCps: 3.08,
                        targetCps: 4.4,
                        speaker: "local-voice",
                      },
                    }),
                  ...input.renderOverrides,
                  ...pair.renderOverrides,
                  voice:
                    input.voiceId || state.workspace.profile.defaults.voiceId,
                  openingVideo: input.openingVideo,
                  openingFit: input.openingFit,
                  ...(input.backgroundMusic
                    ? { backgroundMusic: input.backgroundMusic }
                    : {}),
                };
                const draft = {
                  id,
                  ...(config.openingVideo && {
                    automaticNarration: {
                      rate: 1.43,
                      matched: config.rate === 1.43,
                    },
                  }),
                  property: p,
                  revision: 1,
                  config,
                  templateSnapshot: {
                    ...structuredClone(t),
                    ...(withBundles && input.mixes
                      ? {
                          cover: mixParts.find(
                            (part) =>
                              part.id ===
                              input.mixes.find(
                                (mix: any) => mix.id === pair.templateId,
                              ).parts.cover.id,
                          )?.cover,
                        }
                      : {}),
                  },
                  coverReason: pair.coverReason,
                  scenes: withRoomFixture
                    ? [
                        {
                          id: "room-1",
                          room: "客厅",
                          yaw: 0,
                          direction: 1,
                          url: "/media/interior-1.jpg",
                          ...(config.cameraMode === "spatial" && {
                            spatial: {
                              workId: "fixture-work",
                              panoIndex: 0,
                              targetPanoIndex: 1,
                              targets: [
                                { index: 1, label: "餐厅" },
                                { index: 2, label: "走廊" },
                              ],
                            },
                          }),
                        },
                      ]
                    : [],
                  segments:
                    input.openingVideo &&
                    config.videoMode === "avatar" &&
                    config.cameraMode !== "spatial"
                      ? [
                          {
                            id: "narration",
                            kind: "narration",
                            sceneId: "room-1",
                            text: "整篇房源口播。",
                          },
                        ]
                      : [
                          ...(input.openingVideo
                            ? []
                            : [
                                {
                                  id: "opening",
                                  kind: "opening",
                                  sceneId: withRoomFixture
                                    ? "room-1"
                                    : undefined,
                                  text: "请确认这条房源文案。",
                                },
                              ]),
                          ...(withRoomFixture
                            ? [
                                {
                                  id: "room-1",
                                  kind: "scene",
                                  sceneId: "room-1",
                                  text: "这里是朝南的客厅，午后的采光很好。",
                                },
                              ]
                            : []),
                        ],
                };
                return {
                  id,
                  revision: 1,
                  batchId: input.requestId,
                  setup: { sceneIds: input.sceneIdsByProperty[p.id] },
                  propertyTitle: p.title,
                  propertyNumber: p.propertyNumber,
                  templateName: t.name,
                  templateVersion: t.version,
                  phase: "review",
                  createdAt: new Date().toISOString(),
                  progress: 0,
                  config,
                  draft,
                  openingVideoUrl: input.openingVideo
                    ? "/media/test-opening.mp4"
                    : undefined,
                };
              });
              state.batches = [
                {
                  id: input.requestId,
                  createdAt: new Date().toISOString(),
                  count: state.rows.length,
                },
              ];
              return { batchId: input.requestId, issues: [] };
            }
            if (method === "panorama.factory-detail")
              return state.rows.find((row) => row.id === input.id);
            if (method === "panorama.factory-act")
              return input.rows.map(({ id }: { id: string }) => {
                if (input.action === "copy" && input.remake) {
                  const copy = structuredClone(
                    state.rows.find((row) => row.id === id),
                  );
                  Object.assign(copy, {
                    id: input.remake.requestId,
                    billingEstimate: input.remake.billingEstimate,
                    phase: "review",
                    job: undefined,
                    artifactId: undefined,
                    batchId: undefined,
                  });
                  state.rows.unshift(copy);
                  return { id, ok: true, createdId: copy.id };
                }
                state.rows.find((row) => row.id === id).phase = "queued";
                return { id, ok: true };
              });
            if (method === "panorama.save") {
              const row = state.rows.find((item) => item.id === input.id);
              row.revision++;
              row.draft = {
                ...row.draft,
                revision: row.revision,
                config: {
                  ...input.config,
                  ...(input.reviewRate !== undefined && {
                    rate:
                      input.reviewRate === "auto"
                        ? row.draft.automaticNarration.rate
                        : input.reviewRate,
                  }),
                },
                ...(input.coverReason !== undefined
                  ? { coverReason: input.coverReason }
                  : {}),
                segments: input.segments,
                scenes: input.scenes || row.draft.scenes,
              };
              row.config = row.draft.config;
              return row.draft;
            }
            throw new Error("Unexpected fixture method " + method);
          },
        },
      });
    },
    {
      workspace: createInitialWorkspace(),
      catalog,
      large,
      withRoomFixture,
      withBundles,
      cachedBundles,
    },
  );
}

test("视频工厂从选房进入导播，返回保留选择，取消后禁止继续", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/studio/create");
  const property = page.getByRole("button", { name: /房源号 101140860601/ });
  const next = page.getByRole("button", { name: "下一步：实景取景" });
  await expect(next).toBeDisabled();
  await property.click();
  await expect(property).toHaveAttribute("aria-pressed", "true");
  await next.click();
  await expect(
    page.getByRole("button", { name: "下一步：声画定调" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "上一步", exact: true }).click();
  await expect(property).toHaveAttribute("aria-pressed", "true");
  await property.click();
  await expect(next).toBeDisabled();
});

test("先显示本机推荐搭配，云端同步后替换已删除的搭配", async ({ page }) => {
  await fixture(page, false, false, true, true);
  await openConfig(page);
  const cached = bundle(page, "短视频带看");
  await expect(cached).toHaveClass(/is-selected/);
  await page.evaluate(() =>
    (window as any).factorySettingsTest.finishCatalog(),
  );
  await expect(page.getByText(/之前选中的成套模板已在云端下架/)).toBeVisible();
  await selectPack(page, "门店新搭配");
  await expect(cached).toHaveCount(0);
});

test("新版模板目录刷新保留默认选择，草稿恢复封面底图和横屏比例", async ({
  page,
}) => {
  await fixture(page, false, false, true);
  await page.addInitScript(() => {
    const key = "fixture-framecraft-packages";
    if (!sessionStorage.getItem(key))
      sessionStorage.setItem(
        key,
        JSON.stringify([
          { id: "fc-cover", name: "单独封面", kind: "cover", version: "1" },
          {
            id: "fc-wide",
            name: "横屏视频",
            kind: "pack",
            version: "1",
            schema: { parts: { cover: "cover.yaml" } },
          },
        ]),
      );
  });
  await openConfig(page);
  const original = bundle(page, "横屏视频");
  await expect(original).toHaveClass(/is-selected/);
  await expect(original).toContainText("横屏 16:9");
  await expect(bundle(page, "单独封面")).toHaveCount(0);
  await page
    .getByRole("button", { name: "选择封面底图", exact: true })
    .first()
    .click();
  await expect(page.getByText("客厅底图.jpg", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const key = "fixture-framecraft-packages";
    const packages = JSON.parse(sessionStorage.getItem(key)!);
    sessionStorage.setItem(
      key,
      JSON.stringify([
        { id: "fc-new", name: "新上架视频", kind: "pack", version: "1" },
        ...packages,
      ]),
    );
  });
  await page.getByRole("button", { name: "刷新云端模板" }).click();
  await expect(bundle(page, "新上架视频")).toBeVisible();
  await expect(original).toHaveClass(/is-selected/);
  // The creation URL starts a fresh draft. Reopen the studio to resume this one.
  await page.goto("/#/studio");
  await page.reload();
  await expect(original).toHaveClass(/is-selected/);
  await expect(page.getByText("客厅底图.jpg", { exact: true })).toBeVisible();
  await page.evaluate(() =>
    sessionStorage.setItem("fixture-framecraft-packages", "[]"),
  );
  await page.getByRole("button", { name: "刷新云端模板" }).click();
  await expect(
    page.getByText("之前选中的成套模板已在云端下架，请重新选择其他模板"),
  ).toBeVisible();
});

test("自动取帧模板显示封面样图，上传模板可在选图前预览", async ({ page }) => {
  await fixture(page, false, false, true);
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "fixture-framecraft-packages",
      JSON.stringify([
        {
          id: "fc-auto",
          name: "三行自动封面",
          version: "1.1.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
        {
          id: "fc-upload",
          name: "上传底图封面",
          version: "1",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "uploaded_image" },
          },
        },
      ]),
    );
  });
  await openConfig(page);
  const choose = page.getByRole("button", {
    name: "选择封面底图",
    exact: true,
  });
  await expect(bundle(page, "三行自动封面")).toHaveClass(/is-selected/);
  await expect(choose).toHaveCount(0);
  const poster = page
    .locator(".wizard-config-preview")
    .getByAltText("新版封面渲染预览");
  await expect(poster).toBeVisible();
  await expect
    .poll(() =>
      poster.evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.getByRole("button", { name: "放大查看" }).click();
  await expect(
    page.getByRole("dialog").getByAltText("新版封面渲染预览"),
  ).toBeVisible();
  await page.getByRole("button", { name: "关闭预览" }).click();
  const sampleCalls = () =>
    page.evaluate(
      () =>
        (window as any).factorySettingsTest.calls.filter(
          (c: { method: string }) => c.method === "panorama.framecraft-samples",
        ).length,
    );
  expect(await sampleCalls()).toBe(0);
  await page.getByText("字幕样板", { exact: true }).click();
  await expect(page.getByAltText("样片中的字幕效果")).toBeVisible();
  await page.getByText("样片视频", { exact: true }).click();
  const video = page.locator("video[aria-label='样片视频']");
  await expect(video).toBeVisible();
  await expect
    .poll(() => video.evaluate((el) => (el as HTMLVideoElement).videoWidth))
    .toBeGreaterThan(0);
  expect(await sampleCalls()).toBe(1);
  await bundle(page, "上传底图封面").click();
  await expect(poster).toBeVisible();
  await expect(poster).toHaveAttribute("src", "/media/interior-3.jpg");
  await page.getByText("样片视频", { exact: true }).click();
  await expect(video).toBeVisible();
  expect(await sampleCalls()).toBe(1);
  await page.getByText("字幕样板", { exact: true }).click();
  await expect(page.getByText("这部样片中没有可见字幕")).toBeVisible();
  await page.getByText("封面样板", { exact: true }).click();
  await choose.first().click();
  await expect(poster).toHaveAttribute("src", "/media/interior-1.jpg");
  await expect(page.getByText("客厅底图.jpg", { exact: true })).toBeVisible();
  await bundle(page, "三行自动封面").click();
  await expect(page.getByText("客厅底图.jpg", { exact: true })).toHaveCount(0);
  await expect(poster).toBeVisible();
  const calls = await page.evaluate(() =>
    (window as any).factorySettingsTest.calls
      .filter((c: any) => c.method === "panorama.framecraft-preview")
      .map((c: any) => c.input),
  );
  expect(calls).toContainEqual(
    expect.objectContaining({ packageId: "fc-auto", coverOnly: true }),
  );
  expect(
    calls.some((c: any) => c.packageId === "fc-auto" && c.coverImagePath),
  ).toBe(false);
  expect(calls).toContainEqual(
    expect.objectContaining({
      packageId: "fc-upload",
      coverImagePath: "fixture/cover.jpg",
    }),
  );
});

test("声画定调支持多模板分类抽屉检索、多片头台词检索、紧凑确认条与右侧舞台开场预演", async ({
  page,
}) => {
  await fixture(page, false, false, true);
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "fixture-framecraft-packages",
      JSON.stringify([
        {
          id: "fc-v1",
          name: "沉浸漫游 · 纯口播一号",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
        {
          id: "fc-v2",
          name: "学区快讲 · 纯口播二号",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
        {
          id: "fc-a1",
          name: "黑金质感 · 经纪人开场",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml", opening: "opening.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
        {
          id: "fc-a2",
          name: "阳光居家 · 经纪人开场",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml", opening: "opening.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
        {
          id: "fc-a3",
          name: "急售笋盘 · 经纪人开场",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml", opening: "opening.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
        {
          id: "fc-a4",
          name: "豪宅露台 · 专享真人模板",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml", opening: "opening.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
      ]),
    );
  });

  await openConfig(page);
  await page.evaluate(() => {
    const bridge = (window as any).desktop;
    const original = bridge.request.bind(bridge);
    const mockOpenings = Array.from({ length: 6 }, (_, i) => ({
      id: String(i + 1).repeat(64),
      name:
        i === 0
          ? "d829225482f3bd3e69a8f14cb2_前11.6秒.mp4"
          : `日常实拍片头-${i + 1}.mp4`,
      duration: 4.5 + i,
      url: "/media/demo-property.mp4",
      captions: [
        {
          start: 0.2,
          end: 2.8,
          text:
            i === 0
              ? "今天带大家看崇文门南北通透好房，月薪3000真的能在二环边上拥有一个自己的108平的大三房，无论学校商业地铁通通给你配齐"
              : `这是第 ${i + 1} 条标准开场台词`,
        },
      ],
    }));
    bridge.request = async (method: string, args: any) => {
      if (method === "panorama.opening-videos") return mockOpenings;
      if (method === "panorama.opening-clip-health") return null;
      if (method === "panorama.opening-clip-layout")
        return { landscape: false };
      return original(method, args);
    };
  });

  // 主画布默认最多展示 4 张成片风格卡，且无真人开场时序号为 1 -> 2
  await expect(
    page.locator(".wizard-config-main .wizard-bundle-card"),
  ).toHaveCount(4);
  await expect(
    page.getByRole("heading", { name: "2. 声音与背景音乐" }),
  ).toBeVisible();

  // 打开全部 6 套风格画廊抽屉，检索并选中第 6 套真人模板
  await page.getByRole("button", { name: "全部 6 套风格" }).click();
  const tplSearch = page.getByPlaceholder(/搜索模板名称/);
  await tplSearch.fill("豪宅露台");
  await page
    .locator(".ant-drawer")
    .getByText("豪宅露台 · 专享真人模板", { exact: true })
    .click();

  // 选中后置顶回主画布，且步骤序号自动顺延为 1 -> 2 -> 3
  await expect(bundle(page, "豪宅露台 · 专享真人模板")).toHaveClass(
    /is-selected/,
  );
  await expect(
    page.getByRole("heading", { name: "2. 选择真人开场视频（必选）" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "3. 声音与背景音乐" }),
  ).toBeVisible();

  // 主画布片头区最多展示 4 张，点开全部片头库 (6) 按台词搜索乱码文件名视频
  await expect(
    page.locator(".wizard-opening-grid .opening-visual-card"),
  ).toHaveCount(4);
  await page.getByRole("button", { name: "全部片头库 (6)" }).click();
  await page.getByPlaceholder(/按台词或名称搜索/).fill("崇文门南北通透");
  await page
    .locator(".ant-drawer .opening-visual-card")
    .filter({ hasText: "今天带大家看崇文门南北通透好房" })
    .click();

  // 已就绪字幕默认收拢为单行确认条，且右侧 9:16 舞台自动联动切至「开场预演」
  await expect(page.locator(".selected-opening-summary-bar")).toContainText(
    "今天带大家看崇文门南北通透好房",
  );
  await expect(
    page.locator(".wizard-config-preview").getByText(/开场与字幕预演/),
  ).toBeVisible();

  // 点击「微调字幕」可按需展开纯净字幕校对框，并支持随时收起
  await page.getByRole("button", { name: "微调字幕" }).click();
  await expect(page.getByRole("textbox", { name: "第 1 句字幕" })).toHaveValue(
    "今天带大家看崇文门南北通透好房，月薪3000真的能在二环边上拥有一个自己的108平的大三房，无论学校商业地铁通通给你配齐",
  );
  await page.getByRole("button", { name: "收起字幕" }).click();
  await expect(page.locator(".selected-opening-summary-bar")).toBeVisible();

  // 回归校验：在 1280×800 笔记本窗口与超长台词下，4 列卡片保持紧凑高度且左侧绝不溢出重叠到右侧预演舱
  await page.setViewportSize({ width: 1280, height: 800 });
  const mainBox = await page.locator(".wizard-config-main").boundingBox();
  const previewBox = await page.locator(".wizard-config-preview").boundingBox();
  expect(mainBox!.x + mainBox!.width).toBeLessThanOrEqual(previewBox!.x + 1);

  const tplCardBox = await page
    .locator(".wizard-config-main .wizard-bundle-card")
    .first()
    .boundingBox();
  const clipCardBox = await page
    .locator(".wizard-opening-grid .opening-visual-card")
    .first()
    .boundingBox();
  expect(tplCardBox!.height).toBeLessThanOrEqual(165);
  expect(tplCardBox!.width).toBeLessThanOrEqual(210);
  expect(clipCardBox!.height).toBeLessThanOrEqual(165);
  expect(clipCardBox!.width).toBeLessThanOrEqual(210);
});

test("第三步仅选背景乐曲风，第四步审阅页支持人声与背景乐双轨混音试听、实时调音量并保存", async ({
  page,
}, testInfo) => {
  await fixture(page, false, false, true);
  const wav = testInfo.outputPath("preview-stems.wav");
  const bundled = path.resolve(
    "output/desktop-media-tools",
    process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
  );
  const pair = (volume: number, frequency: number) =>
    Array(2).fill(`${volume}*sin(2*PI*${frequency}*t)`).join("|");
  execFileSync(
    process.env.FFMPEG_PATH || (existsSync(bundled) ? bundled : "ffmpeg"),
    [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `aevalsrc='${[pair(0.03, 220), pair(0.08, 440), pair(0.04, 660)].join("|")}':s=24000:c=5.1:d=30`,
      "-c:a",
      "pcm_f32le",
      wav,
    ],
  );
  await page.route("**/media/preview-stems.wav", (route) =>
    route.fulfill({ path: wav, contentType: "audio/wav" }),
  );
  await page.route("**/media/*.mp3", (route) =>
    route.fulfill({
      path: "apps/desktop/electron/panorama/music/warm-v1.mp3",
      contentType: "audio/mpeg",
    }),
  );
  await page.addInitScript(() => {
    sessionStorage.setItem("fixture-preview-stems", "1");
    const probes: AnalyserNode[] = [];
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, ...args: any[]) {
      if (args[0] === this.context.destination && this instanceof GainNode) {
        const probe = this.context.createAnalyser();
        Reflect.apply(connect, this, [probe]);
        probes.push(probe);
      }
      return Reflect.apply(connect, this, args);
    } as typeof connect;
    (window as any).previewPeaks = () =>
      probes.map((probe) => {
        const values = new Float32Array(probe.fftSize);
        probe.getFloatTimeDomainData(values);
        return Math.max(...values);
      });
    sessionStorage.setItem(
      "fixture-framecraft-packages",
      JSON.stringify([
        {
          id: "fc-voice-bgm",
          name: "沉浸实景 · 纯口播",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
      ]),
    );
  });

  await openConfig(page);
  // 第 3 步已移除盲调音量滑块，仅选配乐氛围/曲目
  await expect(page.getByRole("slider", { name: "音乐音量" })).toHaveCount(0);
  await page.getByText("轻柔伴奏（推荐）", { exact: true }).click();
  await expect(
    page.getByText("可在下一步审阅时调整配乐音量并试听"),
  ).toBeVisible();

  // 进入第 4 步审阅页（纯实景口播任务同样具备配音 + 背景音乐双轨混音试听与音量滑块）
  await submitReview(page);
  await expect(
    page.getByRole("heading", { name: "配音与背景音乐混音试听" }),
  ).toBeVisible();
  const voiceSlider = page.getByRole("slider", { name: "AI 配音音量" });
  await expect(voiceSlider).toHaveValue("100");
  await expect(voiceSlider).toHaveAttribute("min", "20");
  await expect(voiceSlider).toHaveAttribute("max", "300");

  const bgmSlider = page.getByRole("slider", { name: "背景音乐音量" });
  await expect(bgmSlider).toHaveValue("15");
  await expect(bgmSlider).toHaveAttribute("max", "200");

  await page.getByRole("button", { name: "试听配音与配乐" }).click();
  await expect(page.getByLabel("口播与配乐试听")).toBeVisible();
  await expect(page.getByText(/人声 100% \+ 背景乐 15%/)).toBeVisible();
  const player = page.getByLabel("口播与配乐试听");
  const peaks = () =>
    page.evaluate(() => (window as any).previewPeaks() as number[]);
  await expect
    .poll(async () => (await peaks()).map((n) => Math.round(n * 100)))
    .toEqual([3, 8, 4]);
  const before = await player.evaluate(
    (el) => (el as HTMLAudioElement).currentTime,
  );
  await voiceSlider.fill("55");
  await bgmSlider.fill("3");
  await expect
    .poll(async () => (await peaks()).map((n) => Math.round(n * 1000)))
    .toEqual([30, 44, 8]);
  await expect(player).toHaveJSProperty("paused", false);
  expect(
    await player.evaluate((el) => (el as HTMLAudioElement).currentTime),
  ).toBeGreaterThan(before);
  await bgmSlider.fill("0");
  await expect.poll(async () => Math.round((await peaks())[2] * 1000)).toBe(0);
  await bgmSlider.fill("15");
  expect(
    await page.evaluate(
      () =>
        (window as any).factorySettingsTest.calls.filter(
          (c: any) => c.method === "panorama.preview-opening-transition",
        ).length,
    ),
  ).toBe(1);

  // 点击快捷档位或拖动大范围滑块（AI 配音至 180%、背景乐至 160%）实时生效并可保存至草稿
  await page.getByRole("button", { name: "洪亮 180%" }).click();
  await expect(voiceSlider).toHaveValue("180");
  await expect(page.getByText(/人声 180% \+ 背景乐 15%/)).toBeVisible();

  await page.getByRole("button", { name: "放大 160%" }).click();
  await expect(bgmSlider).toHaveValue("160");
  await expect(page.getByText(/人声 180% \+ 背景乐 160%/)).toBeVisible();

  await page.getByRole("button", { name: "保存草稿" }).click();
  await expect(page.getByRole("button", { name: "保存草稿" })).toBeDisabled();
  const savedConfig = await page.evaluate(
    () => (window as any).factorySettingsTest.rows[0].draft.config,
  );
  expect(savedConfig.voiceVolume).toBe(180);
  expect(savedConfig.backgroundMusic).toMatchObject({
    volume: 160,
    ducking: true,
  });
});

test("第四步返回第三步切换真人开场与纯口播模板后再回第四步，可重写文案并正常试听", async ({
  page,
}) => {
  await fixture(page, false, false, true);
  await page.route("**/media/*.mp3", (route) =>
    route.fulfill({
      path: "apps/desktop/electron/panorama/music/warm-v1.mp3",
      contentType: "audio/mpeg",
    }),
  );
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "fixture-framecraft-packages",
      JSON.stringify([
        {
          id: "fc-avatar-tpl",
          name: "短视频带看 · 经纪人开场",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml", opening: "opening.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
        {
          id: "fc-voice-tpl",
          name: "短视频带看 · 经纪人随口聊",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
      ]),
    );
  });

  await openConfig(page);
  // 1. 先选不用经纪人开场的纯口播模板进入第 4 步并能正常试听
  await bundle(page, "短视频带看 · 经纪人随口聊").click();
  await submitReview(page);
  await expect(
    page.getByRole("button", { name: "试听配音与配乐" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "试听配音与配乐" }).click();
  await expect(page.getByLabel("口播与配乐试听")).toBeVisible();

  // 2. 从第 4 步点顶部导轨返回第 3 步，切换为真人开场模板并上传开场视频进入第 4 步
  await page.getByRole("button", { name: /声画定调/ }).click();
  await bundle(page, "短视频带看 · 经纪人开场").click();
  await page.getByRole("button", { name: "临时上传视频" }).click();
  await page.getByRole("button", { name: "应用配置并返回审阅" }).click();
  const dialog1 = page.getByRole("dialog", { name: "按新文案模板重写口播？" });
  await dialog1.getByRole("button", { name: "重写口播", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "试听衔接", exact: true }),
  ).toBeVisible();

  // 3. 再次返回第 3 步切回「不用经纪人开场」模板，返回第 4 步后开场视频被干净清理且纯口播试听正常
  await page.getByRole("button", { name: /声画定调/ }).click();
  await bundle(page, "短视频带看 · 经纪人随口聊").click();
  await page.getByRole("button", { name: "应用配置并返回审阅" }).click();
  const dialog2 = page.getByRole("dialog", { name: "按新文案模板重写口播？" });
  await dialog2.getByRole("button", { name: "重写口播", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "试听配音与配乐" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "试听配音与配乐" }).click();
  await expect(page.getByLabel("口播与配乐试听")).toBeVisible();
  await expect(page.getByText("请重新选择开场视频")).toHaveCount(0);
});

test("第二步支持弹性选满 6 幕后继续扩充至 8+ 幕，并在第三步对固定 6 幕模板自动兼容裁剪提示", async ({
  page,
}) => {
  await fixture(page, false, false, true);
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "fixture-framecraft-packages",
      JSON.stringify([
        {
          id: "fc-elastic-16",
          name: "短视频带看 · 弹性多幕",
          version: "1.1.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
            inputs: {
              vr_shots: {
                type: "panorama_list",
                label: "全景镜头",
                semantic: "realestate.vr_shots",
                min_items: 1,
                max_items: 16,
              },
            },
          },
        },
        {
          id: "fc-fixed-6",
          name: "固定六幕 · 严谨分镜",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
            inputs: {
              vr_shots: {
                type: "panorama_list",
                label: "全景镜头",
                semantic: "realestate.vr_shots",
                min_items: 6,
                max_items: 6,
              },
            },
          },
        },
      ]),
    );
  });

  await page.goto("/#/studio/create");
  await page.getByRole("button", { name: /房源号 101140860601/ }).click();
  await page.getByRole("button", { name: "下一步：实景取景" }).click();

  const nextBtn = page.getByRole("button", { name: "下一步：声画定调" });
  await expect(nextBtn).toBeDisabled();

  // 空间 1 选 4 幕
  const pickButtons = page.locator(".wizard-view-image-btn");
  for (let i = 0; i < 4; i++) {
    await pickButtons.nth(i).click();
  }
  await expect(nextBtn).toBeDisabled();

  // 切换到空间 2，先选 2 幕凑满 6 幕，下一步立刻解锁，且出现可继续扩充引导槽
  await page.getByRole("button", { name: /空间 2/ }).click();
  await pickButtons.nth(0).click();
  await pickButtons.nth(1).click();
  await expect(nextBtn).toBeEnabled();
  await expect(page.getByLabel("可继续加选更多镜头")).toContainText(
    "+ 第 7 幕（可选）",
  );

  // 继续加选第 7、8 幕
  await pickButtons.nth(2).click();
  await pickButtons.nth(3).click();
  await expect(page.locator(".wizard-film-slot.is-filled")).toHaveCount(8);
  await expect(page.locator(".optical-shot-counter")).toContainText(
    "已选 8 幕",
  );

  // 进入第 3 步：若切换到固定 6 幕模板，底部自动提示将采用前 6 幕合成且不阻塞也不丢草稿
  await nextBtn.click();
  await bundle(page, "固定六幕 · 严谨分镜").click();
  await expect(
    page.getByText(/当前风格固定采用前 6 幕画面合成（草稿保留全部已选）/),
  ).toBeVisible();

  // 切回弹性多幕模板并提交，确认全部 8 幕完整提交入队
  await bundle(page, "短视频带看 · 弹性多幕").click();
  await submitReview(page);
  const created = await submission(page);
  expect(created.sceneIdsByProperty["user-property"]).toHaveLength(8);
});

test("云端下架后阻止提交旧模板，重新选择上架模板后恢复", async ({ page }) => {
  await fixture(page);
  await openConfig(page);
  await selectPack(page, "标准房源带看");
  await page.evaluate(() =>
    sessionStorage.setItem(
      "fixture-framecraft-packages",
      JSON.stringify([
        {
          id: "fc-replacement",
          name: "新带看",
          version: "1.0.0",
          kind: "pack",
          schema: { cover_source: { mode: "timeline_frame" } },
        },
      ]),
    ),
  );
  await page.getByRole("button", { name: "刷新云端模板" }).click();
  await expect(page.getByText(/之前选中的成套模板已在云端下架/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /免费生成.*进入审阅/ }),
  ).toBeDisabled();
  await selectPack(page, "新带看");
  await submitReview(page);
  expect((await submission(page)).pairs.map((p: any) => p.templateId)).toEqual([
    "fc-replacement",
  ]);
});

test("个人头像支持预览、取消、保存并同步到侧栏", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/settings/account");
  await page.evaluate(() => {
    const desktop = (window as any).desktop;
    const request = desktop.request;
    desktop.request = async (method: string, args: any[]) => {
      if (method === "updateProfile") {
        return Object.assign(
          (window as any).factorySettingsTest.workspace.profile,
          args[0],
        );
      }
      return request(method, args);
    };
  });
  const open = page.getByRole("button", { name: "更换头像" });
  const dialog = page.getByRole("dialog", { name: "更换头像" });
  const sidebar = page.getByRole("button", { name: "个人面板" });
  const png = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  const file = {
    name: "avatar.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  };
  await open.click();
  await dialog.getByLabel("头像图片").setInputFiles({
    name: "bad.png",
    mimeType: "image/png",
    buffer: Buffer.from("invalid"),
  });
  await expect(dialog.getByText("图片无法读取，请重新选择")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "保存头像" })).toBeDisabled();
  await dialog.getByLabel("头像图片").setInputFiles(file);
  await expect(dialog.getByAltText("头像预览")).toBeVisible();
  await dialog.getByRole("button", { name: /^取\s*消$/ }).click();
  await expect(sidebar.locator("img")).toHaveCount(0);
  await open.click();
  await dialog.getByLabel("头像图片").setInputFiles(file);
  await dialog.getByRole("button", { name: "保存头像" }).click();
  await expect(dialog).toBeHidden();
  const src = await sidebar.getByAltText("个人头像").getAttribute("src");
  expect(src).toMatch(/^data:image\/jpeg;base64,/);
  await expect(
    page.locator(".personal-panel").getByAltText("个人头像"),
  ).toHaveAttribute("src", src!);
});

for (const price of [0, undefined]) {
  test(`声音复刻${price === 0 ? "免费时展示零积分" : "缺价时禁止提交"}`, async ({
    page,
  }) => {
    await fixture(page);
    await page.goto("/#/settings/account");
    await page.evaluate((free) => {
      const state = (window as any).factorySettingsTest;
      state.voiceCloneEnabled = true;
      state.creditPricing = {
        version: "local",
        prices: free ? { voice_clone: 0 } : {},
      };
    }, price === 0);
    await page.getByRole("link", { name: "声音与片头" }).click();
    await page.getByRole("button", { name: "上传本人声音" }).click();
    const dialog = page.getByRole("dialog", { name: "上传本人声音" });
    await expect(
      dialog.getByText(
        price === 0 ? "本次复刻 0 积分" : "暂时无法获取复刻价格",
      ),
    ).toBeVisible();
    await expect(dialog.getByText(/再次计费/)).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: /^确认复刻/ }),
    ).toBeDisabled();
  });
}

test("声音设置展示当前声音复刻及配音价目", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/settings");
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.voiceCloneEnabled = true;
    state.creditPricing = {
      version: "v2",
      prices: { voice_clone: 240, tts_per_kilo_char: 12 },
    };
  });
  await page.getByRole("link", { name: "声音与片头" }).click();
  await expect(
    page.getByText("复刻 240 积分／次", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/配音每千字 12 积分/)).toBeVisible();
  await page.getByRole("button", { name: "上传本人声音", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "上传本人声音" });
  await expect(dialog.getByText("请用接近真人开场的声音录制")).toHaveCSS(
    "font-size",
    "16px",
  );
  await expect(dialog.getByText("本次复刻 240 积分")).toBeVisible();
  await expect(dialog.getByText(/再次计费/)).toBeVisible();
  const submit = dialog.getByRole("button", { name: "确认复刻 · 240 积分" });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel("音色名称").fill("本机测试音色");
  await page.evaluate(() => {
    const desktop = (window as any).desktop;

    const request = desktop.request;
    desktop.request = async (method: string, args: any[]) => {
      if (method === "voice.create") {
        (window as any).factorySettingsTest.cloneConsent = args[0].authorized;
        return { status: "ready" };
      }
      return request(method, args);
    };
  });
  const wav = Buffer.alloc(44 + 96000);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "sample.wav",
    mimeType: "audio/wav",
    buffer: wav,
  });
  await expect(dialog.locator("audio[controls]")).toBeVisible();
  await expect(submit).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await submit.click();
  await expect(dialog).toBeHidden();
  expect(
    await page.evaluate(() => (window as any).factorySettingsTest.cloneConsent),
  ).toBe(true);
});

test("成套模板选择可恢复，并跨房源批量使用同一套模板", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/studio/create");
  for (const n of ["TEST-PANORAMA-001", "101140860601"])
    await page.getByRole("button", { name: new RegExp("房源号 " + n) }).click();
  await page.getByRole("button", { name: "下一步：实景取景" }).click();
  await configureShots(page, 2);
  await selectPack(page, "短视频带看");
  await page.goto("/#/studio");
  await page.reload();
  await expect(bundle(page, "短视频带看")).toHaveClass(/is-selected/);
  await choose(page, "批次音色", "公共讲解音色 · zh-CN");
  await submitReview(page, 2);
  const input = await submission(page);
  expect(input.voiceId).toBe("public-zh");
  expect(input.pairs.map((p: any) => [p.propertyId, p.templateId])).toEqual([
    ["panorama-cc0-sample", "fc-short-tour-vision-v1-1"],
    ["user-property", "fc-short-tour-vision-v1-1"],
  ]);
});

async function choose(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page
    .locator(".ant-select-dropdown")
    .getByText(option, { exact: true })
    .click();
}

test("音色样音无法播放时说明解码原因，重试复用已收到的音频", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/settings/voices");
  await page.evaluate(() => {
    const bridge = window.desktop!;
    const original = bridge.request.bind(bridge);
    Reflect.set(window, "sampleCalls", []);
    bridge.request = async (method, args = []) => {
      if (method.startsWith("voice.") && method !== "voice.list") {
        Reflect.get(window, "sampleCalls").push(method);
        return {
          audio: btoa("invalid sample"),
          mime: "audio/mp3; charset=binary",
        };
      }
      return original(method, args);
    };
  });
  await page.getByRole("combobox", { name: "公共音色", exact: true }).click();
  await page.getByText("公共讲解音色", { exact: true }).last().click();
  await page.getByRole("button", { name: "试听公共音色" }).click();
  const retry = page.getByRole("button", { name: "重试试听" });
  await expect(retry).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "音频无法解码" }),
  ).toBeVisible();
  await retry.click();
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "sampleCalls"))).toEqual(
    ["voice.preview-public"],
  );
});

async function selectSixViews(page: Page) {
  const shots = page.locator(".wizard-view-image-btn");
  const stations = page.getByLabel("拍摄点列表").getByRole("button");
  await stations.first().click();
  await expect(shots).toHaveCount(4);
  for (let i = 0; i < 4; i++) await shots.nth(i).click();
  await stations.nth(1).click();
  await shots.nth(0).click();
  await shots.nth(1).click();
  await expect(page.locator(".wizard-film-slot.is-filled")).toHaveCount(6);
}

function nextConfig(page: Page) {
  return page.getByRole("button", { name: "下一步：声画定调" });
}

async function configureShots(page: Page, count = 1) {
  for (let i = 0; i < count; i++) {
    if (count > 1)
      await page.getByLabel("切换本批房源").getByRole("button").nth(i).click();
    await selectSixViews(page);
  }
  await nextConfig(page).click();
}

async function openConfig(page: Page) {
  await page.goto("/#/studio/create");
  const home = page.getByRole("button", { name: /房源号 101140860601/ });
  await home.click();
  await page.getByRole("button", { name: "下一步：实景取景" }).click();
  await configureShots(page);
}

function createButton(page: Page, count = 1) {
  return page.getByRole("button", {
    name: `免费生成 ${count} 条文稿，进入审阅`,
  });
}

function bundle(page: Page, label: string) {
  return page
    .locator(".wizard-config-main .wizard-bundle-card")
    .filter({ has: page.getByText(label, { exact: true }) });
}

async function selectPack(page: Page, name: string) {
  const card = bundle(page, name);
  if (await card.isVisible()) await card.click();
  else {
    await page.getByRole("button", { name: /全部 .* 套风格|风格画廊/ }).click();
    await page.getByPlaceholder(/搜索模板名称/).fill(name);
    await page.getByRole("dialog").getByText(name, { exact: true }).click();
  }
  await expect(card).toHaveClass(/is-selected/);
}

async function submitReview(page: Page, count = 1) {
  await createButton(page, count).click();
  await expect(page.getByLabel("视频生成前统一核对")).toBeVisible();
}

async function submission(page: Page) {
  return page.evaluate(
    () =>
      (window as any).factorySettingsTest.calls
        .filter((call: any) => call.method === "panorama.factory-create")
        .at(-1).input,
  );
}

test("默认带看只选六张，选满后可取消并替换", async ({ page }) => {
  await fixture(page);
  await page.addInitScript(() => {
    sessionStorage.setItem("fixture-framecraft-packages", JSON.stringify([{
      id: "fc-tour", key: "wdj-tour-voice@1.2.0", name: "竖屏直接看房", version: "1.2.0", kind: "pack",
    }, { id: "fc-unguided", name: "普通讲房", kind: "pack", version: "1" }]));
  });
  await page.goto("/#/studio?propertyId=user-property");
  const notice = page.getByRole("status", { name: "模板选图建议" });
  await expect(notice).toContainText("每张 4 秒，一轮 24 秒");
  await selectSixViews(page);
  await expect(nextConfig(page)).toBeEnabled();
  const views = page.locator(".wizard-view-image-btn");
  await expect(views.nth(2)).toBeDisabled();
  await views.first().click();
  await expect(nextConfig(page)).toBeDisabled();
  await views.nth(2).click();
  await expect(notice).toContainText("已选 6/6 张");
  await expect(nextConfig(page)).toBeEnabled();
});

test("选图页显示模板推荐张数，在允许范围内多选少选都可继续", async ({ page }) => {
  await fixture(page);
  await page.addInitScript(() => {
    sessionStorage.setItem("fixture-framecraft-packages", JSON.stringify([{
      id: "fc-guided", name: "讲房模板", version: "1", kind: "pack",
      schema: { canvas: { width_px: 1080, height_px: 1920 } },
    }, { id: "fc-unguided", name: "普通讲房", kind: "pack", version: "1" }]));
    sessionStorage.setItem("fixture-selection-schemas", JSON.stringify({
      "fc-guided": { recommended_items: 7, selection_bounds: { min_items: 6, max_items: 8 } },
    }));
  });
  await page.goto("/#/studio?propertyId=user-property");
  const notice = page.getByRole("status", { name: "模板选图建议" });
  await expect(notice).toContainText("当前模板推荐选 7 张");
  await expect(notice).toContainText("可在 6～8 张内自由选择");
  await expect(notice).toContainText("已选 0 张");
  await expect(nextConfig(page)).toBeDisabled();
  await selectSixViews(page);
  await expect(notice).toContainText("已选 6 张");
  await expect(nextConfig(page)).toBeEnabled();
  const views = page.locator(".wizard-view-image-btn");
  await views.nth(2).click();
  await expect(notice).toContainText("已达到推荐张数");
  await views.nth(3).click();
  await expect(notice).toContainText("已选 8 张");
  await nextConfig(page).click();
  await bundle(page, "普通讲房").click();
  await page.getByRole("button", { name: "上一步", exact: true }).click();
  await expect(nextConfig(page)).toBeEnabled();
  await expect(notice).toHaveCount(0);
});

test("户型图版本缺图时可直接切换同款普通版并保留选镜", async ({ page }) => {
  await fixture(page, false, false, true);
  await page.addInitScript(() => {
    sessionStorage.setItem("fixture-framecraft-packages", JSON.stringify([
      { id: "fc-plan", key: "wdj-tour-voice-floorplan@1.0.1", kind: "pack", name: "户型图版带看", version: "1.0.1" },
      { id: "fc-ordinary", key: "wdj-tour-voice@1.0.0", kind: "pack", name: "普通版带看", version: "1.0.0" },
    ]));
  });
  await page.goto("/#/studio?propertyId=user-property");
  await selectSixViews(page);
  await nextConfig(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "这套房源没有可用的户型图" })).toBeVisible();
  await expect(createButton(page)).toBeDisabled();
  await page.getByRole("button", { name: "切换到普通版" }).click();
  await expect(bundle(page, "普通版带看")).toHaveClass(/is-selected/);
  await submitReview(page);
  const sent = await submission(page);
  expect(sent.pairs[0].templateId).toBe("fc-ordinary");
  expect(sent.sceneIdsByProperty["user-property"]).toHaveLength(6);
});

test("每个机位展示四个方向，选满六镜并按顺序提交", async ({ page }) => {
  await fixture(page, false, false, true);
  await page.addInitScript(() => sessionStorage.setItem("fixture-framecraft-packages", JSON.stringify([{
    id: "fc-standard", kind: "pack", name: "标准房源带看", version: "1.0.0",
    schema: { cover_source: { mode: "timeline_frame" } },
  }])));
  await page.goto("/#/studio?propertyId=user-property");
  await expect(nextConfig(page)).toBeDisabled();
  await expect(page.getByRole("status", { name: "模板选图建议" })).toHaveCount(0);
  await selectSixViews(page);
  await page
    .locator(".wizard-film-slot.is-filled")
    .last()
    .getByTitle("前移")
    .click();
  await nextConfig(page).click();
  await expect(bundle(page, "标准房源带看")).toHaveClass(/is-selected/);
  await submitReview(page);
  expect((await submission(page)).sceneIdsByProperty["user-property"]).toEqual(
    ["1:front", "1:back", "1:left", "1:right", "2:back", "2:front"].map(
      (id) => "user-property-scene-" + id,
    ),
  );
});

test("单机位自主取景、编辑与下载规格", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/studio?propertyId=user-property");
  await page.getByText("16:9", { exact: true }).click();
  await page.locator(".wizard-view-image-btn").first().click();
  await page
    .getByRole("button", { name: /360° 自主取景/ })
    .first()
    .click();
  const modal = page.getByRole("dialog", { name: /空间 1 · 自主取景/ });
  const save = modal.getByRole("button", { name: "确认选用" });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(modal.getByText(/太接近了/)).toBeVisible();
  const box = (await modal.locator("canvas").boundingBox())!;
  const x = box.x + box.width * 0.7,
    y = box.y + box.height * 0.5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - box.width * 0.4, y + 10, { steps: 5 });
  await page.mouse.up();
  await modal.getByRole("button", { name: "试看横摇" }).click();
  await modal.getByRole("button", { name: "停止试看" }).click();
  await save.click();
  await expect(modal).toBeHidden();
  const cards = page.locator(".wizard-film-slot.is-filled");
  await expect(cards).toHaveCount(2);
  await cards.last().getByTitle("360° 微调构图").click();
  await modal.getByRole("button", { name: "更新此镜头" }).click();
  await expect(cards).toHaveCount(2);
  await cards.last().getByTitle("下载单张").click();
  await page.getByRole("button", { name: "存实景图发朋友圈 (2)" }).click();
  const downloads = await page.evaluate(() =>
    (window as any).factorySettingsTest.calls.filter((c: any) =>
      c.method.startsWith("panorama.factory-download"),
    ),
  );
  expect(downloads[0].input).toMatchObject({
    ratio: "16:9",
    index: 2,
    shotId: expect.stringContaining(":custom:"),
  });
  expect(downloads[1].input.shotIds).toHaveLength(2);
});

test("素材不足或读取失败时不能进入配置，重试后重新检查", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/studio/create");
  await page.evaluate(() =>
    Object.assign((window as any).factorySettingsTest, {
      materialError: true,
      materialCount: 1,
    }),
  );
  await page.getByRole("button", { name: /房源号 101140860601/ }).click();
  await page.getByRole("button", { name: "下一步：实景取景" }).click();
  const retry = page.getByRole("button", { name: /重\s*试/ });
  await expect(retry).toBeVisible();
  await expect(nextConfig(page)).toBeDisabled();
  await page.evaluate(() => {
    (window as any).factorySettingsTest.materialError = false;
  });
  await retry.click();
  const views = page.locator(".wizard-view-image-btn");
  await expect(views).toHaveCount(4);
  for (let i = 0; i < 4; i++) await views.nth(i).click();
  await expect(page.locator(".wizard-film-slot.is-filled")).toHaveCount(4);
  await expect(nextConfig(page)).toBeDisabled();
});

test("导演配置可按场景试听云端内置配乐并把同一曲目提交给制作任务", async ({
  page,
}) => {
  await fixture(page);
  const id = "cloud-" + "a".repeat(64) + ".mp3";
  await page.addInitScript(
    (track) => sessionStorage.setItem("music-tracks", JSON.stringify([track])),
    {
      id,
      name: "小区清晨",
      style: "暖调",
      scene: "社区探访",
      builtin: true,
      cloud: true,
      duration: 45,
      url: "/media/bgm-test.mp3",
    },
  );
  await page.route("**/media/bgm-test.mp3", (route) =>
    route.fulfill({
      path: "apps/desktop/electron/panorama/music/warm-v1.mp3",
      contentType: "audio/mpeg",
    }),
  );
  await openConfig(page);
  await selectPack(page, "标准房源带看");
  await page.getByRole("button", { name: "试听选曲" }).click();
  const dialog = page.getByRole("dialog", { name: "试听内置曲库" });
  await choose(page, "内置音乐场景", "社区探访");
  await expect(dialog.locator("audio")).toHaveCount(1);
  await dialog
    .getByLabel("试听 小区清晨")
    .evaluate((el) => (el as HTMLAudioElement).play());
  await expect
    .poll(() =>
      dialog
        .locator("audio")
        .evaluate((el) => (el as HTMLAudioElement).currentTime),
    )
    .toBeGreaterThan(0);
  await dialog.getByRole("button", { name: "选用" }).click();
  await expect(dialog).toHaveCount(0);
  await choose(page, "批次音色", "公共讲解音色 · zh-CN");
  await submitReview(page, 1);
  expect((await submission(page)).backgroundMusic).toMatchObject({ id });
});
test("背景音乐库和新建视频共用本机曲目，默认不配乐", async ({ page }, info) => {
  await fixture(page);
  await page.route("**/media/bgm-test.mp3", (route) =>
    route.fulfill({
      path: "apps/desktop/electron/panorama/music/warm-v1.mp3",
      contentType: "audio/mpeg",
    }),
  );
  await page.goto("/#/settings/music");
  await expect(page.getByRole("heading", { name: "背景音乐库" })).toBeVisible();
  await expect(page.locator("audio")).toHaveCount(3);
  await page.getByRole("button", { name: "上传音乐" }).click();
  await expect(page.getByText("我的试听", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "改名 / 分类", exact: true }).click();
  await page.getByRole("textbox", { name: "曲目名称" }).fill("带看配乐");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("带看配乐", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "修改曲目名称" })).toBeHidden();
  await page.screenshot({
    path: info.outputPath("music-library.png"),
    animations: "disabled",
  });

  await openConfig(page);
  await expect(page.getByText("不使用背景音乐", { exact: true })).toBeVisible();
  await selectPack(page, "标准房源带看");
  await choose(page, "选择背景音乐", "带看配乐");
  await expect(
    page.getByText("可在下一步审阅时调整配乐音量并试听"),
  ).toBeVisible();
  await submitReview(page);
  expect((await submission(page)).backgroundMusic).toMatchObject({
    id: "a".repeat(64) + ".mp3",
    volume: 15,
  });
  const volume = page.getByRole("slider", { name: "背景音乐音量" });
  await expect(volume).toHaveValue("15");
  await page.getByRole("button", { name: "适中 25%" }).click();
  await expect(volume).toHaveValue("25");
  await page.getByRole("button", { name: "保存草稿" }).click();
  expect(
    await page.evaluate(
      () =>
        (window as any).factorySettingsTest.rows[0].draft.config
          .backgroundMusic,
    ),
  ).toMatchObject({ id: "a".repeat(64) + ".mp3", volume: 25 });
  await page.getByRole("button", { name: "新建下一批视频" }).click();
  await openConfig(page);
  await expect(page.getByText("不使用背景音乐", { exact: true })).toBeVisible();
});

test("开场视频转码后保存失败时显示故障弹窗，关闭后能切换菜单并重新导入", async ({
  page,
}) => {
  await fixture(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/#/settings/appearance");
  const upload = page.getByRole("button", { name: "上传并保存视频" });
  await expect(upload).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.desktop!;
    const original = bridge.request.bind(bridge);
    let operationId: string | undefined;
    bridge.request = async (method: string, args: unknown[] = []) => {
      if (method === "panorama.opening-clip-import" && !operationId) {
        operationId = (args[0] as { operationId: string }).operationId;
        throw Error("开场预览缓存写入失败");
      }
      if (method === "diagnostics.incidents" && operationId)
        return [{ id: "336f7974-26c3-48a1-8522-ee02c61c5952", operationId }];
      return original(method, args);
    };
  });
  await upload.click();
  const dialog = page
    .getByRole("dialog")
    .filter({ hasText: "开场视频处理失败" });
  await expect(dialog.getByText("开场预览缓存写入失败")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "上传本次故障" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: /确\s*定|知\s*道\s*了/ }).click();
  await expect(dialog).toBeHidden();
  await page.getByText("背景配乐库", { exact: true }).click();
  await page.getByText(/^真人出镜片头/).click();
  await upload.click();
  await expect(
    page.getByRole("heading", { name: "保存的开场1.mp4" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("开场音画结束位置可试听选择，损坏旧片确认后才使用可播放片段", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/settings/appearance");
  const upload = page.getByRole("button", { name: "上传并保存视频" });
  await expect(upload).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.desktop!;
    const original = bridge.request.bind(bridge);
    const state = (window as any).factorySettingsTest;
    const old = {
      id: "b".repeat(64),
      name: "旧开场.mp4",
      duration: 10,
      url: "/old.mp4",
    };
    state.openingVideos.push(old);
    bridge.request = async (method: string, args: unknown[] = []) => {
      const input = args[0] as
        { choice?: string; id?: string; token?: string } | undefined;
      const damaged = { kind: "damaged", usable: 5.46 };
      if (method === "panorama.opening-clip-health")
        return input?.id === old.id ? damaged : null;
      if (method === "panorama.opening-clip-repair")
        return {
          review: {
            ...damaged,
            token: "repair",
            url: "/prefix.mp4",
            duration: 5.48,
          },
        };
      if (method === "panorama.opening-clip-import")
        return {
          review: {
            kind: "tail",
            token: "ends",
            video: 4,
            audio: 10,
            canKeep: true,
            duration: 10,
            url: "/keep.mp4",
            trimUrl: "/trim.mp4",
          },
        };
      if (method === "panorama.opening-review-finish") {
        if (input?.choice === "cancel") return null;
        const trim = input?.choice === "trim";
        const clip = {
          id: (trim ? "c" : "d").repeat(64),
          name: trim ? "裁齐开场.mp4" : "可播放片段.mp4",
          duration: trim ? 4 : 5.48,
          url: trim ? "/trim.mp4" : "/prefix.mp4",
        };
        state.openingVideos.push(clip);
        return clip;
      }
      return original(method, args);
    };
  });
  await upload.click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(/画面在 4.0 秒结束，原声持续到 10.0 秒/),
  ).toBeVisible();
  const player = dialog.getByLabel("开场处理效果试听");
  await expect(player).toHaveAttribute("src", "/keep.mp4");
  await dialog.getByRole("radio", { name: /按画面结束/ }).check();
  await expect(player).toHaveAttribute("src", "/trim.mp4");
  await dialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(page.getByRole("heading", { name: "裁齐开场.mp4" })).toHaveCount(
    0,
  );
  await upload.click();
  await dialog.getByRole("radio", { name: /按画面结束/ }).check();
  await dialog.getByRole("button", { name: "使用这个开场" }).click();
  await expect(
    page.getByRole("region", { name: "裁齐开场.mp4" }),
  ).toContainText("4.0 秒");
  await page.getByRole("button", { name: "旧开场.mp4", exact: true }).click();
  await page.getByRole("button", { name: "试听可播放片段" }).click();
  await expect(dialog.getByText(/前 5.5 秒可以连续播放/)).toBeVisible();
  await dialog.getByRole("button", { name: "使用可播放片段" }).click();
  await expect(
    page.getByRole("region", { name: "可播放片段.mp4" }),
  ).toContainText("5.5 秒");
  await expect(page.getByRole("heading", { name: "旧开场.mp4" })).toBeVisible();
});

test("导演配置发现已选开场中断，只将用户确认的可播片段送入统一核对", async ({
  page,
}) => {
  await fixture(page, false, true, true);
  await page.goto("/#/studio?propertyId=user-property");
  await configureShots(page);
  await page.evaluate(() => {
    const bridge = window.desktop!,
      original = bridge.request.bind(bridge);
    const damaged = { kind: "damaged", usable: 5.46 };
    bridge.request = async (method: string, args: unknown[] = []) => {
      const input = args[0] as { id?: string; choice?: string } | undefined;
      if (
        method === "panorama.opening-clip-health" &&
        input?.id === "a".repeat(64)
      )
        return damaged;
      if (method === "panorama.opening-clip-repair")
        return {
          review: {
            ...damaged,
            duration: 5.48,
            token: "repair",
            url: "/prefix.mp4",
          },
        };
      if (method === "panorama.opening-review-finish")
        return input?.choice === "recover"
          ? {
              id: "e".repeat(64),
              duration: 5.48,
              name: "已恢复开场.mp4",
              url: "/prefix.mp4",
            }
          : null;
      return original(method, args);
    };
  });
  await selectPack(page, "短视频带看 · 经纪人开场");
  await page.getByRole("button", { name: "临时上传视频" }).click();
  await expect(
    page.getByRole("button", { name: "试听可播放片段" }),
  ).toBeVisible();
  const next = page.getByRole("button", {
    name: /免费生成 1 条文稿，进入审阅/,
  });
  await next.click();
  const dialog = page.getByRole("dialog", { name: /保留可播放/ });
  await dialog.getByRole("button", { name: /取\s*消/ }).click();
  const selectedIds = () =>
    page.evaluate(() =>
      (window as any).factorySettingsTest.calls
        .filter(
          (c: { method: string }) => c.method === "panorama.factory-create",
        )
        .map((c: { input: { openingVideo: string } }) => c.input.openingVideo),
    );
  expect(await selectedIds()).toEqual([]);
  await next.click();
  await dialog.getByRole("button", { name: "使用可播放片段" }).click();
  await expect.poll(selectedIds).toEqual(["e".repeat(64)]);
});

test("横屏开场在竖屏导演配置中预览完整显示与裁切铺满，选择随任务提交", async ({
  page,
}) => {
  await fixture(page, false, true);
  const bundled = path.resolve(
    "output/desktop-media-tools",
    process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
  );
  const movie = execFileSync(
    process.env.FFMPEG_PATH || (existsSync(bundled) ? bundled : "ffmpeg"),
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=15:d=3",
      "-c:v",
      "libx264",
      "-movflags",
      "empty_moov+frag_keyframe",
      "-f",
      "mp4",
      "pipe:1",
    ],
    { windowsHide: true },
  );
  await page.route("**/media/test-opening.mp4", (route) =>
    route.fulfill({ contentType: "video/mp4", body: movie }),
  );
  await openConfig(page);
  await selectPack(page, "经纪人开场测试模板");
  await page.evaluate(() => {
    const bridge = window.desktop!,
      original = bridge.request.bind(bridge);
    bridge.request = async (method, args) =>
      method === "panorama.opening-clip-layout"
        ? { landscape: true }
        : original(method, args);
  });
  await page.getByRole("button", { name: "临时上传视频" }).click();
  const video = page.getByLabel("临时开场.mp4", { exact: true });
  await expect
    .poll(() => video.evaluate((v) => (v as HTMLVideoElement).videoWidth))
    .toBe(320);
  await expect(createButton(page)).toBeDisabled();
  await page.getByText("完整显示", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "完整显示" })).toBeChecked();
  await expect(video).toHaveCSS("object-fit", "contain");
  await expect(createButton(page)).toBeEnabled();
  await page.getByText("裁切铺满", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "裁切铺满" })).toBeChecked();
  await expect(video).toHaveCSS("object-fit", "cover");
  await submitReview(page);
  expect((await submission(page)).openingFit).toBe("cover");
  await expect(page.getByLabel("开场视频", { exact: true })).toHaveCSS(
    "object-fit",
    "cover",
  );
});

test("经纪人开场每批必选，可选择本机视频库或临时上传，审核只显示带看文案", async ({
  page,
}) => {
  await fixture(page, false, true);
  await page.route("**/media/test-opening.mp4", (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  await page.goto("/#/settings/appearance");
  await expect(page.getByRole("heading", { name: "开场视频库" })).toBeVisible();
  const upload = page.getByRole("button", { name: "上传并保存视频" });
  await upload.click();
  await expect(
    page.getByRole("heading", { name: "保存的开场1.mp4" }),
  ).toBeVisible();
  await upload.click();
  await expect(
    page.getByRole("heading", { name: "保存的开场2.mp4" }),
  ).toBeVisible();

  const card = page.getByRole("region", { name: "保存的开场2.mp4" });
  const library = page.locator(".opening-library");
  const firstToggle = library.getByRole("button", {
    name: "保存的开场1.mp4",
    exact: true,
  });
  const newestToggle = card.getByRole("button", {
    name: "保存的开场2.mp4",
    exact: true,
  });
  await expect(library.getByRole("heading").first()).toHaveText(
    "保存的开场2.mp4",
  );
  await expect(library.locator("video")).toHaveCount(1);
  await firstToggle.click();
  await expect(newestToggle).toHaveAttribute("aria-expanded", "false");
  await firstToggle.click();
  await expect(library.locator("video")).toHaveCount(0);
  await newestToggle.click();
  const transcript = card.getByRole("textbox", { name: "第 1 句字幕" });
  await expect(transcript).toBeVisible();
  await expect(card.getByRole("button", { name: "试听第 1 句" })).toHaveText(
    "0.80 – 2.00 秒",
  );
  await expect(card.getByText("调整时间")).toHaveCount(0);
  await transcript.fill("正在校对");
  await expect(firstToggle).toBeDisabled();
  await card.getByRole("button", { name: "撤销修改" }).click();
  await expect(firstToggle).toBeEnabled();
  await expect(card.getByText("这段开场暂时无法播放")).toBeVisible();
  const inputBounds = await transcript.boundingBox(),
    videoBounds = await card.locator("video").boundingBox();
  expect(inputBounds!.x).toBeGreaterThan(videoBounds!.x + videoBounds!.width);
  // The same editor also fits narrower composer panels.
  await card.evaluate((node) => {
    (node as HTMLElement).style.width = "420px";
  });
  await expect
    .poll(async () => {
      const field = await transcript.boundingBox(),
        video = await card.locator("video").boundingBox();
      return field!.y >= video!.y + video!.height;
    })
    .toBe(true);
  await card.evaluate((node) => {
    (node as HTMLElement).style.width = "";
  });
  async function configureBatch() {
    await openConfig(page);
    await selectPack(page, "经纪人开场测试模板");
  }
  await configureBatch();
  const create = createButton(page);
  await expect(create).toBeDisabled();
  await page.getByRole("button", { name: /保存的开场2.mp4/ }).click();
  await page.getByRole("button", { name: "微调字幕" }).click();
  await expect(
    page.getByRole("textbox", { name: "自定义口播提示词" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "第 1 句字幕" }),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "第 1 句字幕" }).fill("今天看这套房");
  await expect(create).toBeDisabled();
  await page.getByRole("button", { name: "保存字幕" }).click();
  await expect(create).toBeEnabled();
  await create.click();
  await expect(page.getByLabel("视频生成前统一核对")).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "整篇配音口播" }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "开场介绍" })).toHaveCount(0);
  const submitted = () =>
    page.evaluate(() =>
      (window as any).factorySettingsTest.calls
        .filter((call: any) => call.method === "panorama.factory-create")
        .map((call: any) => call.input.openingVideo),
    );
  expect(await submitted()).toEqual(["2".repeat(64)]);
  expect(
    await page.evaluate(
      () =>
        (window as any).factorySettingsTest.calls.find(
          (c: any) => c.method === "panorama.factory-create",
        ).input.openingCaptions,
    ),
  ).toEqual([{ start: 0.8, end: 2, text: "今天看这套房" }]);
  await page.getByRole("button", { name: "新建下一批视频" }).click();
  await configureBatch();
  await expect(create).toBeDisabled();
  await page.getByRole("button", { name: "临时上传视频", exact: true }).click();
  await expect(create).toBeEnabled();
  await create.click();
  await expect.poll(submitted).toEqual(["2".repeat(64), "a".repeat(64)]);

  await page.goto("/#/settings/appearance");
  await expect(
    page.getByRole("heading", { name: "保存的开场2.mp4" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "临时开场.mp4" })).toHaveCount(
    0,
  );
});

test("房源封面短句沿用到统一核对，可换一句并保存", async ({ page }) => {
  await openCopyReviewConfig(page);
  await page.evaluate(() => {
    (window as any).factorySettingsTest.catalog[0].schema = {
      parts: { cover: "wdj-listing-three-line@1.0.0" },
    };
  });
  await submitReview(page);
  const reason = page.getByRole("textbox", { name: "封面第二行卖点短句" });
  const original = await reason.inputValue();
  expect(original).toBeTruthy();
  await expect(
    page.locator(".cover-stage-frame-wrap svg[role=img] text").nth(1),
  ).toHaveText(original);
  await page.getByText("换一句推荐卖点", { exact: true }).click();
  await expect(reason).not.toHaveValue(original);
  await reason.fill("字");
  const confirm = page.getByRole("button", { name: /确认无误，开始制作/ });
  await expect(confirm).toBeDisabled();
  await reason.fill("换房方便照顾爸妈");
  await page.getByRole("button", { name: "保存草稿" }).click();
  await expect(page.getByRole("button", { name: "保存草稿" })).toBeDisabled();
  await expect(reason).toHaveValue("换房方便照顾爸妈");
  expect(
    await page.evaluate(
      () => (window as any).factorySettingsTest.rows[0].draft.coverReason,
    ),
  ).toBe("换房方便照顾爸妈");
  await confirm.click();
  await expect(reason).toHaveCount(0);
});

test("三行引擎封面的旧核对草稿显示三个实际绑定并可编辑", async ({ page }) => {
  await openCopyReviewConfig(page);
  await page.evaluate(() => {
    const template = (window as any).factorySettingsTest.catalog[0];
    template.schema = { parts: { cover: "wdj-tour-cover-wide@1.0.2" } };
    Object.assign(template.production.config, {
      design: "short-tour", aspectRatio: "16:9", coverTitle: "南北通透三居室",
      framecraftCopy: { cover_title: "南北通透三居室", cover_subtitle: "建面121㎡ · 三室两厅" },
    });
  });
  await submitReview(page);
  const rows = page.locator(".cover-stage-frame-wrap svg[role=img] text");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toHaveText("南北通透三居室");
  await expect(rows.nth(2)).toHaveText("建面121㎡ · 三室两厅");
  await page.getByLabel("封面第三行房屋规格").fill("建面121㎡");
  await page.getByLabel("封面第二行卖点短句").fill("客厅连着阳台");
  await page.getByRole("button", { name: "保存草稿" }).click();
  await expect(rows.nth(1)).toHaveText("客厅连着阳台");
  await expect(rows.nth(2)).toHaveText("建面121㎡");
});

test("短视频带看统一核对可独立保存两行封面标题", async ({ page }) => {
  await openCopyReviewConfig(page);
  await page.evaluate(() => {
    (window as any).factorySettingsTest.catalog[0].production.config.design = "short-tour";
  });
  await submitReview(page);
  const title = page.getByLabel("封面第一行主标题");
  const subtitle = page.getByLabel("封面第二行卖点副标题");
  const save = page.getByRole("button", { name: "保存草稿" });
  await expect(title).toHaveValue("内置全景测试样例");
  await expect(save).toBeDisabled();
  await title.fill("崇文门西大街");
  await subtitle.fill("南北通透 低楼层");
  await save.click();
  await expect(save).toBeDisabled();
  const input = await page.evaluate(
    () =>
      (window as any).factorySettingsTest.calls.find(
        (c: any) => c.method === "panorama.save",
      ).input,
  );
  expect(input.config.coverTitle).toBe("崇文门西大街\n南北通透 低楼层");
  expect(input.segments[0].text).toBe("请确认这条房源文案。");
  await subtitle.clear();
  await save.click();
  await expect(subtitle).toHaveValue("");
  await expect(title).toHaveValue("崇文门西大街");
});

test("竖版成套模板提交时沿用模板运镜和语速", async ({ page }) => {
  await openCopyReviewConfig(page);
  await submitReview(page);
  const input = await submission(page);
  expect(input.pairs[0].templateId).toBe("fc-copy-review");
  expect(input.pairs[0].renderOverrides?.speed).toBeUndefined();
  expect(input.pairs[0].renderOverrides?.rate).toBeUndefined();
  const row = await page.evaluate(
    () => (window as any).factorySettingsTest.rows[0],
  );
  const { speed, rate } = row.draft.templateSnapshot.production.config;
  expect(row.draft.config).toMatchObject({ speed, rate });
});

test("同一房源切换成套模板，只有真人开场模板要求开场视频", async ({ page }) => {
  await fixture(page, false, true);
  await openConfig(page);
  await selectPack(page, "经纪人开场测试模板");
  await expect(createButton(page)).toBeDisabled();
  await selectPack(page, "标准房源带看");
  await expect(createButton(page)).toBeEnabled();
  await selectPack(page, "经纪人开场测试模板");
  await page.getByRole("button", { name: "临时上传视频" }).click();
  await submitReview(page);
  const input = await submission(page);
  expect(input.openingVideo).toBe("a".repeat(64));
  expect(input.pairs.map((p: any) => p.templateId)).toEqual([
    "fc-uploaded-opening-tour",
  ]);
});

test("成片重做先确认积分，确认制作后进入副本的制作剧场", async ({ page }) => {
  await openCopyReviewConfig(page);
  await submitReview(page);
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    const original = state.rows[0];
    state.rows.push({
      ...structuredClone(original),
      id: "unrelated-review",
      batchId: "unrelated-batch",
    });
    original.phase = "archived";
    original.artifactId = "original-film";
    original.job = {
      ...original.draft,
      id: "finished-job",
      status: "succeeded",
    };
    original.billingEstimate = { estimatedCredits: 100, estimateVersion: "v1" };
    state.creditPricing = { version: "v2", prices: { video_produce: 235 } };
  });
  const redo = page.getByRole("button", { name: "二次编辑 / 复制重做" });
  await redo.dblclick();
  const dialog = page.getByRole("dialog", { name: "重新制作这条视频？" });
  await expect(dialog).toHaveCount(1);
  await expect(
    dialog.getByRole("button", { name: "继续重做（预计 235 积分）" }),
  ).toBeEnabled();
  await dialog.getByRole("button", { name: /取\s*消/ }).click();
  const copies = () =>
    page.evaluate(() =>
      (window as any).factorySettingsTest.calls.filter(
        (c: any) =>
          c.method === "panorama.factory-act" && c.input.action === "copy",
      ),
    );
  expect(await copies()).toHaveLength(0);
  await expect(redo).toBeVisible();
  await page.evaluate(() => {
    (window as any).factorySettingsTest.creditPricing = undefined;
  });
  await redo.click();
  await expect(dialog.getByRole("button", { name: "继续重做" })).toBeDisabled();
  await page.evaluate(() => {
    (window as any).factorySettingsTest.creditPricing = {
      version: "v3",
      prices: { video_produce: 260 },
    };
  });
  await dialog.getByRole("button", { name: "重新获取" }).click();
  await dialog
    .getByRole("button", { name: "继续重做（预计 260 积分）" })
    .evaluate((el) => {
      (el as HTMLButtonElement).click();
      (el as HTMLButtonElement).click();
    });
  const review = page.getByLabel("视频生成前统一核对");
  await expect(review.getByLabel("本条预计消耗 260 积分")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  const calls = await copies();
  expect(calls).toHaveLength(1);
  const { requestId, billingEstimate } = calls[0].input.remake;
  expect(billingEstimate).toEqual({
    estimatedCredits: 260,
    estimateVersion: "v3",
  });
  await expect(page).toHaveURL(new RegExp("taskId=" + requestId));
  await review
    .getByRole("button", { name: "确认无误，开始制作", exact: true })
    .click();
  const theater = page.getByRole("region", { name: "视频制作进度" });
  await expect(theater).toBeVisible();
  await expect(page).toHaveURL(new RegExp("taskId=" + requestId));
  expect(
    await page.evaluate(
      () =>
        (window as any).factorySettingsTest.rows.find(
          (r: any) => r.id === "unrelated-review",
        ).phase,
    ),
  ).toBe("review");
  await theater.getByRole("link", { name: "任务账单" }).click();
  await expect(page.getByText(/制作预估 260 积分/)).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).factorySettingsTest.rows.find(
          (r: any) => r.artifactId === "original-film",
        ).billingEstimate.estimatedCredits,
    ),
  ).toBe(100);
});

test("确认批次任务只继续核对同批任务，最后一条进入制作剧场", async ({
  page,
}) => {
  await openCopyReviewConfig(page);
  await submitReview(page);
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    const original = state.rows[0];
    state.rows.push(
      {
        ...structuredClone(original),
        id: "another-batch-row",
        batchId: "another-batch",
      },
      { ...structuredClone(original), id: "same-batch-row" },
    );
  });
  await page.getByRole("button", { name: /开始制作并核对下一条/ }).click();
  await expect(page).toHaveURL(/taskId=same-batch-row/);
  await page
    .getByRole("button", { name: "确认无误，开始制作", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "视频制作进度" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/taskId=same-batch-row/);
});

test("生产队列两个汇总视图都能翻到第 120 条，且只读取聚合分组", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/studio/create");
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.rows = Array.from({ length: 120 }, (_, i) => ({
      id: "bulk-" + i,
      revision: 1,
      propertyTitle: "分页房源 " + (i + 1),
      templateName: "带看模板",
      templateVersion: "1",
      phase: "queued",
      progress: 0,
      createdAt: new Date().toISOString(),
    }));
    state.calls = [];
    location.hash = "/publish?tab=production";
  });
  const panel = page.locator(".production-queue-embedded");
  for (const view of ["待处理与进行中", "制作与排队"]) {
    await panel.getByRole("button", { name: new RegExp(view) }).click();
    await expect(panel.getByText("共 120 条")).toBeVisible();
    await panel.getByTitle("3", { exact: true }).click();
    await expect(
      panel.getByText("分页房源 120", { exact: true }),
    ).toBeVisible();
  }
  const statuses = await page.evaluate(() =>
    Array.from(
      new Set(
        (window as any).factorySettingsTest.calls
          .filter((c: any) => c.method === "panorama.factory-list")
          .map((c: any) => c.input.status),
      ),
    ),
  );
  expect(statuses.sort()).toEqual(["actionable", "active_running"]);
});
test("生产队列批量确认显示单价和合计，取消保留两条待核对任务", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/studio/create");
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.rows = [1, 2].map((i) => ({
      id: "draft-" + i,
      revision: 1,
      propertyTitle: "核价测试房源" + i,
      templateName: "带看模板",
      templateVersion: "1",
      phase: "review",
      progress: 0,
      createdAt: new Date().toISOString(),
    }));
    location.hash = "/publish?tab=production";
  });
  for (const i of [1, 2])
    await page.getByRole("checkbox", { name: "选择 核价测试房源" + i }).check();
  const approve = page.getByRole("button", { name: "确认文案并入队 2 条" });
  await approve.click();
  const dialog = page.getByRole("dialog", { name: "确认制作 2 条视频？" });
  await expect(dialog).toContainText("2 条 × 180 积分，预计共 360 积分");
  await dialog.getByRole("button", { name: /返\s*回/ }).click();
  await expect(approve).toBeVisible();
  await approve.click();
  await dialog.getByRole("button", { name: "确认并开始渲染" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).factorySettingsTest.rows.map((r: any) => r.phase),
      ),
    )
    .toEqual(["queued", "queued"]);
  const action = await page.evaluate(() =>
    (window as any).factorySettingsTest.calls.find(
      (c: any) => c.method === "panorama.factory-act",
    ),
  );
  expect(action.input.billingEstimate).toEqual({
    estimatedCredits: 180,
    estimateVersion: "v1",
  });
});

test("导演配置免费往返，统一核对底部展示积分并保留手改文案", async ({
  page,
}) => {
  await fixture(page);
  await openConfig(page);
  await selectPack(page, "短视频带看");
  await expect(page.getByText(/预计消耗|预估扣费/)).toHaveCount(0);
  await submitReview(page);
  const cost = page.getByLabel("本条预计消耗 180 积分");
  await expect(cost.locator("strong")).toHaveText("180");
  const script = page.getByLabel("开场介绍");
  const edited = "我最喜欢这套房子的客厅，推开窗就能看见花园。";
  await script.fill(edited);
  const back = page.getByRole("button", { name: "上一步", exact: true });
  await back.click();
  await expect(page.getByText(/预计消耗|预估扣费/)).toHaveCount(0);
  await back.click();
  await back.click();
  await page.getByRole("button", { name: "下一步：实景取景" }).click();
  await nextConfig(page).click();
  await page.getByRole("button", { name: "应用配置并返回审阅" }).click();
  await expect(script).toHaveValue(edited);
  await expect(cost).toBeVisible();
  const state = await page.evaluate(() => (window as any).factorySettingsTest);
  expect(state.rows).toHaveLength(1);
  expect(
    state.calls.some((c: any) => c.method === "panorama.factory-act"),
  ).toBe(false);
});

test("更换文案模板可保留口播，再次换模板可确认重写", async ({ page }) => {
  await fixture(page);
  await openConfig(page);
  await selectPack(page, "短视频带看");
  await submitReview(page);
  const script = page.getByLabel("开场介绍");
  const edited = "这段口播是我在统一核对时写的。";
  await script.fill(edited);
  const changeTemplate = async (name: string) => {
    await page.getByRole("button", { name: "上一步", exact: true }).click();
    await selectPack(page, name);
    await page.getByRole("button", { name: "应用配置并返回审阅" }).click();
    return page.getByRole("dialog", { name: "按新文案模板重写口播？" });
  };
  const keep = await changeTemplate("标准房源带看");
  await keep.getByRole("button", { name: "保留当前口播" }).click();
  await expect(script).toHaveValue(edited);
  const rewrite = await changeTemplate("短视频带看");
  await rewrite.getByRole("button", { name: "重写口播", exact: true }).click();
  await expect(script).toHaveValue("这是按新模板重写的口播。");
});

async function openCopyReviewConfig(page: Page) {
  await fixture(page, false, false, true);
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "fixture-framecraft-packages",
      JSON.stringify([
        {
          id: "fc-copy-review",
          kind: "pack",
          name: "实景带看",
          version: "1.0.0",
          schema: {
            parts: { cover: "cover.yaml" },
            cover_source: { mode: "timeline_frame" },
          },
        },
      ]),
    ),
  );
  await openConfig(page);
}

test("统一核对校验口播字数，离开提醒后可保存并按最新修订开始渲染", async ({
  page,
}) => {
  await openCopyReviewConfig(page);
  await submitReview(page);
  await expect(page.getByRole("slider", { name: "后段配音语速" })).toHaveCount(
    0,
  );
  const script = page.getByLabel("开场介绍");
  const save = page.getByRole("button", { name: "保存草稿" });
  const confirm = page.getByRole("button", { name: /确认无误，开始制作/ });
  await script.fill("太短");
  await expect(save).toBeDisabled();
  await expect(confirm).toBeDisabled();
  const edited = "这套房子南北通透，客厅采光很好。";
  await script.fill(edited);
  await page.getByRole("button", { name: "新建下一批视频" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "留在当前页" })
    .click();
  await expect(script).toHaveValue(edited);
  await save.click();
  await expect(save).toBeDisabled();
  await confirm.click();
  await expect(
    page.getByRole("region", { name: "视频制作进度" }),
  ).toBeVisible();
  const state = await page.evaluate(() => (window as any).factorySettingsTest);
  expect(state.rows[0].draft.segments[0].text).toBe(edited);
  expect(state.rows[0].draft.config).toMatchObject({ speed: 4, rate: 1 });
  expect(
    state.calls.find((c: any) => c.method === "panorama.factory-act").input,
  ).toMatchObject({
    action: "confirm",
    rows: [{ id: "review-0", revision: 2 }],
  });
});

test("默认带看审稿按配音结束，真人开场另计，超时只循环画面", async ({ page }) => {
  await openCopyReviewConfig(page);
  await page.evaluate(() => {
    const bridge = (window as any).desktop;
    const request = bridge.request.bind(bridge);
    bridge.request = async (method: string, input: unknown) => {
      const result = await request(method, input);
      if (method === "panorama.factory-create") {
        const row = (window as any).factorySettingsTest.rows[0];
        row.openingDuration = 3;
        const draft = row.draft;
        draft.config.openingVideo = "test";
        draft.templateSnapshot.schema = {
          key: "wdj-tour-agent@1.2.0", panorama_sequence: { item_duration_ms: 4000 },
          copy_plan: { body: { fields: [{ key: "body", chars: { min: 100, max: 120 } }] } },
        };
        draft.config.rate = 1;
        draft.config.pace = { baseCps: 4.5, targetCps: 4.5, speaker: "test" };
        draft.scenes = Array.from({ length: 6 }, (_, i) => ({ ...draft.scenes[0], id: "room-" + i }));
        draft.segments = [{ id: "narration", kind: "narration", text: "房".repeat(100) }];
      }
      return result;
    };
  });
  await submitReview(page);
  await expect(page.getByText(/正文目标 110 字/)).toBeVisible();
  await expect(page.getByText(/约 25 秒.*真人开场 3 秒.*画面随实际配音结束/)).toBeVisible();
  await page.getByLabel("整篇配音口播").fill("房".repeat(120));
  await expect(page.getByText(/约 30 秒.*从第一张循环/)).toBeVisible();
  await expect(page.getByText(/仅配乐|无人声/)).toHaveCount(0);
});

test("十张全景按模板各播四秒，审稿时提示配音留白或从头循环", async ({
  page,
}) => {
  await openCopyReviewConfig(page);
  await page.evaluate(() => {
    const bridge = (window as any).desktop;
    const request = bridge.request.bind(bridge);
    bridge.request = async (method: string, input: unknown) => {
      const result = await request(method, input);
      if (method === "panorama.factory-create") {
        const { draft } = (window as any).factorySettingsTest.rows[0];
        draft.templateSnapshot.schema = {
          panorama_sequence: { item_duration_ms: 4000 },
        };
        draft.config.rate = 1;
        draft.config.pace = { baseCps: 5, targetCps: 5, speaker: "test" };
        draft.scenes = Array.from({ length: 10 }, (_, i) => ({
          ...draft.scenes[0],
          id: "room-" + i,
          room: "镜头" + (i + 1),
        }));
        draft.segments = [
          { id: "narration", kind: "narration", text: "房".repeat(100) },
        ];
      }
      return result;
    };
  });
  await submitReview(page);
  await expect(page.getByText(/10 镜一轮 40 秒.*最后约 20 秒/)).toBeVisible();
  await page.getByLabel("整篇配音口播").fill("房".repeat(205));
  await expect(
    page.getByText(/10 镜一轮 40 秒.*从第一镜循环，播至 44 秒/),
  ).toBeVisible();
});

test("整篇口播按任务模板的 150–200 字校验和确认制作", async ({ page }) => {
  await openCopyReviewConfig(page);
  await page.evaluate(() => {
    const bridge = (window as any).desktop;
    const request = bridge.request.bind(bridge);
    bridge.request = async (method: string, input: unknown) => {
      const result = await request(method, input);
      if (method !== "panorama.factory-create") return result;
      const r = (window as any).factorySettingsTest.rows[0];
      r.draft.templateSnapshot = {
        ...r.draft.templateSnapshot,
        schema: {
          copy_plan: {
            body: { fields: [{ key: "body", chars: { min: 150, max: 200 } }] },
          },
        },
      };
      r.draft.segments = [
        {
          id: "narration",
          kind: "narration",
          sceneId: "room-1",
          text: "房".repeat(149),
        },
      ];
      return result;
    };
  });
  await submitReview(page);
  const script = page.getByLabel("整篇配音口播");
  const confirm = page.getByRole("button", { name: /确认无误，开始制作/ });
  await expect(
    page.getByText("149 / 150–200 字", { exact: true }),
  ).toBeVisible();
  await expect(confirm).toBeDisabled();
  await script.fill("房".repeat(170));
  await expect(
    page.getByText("170 / 150–200 字", { exact: true }),
  ).toBeVisible();
  await confirm.click();
  await expect(
    page.getByRole("region", { name: "视频制作进度" }),
  ).toBeVisible();
});

test("统一核对从整篇口播逐镜拖动、切换、取消并保存运镜", async ({ page }) => {
  await fixture(page, false, true);
  await openConfig(page);
  await selectPack(page, "短视频带看");
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    const testImage = document.createElement("canvas");
    testImage.width = 720;
    testImage.height = 360;
    const ctx = testImage.getContext("2d")!;
    const gradient = ctx.createLinearGradient(0, 0, 720, 0);
    gradient.addColorStop(0.44, "black");
    gradient.addColorStop(0.56, "white");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 720, 360);
    state.reviewPanorama = testImage.toDataURL();
    state.previewPixels = [];
    const original = WebGL2RenderingContext.prototype.drawArrays;
    WebGL2RenderingContext.prototype.drawArrays = function (...args) {
      original.apply(this, args);
      const buffer = new Uint8Array(4);
      this.readPixels(
        this.drawingBufferWidth >> 1,
        this.drawingBufferHeight >> 1,
        1,
        1,
        this.RGBA,
        this.UNSIGNED_BYTE,
        buffer,
      );
      state.previewPixels.push(buffer[0]);
    };
    const bridge = (window as any).desktop;
    const request = bridge.request.bind(bridge);
    bridge.request = async (method: string, input: unknown) => {
      const result = await request(method, input);
      if (method === "panorama.factory-create") {
        const r = state.rows[0];
        r.draft.scenes.push({
          ...r.draft.scenes[0],
          id: "room-2",
          room: "卧室",
        });
        r.draft.segments = [
          {
            id: "narration",
            kind: "narration",
            sceneId: "room-1",
            text: "整篇口播介绍朝南客厅和旁边的卧室。".repeat(6),
          },
        ];
      }
      return result;
    };
  });
  await submitReview(page);
  const first = page.getByRole("button", {
    name: "预览第 1 镜 · 客厅",
    exact: true,
  });
  await expect(
    page.getByRole("button", { name: "预览第 2 镜 · 卧室" }),
  ).toBeVisible();
  await first.click();
  const dlg = page.getByRole("dialog", { name: "第 1 镜 · 客厅" });
  const replay = dlg.getByRole("button", { name: "重播本镜" });
  await expect(replay).toBeEnabled();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const v: number[] = (window as any).factorySettingsTest.previewPixels;
        return Math.max(...v) - v[0];
      }),
    )
    .toBeGreaterThan(100);
  const box = await dlg.locator("canvas").boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box!.x + box!.width / 2 + 30,
    box!.y + box!.height / 2 + 20,
    { steps: 3 },
  );
  await page.mouse.up();
  await expect(
    dlg.getByRole("spinbutton", { name: "俯仰角度" }),
  ).not.toHaveValue("0");
  await dlg.getByRole("spinbutton", { name: "取景中心" }).fill("35");
  await dlg.getByRole("spinbutton", { name: "俯仰角度" }).fill("7");
  await dlg.getByText("向左转", { exact: true }).click();
  await replay.click();
  await dlg.getByRole("button", { name: "下一镜" }).click();
  await page.getByRole("button", { name: "应用并切换" }).click();
  const second = page.getByRole("dialog", { name: "第 2 镜 · 卧室" });
  await second.getByRole("spinbutton", { name: "取景中心" }).fill("80");
  await second.getByRole("button", { name: /取\s*消/ }).click();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  const [a, b] = await page.evaluate(
    () => (window as any).factorySettingsTest.rows[0].draft.scenes,
  );
  expect(a).toMatchObject({ yaw: 35, pitch: 7, direction: -1 });
  expect(b).toMatchObject({ yaw: 0, direction: 1 });
});

test("空间走动审核可单独保存目标拍摄点并隐藏旋转方向", async ({ page }) => {
  await fixture(page, false, true);
  await openConfig(page);
  await selectPack(page, "空间走动带看 · 经纪人开场");
  await page.getByRole("button", { name: "临时上传视频" }).click();
  await submitReview(page);
  expect((await submission(page)).pairs[0]).not.toHaveProperty(
    "renderOverrides",
  );
  await expect(
    page.getByRole("combobox", { name: "第 1 镜 · 客厅镜头方向" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("spinbutton", { name: "第 1 镜 · 客厅镜头起始角度" }),
  ).toBeVisible();
  const save = page.getByRole("button", { name: "保存草稿", exact: true });
  await expect(save).toBeDisabled();
  await page
    .getByRole("button", { name: "预览第 1 镜 · 客厅", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "第 1 镜 · 客厅" });
  await expect(
    dialog.getByRole("img", { name: "本地拍摄点走动路线" }),
  ).toBeVisible();
  await choose(page, "走向拍摄点", "走廊");
  await expect(dialog.getByText("路线示意 · 客厅 → 走廊")).toBeVisible();
  await dialog.getByRole("button", { name: "应用到本镜" }).click();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();
  const input = await page.evaluate(
    () =>
      (window as any).factorySettingsTest.calls.find(
        (call: any) => call.method === "panorama.save",
      ).input,
  );
  expect(input.scenes[0]).toMatchObject({
    yaw: 0,
    direction: 1,
    spatial: { workId: "fixture-work", panoIndex: 0, targetPanoIndex: 2 },
  });
  expect(input.config.cameraMode).toBe("spatial");
});

test("内置房源没有核验日期时仍可查看素材", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/properties/panorama-cc0-sample");
  await expect(page.getByText("资料核验 —")).toBeVisible();
  await page.getByRole("tab", { name: "制作素材", exact: true }).click();
  await expect(page.getByRole("heading", { name: "房源素材" })).toBeVisible();
});

test("缺面 VR 的原图在制作素材可见，并保留重新获取入口", async ({ page }) => {
  await fixture(page);
  await page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState !== "interactive") return;
      const st = (window as any).factorySettingsTest;
      const property = st.workspace.properties.find(
        (p: any) => p.id === "user-property",
      );
      property.details = {
        ...property.details,
        vrUrl: "https://realsee.cn/example",
      };
      st.vrFragments = [
        { index: 2, face: "left", url: "/media/interior-1.jpg" },
      ];
      st.vrJobs[property.id] = {
        phase: "succeeded",
        completed: 0,
        total: 0,
        notice: "已保留 1 张单方向原图",
      };
    });
  });
  await page.goto("/#/properties/user-property?tab=materials");
  await expect(
    page.getByRole("img", { name: "拍摄点 3 · 左面" }),
  ).toBeVisible();
  await expect(
    page.getByText("已保留 1 张单方向原图", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "重新获取完整 VR 素材" }),
  ).toBeEnabled();
});
test("从制作素材保存 VR 链接后自动导入，已有全景图时入口置灰", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/properties/user-property");
  await page.getByRole("tab", { name: "制作素材" }).click();
  await expect(page.getByText("0 张 VR 全景图", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "添加 VR 全景图" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "添加户型图" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "添加普通实拍图" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "添加房源照片" })).toHaveCount(
    0,
  );
  await expect(page.getByText(/AI 扩图|生成 AI 扩图/)).toHaveCount(0);
  const addLink = page.getByRole("button", { name: "粘贴 VR 链接下载" });
  await addLink.click();
  const dialog = page.getByRole("dialog", {
    name: "粘贴 VR 链接下载全景图",
    exact: true,
  });
  const link = dialog.getByRole("textbox", { name: "VR 看房链接" });
  const save = dialog.getByRole("button", { name: "下载全景图" });
  await expect(link).toHaveValue("");
  await save.click();
  await expect(dialog.getByText("请输入 VR 看房链接")).toBeVisible();

  await page.evaluate(() => {
    (window as any).factorySettingsTest.failNextVrImport = true;
  });
  await link.evaluate((input) => {
    const data = new DataTransfer();
    data.setData("text/plain", "房源 VR 看房：【https://realsee.cn/example】");
    input.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(link).toHaveValue("https://realsee.cn/example");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "链接已保存，全景图导入失败（模拟导入超时）",
  );
  await expect(link).toHaveValue("https://realsee.cn/example");
  await expect(save).toBeEnabled();

  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: "VR 客厅", exact: true }),
  ).toHaveAttribute("src", "/media/interior-1.jpg");
  await expect(page.getByText("1 张 VR 全景图", { exact: true })).toBeVisible();
  await expect(addLink).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "从贝壳获取房源素材" }),
  ).toBeEnabled();
  const { details, requests } = await page.evaluate(() => {
    const { workspace, calls } = (window as any).factorySettingsTest;
    return {
      details: workspace.properties.find((p: any) => p.id === "user-property")
        .details,
      requests: calls.filter(
        (call: any) =>
          call.method === "updateProperty" ||
          call.method === "panorama.property-vr-import",
      ),
    };
  });
  expect(details).toEqual({
    orientation: "南",
    vrUrl: "https://realsee.cn/example",
  });
  expect(requests).toEqual([
    { method: "updateProperty", input: "user-property" },
    {
      method: "panorama.property-vr-import",
      input: { propertyId: "user-property" },
    },
    {
      method: "panorama.property-vr-import",
      input: { propertyId: "user-property" },
    },
  ]);
});

test("制作素材按全景图、户型图、普通实拍图分类管理，支持筛选、编辑与单张删除", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/properties/user-property?tab=materials");
  await expect(page.getByText("0 张 VR 全景图", { exact: true })).toBeVisible();
  await expect(page.getByText("0 张户型图", { exact: true })).toBeVisible();
  await expect(page.getByText("0 张普通实拍图", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "添加 VR 全景图" }).click();
  await expect(page.getByText("1 张 VR 全景图", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "添加户型图" }).click();
  await expect(page.getByText("1 张户型图", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "添加普通实拍图" }).click();
  await expect(page.getByText("1 张普通实拍图", { exact: true })).toBeVisible();

  // 测试顶部分类筛选切换
  await page.getByText("户型图 (1)", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "1 张户型图" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "1 张 VR 全景图" }),
  ).toHaveCount(0);
  await page.getByText("全部 (3)", { exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "1 张 VR 全景图" }),
  ).toBeVisible();

  // 编辑普通实拍图名称、备注并切换分类
  await page.getByRole("button", { name: "编辑 小区实拍 3" }).click();
  const editDialog = page.getByRole("dialog", { name: "编辑素材信息" });
  await editDialog
    .getByRole("textbox", { name: "素材名称" })
    .fill("南向中心花园");
  await editDialog
    .getByRole("textbox", { name: "画面备注" })
    .fill("下午采光充足，窗外正对园林水系");
  await editDialog.getByRole("button", { name: "保存修改" }).click();
  await expect(editDialog).toHaveCount(0);
  await expect(page.getByText("南向中心花园", { exact: true })).toBeVisible();
  await expect(
    page.getByText("下午采光充足，窗外正对园林水系", { exact: true }),
  ).toBeVisible();

  // 单张删除实拍图
  await page.getByRole("button", { name: "删除 南向中心花园" }).click();
  const confirmDialog = page.getByRole("dialog");
  await confirmDialog.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByText("0 张普通实拍图", { exact: true })).toBeVisible();
  await expect(page.getByText("南向中心花园", { exact: true })).toHaveCount(0);
});

test("素材详情读取中不显示零张，读取完成后显示实际数量", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/properties");
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.materialReadWait = new Promise<void>((resolve) => {
      state.finishMaterialRead = resolve;
    });
    state.spatialImports.add("user-property");
  });
  await page.goto("/#/properties/user-property?tab=materials");
  await expect(
    page.getByText("正在读取房源素材…", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("素材分类筛选")).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).factorySettingsTest.finishMaterialRead(),
  );
  await expect(page.getByText("VR 全景图 (1)", { exact: true })).toBeVisible();
});

test("无 VR 的房源卡片和素材分类显示图片进度，返回列表后仍能继续查看", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/properties");
  await page.evaluate(() => {
    const st = (window as any).factorySettingsTest;
    st.workspace.properties[1].importStatus = "incomplete";
    st.imageProgress = {
      "user-property": { group: "floorplan", saved: 0, total: 1, failed: 0 },
    };
  });
  const card = page
    .locator(".property-card")
    .filter({ hasText: "本人房源联调测试" });
  const footerStatus = card.locator("footer").getByRole("status");
  await expect(footerStatus).toContainText("户型图已就绪 0/1 张");
  await expect(card.getByText("户型图已就绪 0/1 张")).toHaveCount(1);
  await expect(
    page.locator(".property-card").filter({
      has: page.locator('a[href="#/properties/panorama-cc0-sample"]'),
    }),
  ).not.toContainText("户型图已就绪");
  await card.locator('a[href="#/properties/user-property"]').first().click();
  await page.getByRole("tab", { name: "制作素材" }).click();
  await expect(page.getByRole("region", { name: /张户型图/ })).toContainText(
    "户型图已就绪 0/1 张",
  );
  await page.evaluate(() => {
    (window as any).factorySettingsTest.imageProgress["user-property"] = {
      group: "interior",
      saved: 7,
      total: 19,
      failed: 1,
    };
  });
  await expect(
    page.getByRole("region", { name: /张普通实拍图/ }),
  ).toContainText("房源实拍图已就绪 7/19 张，1 张失败");
  await page
    .getByRole("link", { name: "房源画册", exact: true })
    .last()
    .click();
  await expect(footerStatus).toContainText("房源实拍图已就绪 7/19 张");
  await page.evaluate(() => {
    (window as any).factorySettingsTest.imageProgress = {};
  });
  await expect(card).not.toContainText("房源实拍图已就绪");
});

test("房源卡片左下角同时显示 VR 和小区实景的进度", async ({ page }) => {
  await fixture(page);
  await page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState !== "interactive") return;
      const state = (window as any).factorySettingsTest;
      Object.assign(state.workspace.properties[1], {
        importStatus: "importing",
        vrImport: { phase: "downloading", completed: 2, total: 8 },
      });
      state.imageProgress = {
        "user-property": { group: "community", saved: 1, total: 3, failed: 0 },
      };
    });
  });
  await page.goto("/#/properties");
  const card = page
    .locator(".property-card")
    .filter({ hasText: "本人房源联调测试" });
  const lines = card
    .locator("footer")
    .getByRole("status")
    .locator('[data-status="importing"]');
  await expect(lines).toHaveText([
    "VR 获取中（2/8）",
    "小区实景图已就绪 1/3 张",
  ]);
  await expect(card.getByText("小区实景图已就绪 1/3 张")).toHaveCount(1);
  await page.goto("/#/studio?propertyId=user-property");
  const studioCard = page
    .locator(".wizard-property-card")
    .filter({ hasText: "101140860601" });
  await expect(studioCard).toContainText("VR 获取中（2/8）");
  await expect(studioCard).toBeDisabled();
  await expect(studioCard).toHaveAttribute("aria-pressed", "false");
  await page.getByText("只看实景就绪", { exact: true }).click();
  await expect(studioCard).toHaveCount(0);
});

test("空素材房源从直达链接也不能选入，素材就绪后才可开始取景", async ({
  page,
}) => {
  await fixture(page);
  await page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState !== "interactive") return;
      const property = (window as any).factorySettingsTest.workspace
        .properties[1];
      if (!sessionStorage.getItem("test-has-panorama")) {
        Object.assign(property, {
          importStatus: "incomplete",
          panoramas: [],
          images: [],
        });
      }
    });
  });
  await page.goto("/#/studio?propertyId=user-property");
  const card = page
    .locator(".wizard-property-card")
    .filter({ hasText: "101140860601" });
  await expect(card).toContainText("缺少 3D 实景");
  await expect(card).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: /2 实景取景/ })).toBeDisabled();
  await page.evaluate(() => sessionStorage.setItem("test-has-panorama", "1"));
  await page.goto("/#/studio");
  await page.reload();
  await expect(card).toContainText("3D 实景已就绪");
  await card.click();
  await expect(card).toHaveAttribute("aria-pressed", "true");
});

test("已导入房源补取素材时，贝壳显示下架就提示更换并停止下载", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/properties/user-property?tab=materials");
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.workspace.properties[1].details.vrUrl = "https://realsee.cn/old";
    state.beikeBrowserDetail = {
      city: "北京",
      houses: [],
      returned: 0,
      browserLookup: "absent",
    };
  });
  await page.getByRole("button", { name: "从贝壳获取房源素材" }).click();
  const notice = page.getByRole("dialog").filter({ hasText: "该房源已下架" });
  await expect(notice).toContainText("请更换房源");
  await notice.getByRole("button", { name: "知道了" }).click();
  expect(
    await page.evaluate(() =>
      (window as any).factorySettingsTest.calls.filter((c: any) =>
        [
          "beikeCli.detail",
          "updateProperty",
          "panorama.property-beike-images",
          "panorama.property-vr-import",
        ].includes(c.method),
      ),
    ),
  ).toEqual([]);
});

test("制作素材整套获取，登录取消时不回退，VR 失败可单独重试并保留其他素材", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/properties/user-property?tab=materials");
  await page.evaluate(() => {
    const st = (window as any).factorySettingsTest,
      property = st.workspace.properties[1];
    property.details.vrUrl = "https://realsee.cn/old";
    st.beikeLoggedIn = false;
    st.beikeBrowserDetail = {
      city: property.city,
      returned: 1,
      houses: [
        {
          id: property.propertyNumber,
          vrUrl: "https://realsee.cn/new",
          floorPlanUrls: ["https://p.ljcdn.com/plan.jpg"],
          interiorPhotos: [
            { url: "https://p.ljcdn.com/room.jpg", label: "客厅" },
          ],
          communityPhotos: [
            { url: "https://p.ljcdn.com/garden.jpg", label: "小区实景图" },
          ],
        },
      ],
    };
  });
  const fetchMaterials = page.getByRole("button", {
    name: "从贝壳获取房源素材",
  });
  await fetchMaterials.click();
  await page.getByRole("button", { name: /^取\s*消$/ }).click();
  expect(
    await page.evaluate(() =>
      (window as any).factorySettingsTest.calls.some((c: any) =>
        [
          "beikeCli.detail",
          "updateProperty",
          "panorama.property-beike-images",
        ].includes(c.method),
      ),
    ),
  ).toBe(false);
  await page.evaluate(() => {
    (window as any).factorySettingsTest.failNextVrImport = true;
  });
  await fetchMaterials.click();
  await page.getByRole("button", { name: "去登录" }).click();
  await expect(page.getByText(/链接已保存，全景图导入失败/)).toBeVisible();
  const openOtherAndReturn = async () => {
    await page
      .getByRole("link", { name: "房源画册", exact: true })
      .last()
      .click();
    await page
      .locator('a[href="#/properties/panorama-cc0-sample"]')
      .first()
      .click();
    await expect(
      page.getByText("链接已保存，全景图导入失败", { exact: false }),
    ).toHaveCount(0);
    await page
      .getByRole("link", { name: "房源画册", exact: true })
      .last()
      .click();
    await page.locator('a[href="#/properties/user-property"]').first().click();
    await page.getByRole("tab", { name: "制作素材" }).click();
  };
  await openOtherAndReturn();
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.vrDownloadWait = new Promise<void>((resolve) => {
      state.finishVrDownload = resolve;
    });
  });
  await page.getByRole("button", { name: "重试导入全景图" }).click();
  await expect(page.getByText("正在下载 VR 素材 1/5")).toBeVisible();
  await openOtherAndReturn();
  await expect(fetchMaterials).toBeDisabled();
  await page.evaluate(() => {
    (window as any).factorySettingsTest.finishVrDownload();
  });
  await expect(page.getByText("1 张 VR 全景图", { exact: true })).toBeVisible();
  await fetchMaterials.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).factorySettingsTest.calls.filter(
            (c: any) => c.method === "panorama.property-beike-images",
          ).length,
      ),
    )
    .toBe(2);
  const { calls, workspace } = await page.evaluate(() => {
    const { calls, workspace } = (window as any).factorySettingsTest;
    return { calls, workspace };
  });
  expect(workspace.properties[1].details).toMatchObject({
    orientation: "南",
    vrUrl: "https://realsee.cn/new",
  });
  expect(
    calls.filter((c: any) => c.method === "panorama.property-beike-images")[0]
      .input,
  ).toMatchObject({
    floorplan: [{ label: "户型图 1", url: "https://p.ljcdn.com/plan.jpg" }],
    interior: [{ label: "客厅", url: "https://p.ljcdn.com/room.jpg" }],
    community: [{ label: "小区实景图", url: "https://p.ljcdn.com/garden.jpg" }],
  });
});

test("保存新增或更换的 VR 链接自动导入对应房源", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/properties");
  await page.getByRole("button", { name: "手动添加", exact: true }).click();
  const form = page.getByRole("dialog");
  for (const [label, value] of Object.entries({
    房源标题: "全景房源",
    房源号: "VR-123",
    小区名称: "全景小区",
    "总价（万元）": "200",
    "建筑面积（平方米）": "80",
    "VR 看房链接": "https://realsee.cn/first",
  }))
    await form.getByLabel(label, { exact: true }).fill(value);
  await form.getByRole("button", { name: "保存房源" }).click();
  await expect(page).toHaveURL(/properties\/new-property$/);
  await expect(form).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as any).factorySettingsTest.calls.find(
          (c: any) => c.method === "panorama.property-vr-import",
        ).input.background,
    ),
  ).toBe(true);
  await page.getByRole("tab", { name: "制作素材" }).click();
  await expect(page.getByText("1 张 VR 全景图", { exact: true })).toBeVisible();

  for (const [label, value] of [
    ["朝向", "南"],
    ["VR 看房链接", "https://realsee.cn/second"],
    ["VR 看房链接", "https://example.com/unsupported"],
    ["VR 看房链接", ""],
  ]) {
    await page.getByRole("button", { name: "编辑房源" }).click();
    await form.getByLabel(label, { exact: true }).fill(value);
    await form.getByRole("button", { name: "保存修改" }).click();
    await expect(form).toHaveCount(0);
    if (value.endsWith("unsupported"))
      await expect(page.getByText(/房源已保存，全景图导入失败/)).toBeVisible();
  }
  const imports = await page.evaluate(() =>
    (window as any).factorySettingsTest.calls
      .filter((c: any) => c.method === "panorama.property-vr-import")
      .map((c: any) => c.input.propertyId),
  );
  expect(imports).toEqual(["new-property", "new-property", "new-property"]);
  await expect(page.getByText("1 张 VR 全景图", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "粘贴 VR 链接下载" }),
  ).toBeDisabled();
});

test("贝壳未配置时可从正式房源导入切换到手动添加", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/properties?import=1");
  const dialog = page.getByRole("dialog", { name: "从贝壳找房", exact: true });
  await expect(dialog.getByRole("status")).toHaveText(
    "暂未开通贝壳快速查询，请改用浏览器查询或手动添加。",
  );
  await expect(
    dialog.getByRole("button", { name: "开始模拟导入" }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "手动添加房源" }).click();
  await expect(
    page.getByRole("dialog", { name: "手动添加房源", exact: true }),
  ).toBeVisible();
});

test("贝壳跨预算勾选按结果城市导入，重试仅提交失败房源", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/properties");
  await page.evaluate(() => {
    const house = {
      id: "BJ-01",
      community: "望京西园",
      title: "两居",
      layout: "2室1厅",
      totalPriceWan: 480,
      unitPrice: 60000,
      areaSqm: 80,
      orientation: "南",
      district: "朝阳",
    };
    const beikeResult: BeikeSearchResult = {
      city: "北京市",
      query: "望京 两居 500万以内",
      strictBudgetWan: 500,
      totalRecalled: 2,
      returned: 2,
      conditions: [],
      houses: [house],
      overBudget: [
        { ...house, id: "BJ-02", community: "望京新城", totalPriceWan: 520 },
      ],
    };
    Object.assign((window as any).factorySettingsTest, {
      beikeResult,
      failNextPropertyNumber: "BJ-02",
    });
  });
  await page.getByRole("button", { name: "导入房源" }).click();
  const dialog = page.getByRole("dialog", { name: "从贝壳找房" });
  const city = dialog.getByRole("combobox", { name: "城市" });
  const location = dialog.getByRole("textbox", { name: "区域、商圈或小区" });
  const layout = dialog.getByRole("combobox", { name: /户型/ });
  const maxPrice = dialog.getByRole("textbox", { name: /最高总价/ });
  const search = dialog.getByRole("button", { name: "搜索房源" });
  const searches = () =>
    page.evaluate(() =>
      (window as any).factorySettingsTest.calls
        .filter((call: any) => call.method === "beikeCli.search")
        .map((call: any) => call.input),
    );

  await expect(dialog.locator(".ant-cascader")).toContainText("北京");
  await expect(dialog.getByText("按房源号查询", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("贝壳房源号", { exact: true })).toHaveCount(0);
  await expect(location).toHaveValue("");
  await dialog.getByRole("button", { name: "望京 · 两居 · 500万以内" }).click();
  await expect(location).toHaveValue("望京");
  await expect(dialog.getByText("两居", { exact: true })).toBeVisible();
  await expect(maxPrice).toHaveValue("500");
  await dialog.getByRole("button", { name: "望京", exact: true }).click();
  await expect(maxPrice).toHaveValue("");
  await expect(dialog.getByText("不限", { exact: true })).toBeVisible();
  expect(await searches()).toEqual([]);

  await search.click();
  const withinBudget = dialog.getByRole("checkbox", { name: /望京西园/ });
  const overBudget = dialog.getByRole("checkbox", { name: /望京新城/ });
  await expect(withinBudget).toBeVisible();
  expect(await searches()).toEqual([{ city: "北京", query: "望京" }]);

  await layout.click();
  await page.getByRole("option", { name: "两居", exact: true }).click();
  await maxPrice.fill("500万元");
  await search.click();
  await expect(
    page.getByText("最高总价请输入大于 0 的数字，例如 500"),
  ).toBeVisible();
  expect(await searches()).toHaveLength(1);

  await maxPrice.fill("５００");
  await location.press("Enter");
  await expect.poll(searches).toEqual([
    { city: "北京", query: "望京" },
    { city: "北京", query: "望京 两居 500万以内" },
  ]);
  await expect(overBudget).toHaveAccessibleName(/超预算/);
  await withinBudget.check();
  await overBudget.check();
  await expect(withinBudget).toBeChecked();
  await city.click();
  await city.fill("上海");
  await page
    .locator(".ant-cascader-menu-item")
    .filter({ hasText: "上海" })
    .first()
    .click();
  await expect(dialog.locator(".ant-cascader")).toContainText("上海");
  await dialog.getByRole("button", { name: "导入选中（2）" }).click();
  await expect(withinBudget).not.toBeChecked();
  await expect(overBudget).toBeChecked();
  await dialog.getByRole("button", { name: "导入选中（1）" }).click();
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  const attempts = await page.evaluate(() =>
    (window as any).factorySettingsTest.calls
      .filter((call: any) => call.method === "createProperty")
      .map(({ input }: any) => [input.propertyNumber, input.city]),
  );
  expect(attempts).toEqual([
    ["BJ-01", "北京市"],
    ["BJ-02", "北京市"],
    ["BJ-02", "北京市"],
  ]);
});

test("贝壳按房源号查询并确认导入精确匹配的房源", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fixture(page);
  await page.goto("/#/properties");
  const id = "101138285186";
  const house = {
    id,
    title: "大西洋新城E区 2室1厅 77㎡ 540万",
    community: "大西洋新城E区",
    district: "望京",
    totalPriceWan: 540,
    unitPrice: 70000,
    areaSqm: 77,
    layout: "2室1厅1厨2卫",
    orientation: "南,西北",
    builtYear: "2010年",
    status: "在售",
  };
  await page.evaluate(
    (detail: BeikeDetailResult) => {
      (window as any).factorySettingsTest.beikeDetail = detail;
    },
    { city: "北京市", returned: 1, houses: [house] },
  );
  await page.getByRole("button", { name: "导入房源" }).click();
  const dialog = page.getByRole("dialog", { name: "从贝壳找房" });
  await dialog.getByText("按房源号查询", { exact: true }).click();
  const field = dialog.getByLabel("贝壳房源号", { exact: true });
  const submit = dialog.getByRole("button", { name: "查询房源" });
  const add = dialog.getByRole("button", { name: "导入这套房源" });
  const calls = (method: string) =>
    page.evaluate(
      (method) =>
        (window as any).factorySettingsTest.calls
          .filter((call: any) => call.method === method)
          .map((call: any) => call.input),
      method,
    );

  await field.fill("101,102");
  await submit.click();
  await expect(page.getByText("请输入一个纯数字的贝壳房源号")).toBeVisible();
  expect(await calls("beikeCli.detail")).toEqual([]);

  // CLI retains a record for this number even after the public listing disappears.
  await field.fill(id);
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "该房源已下架，无法获取素材。请更换房源。",
  );
  await expect(add).toHaveCount(0);
  expect(await calls("beikeCli.detail")).toEqual([]);
  expect(await calls("panorama.property-beike-images")).toEqual([]);

  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.beikeBrowserDetail = {
      ...state.beikeDetail,
      returned: 0,
      houses: [],
      browserLookup: "unavailable",
    };
  });
  await submit.click();
  await expect(
    page.getByText("贝壳房源页面读取失败，请稍后重新查询。"),
  ).toBeVisible();
  await expect(dialog.getByText(/该房源已下架/)).toHaveCount(0);
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.beikeBrowserDetail = state.beikeDetail;
  });
  await field.fill(" １０１１３８２８５１８６ ");
  await field.press("Enter");
  await expect(dialog.getByRole("status")).toContainText("在售");
  await expect(
    dialog.getByRole("checkbox", { name: /大西洋新城E区/ }),
  ).toBeChecked();
  expect(await calls("beikeCli.detail")).toEqual([]);
  expect(await calls("createProperty")).toEqual([]);

  await add.click();
  await expect(page.getByText("已导入 1 套贝壳房源")).toBeVisible();
  await expect(add).toHaveCount(0);
  expect(await calls("createProperty")).toEqual([
    expect.objectContaining({
      propertyNumber: id,
      title: house.title,
      city: "北京市",
      priceCents: 540_000_000,
      areaSqm: 77,
      details: expect.objectContaining({
        buildingAge: "2010年",
        listingStatus: "在售",
      }),
    }),
  ]);
  expect(await calls("panorama.property-beike-images")).toContainEqual(
    expect.objectContaining({ city: "北京市", number: id, fromBrowser: true }),
  );
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("main").getByText(house.title, { exact: true }),
  ).toBeVisible();
});

test("贝壳同一房源经两种方式导入后共用详情展示", async ({ page }) => {
  await fixture(page);
  const house = {
    id: "108403741204",
    title: "新燕花园",
    community: "新燕花园",
    district: "天河区",
    totalPriceWan: 238,
    areaSqm: 73,
    layout: "2室2厅1卫",
    orientation: "西南",
    transaction: "满五年",
  };
  const cli = {
    city: "广州",
    returned: 1,
    houses: [{ ...house, highlights: "满五年/地铁" }],
  };
  const browser = {
    city: "广州",
    returned: 1,
    houses: [
      {
        ...house,
        description: house.transaction,
        sellingPoints: ["满五年", "地铁"],
        vrUrl: "https://open.realsee.com/ke/demo/",
      },
    ],
  };
  const summaries: string[] = [];
  for (const source of ["快速查询", "浏览器查询（可同步 VR）"]) {
    await page.goto("/#/properties");
    await page.evaluate(
      ({ cli, browser }) => {
        Object.assign((window as any).factorySettingsTest, {
          beikeResult: {
            ...cli,
            query: "新燕花园",
            conditions: [],
            totalRecalled: 1,
            overBudget: [],
          },
          beikeBrowserDetail: browser,
        });
      },
      { cli, browser },
    );
    await page.getByRole("button", { name: "导入房源" }).click();
    const dialog = page.getByRole("dialog", { name: "从贝壳找房" });
    if (source !== "快速查询")
      await dialog.getByText("按房源号查询", { exact: true }).click();
    await expect(dialog.getByLabel("房源号查询来源")).toHaveCount(0);
    await dialog.getByLabel("城市", { exact: true }).fill("广州");
    await page
      .locator(".ant-cascader-menu-item")
      .filter({ hasText: "广州" })
      .first()
      .click();
    if (source === "快速查询") {
      await dialog.getByLabel("区域、商圈或小区").fill("新燕花园");
      await dialog.getByRole("button", { name: "搜索房源" }).click();
      await dialog.getByRole("checkbox").check();
      await dialog.getByRole("button", { name: "导入选中（1）" }).click();
    } else {
      await dialog.getByLabel("贝壳房源号", { exact: true }).fill(house.id);
      await dialog
        .getByRole("button", { name: "查询房源", exact: true })
        .click();
      await dialog.getByRole("button", { name: "导入这套房源" }).click();
    }
    await expect(page.getByText("已导入 1 套贝壳房源")).toBeVisible();
    const starts = await page.evaluate(
      () =>
        (window as any).factorySettingsTest.calls.filter(
          (c: any) => c.method === "panorama.property-vr-import",
        ).length,
    );
    expect(starts).toBe(source === "浏览器查询（可同步 VR）" ? 1 : 0);
    if (source === "快速查询")
      await dialog
        .getByRole("button", { name: "关闭", exact: true })
        .last()
        .click();
    else await expect(dialog).not.toBeVisible();
    await page
      .locator('a[href="#/properties/beike-' + house.id + '"]')
      .first()
      .click();
    const sheet = page.locator(".property-info-sheet");
    await expect(sheet).toContainText("新燕花园");
    await expect(sheet.getByText("VR 看房链接", { exact: true })).toHaveCount(
      source === "浏览器查询（可同步 VR）" ? 1 : 0,
    );
    summaries.push(
      (await sheet.innerText())
        .replace("VR 看房链接", "")
        .replace(/\s+/g, " ")
        .trim(),
    );
    await page.reload();
  }
  expect(summaries[1]).toEqual(summaries[0]);
});

test("贝壳浏览器从平台账号检查登录，CLI 未配置时也能按房源号导入 VR", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/settings/platforms");
  const account = page.getByRole("region", { name: "贝壳账号" });
  await expect(account.getByText("待检查")).toBeVisible();
  await page.evaluate(() => {
    (window as any).factorySettingsTest.beikeLoggedIn = false;
  });
  await account.getByRole("button", { name: "检查贝壳登录状态" }).click();
  await expect(account.getByText("未登录", { exact: true })).toBeVisible();
  await account.getByRole("button", { name: "登录贝壳账号" }).click();
  await expect(account.getByText("已登录", { exact: true })).toBeVisible();
  await page.reload();
  await expect(account.getByRole("heading")).toContainText("13****89");
  await expect(account.getByText("已登录", { exact: true })).toBeVisible();
  await expect(account.locator("time")).toHaveAttribute(
    "datetime",
    "2026-11-28T09:00:00.000Z",
  );
  const reopenedCalls = await page.evaluate(() =>
    (window as any).factorySettingsTest.calls
      .map((entry: { method: string }) => entry.method)
      .filter((method: string) => method.startsWith("beikeBrowser.")),
  );
  expect(new Set(reopenedCalls)).toEqual(new Set(["beikeBrowser.record"]));
  await page.goto("/#/properties?import=1");
  const id = "101141001564";
  const links = {
    vrUrl: "https://open.realsee.com/ke/demo/",
    listingUrl: `https://m.ke.com/bj/ershoufang/${id}.html`,
  };
  await page.evaluate(
    ({ id, links }) => {
      (window as any).factorySettingsTest.beikeBrowserDetail = {
        city: "北京",
        returned: 1,
        houses: [
          {
            id,
            title: "浏览器测试房源",
            description: "网页核心卖点",
            floorPlanUrls: ["https://p.ljcdn.com/hdic-frame/current.png"],
            sellingPoints: ["满五年", "精装修"],
            transaction: "抵押信息：无抵押",
            community: "测试小区",
            totalPriceWan: 480,
            areaSqm: 59.48,
            layout: "3室1厅",
            ...links,
          },
        ],
      };
    },
    { id, links },
  );
  const dialog = page.getByRole("dialog", { name: "从贝壳找房" });
  await dialog.getByRole("button", { name: "使用浏览器按房源号查询" }).click();
  await page.evaluate(() => {
    (window as any).factorySettingsTest.beikeLoggedIn = false;
  });
  await expect(page.getByRole("button", { name: "去登录" })).toHaveCount(0);
  await dialog.getByLabel("贝壳房源号", { exact: true }).fill(id);
  await dialog.getByRole("button", { name: "查询房源", exact: true }).click();
  await page.getByRole("button", { name: /^取\s*消$/ }).click();
  await expect(dialog.getByLabel("贝壳房源号", { exact: true })).toHaveValue(
    id,
  );
  await dialog.getByRole("button", { name: "查询房源", exact: true }).click();
  await page.getByRole("button", { name: "去登录", exact: true }).click();
  await expect(dialog.getByText(/含 VR 看房链接/)).toBeVisible();
  await dialog.getByRole("button", { name: "导入这套房源" }).click();
  const calls = await page.evaluate(
    () => (window as any).factorySettingsTest.calls,
  );
  expect(calls).toContainEqual({
    method: "beikeBrowser.detail",
    input: { city: "北京", number: id },
  });
  expect(calls).toContainEqual({
    method: "panorama.property-beike-images",
    input: {
      propertyId: "new-property",
      city: "北京",
      number: id,
      fromBrowser: true,
      interior: [],
      community: [],
      floorplan: [
        {
          url: "https://p.ljcdn.com/hdic-frame/current.png",
          label: "户型图 1",
        },
      ],
    },
  });
  expect(calls).toContainEqual({
    method: "panorama.property-vr-import",
    input: {
      propertyId: "new-property",
      background: true,
      fromListing: true,
    },
  });
  await expect(
    page.locator(".property-card").filter({ hasText: "测试小区" }),
  ).toContainText("3D 实景已就绪");
  expect(calls).toContainEqual({
    method: "createProperty",
    input: expect.objectContaining({
      propertyNumber: id,
      description: "网页核心卖点",
      sellingPoints: ["满五年", "精装修"],
      details: expect.objectContaining({
        ...links,
        transactionAttributes: "抵押信息：无抵押",
      }),
    }),
  });
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    const saved = state.workspace.properties.find(
      (item: { id: string }) => item.id === "new-property",
    );
    saved.description = "手动填写的说明";
    saved.sellingPoints = ["自定义卖点"];
    delete saved.details.transactionAttributes;
  });
  await page.getByRole("button", { name: "导入房源" }).click();
  await expect(dialog.getByText("已在房源中心", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "从贝壳查询补全资料" }).click();
  await dialog.getByRole("button", { name: "补全已有房源" }).click();
  await expect(page.getByText("已补全房源资料")).toBeVisible();
  const saved = await page.evaluate(() =>
    (window as any).factorySettingsTest.workspace.properties.find(
      (item: { id: string }) => item.id === "new-property",
    ),
  );
  expect(saved.description).toBe("手动填写的说明");
  expect(saved.sellingPoints).toEqual(["自定义卖点", "满五年", "精装修"]);
  expect(saved.details.transactionAttributes).toBe("抵押信息：无抵押");
  await expect(dialog).not.toBeVisible();
  await page.locator('a[href="#/properties/new-property"]').first().click();
  await expect(page.locator(".property-unit-price")).toHaveText(
    "单价约 80,699 元／平方米",
  );
  await expect(
    page.getByText("抵押信息：无抵押", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("VR 看房链接", { exact: true })).toBeVisible();
  await expect(page.getByText("查看贝壳页面资料")).toHaveCount(0);
});

for (const scenario of ["absent", "unresolved", "failed"] as const) {
  test(`贝壳浏览器导入后保留房源并显示 VR 状态 · ${scenario}`, async ({
    page,
  }) => {
    await fixture(page);
    await page.goto("/#/properties?import=1");
    await page.evaluate((scenario) => {
      const state = (window as any).factorySettingsTest;
      state.beikeLoggedIn = true;
      state.beikeBrowserDetail = {
        city: "北京",
        returned: 1,
        houses: [
          {
            id: "102030405",
            title: "全景流程测试",
            community: "全景流程测试",
            district: "朝阳",
            totalPriceWan: 300,
            areaSqm: 77,
            layout: "两居",
            browserVr: scenario === "failed" ? "available" : scenario,
            vrUrl:
              scenario === "failed" ? "https://realsee.cn/test" : undefined,
          },
        ],
      };
      state.failNextVrImport = scenario === "failed";
    }, scenario);
    const dialog = page.getByRole("dialog", { name: "从贝壳找房" });
    await dialog
      .getByRole("button", { name: "使用浏览器按房源号查询" })
      .click();
    await dialog.getByLabel("贝壳房源号", { exact: true }).fill("102030405");
    await dialog.getByRole("button", { name: "查询房源", exact: true }).click();
    await dialog.getByRole("button", { name: "导入这套房源" }).click();
    const card = page
      .locator(".property-card")
      .filter({ hasText: "全景流程测试" });
    await expect(card).toContainText(
      scenario === "absent"
        ? "暂无 VR"
        : scenario === "unresolved"
          ? "暂未读到 VR 链接"
          : "素材未获取完整",
    );
    const methods = () =>
      page.evaluate(() =>
        (window as any).factorySettingsTest.calls.map((c: any) => c.method),
      );
    const calls = await methods();
    expect(
      calls.filter((m: string) => m === "panorama.property-vr-import"),
    ).toHaveLength(scenario === "failed" ? 1 : 0);
    if (scenario === "failed") {
      await card
        .getByRole("link", { name: "全景流程测试", exact: true })
        .click();
      await page.getByRole("tab", { name: "制作素材" }).click();
      await page.getByRole("button", { name: "重试导入全景图" }).click();
      await expect(page.getByText("已保存 1 个 VR 机位")).toBeVisible();
      expect(await methods()).not.toContain("beikeBrowser.vr");
    }
  });
}

test("新视频沿用已保存的模板与配音偏好", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/settings");
  await page.evaluate(() =>
    Object.assign(
      (window as any).factorySettingsTest.workspace.profile.defaults,
      {
        videoTemplate: { id: "standard-tour", version: "1.0.0" },
        voiceId: "public-zh",
      },
    ),
  );
  await openConfig(page);
  await expect(bundle(page, "标准房源带看")).toHaveClass(/is-selected/);
  await expect(
    page.getByText("公共讲解音色 · zh-CN", { exact: true }),
  ).toBeVisible();
  await submitReview(page);
  expect(await submission(page)).toMatchObject({
    pairs: [
      {
        propertyId: "user-property",
        templateId: "fc-standard-tour",
        version: "1.0.0",
      },
    ],
  });
  expect(
    await page.evaluate(
      () => (window as any).factorySettingsTest.rows[0].draft.config.voice,
    ),
  ).toBe("public-zh");
  await expect(page.getByLabel("开场介绍")).toBeVisible();
});

test("只有音轨的开场能从故障提示上传原现场并复制反馈编号", async ({ page }) => {
  await fixture(page, false, true);
  const bytes = 8000 * 4 * 2,
    wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF");
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(bytes, 40);
  await page.route("**/media/test-opening.mp4", (route) =>
    route.fulfill({ contentType: "audio/wav", body: wav }),
  );
  await page.goto("/#/settings/appearance");
  await page.evaluate(() => {
    const desktop = window.desktop!,
      original = desktop.request.bind(desktop);
    const id = "1f90a770-b0dd-48a4-a1d9-384b73e69ef1";
    let attempts = 0;
    desktop.request = async (method, args = []) => {
      if (method === "diagnostics.opening-preview")
        return (args[0] as { reason: string }).reason === "no_frame"
          ? id
          : undefined;
      if (method === "diagnostics.incidents")
        return [
          {
            id,
            stage: "opening",
            action: "opening_first_frame",
            at: new Date().toISOString(),
          },
        ];
      if (method === "diagnostics.upload") {
        if ((args[0] as { incidentId: string })?.incidentId !== id)
          throw Error("选择了错误的现场");
        if (!attempts++) throw Error("模拟网络中断");
        return { id, entries: 3 };
      }
      return original(method, args);
    };
  });
  await page.getByRole("button", { name: "上传并保存视频" }).click();
  const video = page.locator(".opening-library video");
  await video.evaluate(async (element: HTMLVideoElement) => {
    element.muted = true;
    await element.play();
  });
  await expect(
    page.getByText("开场已开始播放，但还没有显示画面"),
  ).toBeVisible();
  await page.getByRole("button", { name: "上传本次故障" }).click();
  await expect(page.getByText("模拟网络中断")).toBeVisible();
  await page.getByRole("link", { name: "偏好与账号" }).click();
  await page.getByRole("tab", { name: "诊断与日志" }).click();
  const diagPanel = page.getByRole("tabpanel", { name: "诊断与日志" });
  await diagPanel.getByRole("tab", { name: /故障现场/ }).click();
  const saved = diagPanel.getByRole("region", { name: "本机保留的故障现场" });
  await expect(saved).toBeVisible();
  await saved
    .getByRole("button", { name: "上传本次故障", exact: true })
    .click();
  await expect(
    page.getByText("1f90a770-b0dd-48a4-a1d9-384b73e69ef1").first(),
  ).toBeVisible();
});

test("诊断与日志独立页支持日志列表查看、详情抽屉、上传重试与放弃和旧链接", async ({
  page,
}, testInfo) => {
  await fixture(page);
  await page.goto("/#/settings/profile");
  await expect(page).toHaveURL(/#\/settings\/account$/);
  await expect(page.getByRole("tab", { name: "经纪人资料" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "默认生成配置" })).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "制作服务状态", exact: true }),
  ).toHaveCount(0);

  await page.getByRole("tab", { name: "软件更新与关于" }).click();
  const aboutPanel = page.getByRole("tabpanel", { name: "软件更新与关于" });
  await expect(
    aboutPanel.getByRole("heading", { name: "上传诊断日志" }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "诊断与日志" }).click();
  await expect(page).toHaveURL(/#\/settings\/diagnostics$/);

  const panel = page.getByRole("tabpanel", { name: "诊断与日志" });
  await expect(
    panel.getByRole("heading", { name: "上传诊断日志" }),
  ).toBeVisible();
  await expect(panel.getByRole("button", { name: "制作诊断" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "刷新状态" })).toHaveCount(0);
  await expect(
    panel.getByText(/百炼配音|贝壳房源接入|本机合成工具/),
  ).toHaveCount(0);

  await page.evaluate(() => {
    const desktop = (window as any).desktop;
    const original = desktop.request;
    let attempts = 0;
    let discarded = false;
    const opId = "6c9493f2-8c53-42db-a9a2-7c4d0f123456";
    const now = new Date();
    const uploaded: any[] = [];
    const opRows = [
      {
        id: "op:" + opId,
        operationId: opId,
        startedAt: new Date(now.getTime() - 2000).toISOString(),
        endedAt: now.toISOString(),
        action: "beikeBrowser.login",
        failedAction: "beike_launch",
        stage: "beike",
        outcome: "failed",
        detail: "browser_exited",
        durationMs: 2000,
        eventCount: 2,
        bgCount: 0,
        hasFailure: true,
        failedEvents: 1,
      },
    ];
    desktop.request = async (method: string, args: unknown[]) => {
      const hasPending = attempts === 1 && !discarded;
      if (method === "diagnostics.pending") return hasPending;
      if (method === "diagnostics.discard-pending") {
        discarded = true;
        return true;
      }
      if (method === "diagnostics.stats")
        return {
          usedBytes: 4096,
          limitBytes: 32 * 1024 * 1024,
          retentionDays: 7,
          fileCount: 1,
          incidentCount: 0,
          maxIncidents: 12,
          uploadCount: uploaded.length,
          pending: hasPending
            ? {
                id: "local-test-log",
                count: 3,
                kind: "window",
                windowStart: new Date(now.getTime() - 900_000).toISOString(),
                windowEnd: now.toISOString(),
              }
            : null,
        };
      if (method === "diagnostics.selection")
        return {
          count: 3,
          omitted: 0,
          start: new Date(now.getTime() - 900_000).toISOString(),
          end: now.toISOString(),
        };
      if (method === "diagnostics.list") {
        const input = (args?.[0] as { keyword?: string; mode?: string }) || {};
        if (input.mode === "events")
          return {
            mode: "events",
            items: [
              {
                id: "ev-1",
                at: now.toISOString(),
                kind: "desktop",
                stage: "beike",
                action: "beike_launch",
                code: "failed",
                detail: "browser_exited",
                operationId: opId,
              },
            ],
            total: 1,
            page: 1,
            pageSize: 15,
            failedCount: 1,
            hiddenPolls: 4,
          };
        const filtered = input.keyword
          ? opRows.filter((r) =>
              ("点击登录贝壳账号 " + r.detail).includes(input.keyword!),
            )
          : opRows;
        return {
          mode: "operations",
          items: filtered,
          total: filtered.length,
          page: 1,
          pageSize: 15,
          failedCount: filtered.length,
          hiddenPolls: 4,
        };
      }
      if (method === "diagnostics.detail")
        return {
          kind: "operation",
          operationId: opId,
          windowStart: new Date(now.getTime() - 2000).toISOString(),
          windowEnd: now.toISOString(),
          entries: [
            {
              eventId: "e-1",
              at: new Date(now.getTime() - 2000).toISOString(),
              kind: "desktop",
              stage: "beike",
              action: "beikeBrowser.login",
              code: "running",
              operationId: opId,
            },
            {
              eventId: "e-2",
              at: now.toISOString(),
              kind: "desktop",
              stage: "beike",
              action: "beike_launch",
              code: "failed",
              detail: "browser_exited",
              operationId: opId,
            },
          ],
        };
      if (method === "diagnostics.uploads") return uploaded;
      if (method === "diagnostics.upload") {
        if (++attempts === 1) throw new Error("本机模拟网络中断");
        const rec = {
          id: "local-test-log",
          uploadedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
          kind: "window",
          action: "beikeBrowser.login",
          entries: 3,
        };
        uploaded.unshift(rec);
        return { id: rec.id, entries: rec.entries };
      }
      return original(method, args);
    };
  });

  await panel.getByRole("button", { name: "刷新" }).click();
  await expect(panel.getByText("点击登录贝壳账号")).toBeVisible();
  await expect(panel.getByText(/浏览器进程在启动时已退出/)).toBeVisible();
  await panel.getByRole("button", { name: "查看" }).click();
  await expect(page.getByText("首次失败 · 启动贝壳浏览器")).toBeVisible();
  await page
    .getByRole("dialog", { name: /日志详情/ })
    .getByRole("button", { name: "关闭" })
    .click();

  await panel.getByText("按事件", { exact: true }).click();
  await expect(panel.getByText("启动贝壳浏览器")).toBeVisible();
  await panel.getByText("按操作", { exact: true }).click();

  await panel.getByRole("button", { name: "上传所选诊断日志" }).click();
  await expect(panel.getByText("日志上传失败")).toBeVisible();
  await expect(panel.getByText("有 1 份诊断日志等待重传")).toBeVisible();
  await panel.getByRole("button", { name: "重试上传原日志" }).click();
  await expect(panel.getByText("诊断日志已上传")).toBeVisible();
  await expect(panel.getByText("local-test-log").first()).toBeVisible();

  await panel.getByRole("tab", { name: /上传记录/ }).click();
  await expect(
    panel
      .getByRole("region", { name: "近期诊断日志上传记录" })
      .getByText("local-test-log"),
  ).toBeVisible();
  await panel.getByRole("tab", { name: /操作日志/ }).click();

  await page.goto("/#/settings/service-status");
  await expect(page).toHaveURL(/#\/settings\/diagnostics$/);
  await page.goto("/#/settings/defaults");
  await expect(page).toHaveURL(/#\/settings\/diagnostics$/);
  for (const width of [1440, 600]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      panel.getByRole("button", { name: "上传所选诊断日志" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: testInfo.outputPath(`diagnostic-upload-${width}.png`),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("tab", { name: "存储管理", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "重置演示数据", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText(
      "保存的个人素材和完成的成片可同步到云端素材库。草稿、制作进度和平台登录状态保存在本机。",
      { exact: true },
    ),
  ).toBeVisible();
});

test("批量选择跨页保留，统一核对可切换任务并连续开始渲染", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fixture(page, true);
  await page.goto("/#/studio/create");
  const first = page.getByRole("button", { name: /房源号 SH100\b/ });
  await first.click();
  const pagination = page.locator(".ant-pagination");
  await pagination.getByTitle("2", { exact: true }).click();
  await page.getByRole("button", { name: /房源号 SH120\b/ }).click();
  await pagination.getByTitle("1", { exact: true }).click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "下一步：实景取景" }).click();
  await configureShots(page, 2);
  await selectPack(page, "标准房源带看");
  await submitReview(page, 2);
  expect((await submission(page)).pairs.map((p: any) => p.propertyId)).toEqual([
    "batch-property-0",
    "batch-property-20",
  ]);
  const tasks = page.getByLabel("本批任务快速切换").getByRole("button");
  await expect(tasks).toHaveCount(2);
  await tasks.nth(1).click();
  await expect(tasks.nth(1)).toHaveClass(/is-active/);
  await tasks.first().click();
  await expect(tasks.first()).toHaveClass(/is-active/);
  await expect(page).toHaveURL(/taskId=review-0(?:&|$)/);
  await page.getByLabel("开场介绍").fill("已审核第一套房源的带看文案。");
  await expect(page.getByRole("button", { name: "保存草稿" })).toBeEnabled();
  await page.getByRole("button", { name: /开始制作并核对下一条/ }).click();
  await expect(page).toHaveURL(/taskId=review-1(?:&|$)/);
  await expect(tasks.nth(1)).toHaveClass(/is-active/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByLabel("开场介绍")).toHaveValue("请确认这条房源文案。");
  const rows = await page.evaluate(
    () => (window as any).factorySettingsTest.rows,
  );
  expect(rows.map((r: any) => r.phase)).toEqual(["queued", "review"]);
  expect(rows[0].draft.segments[0].text).toBe("已审核第一套房源的带看文案。");
});

test("制作入口保留选房草稿，房源直达链接进入导播", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/studio");
  const home = page.getByRole("button", { name: /房源号 101140860601/ });
  await home.click();
  const sidebar = page.locator(".sidebar");
  await sidebar.getByRole("link", { name: "作品与发布" }).click();
  await expect(page).toHaveURL(/#\/publish/);
  await sidebar.getByRole("link", { name: "影像工坊" }).click();
  await expect(home).toHaveAttribute("aria-pressed", "true");
  for (const width of [1440, 1280, 600]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(home).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      )
      .toBe(true);
  }
  await page.goto("/#/studio?propertyId=user-property");
  await expect(page.getByLabel("拍摄点列表")).toBeVisible();
  await expect(nextConfig(page)).toBeDisabled();
});

test("房源中心可直接制作，工厂支持按房源号和素材筛选后多选", async ({
  page,
}) => {
  await fixture(page, true);
  await page.goto("/#/properties");
  await expect(page.getByText("共 1000 套房源")).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: "最高总价" })).toHaveCount(
    0,
  );
  await page
    .locator(".property-card")
    .filter({ has: page.getByText("房源号 SH100", { exact: true }) })
    .getByRole("link", { name: "去拍短片" })
    .click();
  await expect(page.getByLabel("拍摄点列表")).toBeVisible();
  await page.getByRole("button", { name: "上一步", exact: true }).click();
  const search = page.getByRole("textbox", { name: "搜索房源" });
  await search.fill("SH1000");
  const match = page.getByRole("button", { name: /房源号 SH1000\b/ });
  await expect(match).toBeVisible();
  await match.click();
  await search.fill("SH1002");
  const incomplete = page.getByRole("button", { name: /房源号 SH1002\b/ });
  await expect(incomplete).toBeVisible();
  await page.getByText("只看实景就绪", { exact: true }).click();
  await expect(incomplete).toHaveCount(0);
  await search.fill("SH1001");
  await page.getByRole("button", { name: /房源号 SH1001\b/ }).click();
  await page.getByRole("button", { name: "下一步：实景取景" }).click();
  await expect(page.getByLabel("切换本批房源").getByRole("button")).toHaveCount(
    3,
  );
});

test("房源卡片、列表和发布分类按真实成片去重并读取历史发布记录", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/properties");
  const card = page
    .locator(".property-card")
    .filter({ hasText: "本人房源联调测试" });
  await expect(card).toContainText("已生成 2 条视频");
  await expect(card).toContainText("已发布过");
  await page.getByRole("button", { name: /^已发布过\s*1$/ }).click();
  await expect(page.locator(".property-card")).toHaveCount(1);
  await page
    .locator(".ant-segmented-item")
    .filter({ hasText: "表格视图" })
    .click();
  const row = page.getByRole("row").filter({ hasText: "101140860601" });
  await expect(row).toContainText("已生成 2 条视频");
  await expect(row).toContainText("已发布过");
});

test("手动选图从空列表开始并按用户调序提交", async ({ page }) => {
  await fixture(page, false, false, true);
  await page.goto("/#/studio?propertyId=user-property");
  const slots = page.locator(".wizard-film-slot.is-filled");
  await expect(slots).toHaveCount(0);
  await expect(nextConfig(page)).toBeDisabled();
  await selectSixViews(page);
  await slots.nth(2).getByTitle("前移").click();
  await nextConfig(page).click();
  await submitReview(page);
  const input = await submission(page);
  expect(input.sceneIdsByProperty["user-property"]).toEqual(
    ["1:front", "1:left", "1:back", "1:right", "2:front", "2:back"].map(
      (s) => "user-property-scene-" + s,
    ),
  );
});

test("封面首镜预览失败可单独重试并保留六镜的顺序", async ({ page }) => {
  await fixture(page, false, false, true);
  await page.goto("/#/studio?propertyId=user-property");
  await page.getByLabel("拍摄点列表").waitFor();
  await page.evaluate(() => {
    const bridge = window.desktop!;
    const request = bridge.request.bind(bridge);
    bridge.request = async (method, args = []) => {
      if (method === "panorama.factory-shot-preview") {
        if (!Reflect.get(window, "firstShotRepaired"))
          throw Error("素材暂时不可读");
        return { url: "/media/interior-1.jpg" };
      }
      return request(method, args);
    };
  });
  await selectSixViews(page);
  const slots = page.locator(".wizard-film-slot.is-filled");
  const labels = await slots.locator(".wizard-film-order").allTextContents();
  await page.route("**/missing-first-shot.jpg", (route) =>
    route.fulfill({ contentType: "image/jpeg", body: "broken thumbnail" }),
  );
  await slots
    .first()
    .locator("img")
    .evaluate((img: HTMLImageElement) => {
      img.src = "/missing-first-shot.jpg";
    });
  await expect(
    slots.first().getByRole("button", { name: "重试此镜" }),
  ).toBeVisible();
  await expect(slots.locator("img")).toHaveCount(5);
  await page.evaluate(() => Reflect.set(window, "firstShotRepaired", true));
  await slots.first().getByRole("button", { name: "重试此镜" }).click();
  await expect
    .poll(() =>
      slots
        .first()
        .locator("img")
        .evaluate((el: HTMLImageElement) => el.naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(slots).toHaveCount(6);
  expect(await slots.locator(".wizard-film-order").allTextContents()).toEqual(
    labels,
  );
  await expect(nextConfig(page)).toBeEnabled();
});

test("工厂选满六镜后切换导航能恢复草稿并清空重来", async ({ page }) => {
  await fixture(page, false, false, true);
  await page.goto("/#/studio?propertyId=user-property");
  await selectSixViews(page);
  const slots = page.getByRole("button", { name: /移除第 .* 镜/ });
  await expect(slots).toHaveCount(6);
  await page
    .locator(".sidebar")
    .getByRole("link", { name: /房源画册/ })
    .click();
  await page
    .locator(".sidebar")
    .getByRole("link", { name: "影像工坊" })
    .click();
  await expect(slots).toHaveCount(6);
  await page.getByRole("button", { name: "清空草稿" }).click();
  await expect(
    page.getByRole("button", { name: /下一步：实景取景/ }),
  ).toBeDisabled();
  await page.getByRole("button", { name: /房源号 101140860601/ }).click();
  await page.getByRole("button", { name: "下一步：实景取景" }).click();
  await selectSixViews(page);
  await page.getByRole("button", { name: /下一步：声画定调/ }).click();
  await page
    .getByRole("button", { name: "免费生成 1 条文稿，进入审阅" })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).factorySettingsTest.calls.filter(
            (call: any) => call.method === "panorama.factory-create",
          ).length,
      ),
    )
    .toBe(1);
  await page
    .locator(".sidebar")
    .getByRole("link", { name: /房源画册/ })
    .click();
  await page
    .locator(".sidebar")
    .getByRole("link", { name: "影像工坊" })
    .click();
  await expect(
    page.getByRole("button", { name: /下一步：实景取景/ }),
  ).toBeDisabled();
});

test("合集上传、试听互斥和开场改名在设置页生效", async ({ page }) => {
  await fixture(page, false, true);
  await page.route("**/media/bgm-test.mp3", (route) =>
    route.fulfill({
      path: "apps/desktop/electron/panorama/music/warm-v1.mp3",
      contentType: "audio/mpeg",
    }),
  );
  await page.goto("/#/settings/music");
  await page.getByRole("button", { name: "新建合集" }).click();
  await page.getByRole("textbox", { name: "合集名称" }).fill("高端大平层");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /保\s*存/ })
    .click();
  await page.getByRole("button", { name: "上传音乐" }).click();
  await expect(page.getByText("已导入 1 首音乐，跳过 0 首重复")).toBeVisible();
  const first = page.getByLabel("试听 暖意"),
    next = page.getByLabel("试听 我的试听");
  await first.evaluate((el: HTMLAudioElement) => el.play());
  await next.evaluate((el: HTMLAudioElement) => el.play());
  await expect(first).toHaveJSProperty("paused", true);
  await expect(next).toHaveJSProperty("paused", false);
  await page.goto("/#/settings/appearance");
  await page.getByRole("button", { name: "上传并保存视频" }).click();
  await page
    .getByRole("button", { name: /^改\s*名$/ })
    .first()
    .click();
  await page
    .getByRole("textbox", { name: "开场视频名称" })
    .fill("昆明刚需三房开场");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /保\s*存/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "昆明刚需三房开场" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "昆明刚需三房开场" }),
  ).toBeVisible();
});

test("云南选城、最近城市、已有房源和空壳详情", async ({ page }) => {
  await fixture(page);
  await page.goto("/#/properties");
  async function seed(empty = false) {
    await page.evaluate((blank) => {
      const s = (window as any).factorySettingsTest;

      s.beikeBrowserDetail = s.beikeDetail = {
        city: "昆明",
        returned: 1,
        houses: [
          {
            id: "101140860602",
            title: blank ? "" : "已收录",
            community: blank ? "" : "万兴花园",
            areaSqm: blank ? 0 : 108,
            totalPriceWan: blank ? 0 : 250,
          },
        ],
      };
    }, empty);
  }
  await seed();
  await page.getByRole("button", { name: "导入房源" }).click();
  const dialog = page.getByRole("dialog", { name: "从贝壳找房" });
  await dialog.getByText("按房源号查询", { exact: true }).click();
  await dialog.getByLabel("城市", { exact: true }).fill("云南");
  await page
    .locator(".ant-cascader-menu-item")
    .filter({ hasText: "昆明" })
    .click();
  const field = dialog.getByLabel("贝壳房源号", { exact: true });
  const search = dialog.getByRole("button", { name: "查询房源", exact: true });
  const remoteCalls = () =>
    page.evaluate(() =>
      (window as any).factorySettingsTest.calls
        .filter((call: { method: string }) =>
          ["beikeCli.detail", "beikeBrowser.detail"].includes(call.method),
        )
        .map((call: { method: string }) => call.method),
    );
  await field.fill(" １０１１４０８６０６０１ ");
  await expect(dialog.getByText("已在房源中心", { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "本人房源联调测试" }),
  ).toHaveAttribute("href", "#/properties/user-property");
  await field.press("Enter");
  await expect(search).toBeDisabled();
  await expect(dialog.getByLabel("房源号查询来源")).toHaveCount(0);
  await field.press("Enter");
  await expect(search).toBeDisabled();
  expect(await remoteCalls()).toEqual([]);

  await field.fill("101140860602");
  await expect(dialog.getByText("已在房源中心", { exact: true })).toHaveCount(
    0,
  );
  await search.click();
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  expect(await remoteCalls()).toEqual(["beikeBrowser.detail"]);
  await seed(true);
  await dialog.getByRole("button", { name: "查询房源" }).click();
  await expect(
    dialog.getByText("该房源已下架，无法获取素材。请更换房源。"),
  ).toBeVisible();
  await page.reload();
  await seed();
  await page.getByRole("button", { name: "导入房源" }).click();
  await expect(dialog.locator(".ant-cascader")).toContainText("昆明");
});

test("统一核对用当前前两句试听，调速后可恢复自动并按最终倍率确认", async ({
  page,
}) => {
  await fixture(page, false, true, true);
  await page.route("**/media/transition-fixture.mp3", (route) =>
    route.fulfill({
      path: "apps/desktop/electron/panorama/music/warm-v1.mp3",
      contentType: "audio/mpeg",
    }),
  );
  await page.route("**/media/test-opening.mp4", (route) =>
    route.fulfill({
      path: "apps/desktop/public/media/template-samples/opening.mp4",
      contentType: "video/mp4",
    }),
  );
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "fixture-framecraft-packages",
      JSON.stringify([
        {
          id: "fc-avatar-review",
          name: "短视频带看 · 经纪人开场",
          version: "1.0.0",
          kind: "pack",
          schema: {
            parts: { cover: "cover.yaml", opening: "opening.yaml" },
            cover_source: { mode: "timeline_frame", at_ms: 0 },
          },
        },
      ]),
    );
  });
  await openConfig(page);
  await page.evaluate(() => {
    const state = (window as any).factorySettingsTest;
    state.catalog[0] = state.catalog.find(
      (item: { id: string }) => item.id === "uploaded-opening-tour",
    );
  });
  await bundle(page, "短视频带看 · 经纪人开场").click();
  await page.getByRole("button", { name: "临时上传视频" }).click();
  await submitReview(page);
  const slider = page.getByRole("slider", { name: "后段配音语速" });
  await expect(slider).toHaveValue("0");
  await expect(slider).toHaveAttribute("aria-valuenow", "1.43");
  await expect(page.getByText("自动推荐 1.43×")).toBeVisible();
  await expect(
    page.getByText(/试听衔接会从头播放完整开场，再接上当前文案的前两句配音/),
  ).toBeVisible();
  const listen = page.getByRole("button", { name: "试听衔接", exact: true });
  const audio = page.getByLabel("开场与配音衔接试听");
  const calls = () =>
    page.evaluate(() =>
      (window as any).factorySettingsTest.calls
        .filter((c: any) => c.method === "panorama.preview-opening-transition")
        .map((c: any) => c.input),
    );
  const opening = page.locator("video").filter({ visible: true }).first();
  const playOpening = page.getByRole("button", {
    name: "试听开头",
    exact: true,
  });
  await playOpening.click();
  await expect(opening).toHaveJSProperty("paused", false);
  await expect(audio).toHaveCount(0);
  await listen.click();
  await expect(audio).toBeVisible();
  await expect(audio).toHaveJSProperty("paused", false);
  await expect(opening).toHaveJSProperty("paused", true);
  await playOpening.click();
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(opening).toHaveJSProperty("paused", false);
  const text =
    "我们先从朝南的客厅开始看。" +
    "走到阳台就能看到小区花园，下午坐在窗边也很舒服。".repeat(4);
  await page.getByLabel("整篇配音口播").fill(text);
  await expect(audio).toHaveCount(0);
  await slider.fill("50");
  await expect(slider).toHaveAttribute("aria-valuenow", "1.72");
  expect(await calls()).toHaveLength(1);
  await listen.click();
  await expect(audio).toBeVisible();
  expect((await calls()).at(-1)).toMatchObject({
    draftId: "review-0",
    revision: 1,
    text,
    reviewRate: 1.72,
  });
  await listen.click();
  expect(await calls()).toHaveLength(2);
  await page.getByRole("button", { name: "恢复自动", exact: true }).click();
  await expect(slider).toHaveValue("0");
  await expect(slider).toHaveAttribute("aria-valuenow", "1.43");
  await expect(audio).toHaveCount(0);
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuenow", "0.5");
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuenow", "2");
  await slider.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuenow", "1.99");
  await page.getByRole("button", { name: /确认无误，开始制作/ }).click();
  await expect(
    page.getByRole("region", { name: "视频制作进度" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as any).factorySettingsTest.rows[0].draft.config.rate,
    ),
  ).toBe(1.99);
});

test("切换到真人开场模板后，在审阅中调整语速并按试听倍率制作", async ({
  page,
}) => {
  await fixture(page, false, true, true);
  await page.route("**/media/transition-fixture.mp3", (route) =>
    route.fulfill({
      path: "apps/desktop/electron/panorama/music/warm-v1.mp3",
      contentType: "audio/mpeg",
    }),
  );
  await openConfig(page);
  await selectPack(page, "短视频带看 · 经纪人开场");
  await page.getByRole("button", { name: "临时上传视频" }).click();
  await submitReview(page);
  await page
    .getByLabel("整篇配音口播")
    .fill("走过客厅就能看到朝南的阳台，窗边采光很好。".repeat(5));
  const speed = page.getByRole("slider", { name: "后段配音语速" });
  await speed.fill("50");
  const rate = Number(await speed.getAttribute("aria-valuenow"));
  await page.getByRole("button", { name: "试听衔接", exact: true }).click();
  await expect(page.getByLabel("开场与配音衔接试听")).toBeVisible();
  const input = await page.evaluate(
    () =>
      (window as any).factorySettingsTest.calls
        .filter((c: any) => c.method === "panorama.preview-opening-transition")
        .at(-1).input,
  );
  expect(input.reviewRate).toBe(rate);
  await page.getByRole("button", { name: /确认无误，开始制作/ }).click();
  await expect(
    page.getByRole("region", { name: "视频制作进度" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as any).factorySettingsTest.rows[0].draft.config.rate,
    ),
  ).toBe(rate);
});

test("贝壳按钮业务失败可就地上传本次故障，未登录不会产生故障按钮", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/settings/platforms");
  await page.evaluate(() => {
    const d = (window as any).desktop,
      previous = d.request.bind(d);
    let selected: string | undefined;
    d.request = async (method: string, args: any[] = []) => {
      if (method === "beikeBrowser.login") {
        selected = args[0].operationId;
        return { loggedIn: null, error: "贝壳专用浏览器启动失败" };
      }
      if (method === "diagnostics.incidents")
        return selected ? [{ id: "feedback-test", operationId: selected }] : [];
      if (
        method === "diagnostics.upload" &&
        args[0]?.incidentId === "feedback-test"
      )
        return { id: "local-beike-ticket" };
      if (method === "beikeBrowser.check") return { loggedIn: false };
      return previous(method, args);
    };
  });
  const panel = page.getByRole("region", { name: "贝壳账号" });
  await panel.getByRole("button", { name: "登录贝壳账号" }).click();
  await expect(
    page.getByText("贝壳专用浏览器启动失败", { exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "上传本次故障" }).click();
  await expect(panel.getByText("local-beike-ticket")).toBeVisible();
  await panel.getByRole("button", { name: "检查贝壳登录状态" }).click();
  await expect(panel.getByText("local-beike-ticket")).toHaveCount(0);
});
