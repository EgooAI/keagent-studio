import { App } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import type { BeikeDetailResult } from "@keagent/shared-types";

type LoginRequired = { requiresLogin: true; verificationRequired?: boolean };
export function useBeikeListing() {
  const { modal } = App.useApp();
  const client = useQueryClient();
  return async function request<M extends "detail" | "vr">(
    method: M,
    input: { city: string; number: string },
  ) {
    type Result = M extends "vr" ? string : BeikeDetailResult;
    const read = (loginFirst: boolean) =>
      window.desktop!.request(`beikeBrowser.${method}`, [
        loginFirst ? { ...input, loginFirst } : input,
      ]) as Promise<Result | LoginRequired>;
    const needsLogin = (
      value: Result | LoginRequired,
    ): value is LoginRequired =>
      typeof value === "object" && "requiresLogin" in value;
    try {
      let result = await read(false);
      if (needsLogin(result)) {
        const confirmed = await modal.confirm({
          title: result.verificationRequired
            ? "贝壳需要人工验证"
            : "请先登录贝壳账号",
          content:
            method === "vr"
              ? "完成后会继续获取当前房源的 VR 链接。"
              : "完成后会继续查询当前房源。",
          okText: result.verificationRequired ? "去验证" : "去登录",
          cancelText: "取消",
        });
        if (!confirmed) return;
        result = await read(true);
        if (needsLogin(result)) throw new Error("贝壳登录未生效，请重试");
      }
      return result;
    } finally {
      void client.invalidateQueries({ queryKey: ["beike-account-record"] });
    }
  };
}
