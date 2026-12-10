import { useQuery } from "@tanstack/react-query";
import { demoApi } from "@keagent/api-client";

export function useWorkspace() {
  return useQuery({
    queryKey: ["workspace"],
    queryFn: () => {
      if (
        import.meta.env.VITE_API_MODE &&
        !["mock", "live"].includes(import.meta.env.VITE_API_MODE)
      ) {
        throw new Error("软件环境配置异常，请重启客户端或联系客服处理。");
      }
      return demoApi.getWorkspace();
    },
    retry: false,
    staleTime: 15000,
  });
}
