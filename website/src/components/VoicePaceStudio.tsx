import { useState } from "react";
import { motion } from "framer-motion";
import { AudioWaveform, Clapperboard, Gauge, Mic2, Scissors, Sparkles } from "lucide-react";

const PACE_MODES = [
  {
    id: "steady",
    label: "稳重节奏",
    badge: "适合大平层 / 改善盘",
    cps: "3.8 字/秒",
    ratio: "0.95×",
    duration: "00:36",
    pausePolicy: "保留自然呼吸停顿，沉稳娓娓道来",
    barSpeed: 1.35,
    bars: [0.35, 0.62, 0.48, 0.72, 0.5, 0.25, 0.66, 0.58, 0.44, 0.78, 0.52, 0.3, 0.64, 0.55, 0.7, 0.42, 0.6, 0.46],
  },
  {
    id: "match",
    label: "贴合开场 · AI 逐词测速",
    badge: "默认推荐",
    cps: "4.6 字/秒",
    ratio: "智能对齐",
    duration: "00:30",
    pausePolicy: "扣除开场词间长停顿，按真人实测语速无缝咬合后段配音",
    barSpeed: 0.92,
    bars: [0.52, 0.86, 0.72, 0.94, 0.66, 0.82, 0.58, 0.91, 0.74, 0.88, 0.62, 0.84, 0.7, 0.95, 0.68, 0.79, 0.6, 0.85],
  },
  {
    id: "fast",
    label: "紧凑快节奏",
    badge: "强完播 / 短平快房源",
    cps: "5.4 字/秒",
    ratio: "1.25×",
    duration: "00:25",
    pausePolicy: "压缩句间长静音，信息密度高，牢牢抓住前 5 秒黄金留存",
    barSpeed: 0.68,
    bars: [0.74, 0.98, 0.85, 0.92, 0.88, 0.78, 0.96, 0.84, 0.9, 0.82, 0.95, 0.86, 0.92, 0.8, 0.97, 0.88, 0.91, 0.76],
  },
] as const;

const OPENING_BARS = [
  0.48, 0.76, 0.88, 0.62, 0.94, 0.7, 0.82, 0.55, 0.9, 0.68, 0.74, 0.44,
];

