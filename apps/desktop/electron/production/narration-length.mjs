export function narrationLength(segment, language, snapshot) {
  if (segment.kind !== "narration") return null;
  const fields = snapshot?.schema?.copy_plan?.body?.fields;
  const field = Array.isArray(fields)
    ? (fields.find((entry) => entry?.key === "body") ??
      fields.find((entry) => entry?.key === "narration"))
    : undefined;
  if (!field && language !== "zh-CN") return null;
  // Older snapshots predate the template's copy plan.
  const { min, max } =
    field?.chars ?? (field ? { min: 1, max: 3000 } : { min: 80, max: 120 });
  const count = Array.from(segment.text.trim()).length;
  return { min, max, count, valid: count > 0 && count >= min && count <= max };
}
