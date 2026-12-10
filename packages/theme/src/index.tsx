import {
  createContext,
  useContext,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { App, ConfigProvider, Radio, theme as antdTheme } from "antd";
import {
  palettes,
  resolvePalette,
  resolveThemeMode,
  THEME_MODE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  type ThemeMode,
  type ThemePalette,
} from "./palettes";
import "./theme.css";

export { palettes };

const ThemeDefault = createContext<{
  palette: ThemePalette;
  mode: ThemeMode;
}>({ palette: palettes[0], mode: "light" });
const listeners = new Set<() => void>();
function readPalette() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}
function readMode() {
  try {
    return localStorage.getItem(THEME_MODE_STORAGE_KEY);
  } catch {
    return null;
  }
}
function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === THEME_STORAGE_KEY ||
      event.key === THEME_MODE_STORAGE_KEY ||
      event.key === null
    )
      listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}
function usePalette(defaultPalette: ThemePalette) {
  return resolvePalette(
    useSyncExternalStore(subscribe, readPalette, () => null),
    defaultPalette,
  );
}
export function useThemeMode() {
  const { mode: defaultMode } = useContext(ThemeDefault);
  const mode = resolveThemeMode(
    useSyncExternalStore(subscribe, readMode, () => null),
    defaultMode,
  );
  return {
    mode,
    setMode(next: ThemeMode) {
      localStorage.setItem(THEME_MODE_STORAGE_KEY, next);
      listeners.forEach((listener) => listener());
    },
    toggleMode() {
      const next: ThemeMode = mode === "dark" ? "light" : "dark";
      localStorage.setItem(THEME_MODE_STORAGE_KEY, next);
      listeners.forEach((listener) => listener());
    },
  };
}
function selectPalette(id: string) {
  // 存储失败时保留原主题，避免界面显示“已保存”却无法恢复。
  localStorage.setItem(THEME_STORAGE_KEY, id);
  listeners.forEach((listener) => listener());
}
export function ThemeProvider({
  children,
  defaultPalette = palettes[0],
  defaultMode = "light",
}: {
  children: ReactNode;
  defaultPalette?: ThemePalette;
  defaultMode?: ThemeMode;
}) {
  const palette = usePalette(defaultPalette);
  const mode = resolveThemeMode(
    useSyncExternalStore(subscribe, readMode, () => null),
    defaultMode,
  );
  const isDark = mode === "dark";
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--accent", palette.primary);
    document.documentElement.dataset.palette = palette.id;
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", isDark ? "#060913" : palette.primary);
  }, [palette, mode, isDark]);
  return (
    <ThemeDefault.Provider
      value={{ palette: defaultPalette, mode: defaultMode }}
    >
      <ConfigProvider
        theme={{
          algorithm: isDark
            ? antdTheme.darkAlgorithm
            : antdTheme.defaultAlgorithm,
          token: {
            colorPrimary: palette.primary,
            colorInfo: palette.primary,
            ...(isDark
              ? {
                  colorBgBase: "#0b1020",
                  colorBgContainer: "#11182b",
                  colorBgElevated: "#151e34",
                  colorBgLayout: "#060913",
                  colorBorder: "rgba(148, 175, 226, 0.16)",
                  colorBorderSecondary: "rgba(148, 175, 226, 0.1)",
                  colorText: "#eef3ff",
                  colorTextSecondary: "#97a8c6",
                  colorTextTertiary: "#6f809f",
                  colorFillSecondary: "rgba(148, 175, 226, 0.1)",
                  colorFillTertiary: "rgba(148, 175, 226, 0.06)",
                }
              : {}),
          },
          components: isDark
            ? {
                Table: {
                  headerBg: "rgba(22, 32, 56, 0.88)",
                  rowHoverBg: "rgba(114, 46, 209, 0.1)",
                  borderColor: "rgba(148, 175, 226, 0.12)",
                },
                Modal: {
                  contentBg: "#0f1629",
                  headerBg: "#0f1629",
                  footerBg: "#0f1629",
                },
                Drawer: {
                  colorBgElevated: "#0f1629",
                },
                Select: {
                  optionSelectedBg: "rgba(114, 46, 209, 0.22)",
                },
              }
            : undefined,
        }}
      >
        {children}
      </ConfigProvider>
    </ThemeDefault.Provider>
  );
}
export function ThemeSettings({
  onSaved,
}: { onSaved?: (ok: boolean) => void } = {}) {
  const { palette: defaultPalette } = useContext(ThemeDefault);
  const palette = usePalette(defaultPalette);
  const { mode, setMode } = useThemeMode();
  const choices = palettes.some((item) => item.id === defaultPalette.id)
    ? palettes
    : [defaultPalette, ...palettes];
  const { message } = App.useApp();
  return (
    <section className="theme-settings" aria-labelledby="theme-settings-title">
      <h2 id="theme-settings-title">流光界面外观</h2>
      <p>默认启用「流光白昼（纯白）」，兼顾日间清晰度与专业影像质感；也可按习惯切换深色与主强调色。</p>
      <fieldset>
        <legend>视觉模式</legend>
        <Radio.Group
          value={mode}
          onChange={(event) => {
            try {
              setMode(event.target.value as ThemeMode);
              onSaved?.(true);
            } catch {
              onSaved?.(false);
              message.error("主题模式未保存，请检查本地存储权限后重试。");
            }
          }}
        >
          <Radio.Button value="light">流光白昼（默认纯白）</Radio.Button>
          <Radio.Button value="dark">全暗房深色</Radio.Button>
        </Radio.Group>
      </fieldset>
      <fieldset>
        <legend>界面配色</legend>
        <Radio.Group
          value={palette.id}
          onChange={(event) => {
            try {
              selectPalette(event.target.value);
              onSaved?.(true);
            } catch {
              onSaved?.(false);
              message.error("配色未保存，请检查本地存储权限后重试。");
            }
          }}
        >
          {choices.map((item) => (
            <Radio.Button key={item.id} value={item.id}>
              <span
                className="theme-swatch"
                style={{ backgroundColor: item.primary }}
                aria-hidden="true"
              />
              {item.name}
            </Radio.Button>
          ))}
        </Radio.Group>
      </fieldset>
      <p className="theme-settings-note">
        当前模式：{mode === "dark" ? "极夜影棚" : "明净工作台"} · 当前配色：
        {palette.name}。仅保存在当前应用与设备。
      </p>
    </section>
  );
}
