export async function request<T>(method: string, input?: unknown): Promise<T> {
  if (!window.desktop) throw new Error("请在桌面客户端制作视频");
  return (await window.desktop.request(
    `panorama.${method}`,
    input === undefined ? [] : [input],
  )) as T;
}
export const stageNames = {
  images: "正在处理房源图片",
  tts: "正在生成配音",
  tts_wait: "配音服务繁忙，正在等待重试",
  avatar: "正在处理开场视频",
  opening: "正在处理开场视频",
  render: "正在制作镜头与合成视频",
  cover: "正在生成封面并检查视频",
};
export const statusNames = {
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  canceled: "已取消",
};
