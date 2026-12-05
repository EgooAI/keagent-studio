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
  return new Promise((resolve, reject) => {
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
        if (error)
          reject(
            Object.assign(
              new Error(
                signal?.aborted
                  ? "任务已取消"
                  : `${path.basename(command)} 执行失败（${error.code || "error"}）；请检查运行时和素材`,
              ),
              { code: error.code, cause: error },
            ),
          );
        else resolve(stdout);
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
}
module.exports = { run, stopMediaChildren, parseOutTimeUs };
