/**
 * AI来客 官网全局配置
 *
 * 所有可选品牌/联系信息默认留空，页面会自动隐藏未配置项；
 * 后续准备好域名、企业名称、备案号或联系方式后，直接在此处填写即可全站生效。
 */
export const siteConfig = {
  name: "AI来客",
  subtitle: "AI 房产创作引擎",
  tagline: "面向房产经纪人与门店的新一代桌面级 AI 视频导播与多平台分发工作台",
  description:
    "AI来客帮助房产经纪人与门店一键采集房源与 VR 全景素材，通过 6 镜导播台与 360° 自主取景、真人原声开场逐词测速贴合、三行实景封面实时预演与本机 1080p 渲染引擎，高效批量出片并独立分发至微信视频号与抖音。",

  // 以下字段按需填写；留空时页面不会展示任何占位文本
  domain: "",
  companyName: "",
  icpNumber: "",
  icpUrl: "https://beian.miit.gov.cn/",

  // 联系与商务通道（留空时自动隐藏对应入口）
  contact: {
    email: "",
    wechatId: "",
    wechatQrImage: "", // 例如 "/brand/wechat-qr.png"
    consultUrl: "", // 例如飞书/金数据预约表单链接
  },

  nav: [
    { label: "产品总览", href: "/" },
    { label: "下载中心", href: "/download" },
    { label: "使用帮助", href: "/docs" },
    { label: "更新日志", href: "/changelog" },
  ],
} as const;

export function hasContactConfigured(): boolean {
  const { email, wechatId, wechatQrImage, consultUrl } = siteConfig.contact;
  return Boolean(email || wechatId || wechatQrImage || consultUrl);
}
