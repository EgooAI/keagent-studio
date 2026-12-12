# 温度家 桌面更新发布

Windows x64 和 Apple 芯片 Mac 使用独立的 HTTPS 静态目录。每次应用发布前递增根 package.json 的 version。已经安装旧版的用户需手动安装一次带更新器的版本。

平时将用户可见的改动记入 `docs/desktop-releases/未发布.md`。确定发版时，把对应条目移到同目录下的 `<版本号>.md`，写上发布日期，每项改动单列一行。文件名与根 package.json 的 version 一致。桌面端内置该版本文件，Windows 和 Mac 的更新清单也从同一文件生成 `releaseNotes`。

## Windows 本机回归与打包

**回归测试只在本机运行。** Git 提交、推送、PR 和 GitHub Actions 均不运行回归。本机脚本只读取 Git 变更范围以选择专项用例。日志、Playwright 跟踪和结果单写在已被 Git 忽略的 `output/local-regression/`。

| 操作 | 在 Windows 仓库根目录运行 |
| --- | --- |
| 日常功能开发 | 在本机验收本次功能及直接影响的流程，选择相关用例 |
| 明确要求全量回归 | `pnpm regression:local` |
| 发版时回归、构建并检查新包 | `pnpm package:desktop:installer` |
| 复核已有产物，如 0.1.9 | `pnpm regression:local --verify-package release/0.1.9` |

1. 使用仓库锁定的 pnpm、Node、Go、本机 Chrome 和 PostgreSQL。脚本优先使用工作区的 Go 及已准备的 FFmpeg/FFprobe。Go 测试默认通过本机开发连接创建独立临时数据库，结束后清理。也可以设置 `ADMIN_TEST_DATABASE_URL` 指向本机单独的测试库。数据库测试需要连接本机 PostgreSQL。
2. 全量回归和发版回归会跑类型检查、Vitest、Go 业务与数据库测试、贝壳浏览器与全景等 Node 测试，以及桌面和后台 Playwright 测试。涉及抖音发布或获客时追加该专项的 Playwright 套件。补充测试应覆盖用户实际点到的每个入口，并包含成功、失败或取消后的状态。测试使用独立端口 5183、5184 和 5185；抖音专项使用 5177 和 5178。
3. 本机发版沿用下方的 HTTPS 服务源、更新源及 `VITE_API_MODE=live` 配置。打包前任一步失败都会停止构建。打包后核对 Windows 安装包大小、SHA-512、差分块映射、版本和发布说明，再以隔离的用户目录启动同批次的 `win-unpacked` 应用，检查 Electron 和内置浏览器。复核已有产物时，目录中应有安装包、blockmap、latest.yml 和配套的 win-unpacked。
4. 每次运行结束后打开终端给出的 `结果.md`。每一步列出通过、失败、未运行或含跳过项，并附原始日志。失败后修复并重新运行；跳过项仍需核对。第三方登录、人工验证、真实下载、真实发布等按本次改动验收。上一版安装后的原位升级、旧房源及设置保留，在本机隔离测试用户或虚拟机中验收并记录。
5. 需要验证无系统 Chrome 的 Windows 安装环境时，在本机的干净 Windows 虚拟机运行 `./scripts/channels-windows-clean-smoke.ps1 -Installer <安装包路径>`。Mac 的整包与差分升级测试在本机 Mac 上运行 `node scripts/verify-mac-upgrade.mjs <旧版目录> <新版目录>`，两个目录分别放入相应的 arm64 更新包和清单。

## Windows 更新故障排查

- 应用内更新在原安装目录的同级目录中准备新版，需要相应的可用空间和创建目录权限。安装器比对主程序、应用包和关键组件的 SHA-256，切换目录后等待工作台或登录界面启动，最长 45 秒。确认前保留原安装记录、快捷方式和旧版文件。手动同目录覆盖安装也先校验文件，由用户选择是否启动，不等待工作台确认。
- 若未收到启动确认，安装器尝试恢复原目录。若 Windows 拒绝恢复，按弹窗记录 `Wendujia-Update-*\previous` 的完整路径，保留该目录并联系技术支持。若安全软件直接隔离了旧版或终止安装程序，先核查拦截记录，安装器无法保证自动恢复。

