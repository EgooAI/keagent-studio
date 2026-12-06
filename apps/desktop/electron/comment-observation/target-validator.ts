import { PublishingError } from "../publishing/core";

export function standardTarget(input: unknown) {
  const value = typeof input === "string" ? input.trim() : "";
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    !url ||
    url.origin !== "https://www.douyin.com" ||
    url.username ||
    url.password ||
    /[\s\\]/.test(value)
  )
    throw new PublishingError(
      "INVALID_TARGET",
      "请复制抖音作品详情页地址，或在作者主页、精选页点开作品后复制地址。短链接和分享文案请先在浏览器打开。",
      422,
    );
  const directId = /^\/video\/(\d{5,30})\/?$/.exec(url.pathname)?.[1];
  const modalIds = url.searchParams.getAll("modal_id");
  if (
    modalIds.length > 1 ||
    (directId && modalIds.length && modalIds[0] !== directId)
  )
    throw new PublishingError(
      "INVALID_TARGET",
      "复制的链接指向了多个视频，请点开目标视频的单独播放页后再复制链接。",
      422,
    );
  const id =
    directId ??
    (/^\/(?:user\/[\w-]+|jingxuan)\/?$/.test(url.pathname)
      ? modalIds[0]
      : undefined);
  if (!id || !/^\d{5,30}$/.test(id))
    throw new PublishingError(
      "INVALID_TARGET",
      "该链接不是具体的抖音视频地址，请点开单个视频播放页后再复制。",
      422,
    );
  return { inputWorkId: id, targetUrl: "https://www.douyin.com/video/" + id };
}
