const dns = require("node:dns/promises");
const net = require("node:net");
const { ensure } = require("./domain.cjs");
function privateAddress(address) {
  const lower = address.toLowerCase();
  if (net.isIP(address) === 6)
    return (
      lower === "::1" ||
      lower === "::" ||
      /^(fc|fd|fe[89ab])/.test(lower) ||
      lower.startsWith("::ffff:")
    );
  const [a, b] = address.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}
async function publicURL(value) {
  const url = new URL(value);
  ensure(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === "443"),
    "图片链接格式不支持",
  );
  const addresses = await dns.lookup(url.hostname, { all: true });
  ensure(
    addresses.length && addresses.every((a) => !privateAddress(a.address)),
    "图片链接地址不可访问",
  );
  return url;
}
async function limitedBody(response, limit = 2 * 1024 * 1024) {
  if (!response.ok) {
    const status = response.status;
    const message =
      status === 403 || status === 404 || status === 410
        ? "该房源图片链接已失效或暂无访问权限，请重新从贝壳获取"
        : status === 429
          ? "当前请求较多，请稍后重试"
          : "图片下载失败，请检查网络后重试";
    throw Object.assign(new Error(message), {
      status,
      technicalDetail: `供应商 HTTP ${status}`,
    });
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) {
      await response.body.cancel().catch(() => {});
      throw new Error("图片文件过大，无法下载");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function downloadImage(value, signal) {
  const host = new URL(value).hostname.toLowerCase();
  ensure(host.endsWith(".ljcdn.com"), "图片下载域名未授权");
  const url = await publicURL(value);
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
  });
  return limitedBody(response, 50 * 1024 * 1024);
}
module.exports = {
  privateAddress,
  downloadImage,
};
