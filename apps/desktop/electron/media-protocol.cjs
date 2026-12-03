const { openAsBlob } = require("node:fs");
const { stat } = require("node:fs/promises");
const { basename, extname } = require("node:path");

const types = {
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};
async function fileResponse(request, file) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });

  // Electron's file: fetch can return a slice as 200 without its byte offsets.
  // A file-backed Blob streams just the selected bytes on both desktop platforms.
  const type = types[extname(file).toLowerCase()];
  const info = await stat(file);
  const blob =
    request.method === "HEAD" ? undefined : await openAsBlob(file, { type });
  const size = blob?.size ?? info.size;
  if (!type || !size) throw Object.assign(new Error(), { status: 422 });
  const headers = new Headers({
    "Content-Type": type,
    "Content-Length": String(size),
    "Accept-Ranges": "bytes",
  });
  if (request.method === "HEAD") return new Response(null, { headers });

  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("Range") ?? "");
  // Ignore unsupported range units and multipart requests and serve the full file.
  if (!range || (!range[1] && !range[2]))
    return new Response(blob, { headers });
  const [, first, last] = range;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  if (start > end) {
    headers.set("Content-Range", `bytes */${size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(blob.slice(start, end + 1), { status: 206, headers });
}

function failureStatus(error) {
  if ([401, 403, 404, 422].includes(error.status)) return error.status;
  if (error.code === "ENOENT" || error.code === "COVER_MISSING") return 404;
  if (
    error.status >= 500 ||
    error.status === 429 ||
    ["TypeError", "TimeoutError"].includes(error.name) ||
    ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT"].includes(error.code)
  )
    return 503;
  return 403;
}

async function previewMediaResponse(
  request,
  url,
  { identity, publishing, devOrigin },
) {
  const workspace = url.hostname === "media";
  let response;
  let framePoster = false;
  try {
    const file = workspace
      ? await identity.media(request.url)
      : await publishing.media(url);
    response = await fileResponse(request, file);
    framePoster =
      workspace &&
      url.pathname.endsWith("/cover.jpg") &&
      basename(file).startsWith("poster-");
  } catch (error) {
    response = new Response(null, { status: failureStatus(error) });
  }
  const headers = new Headers(response.headers);
  const origin = request.headers.get("Origin");
  if (
    (workspace || request.method === "HEAD") &&
    origin &&
    (origin === "keagent://app" || origin === devOrigin)
  ) {
    headers.set("Access-Control-Allow-Origin", origin);
    if (framePoster && request.method === "HEAD") {
      headers.set("X-Preview-Poster", "video-frame");
      headers.set("Access-Control-Expose-Headers", "X-Preview-Poster");
    }
  }
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

module.exports = { previewMediaResponse };
