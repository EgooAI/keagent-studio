export function narrationLength(segment, language) {
  if (segment.kind !== "narration" || language !== "zh-CN") return null;
  const count = Array.from(segment.text.trim()).length;
  return { count, valid: count >= 80 && count <= 120 };
}
