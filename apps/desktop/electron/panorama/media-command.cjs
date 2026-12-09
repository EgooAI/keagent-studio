const { execFile } = require("node:child_process");
const path = require("node:path");
const children = new Map();
function stopMediaChildren() {
  const pending = [...children.values()];
  for (const child of children.keys()) child.kill();
  return Promise.all(pending);
}
function parseOutTimeUs(line) {
  if (!line.startsWith("out_time_us=")) return undefined;
  const us = Number(line.slice(12).trim());
  return Number.isFinite(us) && us >= 0 ? us / 1000000 : undefined;
}
function run(command, args, cwd, signal, onTime, encoding = "utf8") {
  const binary = path.basename(command).toLowerCase();
  const isProbe = binary.includes("ffprobe");
  const execPromise = () =>
    new Promise((resolve, reject) => {
      const child = execFile(
        command,
        args,
        {
          cwd,
          signal,
          encoding,
          windowsHide: true,
          timeout: 30 * 60 * 1000,
          maxBuffer: 2 * 1024 * 1024,
        },
        (error, stdout) => {
          if (error) {
            const isDiskFull =
              error.code === "ENOSPC" ||
              /ENOSPC|No space left/i.test(String(error.message || ""));
            const message = signal?.aborted
              ? "任务已取消"
              : isDiskFull
                ? "电脑磁盘空间不足，请清理空间后重试"
                : isProbe
                  ? "无法读取媒体文件，请确认文件完整未损坏"
                  : "视频处理失败，请稍后重试；如多次失败请检查素材是否完整或重装温度家";
            const wrapped = Object.assign(new Error(message), {
              code: error.code,
              cause: error,
              diagnosticDetail: isDiskFull
                ? "ENOSPC"
                : isProbe
                  ? "probe_failed"
                  : "encoder_failed",
              technicalDetail: `${path.basename(command)} exited (${error.code || "error"}): ${error.message || ""}`,
            });
            if (!signal?.aborted && !isDiskFull) {
              const sanitizedError = Object.assign(
                new Error(
                  `${path.basename(command)} failed (${wrapped.diagnosticDetail}, exit=${error.code ?? "unknown"})`,
                ),
                { code: wrapped.diagnosticDetail },
              );
              wrapped.__sentryCaptured = true;
              globalThis.__keagentSentry?.captureDesktopException?.(
                sanitizedError,
                {
                  component: isProbe ? "ffprobe" : "ffmpeg",
                  stage: isProbe ? "media-probe" : "media-transcode",
                  code: wrapped.diagnosticDetail,
                  exitCode: error.code,
                  extra: {
                    binary: path.basename(command),
                    diagnosticDetail: wrapped.diagnosticDetail,
                  },
                },
              );
            }
            reject(wrapped);
          } else resolve(stdout);
        },
      );
      children.set(
        child,
        new Promise((resolve) =>
          child.once("close", () => {
            children.delete(child);
            resolve();
          }),
        ),
      );
      if (onTime) {
        let pending = "";
        child.stdout.on("data", (chunk) => {
          pending += chunk;
          const lines = pending.split(/\r?\n/);
          pending = lines.pop();
          for (const line of lines) {
            if (signal?.aborted) break;
            const seconds = parseOutTimeUs(line);
            if (seconds === undefined) continue;
            try {
              onTime(seconds);
            } catch (error) {
              child.kill();
              reject(error);
            }
          }
        });
      }
    });
  const tracer = globalThis.__keagentSentry?.traceDesktopOperation;
  if (typeof tracer === "function") {
    return tracer(
      isProbe ? "media.ffprobe" : "media.ffmpeg",
      "media.subprocess",
      { binary: path.basename(command) },
      execPromise,
    );
  }
  return execPromise();
}
module.exports = { run, stopMediaChildren, parseOutTimeUs };
