export const lenses = {
  "3:4": { width: 1440, height: 1920, hFov: 78, sweep: 0 },
  "9:16": { width: 1080, height: 1920, hFov: 64, sweep: 38 },
  "16:9": { width: 1920, height: 1080, hFov: 96, sweep: 32 },
  thumb: { width: 480, height: 300, hFov: 90, sweep: 0 },
};
export const headings = { front: 0, right: 90, back: 180, left: -90 };
export const videoLenses = {
  "9:16": { ...lenses["9:16"], hFov: 76, sweep: 48 },
  "16:9": lenses["16:9"],
};
export const portraitPanSpeed = 25;
export function panDuration(speed) {
  return 100 / speed;
}
export function panYaw(center, sweep, direction, progress) {
  return wrapYaw(center + direction * sweep * (progress - 0.5));
}
export function wrapYaw(value) {
  const n = ((((value + 180) % 360) + 360) % 360) - 180;
  return n === -180 ? 180 : n;
}
export function formatCustomShotId(stationId, yaw, pitch) {
  if (
    !stationId ||
    stationId.includes(":") ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch)
  )
    throw Error("机位取景参数无效");
  return [
    stationId,
    "custom",
    wrapYaw(Math.round(wrapYaw(yaw) * 10) / 10).toFixed(1),
    (Math.round(Math.min(18, Math.max(-18, pitch)) * 10) / 10).toFixed(1),
  ].join(":");
}
export function parseShotId(id) {
  if (typeof id === "string") {
    const [stationId, face, ...args] = id.split(":");
    if (stationId && Object.hasOwn(headings, face) && !args.length)
      return {
        id,
        stationId,
        face,
        yaw: headings[face],
        pitch: 0,
        framing: "preset",
      };
    if (
      stationId &&
      face === "custom" &&
      args.length === 2 &&
      args.every((n) => /^-?\d+(?:\.\d+)?$/.test(n))
    ) {
      const canonical = formatCustomShotId(
        stationId,
        Number(args[0]),
        Number(args[1]),
      );
      const [, , y, p] = canonical.split(":");
      return {
        id: canonical,
        stationId,
        yaw: Number(y),
        pitch: Number(p),
        framing: "custom",
      };
    }
  }
  throw Error("机位画面已失效，请重新选图");
}
export function closeShots(a, b) {
  return (
    a.stationId === b.stationId &&
    Math.abs(wrapYaw(a.yaw - b.yaw)) < 5 &&
    Math.abs(a.pitch - b.pitch) < 5
  );
}
