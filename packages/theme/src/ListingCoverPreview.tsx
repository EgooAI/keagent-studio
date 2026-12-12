import { useEffect, useState } from "react";
import type { Property } from "@keagent/shared-types";

const coverFont = '"Microsoft YaHei", "PingFang SC", sans-serif';
// ASS font sizes describe the full font height. SVG sizes describe the em square.
const yaheiMetrics = { em: 2048 / 2703, baseline: 2167 / 2703 };
const sample = {
  community: "云康园小区",
  areaSqm: 227,
  layout: "5室2厅1厨3卫",
};

export function ListingCoverPreview({
  property = sample,
  reason = "五居空间怎么用",
  landscape = false,
  backgroundImage,
  backgroundVideo,
  videoFit,
  overlayOnly = false,
  customRows,
  framecraftListing = false,
  showSafeZone = false,
}: {
  property?: Pick<Property, "community" | "areaSqm" | "layout">;
  reason?: string;
  landscape?: boolean;
  backgroundImage?: string;
  backgroundVideo?: string;
  videoFit?: "contain" | "cover";
  overlayOnly?: boolean;
  customRows?: [string, string, string];
  framecraftListing?: boolean | "tour";
  showSafeZone?: boolean;
}) {
  const [fontMetrics, setFontMetrics] = useState(yaheiMetrics);
  useEffect(() => {
    if (landscape) return;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return;
    ctx.font = "bold 1024px " + coverFont;
    const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } =
      ctx.measureText("房");
    if (ascent > 0 && descent > 0)
      setFontMetrics({
        em: 1024 / (ascent + descent),
        baseline: ascent / (ascent + descent),
      });
  }, [landscape]);
  const width = landscape ? 1280 : 720;
  const height = landscape ? 720 : 1280;
  const rows = customRows ?? [
    property.community || "待填写小区名称",
    reason,
    [property.areaSqm > 0 && `建面${property.areaSqm}㎡`, property.layout]
      .filter(Boolean)
      .join("，") || "待填写房屋信息",
  ];
  const fit = (size: number, text: string) =>
    Math.min(
      size,
      (width * (landscape ? 0.92 : 0.88)) /
        Math.max(
          1,
          Array.from(text).reduce(
            (sum, ch) => sum + (/^[ -~]$/.test(ch) ? 0.65 : 1),
            0,
          ),
        ),
    );
  const titleSize = Math.min(fit(70, rows[0]), fit(70, rows[1]));
  return (
    <>
      {overlayOnly ? null : backgroundVideo ? (
        <video
          aria-label="开场成片封面底图"
          src={backgroundVideo}
          style={
            videoFit ? { objectFit: videoFit, background: "black" } : undefined
          }
          muted
          playsInline
          preload="auto"
        />
      ) : backgroundImage ? (
        <img
          aria-label="实景封面底图"
          src={backgroundImage}
          alt="封面渲染底图"
        />
      ) : (
        <video
          aria-label="示例成片第一帧"
          src="/media/demo-property.mp4"
          muted
          playsInline
          preload="auto"
        />
      )}
      <svg
        aria-label={rows.join("，")}
        role="img"
        viewBox={`0 0 ${width} ${height}`}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          pointerEvents: "none",
        }}
        textAnchor="middle"
        fontWeight="bold"
        fontFamily={coverFont}
      >
        {showSafeZone && !landscape && (
          <g opacity="0.55">
            <rect
              x={0}
              y={height * 0.125}
              width={width}
              height={height * 0.75}
              fill="none"
              stroke="#38bdf8"
              strokeWidth="3"
              strokeDasharray="14 10"
              rx="18"
            />
          </g>
        )}
        {rows.map((text, i) => {
          if (framecraftListing) {
            // These two cover parts use a 1080x1920 or 1920x1080 canvas.
            // Convert their centered title boxes to this preview's SVG units.
            const centerY = (landscape ? [196, 293, 378] :
              framecraftListing === "tour" ? [384, 505, 606] : [314, 418, 508])[i];
            const nominal = [72, 64, 44][i];
            const units = Array.from(text).reduce((n, ch) => n + (/^[ -~]$/.test(ch) ? 0.6 : 1), 0);
            const size = Math.min(nominal, (landscape ? 1280 : 800) / Math.max(1, units));
            return (
              <text key={i} x={width / 2} y={centerY * 2 / 3} dominantBaseline="central"
                fontSize={size * 2 / 3} fill={i < 2 ? "#ffd700" : "white"}
                stroke="black" strokeWidth={(i < 2 ? 5 : 3) * 4 / 3}
                strokeLinejoin="round" paintOrder="stroke">{text}</text>
            );
          }
          const size =
            i < 2 ? titleSize : Math.min(fit(49, text), titleSize * 0.82);
          return (
            <text
              key={i}
              x={width / 2}
              y={
                Math.round(height * (landscape ? 0.095 : 0.175)) +
                i * 92 +
                Math.round(size) * (landscape ? 0.85 : fontMetrics.baseline)
              }
              fontSize={Math.round(size) * (landscape ? 1 : fontMetrics.em)}
              fill={i < 2 ? "#ffd700" : "white"}
              stroke="black"
              strokeWidth={Math.max(2, Math.round(size * 0.11)) * 2}
              strokeLinejoin="round"
              paintOrder="stroke"
            >
              {text}
            </text>
          );
        })}
      </svg>
    </>
  );
}
