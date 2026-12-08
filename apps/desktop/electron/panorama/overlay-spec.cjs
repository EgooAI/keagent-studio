const presentation = require("../production/presentation.cjs");
const {
  openingCaptionLines,
} = require("../production/opening-caption-lines.mjs");
const openingStyle = require("../production/opening-caption-style.json");

function assTime(seconds) {
  const n = Math.max(0, Math.round(seconds * 100));
  return `${Math.floor(n / 360000)}:${String(Math.floor(n / 6000) % 60).padStart(2, "0")}:${String(Math.floor(n / 100) % 60).padStart(2, "0")}.${String(n % 100).padStart(2, "0")}`;
}
const escapeASS = (value) =>
  value
    .replaceAll("\\", "＼")
    .replaceAll("{", "｛")
    .replaceAll("}", "｝")
    .replace(/\r?\n/g, "\\N");
function openingSubtitles(segment, width, height, subtitleSize) {
  const scale = Math.min(width, height) / openingStyle.reference;
  const captions = segment.captions.map((cue) => ({
    ...cue,
    text: openingCaptionLines(cue.text, width / height),
  }));
  return subtitles({ ...segment, captions }, width, height, "", 0)
    .replace("WrapStyle: 0", "WrapStyle: 0\nScaledBorderAndShadow: yes")
    .replace(
      /^Style: Caption,.*$/m,
      `Style: Caption,${presentation.subtitleFont},${Math.round(openingStyle.fontSize * scale * (subtitleSize === "large" ? 1.12 : 1))},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,${openingStyle.outline * scale},0,2,${Math.round(width * 0.037)},${Math.round(width * 0.037)},${Math.round(height * openingStyle.bottom)},1`,
    )
    .replace(/^Dialogue: .*?,Label,,.*\n/m, "");
}
function subtitles(segment, width, height, label, offset) {
  const size = Math.round(width / (width < height ? 22 : 38));
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 0\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Caption,${presentation.subtitleFont},${size},&H00FFFFFF,&H00FFFFFF,&H00202020,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,40,40,${Math.round(height * 0.08)},1\nStyle: Label,${presentation.subtitleFont},${Math.round(size * 0.8)},&H00FFFFFF,&H00FFFFFF,&H00202020,&H80000000,0,0,0,0,100,100,0,0,1,2,1,8,35,35,45,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,${assTime(segment.duration)},Label,,0,0,0,,${escapeASS(label)}\n${segment.captions.map((s) => `Dialogue: 0,${assTime(s.start + offset)},${assTime(s.end + offset)},Caption,,0,0,0,,${escapeASS(s.text)}`).join("\n")}\n`;
}

function buildClipAss({
  width,
  height,
  segment,
  label = "",
  offset = 0,
  subtitlesEnabled = true,
  subtitleSize,
  design,
  card = {},
  coverCard,
  uploadedOpening,
}) {
  const cues = subtitlesEnabled ? segment : { ...segment, captions: [] };
  const theme = { design, subtitleSize, ...card };
  const base = uploadedOpening
    ? openingSubtitles(cues, width, height, subtitleSize)
    : presentation.decorate(
        subtitles(cues, width, height, label, offset),
        segment,
        width,
        height,
        coverCard ? { ...theme, title: "", hook: "", facts: "" } : theme,
      );
  if (!coverCard) return base;
  const cover =
    coverCard.endSec == null
      ? coverCard
      : { ...coverCard, end: assTime(coverCard.endSec) };
  return presentation.decorate(base, segment, width, height, cover);
}

// Compile the small set of ASS primitives emitted by presentation.decorate.
// It remains the single source for line breaking, typography and template geometry.
function seconds(value) {
  return value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}
function color(value) {
  const hex = value.replace(/^&H|&$/g, "").padStart(8, "0");
  const alpha = 255 - parseInt(hex.slice(0, 2), 16);
  return (
    "#" +
    hex.slice(6, 8) +
    hex.slice(4, 6) +
    hex.slice(2, 4) +
    (alpha === 255 ? "" : alpha.toString(16).padStart(2, "0"))
  );
}
function compile(ass, width, height, duration) {
  const styles = new Map();
  let fields;
  const items = [];
  for (const line of ass.split("\n")) {
    if (line.startsWith("Format: Name, Fontname,")) {
      fields = line.slice(8).split(", ");
      continue;
    }
    if (line.startsWith("Style: ")) {
      const values = line.slice(7).split(",");
      styles.set(
        values[0],
        Object.fromEntries(fields.map((field, i) => [field, values[i]])),
      );
      continue;
    }
    const event = /^Dialogue: (\d+),([^,]+),([^,]+),([^,]+),,0,0,0,,(.*)$/.exec(
      line,
    );
    if (!event || !event[5]) continue;
    const [, layer, from, to, style, content] = event;
    const s = styles.get(style);
    const tags = content.match(/^\{([^}]*)\}/)?.[1] || "";
    const body = content.replace(/\{[^}]*\}/g, "");
    if (!body) continue;
    const start = seconds(from),
      end = Math.min(duration, seconds(to));
    if (end <= start) continue;
    const pos = /\\pos\(([^,]+),([^)]+)\)/.exec(tags);
    const align = Number(/\\an(\d)/.exec(tags)?.[1] ?? s.Alignment);
    const x = pos
      ? Number(pos[1])
      : align === 7
        ? Number(s.MarginL)
        : width / 2;
    const y = pos
      ? Number(pos[2])
      : align === 2
        ? height - Number(s.MarginV)
        : Number(s.MarginV);
    const fill = color(
      /\\1c&H([0-9A-F]+)&/i.exec(tags)?.[1] ?? s.PrimaryColour,
    );
    const common = { start, end, layer: Number(layer), x, y, color: fill };
    if (tags.includes("\\p1")) {
      const rect = /^m 0 0 l (\d+) 0 l \d+ (\d+)/.exec(body);
      items.push({
        ...common,
        kind: "rect",
        width: Number(rect[1]),
        height: Number(rect[2]),
      });
      continue;
    }
    const fontSize = Number(/\\fs(\d+)/.exec(tags)?.[1] ?? s.Fontsize);
    const maxWidth =
      align === 7
        ? width - 2 * x
        : Math.min(
            width - 2 * Number(s.MarginL),
            style === "Caption" && align === 8
              ? width * (width < height ? 0.88 : 0.92)
              : width,
          );
    items.push({
      ...common,
      kind: "text",
      align: align === 7 ? "left" : "center",
      baseline: align === 2 ? "bottom" : "top",
      font: s.Fontname,
      fontSize,
      bold: Number(/\\b([01])/.exec(tags)?.[1] ?? s.Bold) !== 0,
      outlineWidth: Number(/\\bord([\d.]+)/.exec(tags)?.[1] ?? s.Outline),
      outlineColor: color(
        /\\3c&H([0-9A-F]+)&/i.exec(tags)?.[1] ?? s.OutlineColour,
      ),
      shadow: Number(/\\shad([\d.]+)/.exec(tags)?.[1] ?? s.Shadow),
      shadowColor: color(s.BackColour),
      lineHeight: Math.round(fontSize * 1.22),
      lines: body.split("\\N"),
      maxWidth,
      wrap: style === "Caption" && !ass.includes("WrapStyle: 2"),
    });
  }
  items.sort((a, b) => a.layer - b.layer);
  return { items, hasOverlay: items.length > 0 };
}
function buildClipOverlayPlan(options) {
  return compile(
    buildClipAss(options),
    options.width,
    options.height,
    options.segment.duration,
  );
}
function buildCoverOverlayPlan({ width, height, label, card }) {
  return buildClipOverlayPlan({
    width,
    height,
    label,
    card,
    segment: { duration: 1, captions: [] },
  });
}
module.exports = {
  assTime,
  subtitles,
  openingSubtitles,
  escapeASS,
  buildClipAss,
  buildClipOverlayPlan,
  buildCoverOverlayPlan,
};
