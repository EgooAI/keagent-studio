import {
  ArrowRight,
  Building2,
  Check,
  Coins,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";
import SpotlightCard from "./SpotlightCard";

interface PlansAndCreditsProps {
  consultUrl?: string;
}

const PLANS = [
  {
    id: "personal",
    name: "个人房产经纪人版",
    badge: "单人高效日更 · 打造个人 IP",
    accent: "violet" as const,
    icon: UserCheck,
    summary:
      "专为一线经纪人打造的桌面级创作引擎。一个人就能稳定日更多套高质量 VR 带看与真人实拍视频，从采集房源到分发视频号全链路跑通。",
    highlights: [
      "贝壳房源号一键查房与 VR 全景原图自动采集",
      "6 镜导播胶片轨 + 360° 自主取景 + 三行封面实时预演",
      "真人实拍开场截取、原声复刻本人音色与 AI 逐词测速贴合",
      "微信视频号（立即/定时发布）与抖音独立分发及话题复用",
      "开箱即用 Windows / macOS 客户端，个人云素材库按需同步",
    ],
    ctaLabel: "获取桌面客户端",
    ctaHref: "/download",
    secondaryLabel: "阅读快速上手",
    secondaryHref: "/docs/getting-started",
    featured: false,
  },
  {
    id: "enterprise",
    name: "房产门店 · 企业团队版",
    badge: "门店统一管控 · 标准化量产",
    accent: "gold" as const,
    icon: Building2,
    summary:
      "面向房产门店与区域运营团队。经纪人在桌面端专注出片与分发，门店管理员通过独立 Web 后台集中管理成员账号、公共模板资产与全店积分预算。",
    highlights: [
      "包含个人版全部创作与多平台分发能力，更优企业级按条积分标准",
      "独立 Web 管理后台，账号由管理员统一开通、单设备安全边界隔离",
      "统一维护公共剪辑搭配、三行封面规范与公共音色，客户端自动同步",
      "支持批量发放积分与团队用量对账，全店产出状态透明可追踪",
      "支持集中配置云端 AI 凭证（真样例自动校验）与专属部署协助",
    ],
    ctaLabel: "了解门店与后台方案",
    ctaHref: "/docs/store-admin",
    secondaryLabel: "查看计费与开通规则",
    secondaryHref: "/docs/credits-billing",
    featured: true,
  },
];

const CREDIT_PILLARS = [
  {
    icon: Coins,
    title: "制作前按条清晰预估",
    desc: "提交渲染与平台分发前，界面实时显示本批预计消耗的创作积分，无隐藏计费项，心里有底再开工。",
  },
  {
    icon: ShieldCheck,
    title: "选镜改稿与本地操作不乱扣",
    desc: "房源导入、VR 选镜排轨、封面预演、限字改稿与成片导出均不产生额外制作费，仅对真实成片制作与平台分发清晰结算。",
  },
  {
    icon: RotateCcw,
    title: "未出片自动退回 · 充值不过期",
    desc: "任务进入执行先冻结积分，若因异常失败或取消且未出片，冻结积分自动全额退回；通过兑换码或后台充值的积分永久有效。",
  },
];

export default function PlansAndCredits({ consultUrl }: PlansAndCreditsProps) {
  return (
    <div className="space-y-8">
      {/* Dual Plan Cards */}
      <div className="grid gap-6 lg:grid-cols-2">
        {PLANS.map((plan) => {
          const Icon = plan.icon;
          const primaryHref =
            plan.featured && consultUrl ? consultUrl : plan.ctaHref;
          const isExternal = Boolean(plan.featured && consultUrl);

          return (
            <SpotlightCard
              key={plan.id}
              accent={plan.accent}
              className={`p-6 sm:p-8 ${
                plan.featured
                  ? "border-violet-300/90 ring-1 ring-violet-200/70 shadow-[0_24px_60px_-24px_rgba(124,58,237,0.22)]"
                  : ""
              }`}
            >
              <div className="flex h-full flex-col justify-between gap-8">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`flex h-10 w-10 items-center justify-center rounded-xl border ${
                          plan.featured
                            ? "border-amber-200 bg-amber-50 text-amber-600"
                            : "border-violet-200 bg-violet-50 text-violet-600"
                        }`}
                      >
                        <Icon className="h-5 w-5" />
                      </span>
                      <div>
                        <h3 className="text-xl font-bold text-slate-900">{plan.name}</h3>
                        <p className="text-xs text-ink-muted">{plan.badge}</p>
                      </div>
                    </div>

                    {plan.featured && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-[11px] font-semibold text-amber-800">
                        <Sparkles className="h-3 w-3 text-amber-600" />
                        团队推荐
                      </span>
                    )}
                  </div>

                  <p className="mt-5 text-sm leading-relaxed text-ink-body">
                    {plan.summary}
                  </p>

                  {/* Pricing stance notice (honest, no public prices) */}
                  <div className="mt-5 rounded-xl border border-slate-200/85 bg-slate-50/90 px-4 py-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-muted">开通与计费方式</span>
                      <span className="font-semibold text-slate-900">
                        按账号开通 · 按条透明扣减创作积分
                      </span>
                    </div>
                  </div>

                  <ul className="mt-6 space-y-3">
                    {plan.highlights.map((item) => (
                      <li key={item} className="flex items-start gap-2.5 text-sm text-slate-700">
                        <span
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                            plan.featured
                              ? "bg-amber-100 text-amber-700"
                              : "bg-violet-100 text-violet-700"
                          }`}
                        >
                          <Check className="h-3 w-3" strokeWidth={3} />
                        </span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="flex flex-wrap items-center gap-3 border-t border-slate-200/80 pt-6">
                  <a
                    href={primaryHref}
                    target={isExternal ? "_blank" : undefined}
                    rel={isExternal ? "noreferrer" : undefined}
                    className={
                      plan.featured
                        ? "btn-cinema-primary inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-sm font-semibold text-white"
                        : "btn-cinema-glass inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-sm font-semibold text-slate-800"
                    }
                  >
                    <span>
                      {isExternal ? "预约门店演示与开通" : plan.ctaLabel}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </a>
                  <a
                    href={plan.secondaryHref}
                    className="inline-flex items-center rounded-full px-3.5 py-2.5 text-xs font-medium text-ink-muted transition-colors hover:text-violet-700"
                  >
                    {plan.secondaryLabel} →
                  </a>
                </div>
              </div>
            </SpotlightCard>
          );
        })}
      </div>

      {/* Transparent Credit Ledger Guarantee Strip */}
      <div className="glass-panel rounded-3xl p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 pb-5">
          <div>
            <div className="text-xs font-semibold tracking-wider text-violet-700 uppercase">
              透明按条积分体系
            </div>
            <h3 className="mt-1 text-lg font-bold text-slate-900">
              不捆绑复杂会员套路，每一分创作预算都清晰可对账
            </h3>
          </div>
          <a
            href="/docs/credits-billing"
            className="text-xs font-semibold text-amber-700 transition-colors hover:text-violet-700"
          >
            查看完整积分规则说明 →
          </a>
        </div>

        <div className="mt-5 grid gap-5 md:grid-cols-3">
          {CREDIT_PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <div
                key={pillar.title}
                className="rounded-2xl border border-slate-200/85 bg-slate-50/85 p-4"
              >
                <div className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 text-violet-600" />
                  <h4 className="text-sm font-bold text-slate-900">{pillar.title}</h4>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-ink-body">
                  {pillar.desc}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
