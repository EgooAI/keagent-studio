import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Check,
  Compass,
  Eye,
  Film,
  Layers,
  Mic,
  Pause,
  Play,
  Sparkles,
  Volume2,
} from "lucide-react";
import PanoramaViewer from "./PanoramaViewer";

const THEMES = [
  { id: "violet", name: "皇冠紫", primary: "#7c3aed", glow: "rgba(124,58,237,0.20)" },
  { id: "blue", name: "经典蓝", primary: "#2563eb", glow: "rgba(37,99,235,0.20)" },
  { id: "emerald", name: "松石绿", primary: "#059669", glow: "rgba(5,150,105,0.20)" },
  { id: "rose", name: "玫瑰红", primary: "#db2777", glow: "rgba(219,39,119,0.20)" },
] as const;

interface FilmShot {
  id: number;
  label: string;
  angle: string;
  vrScene: "hotel" | "living";
  yaw: number;
  pitch: number;
  thumb: string;
  subtitle: string;
  coverLine1: string;
  coverLine2: string;
  coverLine3: string;
}

const FILM_SHOTS: FilmShot[] = [
  {
    id: 1,
    label: "主卧套间全景",
    angle: "YAW +78°",
    vrScene: "hotel",
    yaw: 78,
    pitch: -5,
    thumb: "/media/interior-1.jpg",
    subtitle: "一进主卧就是超大落地采光窗，暖光帘幕与独立休息区把居住松弛感拉满…",
    coverLine1: "融科橄榄城",
    coverLine2: "南北通透精装大三居",
    coverLine3: "建面138.6㎡ · 3室2厅2卫",
  },
  {
    id: 2,
    label: "宽幕观景窗位",
    angle: "YAW +18°",
    vrScene: "hotel",
    yaw: 18,
    pitch: -3,
    thumb: "/media/interior-4.jpg",
    subtitle: "南向采光面开阔无遮挡，午后阳光直接铺满整面木地板与休闲沙发区…",
    coverLine1: "锦江澜岸",
    coverLine2: "东南边户全景落地窗",
    coverLine3: "建面118.4㎡ · 拎包入住",
  },
  {
    id: 3,
    label: "实木阳光客厅",
    angle: "YAW +36°",
    vrScene: "living",
    yaw: 36,
    pitch: -4,
    thumb: "/media/interior-3.jpg",
    subtitle: "客餐厅动静分区明确，墙面留白利落，进门就感受到通透方正的好格局…",
    coverLine1: "滨河壹号",
    coverLine2: "满五唯一大横厅",
    coverLine3: "建面142.0㎡ · 近地铁口",
  },
  {
    id: 4,
    label: "入户玄关动线",
    angle: "YAW -24°",
    vrScene: "living",
    yaw: -24,
    pitch: -2,
    thumb: "/media/interior-2.jpg",
    subtitle: "步入式玄关衔接走廊与餐区，收纳动线顺手，日常归家仪式感十足…",
    coverLine1: "云栖府",
    coverLine2: "全明通透品质三居",
    coverLine3: "建面106.5㎡ · 看房随时",
  },
  {
    id: 5,
    label: "主卧影音墙面",
    angle: "YAW -58°",
    vrScene: "hotel",
    yaw: -58,
    pitch: -4,
    thumb: "/media/interior-1.jpg",
    subtitle: "定制书桌与影音墙一体收口，居家办公与晚间观影互不打扰…",
    coverLine1: "融科橄榄城",
    coverLine2: "南北通透精装大三居",
    coverLine3: "建面138.6㎡ · 3室2厅2卫",
  },
  {
    id: 6,
    label: "阳光窗边视角",
    angle: "YAW +96°",
    vrScene: "living",
    yaw: 96,
    pitch: -6,
    thumb: "/media/interior-4.jpg",
    subtitle: "想实地感受这套房子的采光和视野，评论区留言我提前帮您约好看房。",
    coverLine1: "融科橄榄城",
    coverLine2: "南北通透精装大三居",
    coverLine3: "建面138.6㎡ · 3室2厅2卫",
  },
];

const VR_SOURCES = {
  hotel: {
    name: "精装主卧套间 VR",
    src: "/media/panoramas/hotel_room.jpg",
  },
  living: {
    name: "阳光实木客厅 VR",
    src: "/media/panoramas/lebombo.jpg",
  },
} as const;

