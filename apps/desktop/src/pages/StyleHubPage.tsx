import { useState } from "react";
import { Button, Segmented } from "antd";
import { AudioLines, Clapperboard, Mic, Music2 } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { isLive } from "@keagent/api-client";
import { PageHeader } from "../components/common";
import { VoiceLibraryPanel } from "../components/VoiceLibrary";
import { OpeningVideos } from "../components/OpeningVideos";
import { MusicLibrary } from "../components/MusicLibrary";
import { useVoiceLibrary } from "../lib/voiceLibrary";
import { useQuery } from "@tanstack/react-query";
import { request } from "../components/panoramaClient";
import type { FactoryOpeningClip } from "../components/factoryClient";

type StyleSection = "voices" | "openings" | "music";

const WAVE_BARS = [6, 13, 19, 10, 21, 15, 8, 17, 22, 14, 9, 19, 14, 10, 18, 11];

export default function StyleHubPage() {
  const [params, setParams] = useSearchParams();
  const initialTab = (params.get("tab") as StyleSection) || "voices";
  const [activeTab, setActiveTab] = useState<StyleSection>(
    ["voices", "openings", "music"].includes(initialTab)
      ? initialTab
      : "voices",
  );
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
    setActiveTab(next);
    setParams({ tab: next }, { replace: true });
  }

  return (
    <div className="style-hub-page" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <PageHeader
        title="声音与片头"
        description="把你本人的声纹和出镜问候存入工坊，让每一条房源大片都带有你的个人温度与专业辨识度。"
      />

      {/* 旗舰冷暖双舱概览卡片 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
          gap: 18,
        }}
      >
        <section
          className="obsidian-pod"
          style={{
            padding: "22px 24px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                marginBottom: 8,
              }}
            >
              <h2 style={{ margin: 0, fontSize: 17 }}>AI 本人声纹复刻舱</h2>
              <div className="voice-waveform-strip" aria-hidden="true">
                {WAVE_BARS.map((h, idx) => (
                  <span key={idx} style={{ height: h }} />
                ))}
              </div>
            </div>
            <p className="obsidian-muted" style={{ margin: 0 }}>
              安静房间用手机录 10–20 秒自然讲房原声上传，AI 即可复刻你的专属嗓音，为每套房源自动配音。
            </p>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <span style={{ fontSize: 13, color: "var(--emerald)", fontWeight: 600 }}>
              {personalReadyCount > 0
                ? `● 已就绪 ${personalReadyCount} 个本人声纹`
                : "● 支持免费试听内置顾问音色"}
            </span>
            <Button
              type={activeTab === "voices" ? "primary" : "default"}
              size="small"
              icon={<Mic size={14} />}
              onClick={() => switchTab("voices")}
            >
              管理我的声音
            </Button>
          </div>
        </section>

        <section
          className="panel flagship-glass"
          style={{
            padding: "22px 24px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <div>
            <h2 style={{ margin: "0 0 8px", fontSize: 17 }}>真人出镜片头库</h2>
            <p className="muted" style={{ margin: 0 }}>
              竖屏自拍一段 3–15 秒通用问候（如“大家好我是望京张明”），存入后可与任意房源实景无缝衔接，支持从长视频直接截取开头。
            </p>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <span style={{ fontSize: 13, color: "var(--accent)", fontWeight: 600 }}>
              {openingCount > 0
                ? `● 已保存 ${openingCount} 段真人片头`
                : "● 支持上传 MP4 或一键截取开头"}
            </span>
            <Button
              type={activeTab === "openings" ? "primary" : "default"}
              size="small"
              icon={<Clapperboard size={14} />}
              onClick={() => switchTab("openings")}
            >
              管理真人片头
            </Button>
          </div>
        </section>

        <section
          className="panel flagship-glass"
          style={{
            padding: "22px 24px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <div>
            <h2 style={{ margin: "0 0 8px", fontSize: 17 }}>空间背景配乐库</h2>
            <p className="muted" style={{ margin: 0 }}>
              精选多首温润探盘纯音乐，人声讲解时自动柔和压低配乐，也支持上传你自己收藏的 MP3 / WAV 曲目。
            </p>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <span className="muted" style={{ fontSize: 13 }}>
              内置精选曲库 · 支持个人音乐合集
            </span>
            <Button
              type={activeTab === "music" ? "primary" : "default"}
              size="small"
              icon={<Music2 size={14} />}
              onClick={() => switchTab("music")}
            >
              试听与管理配乐
            </Button>
          </div>
        </section>
      </div>

      {/* 下方当前工作面 */}
      <section className="panel flagship-glass" style={{ padding: "22px 26px" }}>
        <div style={{ marginBottom: 18 }}>
          <Segmented<StyleSection>
            value={activeTab}
            onChange={switchTab}
            options={[
              {
                value: "voices",
                label: (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <AudioLines size={14} /> 我的专属音色
                  </span>
                ),
              },
              {
                value: "openings",
                label: (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Clapperboard size={14} /> 真人出镜片头
                  </span>
                ),
              },
              {
                value: "music",
                label: (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Music2 size={14} /> 背景配乐库
                  </span>
                ),
              },
            ]}
          />
        </div>

        {activeTab === "voices" &&
          (isLive ? (
            <VoiceLibraryPanel />
          ) : (
            <p className="muted">当前为演示环境，正式登录后可上传 10–20 秒本人录音复刻专属声纹。</p>
          ))}
        {activeTab === "openings" && <OpeningVideos />}
        {activeTab === "music" && <MusicLibrary />}
      </section>
    </div>
  );
}
