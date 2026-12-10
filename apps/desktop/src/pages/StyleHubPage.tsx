import { Segmented } from "antd";
import { AudioLines, Clapperboard, Music2 } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { isLive } from "@keagent/api-client";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "../components/common";
import { VoiceLibraryPanel } from "../components/VoiceLibrary";
import { OpeningVideos } from "../components/OpeningVideos";
import { MusicLibrary } from "../components/MusicLibrary";
import { useVoiceLibrary } from "../lib/voiceLibrary";
import { request } from "../components/panoramaClient";
import type { FactoryOpeningClip } from "../components/factoryClient";

type StyleSection = "voices" | "openings" | "music";

const SECTION_HINTS: Record<StyleSection, string> = {
  voices:
    "安静房间录 10–20 秒自然讲房原声即可复刻专属嗓音，也支持免费试听内置顾问音色。",
  openings:
    "竖屏自拍 3–15 秒通用问候或从长视频截取开头，存入后可在任意房源视频中无缝衔接。",
  music:
    "精选温润探盘纯音乐，人声讲解时自动柔和压低配乐，支持上传个人收藏曲目。",
};

function parseTab(raw: string | null): StyleSection {
  if (raw === "openings" || raw === "music" || raw === "voices") return raw;
  return "voices";
}

export default function StyleHubPage() {
  const [params, setParams] = useSearchParams();
  const activeTab = parseTab(params.get("tab"));
  const voices = useVoiceLibrary();
  const openings = useQuery({
    queryKey: ["opening-videos"],
    queryFn: () => request<FactoryOpeningClip[]>("opening-videos"),
    enabled: !!window.desktop,
  });

  const personalReadyCount =
    voices.data?.voices?.filter((v) => v.status === "ready").length ?? 0;
  const openingCount = openings.data?.length ?? 0;

  function switchTab(next: StyleSection) {
    setParams({ tab: next }, { replace: true });
  }

  return (
    <div
      className="style-hub-page"
      style={{ display: "flex", flexDirection: "column", gap: 18 }}
    >
      <PageHeader
        title="声音与片头"
        description="统一管理你的专属声纹、真人出镜片头与空间背景配乐，供影像工坊直接选用。"
      />

      <section
        className="panel flagship-glass"
        style={{ padding: "22px 26px" }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            marginBottom: 18,
            paddingBottom: 14,
            borderBottom: "1px solid var(--line)",
          }}
        >
          <Segmented<StyleSection>
            value={activeTab}
            onChange={switchTab}
            options={[
              {
                value: "voices",
                label: (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <AudioLines size={14} />
                    我的专属音色
                    {personalReadyCount > 0 ? ` (${personalReadyCount})` : ""}
                  </span>
                ),
              },
              {
                value: "openings",
                label: (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Clapperboard size={14} />
                    真人出镜片头
                    {openingCount > 0 ? ` (${openingCount})` : ""}
                  </span>
                ),
              },
              {
                value: "music",
                label: (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Music2 size={14} />
                    背景配乐库
                  </span>
                ),
              },
            ]}
          />
          <span className="muted" style={{ fontSize: 13 }}>
            {SECTION_HINTS[activeTab]}
          </span>
        </div>

        {activeTab === "voices" &&
          (isLive ? (
            <VoiceLibraryPanel />
          ) : (
            <p className="muted">
              当前为演示环境，正式登录后可上传 10–20 秒本人录音复刻专属声纹。
            </p>
          ))}
        {activeTab === "openings" && <OpeningVideos />}
        {activeTab === "music" && <MusicLibrary />}
      </section>
    </div>
  );
}