const WAVE_BARS = [
  0.42, 0.78, 0.56, 0.94, 0.65, 0.88, 0.45, 0.98, 0.62, 0.74, 0.36, 0.85,
  0.52, 0.91, 0.67, 0.48, 0.82, 0.58, 0.72, 0.4,
];

export default function HeroDirectorStage() {
  const [themeIdx, setThemeIdx] = useState(0);
  const [activeShotIdx, setActiveShotIdx] = useState(0);
  const [mode, setMode] = useState<"panorama" | "agent">("panorama");
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [autoPan, setAutoPan] = useState(true);
  const [batchSize, setBatchSize] = useState<1 | 3 | 6>(3);
  const [telemetry, setTelemetry] = useState({ yaw: 78, pitch: -5 });

  const theme = THEMES[themeIdx];
  const activeShot = FILM_SHOTS[activeShotIdx];
  const vrInfo = VR_SOURCES[activeShot.vrScene];

  function selectRoom(scene: "hotel" | "living") {
    const idx = FILM_SHOTS.findIndex((s) => s.vrScene === scene);
    if (idx !== -1) setActiveShotIdx(idx);
  }

  return (
    <div id="director-stage" className="relative mx-auto max-w-6xl scroll-mt-24">
      {/* Ambient volumetric halo behind studio chassis */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-x-6 -top-10 -bottom-8 -z-10 rounded-[36px] blur-3xl transition-colors duration-700"
        style={{
          background: `radial-gradient(60% 55% at 50% 18%, ${theme.glow}, rgba(245,158,11,0.10) 55%, transparent 80%)`,
        }}
      />

      {/* Main Studio Window Frame (Light 「明净工作台」 Chrome) */}
      <div className="beam-border overflow-hidden rounded-3xl border border-slate-200/90 bg-white/95 shadow-[0_32px_90px_-24px_rgba(15,23,42,0.16),0_8px_24px_-8px_rgba(124,58,237,0.08)] backdrop-blur-xl">
        {/* macOS / Studio Top Chrome */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/85 bg-slate-50/95 px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
            </div>
            <span className="ml-1.5 text-xs font-semibold tracking-wide text-slate-800">
              AI来客 · 实时 360° VR 导播监视器
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              本机渲染引擎就绪
            </span>
          </div>

          {/* Live desktop accent theme switcher */}
          <div
            className="flex items-center gap-2"
            role="group"
            aria-label="切换客户端主题配色"
          >
            <span className="hidden text-[11px] text-ink-muted sm:inline">
              客户端主题色
            </span>
            <div className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2 py-1 shadow-xs">
              {THEMES.map((t, i) => (
                <button
                  key={t.id}
                  type="button"
                  title={`切换主题：${t.name}`}
                  aria-label={`切换主题：${t.name}`}
                  aria-pressed={themeIdx === i}
                  onClick={() => setThemeIdx(i)}
                  className="flex h-4 w-4 items-center justify-center rounded-full transition-transform hover:scale-115"
                  style={{
                    backgroundColor: t.primary,
                    boxShadow:
                      themeIdx === i ? `0 0 0 2px #ffffff, 0 0 0 3.5px ${t.primary}` : "none",
                  }}
                >
                  {themeIdx === i && <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} />}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Studio Interior Grid */}
        <div className="grid gap-5 p-4 sm:p-5 lg:grid-cols-12">
          {/* LEFT 7 COLS: True WebGL 360° VR Camera Viewport + 6-Shot Filmstrip */}
          <div className="flex flex-col justify-between gap-4 lg:col-span-7">
            {/* 360° VR Viewport (dark interior frame for vivid photography contrast) */}
            <div className="viewfinder-corners relative overflow-hidden rounded-2xl border border-slate-200/90 bg-slate-900 shadow-md">
              <div className="aspect-[16/10] w-full">
                <PanoramaViewer
                  src={vrInfo.src}
                  targetYaw={activeShot.yaw}
                  targetPitch={activeShot.pitch}
                  fov={76}
                  autoPan={autoPan}
                  onTelemetry={(yaw, pitch) =>
                    setTelemetry({
                      yaw: Math.round(yaw),
                      pitch: Math.round(pitch),
                    })
                  }
                  className="h-full w-full"
                />
              </div>

              {/* Subtle rule-of-thirds camera overlay */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
              >
                <div className="absolute inset-x-0 top-1/3 h-px bg-white/[0.08]" />
                <div className="absolute inset-x-0 top-2/3 h-px bg-white/[0.08]" />
                <div className="absolute inset-y-0 left-1/3 w-px bg-white/[0.08]" />
                <div className="absolute inset-y-0 left-2/3 w-px bg-white/[0.08]" />
                {/* Center reticle */}
                <div className="absolute top-1/2 left-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2">
                  <span className="absolute top-1/2 left-0 h-px w-full bg-amber-300/60" />
                  <span className="absolute top-0 left-1/2 h-full w-px bg-amber-300/60" />
                </div>
                {/* Soft edge vignette */}
                <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-black/35" />
              </div>

              {/* Top HUD telemetry bar */}
              <div className="pointer-events-none absolute top-3 right-3 left-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 rounded-lg border border-white/15 bg-black/55 px-2.5 py-1 font-mono text-[11px] text-white backdrop-blur-md">
                  <span className="inline-flex items-center gap-1.5 text-rose-400">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" />
                    REC
                  </span>
                  <span className="text-white/30">|</span>
                  <span className="tabular-nums text-slate-200">FOV 76°</span>
                  <span className="text-white/30">|</span>
                  <span className="tabular-nums text-amber-300">
                    YAW {telemetry.yaw >= 0 ? `+${telemetry.yaw}` : telemetry.yaw}°
                  </span>
                  <span className="hidden text-white/30 sm:inline">|</span>
                  <span className="hidden text-slate-300 sm:inline">1080P · 30FPS</span>
                </div>

                {/* Interactive Room & Auto-pan Controls */}
                <div className="pointer-events-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => selectRoom("hotel")}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium backdrop-blur-md transition-all ${
                      activeShot.vrScene === "hotel"
                        ? "border-white/35 bg-white/25 text-white"
                        : "border-white/15 bg-black/50 text-slate-200 hover:bg-black/70 hover:text-white"
                    }`}
                  >
                    主卧 VR
                  </button>
                  <button
                    type="button"
                    onClick={() => selectRoom("living")}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium backdrop-blur-md transition-all ${
                      activeShot.vrScene === "living"
                        ? "border-white/35 bg-white/25 text-white"
                        : "border-white/15 bg-black/50 text-slate-200 hover:bg-black/70 hover:text-white"
                    }`}
                  >
                    客厅 VR
                  </button>
                  <button
                    type="button"
                    onClick={() => setAutoPan((v) => !v)}
                    aria-label={autoPan ? "暂停自动横摇" : "开启自动横摇"}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/15 bg-black/55 text-white backdrop-blur-md transition-colors hover:bg-black/80"
                  >
                    {autoPan ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  </button>
                </div>
              </div>

              {/* Bottom interactive drag hint */}
              <div className="pointer-events-none absolute right-3 bottom-3 left-3 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/60 px-3 py-1 text-[11px] text-slate-100 backdrop-blur-md">
                  <Compass className="h-3.5 w-3.5 text-amber-300" />
                  <span>按住画面自由拖拽 · 实时体验 360° 自主取景</span>
                </div>
                <span className="rounded-md bg-black/60 px-2 py-1 font-mono text-[10px] text-slate-200 backdrop-blur-md">
                  镜头 #{activeShot.id} · {activeShot.label}
                </span>
              </div>
            </div>

            {/* Bottom 6-Shot Filmstrip Rail */}
            <div className="rounded-2xl border border-slate-200/85 bg-slate-50/90 p-3.5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-semibold text-slate-900">
                  <Film className="h-3.5 w-3.5" style={{ color: theme.primary }} />
                  <span>6 镜导播胶片轨（点击切换机位与镜头）</span>
                </div>
                <span className="font-mono text-[11px] text-ink-muted">
                  6 / 6 镜已入轨 · 48° 匀速横摇
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {FILM_SHOTS.map((shot, idx) => {
                  const isSelected = idx === activeShotIdx;
                  return (
                    <button
                      key={shot.id}
                      type="button"
                      onClick={() => setActiveShotIdx(idx)}
                      aria-pressed={isSelected}
                      className="group relative overflow-hidden rounded-xl border text-left transition-all duration-200"
                      style={
                        isSelected
                          ? {
                              borderColor: theme.primary,
                              boxShadow: `0 0 0 1.5px ${theme.primary}, 0 8px 20px -8px ${theme.glow}`,
                            }
                          : { borderColor: "rgba(15,23,42,0.12)" }
                      }
                    >
                      <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-900">
                        <img
                          src={shot.thumb}
                          alt={shot.label}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                          loading="lazy"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent" />
                        <span
                          className="absolute top-1 left-1 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold text-white"
                          style={{
                            backgroundColor: isSelected
                              ? theme.primary
                              : "rgba(15,23,42,0.72)",
                          }}
                        >
                          {idx === 0 ? "#1 封面" : `#${shot.id}`}
                        </span>
                        <div className="absolute right-1 bottom-1 left-1 truncate text-[10px] font-medium text-white">
                          {shot.label}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* RIGHT 5 COLS: 9:16 Vertical Render & Cover Safe-Zone Simulator */}
          <div className="flex flex-col justify-between gap-3.5 rounded-2xl border border-slate-200/85 bg-slate-50/90 p-4 lg:col-span-5">
            {/* Mode Switcher */}
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200/80 bg-slate-200/60 p-1">
              <button
                type="button"
                onClick={() => setMode("panorama")}
                aria-pressed={mode === "panorama"}
                className={`rounded-lg px-2.5 py-2 text-left text-xs transition-all ${
                  mode === "panorama"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <div className="font-semibold">短视频带看</div>
                <div className="mt-0.5 text-[10px] text-ink-muted">纯 VR 实景 6 镜横摇</div>
              </button>
              <button
                type="button"
                onClick={() => setMode("agent")}
                aria-pressed={mode === "agent"}
                className={`rounded-lg px-2.5 py-2 text-left text-xs transition-all ${
                  mode === "agent"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <div className="font-semibold">经纪人真人开场</div>
                <div className="mt-0.5 text-[10px] text-ink-muted">原声实拍 + AI 测速衔接</div>
              </button>
            </div>

            {/* Cover safe-zone bar */}
            <div className="flex items-center justify-between text-[11px]">
              <span className="flex items-center gap-1.5 font-medium text-slate-700">
                <Eye className="h-3.5 w-3.5 text-amber-600" />
                9:16 成片与封面实时预演
              </span>
              <button
                type="button"
                onClick={() => setShowSafeZone((v) => !v)}
                aria-pressed={showSafeZone}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-medium transition-colors ${
                  showSafeZone
                    ? "border-amber-300 bg-amber-50 text-amber-800"
                    : "border-slate-200 bg-white text-slate-500 hover:text-slate-900"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    showSafeZone ? "bg-amber-500" : "bg-slate-400"
                  }`}
                />
                视频号 3:4 安全区
              </button>
            </div>

            {/* 9:16 Vertical Stage Preview (dark photo frame for realistic video cover) */}
            <div className="relative mx-auto aspect-[9/13.2] w-full max-w-[272px] overflow-hidden rounded-2xl border border-slate-300/80 bg-slate-950 shadow-[0_18px_40px_-14px_rgba(15,23,42,0.35)]">
              <AnimatePresence mode="wait">
                <motion.img
                  key={mode === "agent" ? "agent" : `shot-${activeShot.id}`}
                  src={mode === "agent" ? "/media/agent-tour.webp" : activeShot.thumb}
                  alt={mode === "agent" ? "经纪人真人原声开场示意" : activeShot.label}
                  initial={{ opacity: 0.25, scale: 1.06 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0.2 }}
                  transition={{ duration: 0.45, ease: "easeOut" }}
                  className="h-full w-full object-cover"
                />
              </AnimatePresence>

              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-black/48" />

              {/* WeChat Channels 3:4 Safe Zone Overlay */}
              {showSafeZone && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-[14%] bottom-[16%] border-y border-dashed border-amber-300/85 bg-amber-300/[0.04]"
                >
                  <span className="absolute -top-4 right-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
                    视频号主页 3:4 安全区 · 零裁切
                  </span>
                </div>
              )}

              {/* Top status pill */}
              <div className="absolute top-3 right-3 left-3 flex items-center justify-between">
                <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-md">
                  {mode === "agent" ? (
                    <>
                      <Volume2 className="h-3 w-3 text-amber-300" />
                      保留实拍原声
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3 w-3" style={{ color: theme.primary }} />
                      三行实景大字封面
                    </>
                  )}
                </span>
                <span className="rounded bg-black/60 px-1.5 py-0.5 font-mono text-[9px] text-slate-200">
                  1080p
                </span>
              </div>

              {/* Authentic 3-line bold real-estate cover inside safe zone */}
              <div
                className={`absolute inset-x-3 text-center transition-all duration-300 ${
                  mode === "agent" ? "top-[42%]" : "top-[25%]"
                }`}
              >
                <div
                  className="inline-block rounded-md bg-black/55 px-2.5 py-0.5 text-sm font-black tracking-tight text-white shadow-sm backdrop-blur-[2px]"
                  style={{ textShadow: "0 2px 6px rgba(0,0,0,0.9)" }}
                >
                  {activeShot.coverLine1}
                </div>
                <div
                  className="mt-1 text-lg leading-tight font-black tracking-tight text-[#fde047]"
                  style={{
                    textShadow:
                      "0 2px 0 #090c16, 0 -1px 0 #090c16, 1.5px 0 0 #090c16, -1.5px 0 0 #090c16, 0 4px 12px rgba(0,0,0,0.95)",
                  }}
                >
                  {activeShot.coverLine2}
                </div>
                <div className="mt-1 inline-block rounded bg-black/65 px-2 py-0.5 text-[11px] font-bold text-slate-100">
                  {activeShot.coverLine3}
                </div>
              </div>

              {/* Bottom AI Voice Waveform + Synced Subtitle */}
              <div className="absolute right-2.5 bottom-2.5 left-2.5 space-y-2">
                <div className="rounded-xl border border-white/15 bg-black/72 px-2.5 py-2 backdrop-blur-md">
                  <div className="mb-1.5 flex items-center justify-between text-[10px]">
                    <span className="inline-flex items-center gap-1 font-medium text-slate-100">
                      <Mic className="h-3 w-3" style={{ color: theme.primary }} />
                      {mode === "agent" ? "开场原声 → 个人复刻音色" : "个人复刻音色配音"}
                    </span>
                    <span className="font-mono text-[9px] text-emerald-300">
                      逐词同步
                    </span>
                  </div>
                  {/* Animated equalizer bars */}
                  <div className="mb-1.5 flex h-4 items-center gap-[3px]" aria-hidden="true">
                    {WAVE_BARS.map((h, i) => (
                      <span
                        key={i}
                        className="wave-bar flex-1 rounded-full"
                        style={
                          {
                            height: `${Math.round(h * 100)}%`,
                            backgroundColor:
                              i % 5 === 0 ? "#fbbf24" : theme.primary,
                            "--wave-dur": `${0.75 + (i % 5) * 0.16}s`,
                            "--wave-delay": `${(i % 7) * 0.09}s`,
                          } as React.CSSProperties
                        }
                      />
                    ))}
                  </div>
                  <p className="line-clamp-2 text-[11px] leading-snug text-white">
                    {mode === "agent"
                      ? "「大家好，今天带你看这套采光通透的三居室，进门先看主卧与观景窗…」"
                      : `「${activeShot.subtitle}」`}
                  </p>
                </div>
              </div>
            </div>

            {/* Batch Task Multiplier Strip */}
            <div className="rounded-xl border border-slate-200/85 bg-white p-3">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-600">
                  <Layers className="h-3.5 w-3.5 text-slate-500" />
                  一次配置批量出片
                </span>
                <div className="flex items-center gap-1">
                  {([1, 3, 6] as const).map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setBatchSize(n)}
                      className={`tabular-nums rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                        batchSize === n
                          ? "text-white shadow-xs"
                          : "bg-slate-100 text-slate-600 hover:text-slate-900"
                      }`}
                      style={
                        batchSize === n ? { backgroundColor: theme.primary } : undefined
                      }
                    >
                      {n} 套
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-2 flex items-center justify-between text-xs">
                <span className="tabular-nums text-slate-600">
                  {batchSize} 套房源 → <strong className="text-slate-900">{batchSize} 条独立成片任务</strong>
                </span>
                <span className="text-[11px] font-medium text-emerald-700">制作前清晰预估</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
