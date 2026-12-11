export function panoramaTiming(sequence, count, config = {}) {
  if (!sequence || count < 1 || config.cameraMode === "spatial") return null;
  const params = config.framecraftParams ?? {};
  const itemMs = params[sequence.duration_param] ?? sequence.item_duration_ms;
  const slots = sequence.slot_durations_ms ?? [];
  const durations = Array.from(
    { length: count },
    (_, index) => (slots.length ? slots[index % slots.length] : null) ?? itemMs,
  );
  if (!durations.every((ms) => Number.isFinite(ms) && ms > 0)) return null;
  const roundMs = durations.reduce((a, b) => a + b, 0);
  const trackRate =
    params[sequence.narration_rate_param] ?? sequence.narration_rate ?? 1;
  const baseCps =
    config.pace?.baseCps ?? (config.language === "en-US" ? 13 : 4.3);
  return {
    durations,
    roundMs,
    charsPerSecond: baseCps * (config.rate ?? 1) * trackRate,
  };
}

export function estimateBodyMs(timing, voiceMs) {
  const fullRounds = Math.max(1, Math.floor(voiceMs / timing.roundMs));
  let end = fullRounds * timing.roundMs;
  for (const duration of timing.durations) {
    if (end >= voiceMs) break;
    end += duration;
  }
  return end;
}

export function timedCopyPlan(plan, timing) {
  const fields = plan?.body?.fields;
  if (!timing || !Array.isArray(fields)) return plan;
  const spoken =
    fields.find((f) => f.key === "body") ??
    fields.find((f) => f.key === "narration");
  if (!spoken) return plan;
  const seconds = timing.roundMs / 1000;
  const target = Math.round(seconds * timing.charsPerSecond);
  const chars = spoken.chars;
  const field = {
    ...spoken,
    instruction: [
      spoken.instruction,
      `本轮画面共 ${seconds} 秒，请在模板字数范围内让口播尽量贴合画面时长。`,
    ]
      .filter(Boolean)
      .join(" "),
    ...(chars && {
      chars: {
        ...chars,
        target: Math.max(chars.min, Math.min(chars.max, target)),
      },
    }),
  };
  return {
    ...plan,
    body: {
      ...plan.body,
      fields: fields.map((f) => (f === spoken ? field : f)),
    },
  };
}
