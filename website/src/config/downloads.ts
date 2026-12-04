/**
 * AI来客 桌面客户端下载配置
 *
 * 使用说明：
 * 1. 当某平台的 `url` 为空字符串 "" 时，下载页和首页会自动展示“安装包即将开放”的诚实状态，避免出现死链。
 * 2. 准备好 Windows / macOS 安装包直链（如对象存储 OSS、CDN 或 Release 地址）后，
 *    只需更新下方版本号与对应平台的 `url`、`size`、`sha256`，全站下载入口会自动同步。
 */

export type PlatformId = "win-x64" | "mac-arm64" | "mac-x64";

export interface PlatformPackage {
  id: PlatformId;
  name: string;
  archLabel: string;
  format: string;
  minOs: string;
  recommended?: boolean;
  filename: string;
  url: string;
  size: string;
  sha256: string;
  highlights: string[];
}

export interface ReleaseDownloadConfig {
  version: string;
  channel: string;
  releaseDate: string;
  summary: string;
  bundledRuntimeNotes: string[];
  packages: PlatformPackage[];
}

export const releaseDownloads: ReleaseDownloadConfig = {
  version: "0.1.12",
  channel: "内测版",
  releaseDate: "2026-12-04",
  summary:
    "开箱即用的桌面级 AI 房产创作客户端，内置本机视频渲染引擎（FFmpeg / FFprobe）与配套浏览器运行时，支持后台静默检测更新、极夜影棚 / 明净工作台双外观与个人云素材库同步。",
  bundledRuntimeNotes: [
    "无需自行安装 Node.js、Go、Python 或 FFmpeg",
    "内置 6 镜 VR 导播台与 1080p 零卡顿本机渲染引擎",
    "覆盖安装自动保留登录会话、平台账号与本机缓存",
  ],
  packages: [
    {
      id: "win-x64",
      name: "Windows 桌面版",
      archLabel: "x64 安装向导",
      format: ".exe (NSIS)",
      minOs: "Windows 10 / 11 (64 位)",
      recommended: true,
      filename: "AI-Laike-0.1.12-win-x64.exe",
      url: "https://update.laike.zhaihealth.com/desktop-updates/win32-x64/AI-Laike-0.1.12-win-x64.exe",
      size: "364.6 MiB",
      sha256: "ca6ee163bb4cdeff5fd687a69b168a0813b3c54df42e64f612450bf8b8ca34dd",
      highlights: [
        "一键向导安装，支持后台检测新版本并空闲时一键重启更新",
        "内置 FFmpeg / FFprobe 本机合成引擎，自适应屏幕工作区防越界",
        "支持贝壳房源与 VR 采集、微信视频号 / 抖音独立分发队列",
      ],
    },
    {
      id: "mac-arm64",
      name: "macOS Apple Silicon",
      archLabel: "M1 / M2 / M3 / M4 原生",
      format: ".dmg (arm64)",
      minOs: "macOS 13 Ventura 及以上",
      filename: "AI-Laike-0.1.12-mac-arm64.dmg",
      url: "https://update.laike.zhaihealth.com/desktop-updates/darwin-arm64/AI-Laike-0.1.12-mac-arm64.dmg",
      size: "389.0 MiB",
      sha256: "8d8531f9bd45a88055a417856b899abe59bb6788be95c8664f580db26cf0a62a",
      highlights: [
        "原生适配 Apple 芯片，VR 全景 76° 横摇运镜与 1080p 编码更丝滑",
        "拖入「应用程序」文件夹即刻开拍，同步个人云素材库与积分账本",
        "完整支持极夜影棚 / 明净工作台双外观与多主题色切换",
      ],
    },
    {
      id: "mac-x64",
      name: "macOS Intel",
      archLabel: "Intel 架构处理器",
      format: ".dmg (x64)",
      minOs: "macOS 12 Monterey 及以上",
      filename: "AI-Laike-0.1.9-mac-x64.dmg",
      url: "",
      size: "",
      sha256: "",
      highlights: [
        "专为 Intel 架构 Mac 办公设备打造，开箱即用免配环境",
        "完整内置本机媒体渲染管线、真人开场测速拼接与多平台发布",
        "适合门店现有办公 Mac 直接部署接入团队工作流",
      ],
    },
  ],
};

export function hasAnyDownloadUrl(): boolean {
  return releaseDownloads.packages.some((pkg) => Boolean(pkg.url.trim()));
}
