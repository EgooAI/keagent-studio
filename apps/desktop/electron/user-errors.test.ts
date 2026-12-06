import { createRequire } from "node:module";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  stripIpcPrefix,
  formatUserError,
  toUserError,
} = require("./user-errors.cjs");
const { failureKind, errorDetail } = require("./observability.cjs");

it("strips Electron IPC invocation prefixes and JS error wrappers", () => {
  expect(
    stripIpcPrefix(
      "Error invoking remote method 'identity:request': Error: 这套房源还没有 VR 全景图",
    ),
  ).toBe("这套房源还没有 VR 全景图");
  expect(
    stripIpcPrefix(
      "Error invoking remote method 'identity:files': TypeError: fetch failed",
    ),
  ).toBe("fetch failed");
});

it("translates technical, network, ffmpeg, auth, and env errors into clear Chinese", () => {
  expect(formatUserError(new TypeError("fetch failed"))).toBe(
    "网络连接异常，请检查网络后重试",
  );
  const timeout = Object.assign(
    new Error("The operation was aborted due to timeout"),
    { name: "TimeoutError" },
  );
  expect(formatUserError(timeout)).toBe(
    "请求处理超时，网络较慢或服务繁忙，请稍后重试",
  );
  expect(
    formatUserError(new Error("ffmpeg.exe 执行失败（1）；请检查运行时和素材")),
  ).toContain("视频处理失败");
  expect(
    formatUserError(
      new Error("ENOENT: no such file or directory, open 'work.json'"),
    ),
  ).toContain("本地素材或视频文件已移动或缺失");
  expect(
    formatUserError(
      new Error("服务端未配置贝壳 CLI（BEIKE_CLI_PATH / BEIKE_MCP_API_KEY）"),
    ),
  ).toBe("贝壳找房功能暂未开通，请联系管理员处理");
  expect(formatUserError(new Error("Invalid email or password"))).toBe(
    "账号或密码错误，请核对后重试",
  );
  expect(
    formatUserError(
      Object.assign(new Error("raw"), { code: "VR_IMPORT_IN_PROGRESS" }),
    ),
  ).toBe("该房源的 VR 全景图正在获取中，请等待获取完成后再操作");
  expect(
    formatUserError(
      new Error("pq: duplicate key value violates unique constraint"),
    ),
  ).toBe("服务暂时出现异常，请稍后重试");
});

it("keeps observability classification accurate after translating media errors to user copy", () => {
  const raw = Object.assign(new Error("ffmpeg.exe exited with 1"), {
    code: 1,
    diagnosticDetail: "encoder_failed",
    technicalDetail: "ffmpeg.exe exited (1): libx264 failed",
  });
  const friendly = toUserError(raw);
  expect(friendly.message).not.toMatch(/ffmpeg/i);
  expect(failureKind(friendly, "render")).toBe("transcode");
  expect(errorDetail(friendly)).toBe("encoder_failed");

  const codecRaw = Object.assign(new Error("ffmpeg.exe unsupported codec"), {
    code: 1,
    technicalDetail: "ffmpeg.exe exited (1): unsupported codec",
  });
  const codecFriendly = toUserError(codecRaw);
  expect(codecFriendly.message).not.toMatch(/ffmpeg|codec/i);
  expect(failureKind(codecFriendly, "render")).toBe("media_format");
  expect(errorDetail(codecFriendly)).toBe("codec_error");

  const diskFull = toUserError(
    Object.assign(new Error("ENOSPC: no space left on device"), {
      code: "ENOSPC",
    }),
  );
  expect(diskFull.message).toContain("电脑磁盘空间不足");
  expect(errorDetail(diskFull)).toBe("ENOSPC");
});
