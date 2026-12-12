import {
  Building2,
  HandCoins,
  Library,
  Clapperboard,
  Settings,
  SlidersHorizontal,
  Wallet,
  LayoutDashboard,
} from "lucide-react";

export const sections = {
  总览: LayoutDashboard,
  客户与门店: Building2,
  招商与结佣: HandCoins,
  订单与积分: Wallet,
  内容运营: Library,
  制作与发布: Clapperboard,
  经营设置: SlidersHorizontal,
  系统管理: Settings,
};
type Section = keyof typeof sections;
function page(
  group: Section,
  route: string,
  label: string,
  description: string,
  keywords = "",
  aliases: string[] = [],
) {
  const [path, tab] = route.split("?tab=");
  return {
    group,
    path: "/admin/" + path,
    tab,
    href: "/admin/" + route,
    label,
    description,
    keywords,
    aliases,
  };
}
export const dashboard = page(
  "总览",
  "dashboard",
  "管理工作台",
  "查看经营数据、失败任务和待配置的 AI 服务。",
  "首页 总览",
);
export const pages = [
  dashboard,
  page(
    "客户与门店",
    "renewals",
    "续费与到期",
    "核对实际有效期，办理线下续费、批量延期和合同调整。",
    "到期提醒 续期 有效期 店东 代理",
  ),
  page(
    "经营设置",
    "business",
    "套餐与收费",
    "管理开通费用、默认期限、门店席位和赠送积分。",
    "账号有效期 门店有效期 开号赠分 年费",
  ),
  page(
    "经营设置",
    "business?tab=features",
    "功能权益",
    "按版本管理制作、发布、声音复刻和 AI 获客权限。",
    "权限 额度 宽限期",
  ),
  page(
    "经营设置",
    "business?tab=offers",
    "充值活动",
    "设置协议兑换比例、首充和限时阶梯赠分。",
    "充值套餐 充值优惠 首充 门店协议价",
  ),
  page(
    "经营设置",
    "business?tab=history",
    "政策变更记录",
    "核对经营规则的修改人、时间和生效内容。",
    "修改记录",
  ),
  page(
    "客户与门店",
    "store-benefits",
    "门店权益",
    "管理席位增购、出片目标和门店共享积分。",
    "离职 共享积分池",
  ),
  page(
    "客户与门店",
    "users",
    "门店与成员",
    "按店东查看门店和企业账号，管理开通状态及成员。",
    "门店与用户 门店与企业用户 新增门店 开户 开号",
  ),
  page(
    "客户与门店",
    "users?tab=personal",
    "个人客户",
    "管理个人版账号，查看年费和到期时间。",
    "个人用户 续费",
  ),
  page(
    "客户与门店",
    "users?tab=all",
    "全部账号",
    "按姓名或邮箱查找用户，查看关联记录或管理登录权限。",
    "全部账号与管理员 密码 改密 重置 停用 强制退出 账户",
    ["users"],
  ),
  page(
    "客户与门店",
    "users?tab=devices",
    "绑定设备",
    "查看设备活动记录，处理换机和解绑。",
    "换电脑 换设备 解绑设备 解除绑定",
  ),
  page(
    "招商与结佣",
    "partners",
    "代理与招商经理",
    "管理区域代理和招商经理的签约关系。",
    "区域与代理",
  ),
  page(
    "招商与结佣",
    "partners?tab=regions",
    "城市配额",
    "管理各城市的区域保护名额。",
    "区域与代理 城市名额",
  ),
  page(
    "招商与结佣",
    "commissions",
    "分润明细",
    "核对每笔分润、奖励和冲红。",
    "分润与结佣 佣金 提成",
  ),
  page(
    "招商与结佣",
    "commissions?tab=settlements",
    "月度结佣",
    "按月生成结佣单，核对并记录打款。",
    "分润与结佣 结算 月度结佣工作台",
  ),
  page(
    "经营设置",
    "commissions?tab=policy",
    "分润政策",
    "维护招商、开户和视频制作的奖励规则。",
    "招商与分润政策",
  ),
  page(
    "订单与积分",
    "orders",
    "收款与退单",
    "查询代理费、部署费、年费和充值订单，处理退单冲红。",
    "合作与充值 退款",
  ),
  page(
    "订单与积分",
    "orders?tab=topup",
    "实名充值",
    "登记实付金额，核对付费积分和充值订单。",
    "合作与充值 充值入账 充钱",
  ),
  page(
    "订单与积分",
    "credits",
    "余额与调账",
    "查询用户余额，处理积分赠送、补偿和差错调账。",
    "积分管理 用户余额 补录",
  ),
  page(
    "订单与积分",
    "credits?tab=entries",
    "积分流水",
    "按用户、日期或业务逐笔核对扣费和退回。",
    "积分管理 每日流水 逐笔明细 平台积分概览 消费记录",
    ["overview", "daily"],
  ),
  page(
    "订单与积分",
    "credits?tab=holds",
    "冻结对账",
    "检查仍在冻结的积分和在途扣费。",
    "在途对账 积分管理",
  ),
  page(
    "经营设置",
    "credits?tab=pricing",
    "充值与计费",
    "设置制作、发布和声音复刻的积分价格。",
    "计费价目 扣费标准 定价 积分管理 充值比例 换算比例 个人版倍率",
  ),
  page(
    "订单与积分",
    "credits?tab=analytics",
    "用量与成本",
    "对比服务积分消耗和 AI 供应商成本。",
    "消耗与成本 服务积分消耗 积分与成本总览",
    ["usage", "provider-cost"],
  ),
  page(
    "内容运营",
    "resources",
    "公共模板",
    "管理成套模板、片段库和旧版模板。",
    "封面 文案 模板包 FrameCraft",
  ),
  page(
    "内容运营",
    "music",
    "背景音乐",
    "维护视频制作时可试听和选用的音乐。",
    "配乐 BGM",
  ),
  page(
    "内容运营",
    "ai?tab=voices",
    "公共音色",
    "管理视频配音时用户可以选择的声音。",
    "AI 服务 配音 音色库",
  ),
  page(
    "内容运营",
    "announcements",
    "公告管理",
    "编辑公告，选择接收范围并查看阅读人数。",
    "发公告 通知",
  ),
  page(
    "内容运营",
    "credits?tab=auxiliary",
    "兑换码与试用",
    "管理兑换码批次、试点积分包和获客试用额度。",
    "积分管理",
    ["codes", "pilot-packs", "lead-trial"],
  ),
  page(
    "制作与发布",
    "tasks",
    "制作任务",
    "按用户或房源定位云端任务，排查视频制作失败原因。",
    "云端任务 生成配置",
  ),
  page(
    "制作与发布",
    "publishing",
    "发布记录",
    "按平台查看发布统计、排期、回执和执行日志。",
    "发布失败",
  ),
  page(
    "制作与发布",
    "settings?tab=publishing",
    "发布频率",
    "设置每个账号每小时的发布上限。",
    "限流 设置",
  ),
  page(
    "制作与发布",
    "settings",
    "发布告警",
    "设置接收抖音发布异常通知的邮箱。",
    "邮件通知 告警通知 邮箱设置",
  ),
  page(
    "系统管理",
    "ai",
    "AI 服务配置",
    "维护模型和凭证，测试并启用制作服务。",
    "配音 文案 密钥 API Key 百炼",
  ),
  page(
    "系统管理",
    "ai?tab=runtime",
    "运行监控",
    "查看 AI 服务状态和运行指标。",
    "AI 服务",
  ),
  page(
    "系统管理",
    "ai?tab=diagnostics",
    "诊断日志",
    "查看客户端上报的异常和请求记录。",
    "AI 服务 故障排查",
  ),
  page(
    "系统管理",
    "users?tab=governance",
    "管理员与归档",
    "管理账号权限和归档记录。",
    "门店与用户",
  ),
  page(
    "系统管理",
    "audit",
    "操作记录",
    "追溯业务操作和账号安全记录。",
    "审计 操作日志",
  ),
  page(
    "系统管理",
    "settings?tab=appearance",
    "外观",
    "更改当前浏览器的后台配色。",
    "主题 设置 颜色",
  ),
];
export type AdminPage = typeof dashboard;
export function currentPage(pathname: string, search: string) {
  const tab = new URLSearchParams(search).get("tab") || "";
  const matches = pages.filter((p) => p.path === pathname);
  return (
    matches.find((p) => p.tab === tab || p.aliases.includes(tab)) ??
    matches.find((p) => !p.tab) ??
    dashboard
  );
}
const shortcuts = [
  page("订单与积分", "credits?tab=daily", "每日流水", ""),
  page("订单与积分", "credits?tab=overview", "平台积分概览", "统计概览"),
  page("订单与积分", "credits?tab=usage", "服务积分消耗", ""),
  page("订单与积分", "credits?tab=provider-cost", "AI 供应商成本", ""),
  page("内容运营", "credits?tab=pilot-packs", "试点积分包", ""),
  page("内容运营", "credits?tab=lead-trial", "获客试用额度", ""),
];
export function searchPages(query: string) {
  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, "");
  const q = normalize(query);
  const score = (p: AdminPage) =>
    normalize(p.label) === q
      ? 4
      : normalize(p.label).includes(q)
        ? 3
        : normalize(p.keywords).includes(q)
          ? 2
          : normalize(p.group + " " + p.description).includes(q)
            ? 1
            : 0;
  return [
    ...pages,
    ...shortcuts.filter((p) => normalize(p.label + p.description).includes(q)),
  ]
    .filter((p) => score(p))
    .sort((a, b) => score(b) - score(a));
}
