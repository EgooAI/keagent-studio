import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(readFileSync(path.join(root, "package.json")));
const [mode, ...args] = process.argv.slice(2);
if (
  process.env.GITHUB_ACTIONS === "true" ||
  /^(1|true)$/i.test(process.env.CI ?? "")
) {
  throw new Error(
    "回归测试仅在本机执行。远端构建使用 package:desktop:installer:build。",
  );
}
if (
  (mode && !["--package", "--verify-package"].includes(mode)) ||
  (mode === "--verify-package" && args.length !== 1)
) {
  throw new Error(
    "用法：pnpm regression:local 或 pnpm regression:local --verify-package <Windows 产物目录>",
  );
}
const pnpm = process.env.npm_execpath;
if (!pnpm)
  throw new Error(
    "请使用 pnpm regression:local 或 pnpm package:desktop:installer 启动。",
  );
const windows = process.platform === "win32";
if (mode === "--package" && !windows) {
  const result = spawnSync(
    process.execPath,
    [pnpm, "run", "package:desktop:installer:build", ...args],
    { cwd: root, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
if (!windows) throw new Error("此入口用于本机 Windows 桌面回归。");
const reports = path.join(root, "output", "local-regression");
mkdirSync(reports, { recursive: true });
const dir = mkdtempSync(
  path.join(
    reports,
    version +
      "-" +
      new Date().toISOString().slice(0, 19).replaceAll(":", "-") +
      "-",
  ),
);
const report = path.join(dir, "结果.md");
const testEnv = {
  ...process.env,
  KEAGENT_LOCAL_REGRESSION: "1",
  KEAGENT_ADMIN_TEST_URL: "http://127.0.0.1:5185",
  NO_COLOR: "1",
};
for (const tool of ["ffmpeg", "ffprobe"]) {
  const binary = path.join(
    root,
    "output",
    "desktop-media-tools",
    tool + ".exe",
  );
  if (existsSync(binary)) testEnv[tool.toUpperCase() + "_PATH"] ??= binary;
}
const bin = process.execPath;
function git(...args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  return result.status === 0 ? result.stdout.trimEnd() : undefined;
}
// Include staged, unstaged and new files, including fixes not yet committed.
const currentRelease = git(
  "log",
  "-1",
  "--format=%H",
  "--diff-filter=A",
  "--",
  `docs/desktop-releases/${version}.md`,
);
const base = git(
  "log",
  "-1",
  "--format=%H",
  "--diff-filter=A",
  currentRelease ? currentRelease + "^" : "HEAD",
  "--",
  "docs/desktop-releases/[0-9]*.md",
);
const tracked = base ? git("diff", "--name-only", base, "--") : undefined;
const untracked = git("ls-files", "--others", "--exclude-standard");
const changed =
  tracked === undefined || untracked === undefined
    ? null
    : tracked + "\n" + untracked;
const checkDouyin =
  changed === null ||
  /douyin|apps\/desktop\/(?:electron\/publishing|src\/(?:pages\/(?:Lead|Publish)|components\/(?:Publish|Lead)))|playwright\.douyin/i.test(
    changed,
  );
const nodeTests = [
  "scripts/desktop-installers-workflow.test.mjs",
  "scripts/probe-beike-listing.test.mjs",
  "scripts/realsee-panorama.test.mjs",
  "scripts/load-test.test.mjs",
  "services/control/lib/cors.test.mjs",
  "services/control/lib/phone-auth.test.mjs",
  "services/control/lib/gateway.test.mjs",
];
const stages = [];
function step(name, cmd, argv, options = {}) {
  stages.push({ name, cmd, argv, options, status: "未运行" });
}
if (mode !== "--verify-package") {
  step("类型检查", bin, [pnpm, "typecheck"]);
  step("桌面与共享模块单元测试", bin, [pnpm, "test", "--maxWorkers=4"]);
  step("Go 业务与本机 PostgreSQL 集成测试", bin, [
    "scripts/local-go-regression.mjs",
  ]);
  step("准备贝壳测试浏览器", bin, [pnpm, "prepare:channels"]);
  if (checkDouyin)
    step(
      "抖音独立浏览器发布",
      path.join(
        root,
        "output",
        "channels-build",
        "chrome-venv",
        "Scripts",
        "python.exe",
      ),
      ["-X", "utf8", "scripts/test-douyin-standalone.py"],
    );
  step("贝壳、全景、网关和脚本测试", bin, ["--test", ...nodeTests]);
  if (checkDouyin) {
    step("构建桌面发布模块", bin, [pnpm, "build:publishing"]);
    for (const stage of [
      "before_submit_resolved",
      "after_click_resolved",
      "before_submit",
      "after_click",
    ]) {
      step(
        `抖音短信验证 ${stage}`,
        bin,
        ["scripts/douyin-electron-integration.mjs"],
        {
          env: { ...testEnv, DOUYIN_TEST_VERIFICATION: stage },
        },
      );
    }
  }
  step("桌面和后台操作回归", bin, [
    pnpm,
    "test:e2e",
    "--output",
    path.join(dir, "playwright"),
    "--reporter=list",
  ]);
  if (checkDouyin)
    step("抖音发布与获客专项回归", bin, [
      pnpm,
      "test:e2e",
      "--config",
      "playwright.douyin.config.ts",
      "--output",
      path.join(dir, "douyin-playwright"),
      "--reporter=list",
    ]);
}
if (mode === "--package") {
  step(
    "Windows 安装包构建",
    bin,
    [pnpm, "run", "package:desktop:installer:build", ...args],
    { env: process.env },
  );
}
if (mode) {
  const output =
    mode === "--verify-package"
      ? args[0]
      : (args
          .find((a) => /^(--config|-c)\.directories\.output=/.test(a))
          ?.split("=")
          .slice(1)
          .join("=") ?? "release");
  step("安装包与更新清单核对", bin, [
    "scripts/verify-windows-package.mjs",
    output,
  ]);
  step("启动打包后的 Electron 和内置浏览器", bin, [
    "scripts/douyin-package-smoke.mjs",
    path.resolve(root, output, "win-unpacked", "温度家.exe"),
  ]);
}
const commit = git("rev-parse", "--short", "HEAD");
function save() {
  const lines = [
    "# 本机 Windows 回归结果",
    "",
    `版本 ${version} · 工作区 HEAD ${commit || "未知"} · ${new Date().toLocaleString("zh-CN")}`,
    "",
  ];
  for (const s of stages)
    lines.push(
      `- **${s.status}**　${s.name}${s.log ? `　[日志](${s.log})` : ""}${s.detail ? "　" + s.detail : ""}`,
      ...(s.failures ?? []).map((failure) => "  - " + failure),
    );
  if (!mode || mode === "--package")
    lines.push(
      "",
      `抖音专项：${checkDouyin ? "已列入本轮" : "变更范围未涉及，未执行"}。`,
    );
  lines.push(
    "",
    "## 待人工验证",
    "",
    "- [ ] 本次涉及第三方平台时，使用真实账号验证对应入口。贝壳查房和自动下载全景图分别验证登录、人工验证后续查及实际保存的素材。",
    "- [ ] 发版前在本机隔离测试用户或虚拟机，用上一版升级到新包，核对版本、旧房源和设置。",
    "- [ ] 涉及真实发布、计费或付费生成时，由验收人确认测试账号和范围后操作。",
  );
  if (!mode) lines.push("- 当前仅执行打包前回归，安装包校验另行执行。");
  writeFileSync(report, lines.join("\n") + "\n");
}
console.log("本机回归结果单：", report);
save();
for (const [i, s] of stages.entries()) {
  s.status = "运行中";
  s.log = `${i + 1}.log`;
  save();
  console.log("正在执行", s.name);
  const filename = path.join(dir, s.log);
  const log = openSync(filename, "w");
  let result;
  try {
    result = spawnSync(s.cmd, s.argv, {
      cwd: root,
      env: testEnv,
      ...s.options,
      stdio: ["ignore", log, log],
      windowsHide: true,
    });
  } finally {
    closeSync(log);
  }
  const output = readFileSync(filename, "utf8").replace(/\x1B\[[0-9;]*m/g, "");
  if (result.error || result.status !== 0) {
    s.status = "失败";
    s.detail =
      result.error?.message ?? `退出码 ${result.status ?? result.signal}`;
    s.failures = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) =>
        /^(?:\d+\) \[|--- FAIL: |FAIL\s+\S.*(?:test|spec)|not ok \d+|\d+ did not run\b)/.test(
          line,
        ),
      );
    save();
    console.error(output.slice(-2400), s.detail, "\n结果单：", report);
    process.exitCode = 1;
    break;
  }
  const goSkipped = [...output.matchAll(/^\s*--- SKIP: (\S+)/gm)].map(
    (match) => match[1],
  );
  const skipped =
    goSkipped.length ||
    Math.max(
      0,
      Number(output.match(/^ℹ skipped (\d+)$/m)?.[1] ?? 0),
      ...[...output.matchAll(/(\d+) skipped\b/g)].map((match) =>
        Number(match[1]),
      ),
    );
  s.status = skipped ? "通过，有跳过项" : "通过";
  const passed =
    output.match(/^\s*Tests\s+(\d+) passed/m)?.[1] ??
    output.match(/^\s*(\d+) passed \(/m)?.[1] ??
    Number(output.match(/^ℹ pass (\d+)$/m)?.[1] ?? 0) +
      (output.match(/^--- PASS: /gm) ?? []).length;
  s.detail = [
    passed ? `${passed} 项通过` : "",
    skipped
      ? `${skipped} 项跳过${goSkipped.length ? "：" + goSkipped.join("、") : "，详见日志"}`
      : "",
  ]
    .filter(Boolean)
    .join("，");
  save();
}
console.log("结果单：", report);
