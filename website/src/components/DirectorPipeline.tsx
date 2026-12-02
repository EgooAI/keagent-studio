import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Camera,
  CheckCircle2,
  Clock,
  FileCheck2,
  Hash,
  Music,
  Play,
  RefreshCw,
  Search,
  Send,
  Sliders,
  Sparkles,
} from "lucide-react";

const STEPS = [
  {
    id: "import",
    num: "01",
    short: "查房抓 VR",
    title: "贝壳查房与 VR 全景一键入库",
    tagline: "支持按城市 + 房源号查询、Excel/CSV 批量导入与人工补录",
    desc: "输入房源号先核对本机房源库防重复，一键触发贝壳查房与 VR 全景链接采集；全套室内全景图自动在后台下载转换，断点切换房源进度依然保留。",
    bullets: [
      "按省市或关键词选城，自动记忆上次查询城市",
      "VR 全景图后台下载与方向图提取，缺失素材自动标红提醒",
      "同步支持 Excel / CSV 批量导入与人工上传实景素材",
    ],
  },
  {
    id: "shots",
    num: "02",
    short: "6 镜导播轨",
    title: "多机位 6 镜导播台与 360° 自主取景",
    tagline: "每个 VR 机位直出前 / 后 / 左 / 右四向高清图，支持 360° 自由构图",
    desc: "像影视导播一样浏览各房间机位，点击即可加入底部「6 镜胶片排布轨」，自由调整播放顺序或重设 #1 封面首镜；还能按 3:4、9:16、16:9 批量导出高清静图发朋友圈。",
    bullets: [
      "每镜 76° 广角默认 4 秒，从左至右 48° 匀速平滑横摇",
      "角度不满意直接进入 360° 自主取景精确构图",
      "一键批量下载已选实景静图，短视频与图文笔记一套素材两用",
    ],
  },
  {
    id: "director",
    num: "03",
    short: "导演配置",
    title: "剪辑 · 封面 · 文案 · 音色自由组合",
    tagline: "告别千篇一律的死板套模板，像拼乐高一样组装你的专属风格",
    desc: "除了新手一键套用的「推荐搭配」，还可独立自由组合剪辑模板、三行封面样式、文案口播风格（经纪人随口聊 / 聊聊业主为什么卖 / 逐镜看图讲解）、个人复刻音色与音乐合集。",
    bullets: [
      "支持保存为「我的搭配」，团队还可一键同步门店管理员下发的新模板",
      "个人音乐支持多选导入与创建合集，试听自动暂停上一首",
      "切出页面自动记忆未提交的房源、选镜与导演草稿，回来直接续做",
    ],
  },
  {
    id: "review",
    num: "04",
    short: "统一限字核对",
    title: "先核对三行封面与口播文案，满意再开渲",
    tagline: "字数预算实时可视化，杜绝信息出错与废片扣费",
    desc: "AI 结合房源信息与居住体验自动成稿，任务先停留在统一核对台。你可以逐行修改三行大字封面卖点、微调口播措辞、实时核对 80–120 字黄金完播区间，确认无误再进入配音渲染。",
    bullets: [
      "中文真人开场后段口播实时限字提示，精准控制整体视频节奏",
      "支持在线改稿、重生成文案与历史修订版本追溯，旧成片不覆盖",
      "提交渲染前清晰展示本批积分预估，先确认、再执行",
    ],
  },
  {
    id: "publish",
    num: "05",
    short: "验收与分发",
    title: "成片验收放映厅 × 微信视频号 / 抖音独立分发",
    tagline: "先验收、后发布，草稿、排期与正式发布状态绝不混淆",
    desc: "本机 1080p 渲染完成后直接进入「作品与发布」三段式进度台。预览画面与音画同步并点击验收通过，即可一键分发至微信视频号（立即/定时发布）或抖音，自动记忆常用 #话题。",
    bullets: [
      "三行封面首帧专为微信视频号主页 3:4 卡片预留上下安全裁切区",
      "支持粘贴连续 #井号话题并按账号记忆复用，定时发布保留 AI 内容标记",
      "同一成片可同时分发多平台，各平台草稿、核验与发布结果独立记录",
    ],
  },
] as const;

type StepId = (typeof STEPS)[number]["id"];

