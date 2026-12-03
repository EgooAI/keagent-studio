const { Readable } = require("node:stream");
const { setTimeout: delay } = require("node:timers/promises");
const pageHosts = new Set([
  "open.realsee.com",
  "realsee.cn",
  "www.realsee.cn",
  "realsee.com",
  "www.realsee.com",
]);
const assetHosts = new Set([
  "vr-public.realsee-cdn.cn",
  "vr-image-1.realsee-cdn.cn",
  "vr-image-2.realsee-cdn.cn",
  "vr-image-3.realsee-cdn.cn",
]);
const maxSpatialBytes = 2000 * 1024 * 1024;

function sourceURL(value, asset = false, base) {
  let url;
  try {
    url = new URL(value, base);
  } catch {
    throw new Error("VR 链接无效");
  }
  if (!asset) url.hash = "";
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !(asset ? assetHosts : pageHosts).has(url.hostname)
  ) {
    throw new Error(
      asset
        ? "VR 素材下载域名不受支持"
        : "目前仅支持公开的如视 VR 原始链接，请填写完整 HTTPS 地址",
    );
  }
  return url;
}

// Electron net.fetch cancels manual redirects without exposing Location.
// Inspect one hop at a time and validate the next URL before making a request.
function requestOnce(url, signal) {
  const net = require("electron").net;
  const headers = { "User-Agent": "KeAgent-Studio/0.1" };
  if (!net)
    return fetch(url.href, {
      signal,
      headers,
      redirect: "manual",
      credentials: "omit",
    });
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = net.request({
      url: url.href,
      redirect: "manual",
      credentials: "omit",
    });
    request.setHeader("User-Agent", headers["User-Agent"]);
    const abort = () => {
      reject(signal.reason);
      request.abort();
    };
    signal.addEventListener("abort", abort, { once: true });
    request.once("close", () => signal.removeEventListener("abort", abort));
    request.on("error", reject);
    request.once("redirect", (status, _method, location) => {
      resolve({ status, location, body: null });
      request.abort();
    });
    request.once("response", (response) => {
      resolve({ status: response.statusCode, body: Readable.toWeb(response) });
    });
    request.end();
  });
}

async function download(value, signal, budget, limit, asset = false, base) {
  let url = sourceURL(value, asset, base);
  const seen = new Set([url.href]);
  const label = asset ? "VR 素材" : "VR 页面";
  let failures = 0;
  for (;;) {
    signal.throwIfAborted();
    const timeout = AbortSignal.timeout(60000);
    const attempt = AbortSignal.any([signal, timeout]);
    let retryable = true;
    try {
      const response = await requestOnce(url, attempt);
      if (response.status !== 200 || !response.body) {
        retryable = [408, 500, 502, 503, 504].includes(response.status);
        await response.body?.cancel();
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location =
            response.location ?? response.headers?.get("location");
          let next;
          try {
            if (location) next = sourceURL(location, asset, url);
          } catch {}
          if (!next || seen.has(next.href) || seen.size >= 4)
            throw new Error(
              `${label}跳转无效或超出支持范围（HTTP ${response.status}），请从如视看房页面复制最终链接`,
            );
          seen.add(next.href);
          url = next;
          continue;
        }
        const hint =
          {
            401: "需要访问权限，请确认已取得可公开访问的房源链接",
            403: "访问受限，请确认链接及素材仍可公开访问",
            404: "资源不存在，请重新获取该房源的 VR 链接",
            410: "资源已下线，请重新获取该房源的 VR 链接",
            429: "访问频率受限，请稍后重试",
          }[response.status] || "请稍后重试";
        throw new Error(`${label}下载失败（HTTP ${response.status}），${hint}`);
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.byteLength;
        budget.bytes += chunk.byteLength;
        if (length > limit || budget.bytes > maxSpatialBytes) {
          retryable = false;
          throw new Error("VR 素材超过导入大小限制");
        }
        chunks.push(chunk);
      }
      if (!length) throw new Error(`${label}返回了空文件`);
      if (!asset) budget.pageURL = url.href;
      return Buffer.concat(chunks, length);
    } catch (error) {
      signal.throwIfAborted();
      if (!retryable) throw error;
      if (++failures >= 3) {
        const reason = timeout.aborted ? "连接超时" : error.message;
        throw new Error(`${label}多次下载失败（${reason}），请检查网络后重试`, {
          cause: error,
        });
      }
      await delay(failures * 300, undefined, { signal });
    }
  }
}
module.exports = { sourceURL, download, maxSpatialBytes };
