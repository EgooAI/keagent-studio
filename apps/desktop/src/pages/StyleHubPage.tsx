import { Segmented } from "antd";
import { AudioLines, Clapperboard, Music2 } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { isLive } from "@keagent/api-client";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "../components/common";
import { VoiceLibraryPanel } from "../components/VoiceLibrary";
import { OpeningVideos } from "../components/OpeningVideos";
import { MusicLibrary, useMusicTracks } from "../components/MusicLibrary";
import { useVoiceLibrary } from "../lib/voiceLibrary";
import { request } from "../components/panoramaClient";
import type { FactoryOpeningClip } from "../components/factoryClient";
import "./style-hub.css";

type StyleSection = "voices" | "openings" | "music";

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
  const music = useMusicTracks(!!window.desktop);

  const personalReadyCount =
    voices.data?.voices?.filter((v) => v.status === "ready").length ?? 0;
  const openingCount = openings.data?.length ?? 0;
  const musicCount = music.data?.length ?? 0;

  function switchTab(next: StyleSection) {
    setParams({ tab: next }, { replace: true });
  }

  return (
    <div className="style-hub-page">
      <PageHeader
        title="声音与片头"
        description="统一管理专属声纹、真人出镜片头与空间配乐，影像工坊创作时可直接选用。"
      />

      <div className="style-hub-nav">
        <Segmented<StyleSection>
          className="style-hub-segmented"
          size="large"
          value={activeTab}
          onChange={switchTab}
          options={[
            {
              value: "voices",
              label: (
                <span className="style-hub-tab-label">
                  <AudioLines size={15} aria-hidden="true" />
                  <span>我的专属音色</span>
                  {personalReadyCount > 0 && (
                    <span className="style-hub-tab-count">
                      {personalReadyCount}
                    </span>
                  )}
                </span>
              ),
            },
            {
              value: "openings",
              label: (
                <span className="style-hub-tab-label">
                  <Clapperboard size={15} aria-hidden="true" />
                  <span>真人出镜片头</span>
                  {openingCount > 0 && (
                    <span className="style-hub-tab-count">{openingCount}</span>
                  )}
                </span>
              ),
            },
            {
              value: "music",
              label: (
                <span className="style-hub-tab-label">
                  <Music2 size={15} aria-hidden="true" />
                  <span>背景配乐库</span>
                  {musicCount > 0 && (
                    <span className="style-hub-tab-count">{musicCount}</span>
                  )}
                </span>
              ),
            },
          ]}
        />
      </div>

      <section className="panel flagship-glass style-hub-stage">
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
