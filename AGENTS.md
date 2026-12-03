# AI来客

每次更新桌面端后，先完成相关验证，再重启本地 AI来客 的 Electron 进程。确认新进程已打开桌面窗口后交付。开发环境使用项目的 `pnpm dev:desktop` 启动。

桌面端有用户可见的改动时，在 `docs/desktop-releases/未发布.md` 中记录。发版时把本次发布的条目按版本号归档。

## 本机回归

所有回归测试仅在本机执行。Git 的 commit、push、PR、Git hooks 和 GitHub Actions 均不得触发回归测试，也不要把测试结果或测试账号上传到仓库。远端工作流仅承担构建、签名、公证、产物完整性检查和归档。

日常功能开发只在本机验收本次功能及其直接影响的流程，按需选择对应的单测、接口或界面用例。修复用户发现的问题时，把原始触发条件加入对应的回归用例。明确要求全量回归时使用 `pnpm regression:local`。

Windows 本机发版使用 `pnpm package:desktop:installer`。发版交付时说明失败项、跳过项和仍需人工验证的真实平台步骤。详见 [桌面更新发布](docs/desktop-updates.md)。
