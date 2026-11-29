export function coverHooks(property = {}) {
  const features = (property.sellingPoints || [])
    .map((s) => s.trim())
    .map((s) => (s.length >= 2 && s.length < 6 ? `带你实地看${s}` : s))
    .filter((s) => s.length >= 6 && s.length <= 12);
  const layout = property.layout?.trim();
  const rooms = layout?.match(/([一二两三四五六七八九十0-9]+)[室房居]/)?.[1];
  const area = Number(property.areaSqm);
  return [
    ...new Set(
      [
        ...features,
        rooms && `${rooms}居空间怎么用`,
        area > 0 && `${area}㎡实景带看`,
        layout && layout.length <= 8 && `${layout}看布局`,
        "跟着镜头看户型",
        "实地看看房间布局",
        "一起走进这套房",
      ].filter(Boolean),
    ),
  ];
}