export default function VoicePaceStudio() {
  const [paceId, setPaceId] = useState<(typeof PACE_MODES)[number]["id"]>("match");
  const pace = PACE_MODES.find((p) => p.id === paceId) ?? PACE_MODES[1];

  return (
    <div className="glass-panel beam-border overflow-hidden rounded-3xl p-5 sm:p-8">
      <div className="grid gap-8 lg:grid-cols-12">
        {/* Left explanation & pace controls */}
        <div className="flex flex-col justify-between space-y-6 lg:col-span-5">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800">
              <AudioWaveform className="h-3.5 w-3.5 text-amber-600" />
              <span>真人 IP × AI 声学无缝引擎</span>
            </div>
            <h3 className="mt-4 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl sm:leading-tight">
              真人开场原声衔接，
              <br />
              <span className="text-gradient-prism">听不出哪一秒切给了 AI</span>
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-ink-body">
              从本机 MP4 直接截取 3–10 秒实拍开场，一键导出原声复刻专属音色。AI 自动识别开场逐词时间、扣除停顿测算你的真实语速，让后段 VR 全景讲解的语调与节奏跟本人如出一辙。
            </p>
          </div>

          {/* Interactive Pace Switcher */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span className="font-semibold text-slate-800">
                切换导演节奏档位，实时观察音轨变化
              </span>
              <span className="font-mono font-semibold text-amber-700">{pace.cps}</span>
            </div>
            <div className="space-y-2">
              {PACE_MODES.map((item) => {
                const active = item.id === paceId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPaceId(item.id)}
                    aria-pressed={active}
                    className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition-all ${
                      active
                        ? "border-violet-400 bg-violet-50/90 text-slate-900 shadow-[0_8px_24px_-12px_rgba(124,58,237,0.35)]"
                        : "border-slate-200/90 bg-white text-slate-700 hover:border-violet-200 hover:bg-slate-50/80"
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold">
                        <span>{item.label}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            active
                              ? "bg-amber-100 text-amber-800"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {item.badge}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-ink-muted">
                        {item.pausePolicy}
                      </div>
                    </div>
                    <span className="ml-3 shrink-0 font-mono text-xs font-bold text-violet-700">
                      {item.ratio}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Cinema NLE Timeline Visualizer */}
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200/90 bg-slate-50/90 p-4 sm:p-5 lg:col-span-7">
          {/* NLE Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/85 pb-3 font-mono text-[11px]">
            <div className="flex items-center gap-2 font-semibold text-slate-800">
              <Clapperboard className="h-4 w-4 text-amber-600" />
              <span>TIMELINE · 音画逐词测速轨道</span>
            </div>
            <div className="flex items-center gap-3 text-ink-muted">
              <span>
                语速 <strong className="text-slate-900">{pace.cps}</strong>
              </span>
              <span>
                总时长 <strong className="text-amber-700">{pace.duration}</strong>
              </span>
            </div>
          </div>

          {/* Timecode ruler */}
          <div className="flex items-center justify-between px-1 font-mono text-[10px] text-slate-400">
            <span>00:00</span>
            <span>00:06 · 衔接点</span>
            <span>00:14</span>
            <span>00:22</span>
            <span className="font-semibold text-amber-700">{pace.duration}</span>
          </div>

          {/* Track 1: Video Track */}
          <div className="space-y-3">
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-800">V1 · 画面轨道</span>
                <span className="text-ink-muted">实拍原片无缝转场 6 镜 VR 全景</span>
              </div>
              <div className="grid grid-cols-12 gap-1.5">
                <div className="relative col-span-4 overflow-hidden rounded-xl border border-amber-400/80 bg-slate-900 shadow-xs">
                  <img
                    src="/media/agent-tour.webp"
                    alt="真人实拍开场"
                    className="h-20 w-full object-cover opacity-95"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
                  <div className="absolute right-2 bottom-1.5 left-2">
                    <div className="inline-flex items-center gap-1 rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-slate-950">
                      <Scissors className="h-2.5 w-2.5" />
                      截取原片 00:06
                    </div>
                  </div>
                </div>

                <div className="col-span-8 grid grid-cols-4 gap-1 rounded-xl border border-violet-200 bg-violet-50/80 p-1">
                  {[
                    "/media/interior-1.jpg",
                    "/media/interior-4.jpg",
                    "/media/interior-3.jpg",
                    "/media/interior-2.jpg",
                  ].map((src, i) => (
                    <div
                      key={src}
                      className="relative overflow-hidden rounded-lg bg-slate-900"
                    >
                      <img
                        src={src}
                        alt={`VR 镜头 ${i + 1}`}
                        className="h-[72px] w-full object-cover opacity-95"
                      />
                      <span className="absolute bottom-1 left-1 rounded bg-slate-900/75 px-1 font-mono text-[9px] text-white">
                        VR#{i + 1}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Track 2: Audio Waveform Track */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-800">
                  A1 · 声学与逐词测速轨道
                </span>
                <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                  <Sparkles className="h-3 w-3" />
                  响度统一 · 零断层过渡
                </span>
              </div>

              <div className="grid grid-cols-12 items-stretch gap-1.5">
                {/* Original human voice waveform */}
                <div className="col-span-4 rounded-xl border border-amber-200 bg-amber-50/85 p-2.5">
                  <div className="mb-2 flex items-center justify-between text-[10px]">
                    <span className="font-semibold text-amber-800">实拍原声</span>
                    <span className="font-mono text-amber-700/80">测速样本</span>
                  </div>
                  <div className="flex h-12 items-center gap-[3px]" aria-hidden="true">
                    {OPENING_BARS.map((val, i) => (
                      <span
                        key={i}
                        className="wave-bar flex-1 rounded-full bg-amber-500"
                        style={
                          {
                            height: `${Math.round(val * 100)}%`,
                            "--wave-dur": `${0.9 + (i % 4) * 0.14}s`,
                            "--wave-delay": `${i * 0.06}s`,
                          } as React.CSSProperties
                        }
                      />
                    ))}
                  </div>
                </div>

                {/* AI Cloned Voice Waveform synced to selected pace */}
                <div className="relative col-span-8 rounded-xl border border-violet-200 bg-violet-50/85 p-2.5">
                  <div className="mb-2 flex items-center justify-between text-[10px]">
                    <span className="inline-flex items-center gap-1 font-semibold text-violet-800">
                      <Mic2 className="h-3 w-3 text-violet-600" />
                      本人复刻音色接管（{pace.label}）
                    </span>
                    <span className="font-mono font-semibold text-emerald-700">
                      {pace.ratio}
                    </span>
                  </div>
                  <motion.div
                    key={pace.id}
                    initial={{ opacity: 0.45 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.25 }}
                    className="flex h-12 items-center gap-[3px]"
                    aria-hidden="true"
                  >
                    {pace.bars.map((val, i) => (
                      <span
                        key={i}
                        className="wave-bar flex-1 rounded-full bg-gradient-to-t from-violet-600 to-fuchsia-500"
                        style={
                          {
                            height: `${Math.round(val * 100)}%`,
                            "--wave-dur": `${(pace.barSpeed + (i % 5) * 0.11).toFixed(2)}s`,
                            "--wave-delay": `${(i % 6) * 0.07}s`,
                          } as React.CSSProperties
                        }
                      />
                    ))}
                  </motion.div>
                </div>
              </div>
            </div>

            {/* Track 3: Auto Word-level Subtitles */}
            <div className="rounded-xl border border-slate-200/85 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-slate-800">
                  T1 · 逐词时间轴大字字幕
                </span>
                <span className="text-ink-muted">
                  点击单句可回听纠错 · 自动去标点保留小数/百分号
                </span>
              </div>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-slate-800">
                  <span className="mr-1.5 font-mono text-[10px] font-semibold text-amber-700">
                    00:00–00:06
                  </span>
                  今天带大家实看一套南北通透138.6平大三居
                </div>
                <div className="rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-xs text-slate-800">
                  <span className="mr-1.5 font-mono text-[10px] font-semibold text-violet-700">
                    00:06–{pace.duration}
                  </span>
                  一进门就是宽幕采光横厅 业主保养得像新房一样
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Engineering Callout */}
          <div className="grid gap-2.5 border-t border-slate-200/85 pt-3.5 text-xs sm:grid-cols-3">
            <div className="flex items-center gap-2 text-slate-700">
              <Scissors className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>开场库支持直接截取 MP4 开头</span>
            </div>
            <div className="flex items-center gap-2 text-slate-700">
              <Mic2 className="h-3.5 w-3.5 shrink-0 text-violet-600" />
              <span>一键导出原声用于复刻本人音色</span>
            </div>
            <div className="flex items-center gap-2 text-slate-700">
              <Gauge className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span>出片前可试听开场与旁白衔接</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
