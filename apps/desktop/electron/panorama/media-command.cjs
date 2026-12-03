const { execFile } = require("node:child_process");
const path = require("node:path");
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
    if (onTime) {
      let pending = "";
      child.stdout.on("data", (chunk) => {
        pending += chunk;
        const lines = pending.split("\n");
        pending = lines.pop();
        for (const line of lines)
          if (line.startsWith("out_time_us=") && !signal?.aborted) {
            try {
              onTime(Number(line.slice(12)) / 1000000);
            } catch (error) {
              child.kill();
              reject(error);
            }
          }
      });
    }
  });
}
module.exports = { run };
