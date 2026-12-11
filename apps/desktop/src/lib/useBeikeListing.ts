import { App } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import type { BeikeDetailResult } from "@keagent/shared-types";

export const delistedMessage = "该房源已下架，无法获取素材。请更换房源。";

type LoginRequired = { requiresLogin: true; verificationRequired?: boolean };
export function useBeikeListing() {
  const { modal } = App.useApp();
  const client = useQueryClient();
  return async function lookup(input: { city: string; number: string }) {
    if (!window.desktop) throw new Error("请在桌面端登录贝壳后按房源号查询");
    const read = (loginFirst: boolean) =>
      window.desktop!.request("beikeBrowser.detail", [
        loginFirst ? { ...input, loginFirst } : input,
      ]) as Promise<BeikeDetailResult | LoginRequired>;
    const needsLogin = (
      value: BeikeDetailResult | LoginRequired,
    ): value is LoginRequired =>
      typeof value === "object" && "requiresLogin" in value;
    try {
      let result = await read(false);
      if (needsLogin(result)) {
        const confirmed = await modal.confirm({
          title: result.verificationRequired
            ? "贝壳需要人工验证"
            : "请先登录贝壳账号",
          content: "完成后会继续查询当前房源。",
          okText: result.verificationRequired ? "去验证" : "去登录",
          cancelText: "取消",
        });
        if (!confirmed) return;
        result = await read(true);
        if (needsLogin(result)) throw new Error("贝壳登录未生效，请重试");
      }
      const match = result.houses.find((house) => house.id === input.number);
      if (
        result.browserLookup === "absent" ||
        ["已下架", "已成交", "已过户"].includes(match?.status ?? "")
      )
        return { ...result, houses: [], returned: 0, fromBrowser: true };
      if (!match) throw new Error("贝壳房源页面读取失败，请稍后重新查询。");
      return { ...result, houses: [match], fromBrowser: true };
    } finally {
      void client.invalidateQueries({ queryKey: ["beike-account-record"] });
    }
  };
}
