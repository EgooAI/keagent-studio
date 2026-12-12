import { initRendererSentry } from "./lib/sentry";
initRendererSentry();

import React from "react";
import ReactDOM from "react-dom/client";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createHashRouter, RouterProvider } from "react-router-dom";
import App from "./App";
import {
  DesktopBoundary,
  DesktopRecovery,
  RecoveryDiagnostics,
} from "./DesktopBoundary";
import LoginGate from "./LoginGate";
import { DesktopUpdateNotice } from "./components/DesktopUpdateNotice";
import { isLive } from "@keagent/api-client";
import { palettes, ThemeProvider, useThemeMode } from "@keagent/theme";
import "antd/dist/reset.css";
import "./styles.css";
import "./studio-theme.css";
import "./flagship-daylight.css";

function DesktopChromeTheme() {
  const { mode } = useThemeMode();
  React.useEffect(() => {
    if (window.desktop?.platform === "win32")
      void window.desktop.setTheme?.(mode).catch(() => {});
  }, [mode]);
  return null;
}
const platform = window.desktop?.platform;
if (platform === "win32" || platform === "darwin")
  document.documentElement.dataset.windowChrome = platform;

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } },
});
const router = createHashRouter([
  {
    path: "/recovery/diagnostics",
    errorElement: <DesktopRecovery />,
    element: isLive ? (
      <LoginGate>
        <RecoveryDiagnostics />
      </LoginGate>
    ) : (
      <RecoveryDiagnostics />
    ),
  },
  {
    path: "*",
    errorElement: <DesktopRecovery />,
    element: (
      <DesktopUpdateNotice>
        {isLive ? <LoginGate /> : <App />}
      </DesktopUpdateNotice>
    ),
  },
]);
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <DesktopBoundary>
      <ThemeProvider defaultMode="light" defaultPalette={palettes[1]}>
        <DesktopChromeTheme />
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
    </DesktopBoundary>
  </React.StrictMode>,
);
