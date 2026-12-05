import React from "react";
import ReactDOM from "react-dom/client";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createHashRouter, RouterProvider } from "react-router-dom";
import App from "./App";
import LoginGate from "./LoginGate";
import { isLive } from "@keagent/api-client";
import { ThemeProvider } from "@keagent/theme";
import "antd/dist/reset.css";
import "./styles.css";
import "./studio-theme.css";

const platform = window.desktop?.platform;
if (platform === "win32" || platform === "darwin")
  document.documentElement.dataset.windowChrome = platform;

const queryClient = new QueryClient();
const router = createHashRouter([
  { path: "*", element: isLive ? <LoginGate /> : <App /> },
]);
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ThemeProvider defaultMode="dark">
      <ConfigProvider
        locale={zhCN}
        theme={{
          token: {
            fontFamily:
              '"Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
            borderRadius: 10,
            controlHeight: 38,
          },
          components: {
            Button: { primaryShadow: "none" },
            Modal: { borderRadiusLG: 16 },
          },
        }}
      >
        <QueryClientProvider client={queryClient}>
          <AntApp>
            <RouterProvider router={router} />
          </AntApp>
        </QueryClientProvider>
      </ConfigProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