- 旧版安装器在进程未退出、旧版卸载失败和复制文件失败时都可能显示“温度家无法关闭”。先保存工作，在系统托盘右键选择“退出 温度家”。点窗口右上角的 × 只会隐藏窗口。
- 如果重试后显示“不能打开要写入的文件”，记录文件路径，检查安全软件的拦截记录、安装盘剩余空间和写入权限。核对安装包来源和签名后再处理对应的拦截。不要点“忽略”。若中止时已开始复制文件，重新运行完整安装包并检查版本。
- 安装器通过 pnpm 补丁给 electron-builder 的 NSIS 模板增加卸载前检查和失败处理。升级 app-builder-lib 时同步核对补丁，在 Windows 本机运行 `node --test scripts/desktop-installers-workflow.test.mjs`，再验证从“重启并更新”进入的整机安装和当前用户安装。

## 安装包构建与发布

1. 使用 Desktop installers 工作流，填写用户可以访问的 HTTPS 服务源。Mac 构建需要 MAC_CSC_LINK（含私钥的 Developer ID Application 证书）、MAC_CSC_KEY_PASSWORD、APPLE_ID、APPLE_APP_SPECIFIC_PASSWORD、APPLE_TEAM_ID。Windows 签名使用 WIN_CSC_LINK 和 WIN_CSC_KEY_PASSWORD；正式发布前确认安装包的 Authenticode 发布者。
2. 工作流将 `https://update.laike.zhaihealth.com` 写入安装包的更新配置，业务 API 仍使用 `public_origin`。本地打包时设置 `KEAGENT_UPDATE_ORIGIN` 可指定独立的更新域名，省略时沿用业务源。公证恢复会读取签名时保存的两个地址。
3. 下载并解开工作流最终产物。在北京 OSS Bucket `ai-laike-updates-egooai` 中，把 Windows EXE 和 blockmap 按原文件名放入 `desktop-updates/win32-x64/`，把 Apple 芯片的 DMG、ZIP 和 blockmap 放入 `desktop-updates/darwin-arm64/`。保留旧版 blockmap，并验证 ZIP 或 EXE 的 Range 请求返回 206。确认对用户发布时，最后上传对应的 `latest.yml` 或 `latest-mac.yml`，设置 `Cache-Control: no-cache`。上线此迁移时，将仓库的安装包重定向规则应用到业务服务器实际使用的 Caddy 站点，以便带旧更新地址的客户端也能访问 OSS。配置热更新继续使用原业务源。
4. 用已安装的前一版在「设置 → 软件更新与关于」检查、下载并重启，确认新版版本号。发布或采集进行中可继续下载，任务完成后用户可手动重启。Mac 验收同时检查首次安装、Gatekeeper 和内置 Chromium；Windows 验收检查签名与升级后的发布者。

## Apple 芯片 Mac 异步公证

推送到 `codex/desktop-packaging`，或在该分支手动运行 **Desktop installers**，会按当前提交的版本和 HTTPS 服务源构建。Windows 安装包独立生成。Mac 的原始运行保存 `mac-signed` 和 `mac-notary-receipt` 30 天，提交 Apple 后释放 Mac 构建机。GitHub 在第一小时每 10 分钟复查一次，之后每小时复查，等待由 Linux 任务承担。

Apple 返回 `Accepted` 后，工作流检出原始提交、核对签名包的 SHA-256、装订票据，生成并检查 DMG 和更新 ZIP。最终产物名为 `Wendujia-mac-arm64`，位于完成验收的运行中。后续查询的运行标题包含原始运行 ID。

如任务中断，回执保存前可在原始运行中重试失败的任务。回执保存后，在正式打包分支手动运行 **Desktop installers**，将原始运行 ID 填入 `notary_run`。苹果拒绝提交时可在状态查询步骤查看诊断。工作流仅生成 GitHub Actions 产物，用户收到新版的时间由上面的更新目录发布步骤决定。

## 内容更新

在管理后台发布模板和制作参数。客户端按目录版本刷新，离线保留最近一次获取的目录，已创建的任务继续使用模板快照。

将 deploy/admin/desktop-updates/config-v1.json 放入 /opt/keagent/desktop-updates/，配置变更时递增 revision 并原子替换文件。catalogRefreshSeconds 可设为 30 到 3600 秒。renderDefaults 支持 rate、speed、maxSweep，沿用制作参数校验，模板和用户填写的值优先。发布更高的 revision 可以恢复旧设置。客户端在读取制作能力时刷新，配置无效或请求失败时继续使用本地上次成功保存的版本。