const DIRECTION_ANGLES = [
  { label: "正前 0°", img: "/media/interior-1.jpg", room: "客厅主景" },
  { label: "右侧 90°", img: "/media/interior-4.jpg", room: "落地采光窗" },
  { label: "正后 180°", img: "/media/interior-3.jpg", room: "餐厨动线" },
  { label: "左侧 -90°", img: "/media/interior-2.jpg", room: "阳台视野" },
];

export default function DirectorPipeline() {
  const [activeId, setActiveId] = useState<StepId>("import");
  const [selectedAngles, setSelectedAngles] = useState<number[]>([0, 1, 2]);
  const [coverLine2, setCoverLine2] = useState("南北通透精装大三居");
  const [styleChoice, setStyleChoice] = useState(0);
  const [publishPlatform, setPublishPlatform] = useState<"wechat" | "douyin">("wechat");

  const activeStep = STEPS.find((s) => s.id === activeId) ?? STEPS[0];
  const activeIdx = STEPS.findIndex((s) => s.id === activeId);

  function toggleAngle(idx: number) {
    setSelectedAngles((prev) =>
      prev.includes(idx)
        ? prev.length > 1
          ? prev.filter((item) => item !== idx)
          : prev
        : [...prev, idx],
    );
  }

  return (
    <div className="space-y-8">
      {/* Horizontal Glowing 5-Step Selector */}
      <div
        role="tablist"
        aria-label="五步视频创作流水线"
        className="grid grid-cols-2 gap-2 rounded-2xl border border-white/[0.08] bg-[#0b0e18]/90 p-2 sm:grid-cols-5"
      >
        {STEPS.map((step, idx) => {
          const isActive = step.id === activeId;
          const isPassed = idx < activeIdx;
          return (
            <button
              key={step.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveId(step.id)}
              className={`relative flex items-center gap-2.5 rounded-xl px-3.5 py-3 text-left transition-colors ${
                isActive ? "text-white" : "text-ink-muted hover:text-slate-200"
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId="pipeline-active-pill"
                  transition={{ type: "spring", stiffness: 380, damping: 32 }}
                  className="absolute inset-0 rounded-xl border border-violet-400/35 bg-gradient-to-br from-violet-600/28 to-indigo-600/18 shadow-[0_0_24px_-6px_rgba(139,92,246,0.55)]"
                />
              )}
              <span
                className={`relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold ${
                  isActive
                    ? "bg-violet-500 text-white"
                    : isPassed
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-white/[0.06] text-ink-muted"
                }`}
              >
                {step.num}
              </span>
              <div className="relative z-10 min-w-0">
                <div className="truncate text-xs font-semibold sm:text-[13px]">
                  {step.short}
                </div>
                <div className="hidden truncate text-[10px] text-ink-muted lg:block">
                  STEP {step.num}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Main Split Interactive Stage */}
      <div className="glass-panel overflow-hidden rounded-3xl p-5 sm:p-8">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeStep.id}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.28, ease: "easeOut" }}
            className="grid items-center gap-8 lg:grid-cols-12"
          >
            {/* Left Copy & Highlights (5 cols) */}
            <div className="space-y-5 lg:col-span-5">
              <div className="inline-flex items-center gap-2 rounded-full border border-violet-400/30 bg-violet-500/12 px-3 py-1 font-mono text-xs font-medium text-violet-300">
                <span>STEP {activeStep.num} / 05</span>
                <span className="text-violet-400/40">·</span>
                <span>{activeStep.short}</span>
              </div>

              <div>
                <h3 className="text-2xl font-bold tracking-tight text-white sm:text-[26px] sm:leading-snug">
                  {activeStep.title}
                </h3>
                <p className="mt-2 text-xs font-medium text-gold-core/90">
                  {activeStep.tagline}
                </p>
              </div>

              <p className="text-sm leading-relaxed text-ink-body">
                {activeStep.desc}
              </p>

              <ul className="space-y-2.5 border-t border-white/[0.08] pt-5">
                {activeStep.bullets.map((b) => (
                  <li key={b} className="flex items-start gap-2.5 text-sm text-slate-200">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-violet-400" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Right Interactive Studio Module (7 cols) */}
            <div className="lg:col-span-7">
              {activeId === "import" && (
                <div className="rounded-2xl border border-white/[0.09] bg-[#070a13] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Search className="h-4 w-4 text-violet-400" />
                      <span>贝壳房源与 VR 全景采集器</span>
                    </div>
                    <span className="rounded-full border border-emerald-400/25 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] text-emerald-300">
                      贝壳账号已就绪
                    </span>
                  </div>

                  {/* Mock search input bar */}
                  <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <span className="rounded-lg bg-white/[0.07] px-2.5 py-1 text-xs font-medium text-slate-200">
                      成都市 · 高新南
                    </span>
                    <span className="font-mono text-xs text-white">
                      101140928371
                    </span>
                    <span className="ml-auto rounded-lg bg-violet-600 px-3 py-1 text-xs font-semibold text-white">
                      已匹配房源
                    </span>
                  </div>

                  {/* Extracted property card */}
                  <div className="mt-4 rounded-xl border border-violet-400/25 bg-gradient-to-r from-violet-500/[0.09] to-transparent p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <img
                          src="/media/interior-1.jpg"
                          alt="房源缩略图"
                          className="h-14 w-14 rounded-xl object-cover ring-1 ring-white/15"
                        />
                        <div>
                          <div className="text-sm font-bold text-white">
                            融科橄榄城 · 南北通透精装三居
                          </div>
                          <div className="mt-0.5 text-xs text-ink-muted">
                            138.6㎡ · 3室2厅2卫 · 满五唯一 · 高楼层采光
                          </div>
                        </div>
                      </div>
                      <span className="rounded-md bg-gold-core/15 px-2.5 py-1 font-mono text-xs font-semibold text-gold-core">
                        VR 6 机位就绪
                      </span>
                    </div>

                    <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
                      {["客厅", "餐厅", "主卧", "次卧", "阳台", "玄关"].map((room, i) => (
                        <div
                          key={room}
                          className="rounded-lg border border-white/[0.08] bg-black/40 px-2 py-2 text-center"
                        >
                          <div className="font-mono text-[10px] text-emerald-400">
                            0{i + 1} ✓
                          </div>
                          <div className="mt-0.5 text-[11px] font-medium text-slate-200">
                            {room}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2 text-[11px] text-ink-muted">
                    <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">
                      支持 Excel / CSV 批量导入
                    </span>
                    <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">
                      重复入库自动检测拦截
                    </span>
                    <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">
                      VR 原图后台转换断点续传
                    </span>
                  </div>
                </div>
              )}

              {activeId === "shots" && (
                <div className="rounded-2xl border border-white/[0.09] bg-[#070a13] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Camera className="h-4 w-4 text-violet-400" />
                      <span>机位 01 四向高清取景（点击选入下方胶片轨）</span>
                    </div>
                    <span className="tabular-nums rounded-full bg-violet-500/20 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-violet-200">
                      已选 {selectedAngles.length} / 4 示例视角
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {DIRECTION_ANGLES.map((angle, idx) => {
                      const picked = selectedAngles.includes(idx);
                      const orderNum = selectedAngles.indexOf(idx) + 1;
                      return (
                        <button
                          key={angle.label}
                          type="button"
                          onClick={() => toggleAngle(idx)}
                          aria-pressed={picked}
                          className={`group overflow-hidden rounded-xl border text-left transition-all ${
                            picked
                              ? "border-violet-400 shadow-[0_0_0_1px_#a78bfa]"
                              : "border-white/[0.09] opacity-75 hover:opacity-100"
                          }`}
                        >
                          <div className="relative aspect-[4/3] overflow-hidden bg-slate-900">
                            <img
                              src={angle.img}
                              alt={angle.room}
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                            <span
                              className={`absolute right-1.5 bottom-1.5 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                picked
                                  ? "bg-violet-600 text-white"
                                  : "bg-black/70 text-slate-200"
                              }`}
                            >
                              {picked ? `✓ 第${orderNum}镜` : "+ 选入"}
                            </span>
                          </div>
                          <div className="bg-[#0c101d] p-2">
                            <div className="text-[11px] font-semibold text-white">
                              {angle.room}
                            </div>
                            <div className="font-mono text-[10px] text-ink-muted">
                              {angle.label} · 360° 可调
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Mini filmstrip bar */}
                  <div className="mt-4 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3">
                    <div className="flex items-center justify-between text-[11px] text-ink-muted">
                      <span className="font-medium text-slate-200">
                        胶片排布轨（第 1 镜默认作为封面底图）
                      </span>
                      <span className="font-mono text-gold-core">
                        支持导出 3:4 / 9:16 / 16:9 静图
                      </span>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {selectedAngles.map((aIdx, order) => (
                        <div
                          key={aIdx}
                          className="inline-flex items-center gap-2 rounded-lg border border-white/12 bg-black/50 px-2.5 py-1.5 text-xs text-white"
                        >
                          <span className="rounded bg-violet-600 px-1.5 py-0.5 font-mono text-[10px] font-bold">
                            {order === 0 ? "#1 封面" : `#${order + 1}`}
                          </span>
                          <span>{DIRECTION_ANGLES[aIdx].room}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeId === "director" && (
                <div className="rounded-2xl border border-white/[0.09] bg-[#070a13] p-5">
                  <div className="flex items-center justify-between border-b border-white/[0.07] pb-3.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Sliders className="h-4 w-4 text-violet-400" />
                      <span>模块化导演配置台（部件自由拼装）</span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-[11px] text-violet-300">
                      <RefreshCw className="h-3 w-3" />
                      同步云端模板库
                    </span>
                  </div>

                  <div className="mt-4 space-y-3.5">
                    <div>
                      <div className="mb-2 text-[11px] font-medium text-ink-muted">
                        口播文案风格（点击体验切换）
                      </div>
                      <div className="grid gap-2 sm:grid-cols-3">
                        {[
                          { name: "经纪人随口聊", sub: "自然接地气 · 抓居住细节" },
                          { name: "聊聊业主为什么卖", sub: "真实交底 · 强信任转化" },
                          { name: "逐镜看图讲解", sub: "多模态看图 · 逐房精讲" },
                        ].map((style, i) => (
                          <button
                            key={style.name}
                            type="button"
                            onClick={() => setStyleChoice(i)}
                            className={`rounded-xl border p-3 text-left transition-all ${
                              styleChoice === i
                                ? "border-violet-400 bg-violet-500/16 text-white"
                                : "border-white/[0.08] bg-white/[0.025] text-slate-300 hover:border-white/20"
                            }`}
                          >
                            <div className="text-xs font-bold">{style.name}</div>
                            <div className="mt-1 text-[10px] text-ink-muted">
                              {style.sub}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                        <div className="flex items-center gap-2 text-xs font-semibold text-white">
                          <Sparkles className="h-3.5 w-3.5 text-gold-core" />
                          <span>封面样式</span>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                          <span className="rounded-md border border-violet-400/40 bg-violet-500/20 px-2 py-1 text-violet-200">
                            三行实景大字（视频号推荐）
                          </span>
                          <span className="rounded-md border border-white/10 bg-black/40 px-2 py-1 text-ink-muted">
                            品牌信息栏封面
                          </span>
                        </div>
                      </div>

                      <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                        <div className="flex items-center gap-2 text-xs font-semibold text-white">
                          <Music className="h-3.5 w-3.5 text-cyan-signal" />
                          <span>音色与背景音乐合集</span>
                        </div>
                        <div className="mt-2 flex items-center justify-between rounded-lg bg-black/45 px-2.5 py-1.5 text-xs">
                          <span className="text-slate-200">本人复刻音色 · 已就绪</span>
                          <span className="font-mono text-[10px] text-emerald-300">
                            BGM 14%
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeId === "review" && (
                <div className="rounded-2xl border border-white/[0.09] bg-[#070a13] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <FileCheck2 className="h-4 w-4 text-violet-400" />
                      <span>封面与口播统一限字核对台</span>
                    </div>
                    <span className="rounded-full border border-gold-core/35 bg-gold-core/12 px-2.5 py-0.5 text-[11px] font-medium text-gold-core">
                      待审核 · 修订 v2
                    </span>
                  </div>

                  {/* Interactive second-line cover headline switcher */}
                  <div className="mt-4 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                    <div className="flex items-center justify-between text-[11px] text-ink-muted">
                      <span>三行封面主卖点（点击切换实测效果）</span>
                      <span className="font-mono text-emerald-300">字数合规 ✓</span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {[
                        "南北通透精装大三居",
                        "业主急售满五唯一",
                        "地铁口采光无遮挡",
                      ].map((line) => (
                        <button
                          key={line}
                          type="button"
                          onClick={() => setCoverLine2(line)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-all ${
                            coverLine2 === line
                              ? "bg-gold-core text-slate-950"
                              : "bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]"
                          }`}
                        >
                          {line}
                        </button>
                      ))}
                    </div>
                    <div className="mt-3 rounded-lg bg-black/55 px-3 py-2 text-center">
                      <span className="text-xs font-bold text-white">融科橄榄城 · </span>
                      <span className="text-sm font-black text-[#fde047]">{coverLine2}</span>
                      <span className="text-xs text-slate-300"> · 138.6㎡</span>
                    </div>
                  </div>

                  {/* Script length meter */}
                  <div className="mt-3.5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-200">口播正文预览</span>
                      <span className="tabular-nums font-mono text-emerald-300">
                        108 / 120 字 · 约 24 秒
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-ink-body">
                      这套融科橄榄城138平南北通透大三居，一进门就是方正大横厅，落地窗全天采光通透。业主自住保养得像新房一样，主卧带独立卫浴和衣帽间，步行几分钟到地铁口。想看实地细节或约看房，评论区留个言我随时安排。
                    </p>
                    <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div className="h-full w-[86%] rounded-full bg-gradient-to-r from-violet-500 to-emerald-400" />
                    </div>
                  </div>
                </div>
              )}

              {activeId === "publish" && (
                <div className="rounded-2xl border border-white/[0.09] bg-[#070a13] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Send className="h-4 w-4 text-violet-400" />
                      <span>作品与发布 · 双平台独立分发台</span>
                    </div>
                    <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setPublishPlatform("wechat")}
                        className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                          publishPlatform === "wechat"
                            ? "bg-emerald-500/25 text-emerald-200"
                            : "text-ink-muted hover:text-white"
                        }`}
                      >
                        微信视频号
                      </button>
                      <button
                        type="button"
                        onClick={() => setPublishPlatform("douyin")}
                        className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                          publishPlatform === "douyin"
                            ? "bg-violet-500/25 text-violet-200"
                            : "text-ink-muted hover:text-white"
                        }`}
                      >
                        抖音
                      </button>
                    </div>
                  </div>

                  {/* 3-stage pipeline summary */}
                  <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5">
                      <div className="font-mono text-[10px] text-ink-muted">01 · 生产中</div>
                      <div className="mt-1 text-sm font-bold text-white">本机 1080p</div>
                    </div>
                    <div className="rounded-xl border border-violet-400/35 bg-violet-500/12 p-2.5">
                      <div className="font-mono text-[10px] text-violet-300">02 · 成片验收</div>
                      <div className="mt-1 text-sm font-bold text-white">预览通过 ✓</div>
                    </div>
                    <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-2.5">
                      <div className="font-mono text-[10px] text-emerald-300">03 · 发布队列</div>
                      <div className="mt-1 text-sm font-bold text-white">独立核验</div>
                    </div>
                  </div>

                  {/* Platform specific publish preview */}
                  <div className="mt-4 rounded-xl border border-white/[0.09] bg-[#0c101d] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-bold ${
                            publishPlatform === "wechat"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-slate-100 text-slate-950"
                          }`}
                        >
                          {publishPlatform === "wechat" ? "微信视频号" : "抖音"}
                        </span>
                        <span className="text-xs font-semibold text-white">
                          融科橄榄城138㎡南北通透大三居实景带看
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        {publishPlatform === "wechat" ? "支持立即 / 定时发布" : "草稿与正式严格区分"}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                      {["#高新好房", "#实拍带看", "#南北通透三居", "#VR看房"].map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center gap-0.5 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-violet-200"
                        >
                          <Hash className="h-2.5 w-2.5 opacity-60" />
                          {tag.slice(1)}
                        </span>
                      ))}
                    </div>

                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3 text-[11px] text-ink-muted">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-gold-core" />
                        {publishPlatform === "wechat"
                          ? "自动保留 AI 内容声明标记 · 3:4 封面不裁字"
                          : "同一成片独立配置账号、标题与封面，互不覆盖"}
                      </span>
                      <span className="inline-flex items-center gap-1 font-medium text-slate-200">
                        <Play className="h-3 w-3 text-violet-400" />
                        可随时导出 MP4
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
