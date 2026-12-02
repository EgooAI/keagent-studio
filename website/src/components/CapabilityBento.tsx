import {
  Cloud,
  Cpu,
  MessageSquareText,
  Palette,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import SpotlightCard from "./SpotlightCard";

export default function CapabilityBento() {
  return (
    <div className="grid gap-4 lg:grid-cols-12">
      {/* 1. Large Flagship Card (7 cols): WeChat Channels & Douyin Publishing */}
      <SpotlightCard accent="emerald" className="p-6 sm:p-7 lg:col-span-7">
        <div className="flex h-full flex-col justify-between gap-6">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/12 px-3 py-1 text-xs font-medium text-emerald-300">
                <Send className="h-3.5 w-3.5" />
                多平台独立分发引擎
              </span>
              <span className="font-mono text-[11px] text-ink-muted">
                微信视频号 · 抖音
              </span>
            </div>
            <h3 className="mt-4 text-xl font-bold text-white sm:text-2xl">
              一条成片，微信视频号与抖音独立配置、精准核验
            </h3>
            <p className="mt-2.5 text-sm leading-relaxed text-ink-body">
              成片验收后支持单条或批量提交，直接粘贴连续 <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-xs text-gold-core">#井号话题</code> 并按账号自动记忆复用。支持微信视频号立即/定时发布并保留 AI 内容声明，草稿与正式发布状态严格核对、绝不混淆。
            </p>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-3">
            {[
              { label: "封面安全区", val: "3:4 主页不裁字" },
              { label: "定时排期", val: "自动保留 AI 标记" },
              { label: "结果可追溯", val: "未知绝不误判成功" },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl border border-white/[0.08] bg-black/35 p-3"
              >
                <div className="text-[11px] text-ink-muted">{item.label}</div>
                <div className="mt-1 text-xs font-semibold text-white">{item.val}</div>
              </div>
            ))}
          </div>
        </div>
      </SpotlightCard>

      {/* 2. Side Card (5 cols): Personal Cloud Library */}
      <SpotlightCard accent="cyan" className="p-6 sm:p-7 lg:col-span-5">
        <div className="flex h-full flex-col justify-between gap-6">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/30 bg-cyan-500/12 px-3 py-1 text-xs font-medium text-cyan-300">
              <Cloud className="h-3.5 w-3.5" />
              个人云素材库
            </span>
            <h3 className="mt-4 text-xl font-bold text-white">
              素材与成片云端同步，随时释放本机空间
            </h3>
            <p className="mt-2.5 text-sm leading-relaxed text-ink-body">
              接入私有云对象存储后，自动同步房源全景素材、真人开场视频、音乐合集与已完成的 1080p 成片。在「存储管理」中随时取回文件、管理回收站或一键清理本地大文件。
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {["房源 VR 素材", "真人开场库", "个人音乐合集", "成品 MP4 归档"].map((tag) => (
              <span
                key={tag}
                className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-slate-200"
              >
                {tag}
              </span>
            ))}
          </div>
        </div>
      </SpotlightCard>

      {/* 3. Mid Card (4 cols): Built-in Local Render Engine */}
      <SpotlightCard accent="violet" className="p-6 lg:col-span-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-500/15 text-violet-300">
          <Cpu className="h-5 w-5" />
        </div>
        <h3 className="mt-4 text-lg font-bold text-white">
          内置本机渲染管线，开箱即用
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-ink-muted">
          安装包自带 FFmpeg / FFprobe 与配套浏览器环境，经纪人无需任何开发配置。30fps 全景平滑横摇零卡顿，调整镜头重渲染自动复用已生成配音。
        </p>
      </SpotlightCard>

      {/* 4. Mid Card (4 cols): Independent Web Admin Console */}
      <SpotlightCard accent="gold" className="p-6 lg:col-span-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-gold-core/30 bg-gold-core/15 text-gold-core">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <h3 className="mt-4 text-lg font-bold text-white">
          独立 Web 后台与单设备安全边界
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-ink-muted">
          门店管理员通过独立网页端统一发放账号、下发最新封面/文案模板与公共音色；同一账号单设备互斥登录，平台会话凭据按账号隔离保存在本机。
        </p>
      </SpotlightCard>

      {/* 5. Mid Card (4 cols): Dual Appearance & Auto Update */}
      <SpotlightCard accent="violet" className="p-6 lg:col-span-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-500/15 text-violet-300">
          <Palette className="h-5 w-5" />
        </div>
        <h3 className="mt-4 text-lg font-bold text-white">
          极夜影棚 / 明净工作台双外观
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-ink-muted">
          深色「极夜影棚」与浅色「明净工作台」一键瞬切，支持 4 套品牌主色。新版本自动后台静默下载，制作或发布进行中智能延后提醒，不打断作业。
        </p>
      </SpotlightCard>

      {/* 6. Full-Width Evolving Capability Card (12 cols): AI Leads (Honest Beta/Evolving Badge) */}
      <SpotlightCard accent="gold" className="p-6 sm:p-7 lg:col-span-12">
        <div className="grid items-center gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-gold-core/40 bg-gold-core/15 px-3 py-1 text-xs font-semibold text-gold-core">
                <Sparkles className="h-3.5 w-3.5" />
                持续演进 · 内测能力
              </span>
              <span className="text-xs text-ink-muted">
                从“批量出片”向“评论找客”延伸的下一代获客模块
              </span>
            </div>
            <h3 className="mt-3.5 text-xl font-bold text-white">
              AI 作品评论监控与高意向线索跟进
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-body">
              正在持续打磨的 AI 获客模块：复用本机已登录账号定期巡检作品评论，严格依据评论原文提取预算区间、意向户型与看房时间，不编造客户画像，并生成可编辑跟进话术，所有私信均须人工复核收件人后发送。
            </p>
          </div>

          <div className="rounded-2xl border border-white/[0.08] bg-black/45 p-4 lg:col-span-5">
            <div className="flex items-center justify-between text-[11px] text-ink-muted">
              <span className="inline-flex items-center gap-1.5 text-slate-300">
                <MessageSquareText className="h-3.5 w-3.5 text-gold-core" />
                评论线索提取预览（内测形态）
              </span>
              <span className="rounded bg-violet-500/20 px-2 py-0.5 text-[10px] font-semibold text-violet-200">
                仅依原文证据
              </span>
            </div>
            <p className="mt-2.5 rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-slate-200">
              “这套锦江澜岸还有高层吗？预算350到380万，想找个近地铁的三房，这周末能看房吗？”
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px]">
              <span className="rounded-md border border-gold-core/30 bg-gold-core/10 px-2 py-0.5 text-gold-core">
                预算：350–380万
              </span>
              <span className="rounded-md border border-white/10 bg-white/[0.05] px-2 py-0.5 text-slate-200">
                户型：三房 · 高层
              </span>
              <span className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                意向时间：本周末
              </span>
            </div>
          </div>
        </div>
      </SpotlightCard>
    </div>
  );
}
