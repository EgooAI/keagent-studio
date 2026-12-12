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

export function estimateBodyMs(timing, voiceMs, template) {
  if (isDefaultTour(template)) return voiceMs;
  const fullRounds = Math.max(1, Math.floor(voiceMs / timing.roundMs));
  let end = fullRounds * timing.roundMs;
  for (const duration of timing.durations) {
    if (end >= voiceMs) break;
    end += duration;
  }
  return end;
}

export function timedCopyPlan(plan, timing, template) {
  // The default packs carry an explicit 110-character target including punctuation.
  if (isDefaultTour(template)) return plan;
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

// Exact, content-addressed releases shipped before 1.2. Never substitute a
// customer package or a later admin upload based on its display name.
const priorReleases = new Map([
  ["fc-1328c71f6e81893e5dc953e7d366fff2f7a995a1652cfde8bf696ab2a836e209.zip", "wdj-tour-agent-landscape"],
  ["fc-1f1e339662c079c5331d18929ac5c9abf9dd9a5fa9a21f0976754f034305089a.zip", "wdj-tour-agent"],
  ["fc-7210f58945c6fe0437d37ba16944742d147fc628f710ac509f5bfc3384ba34b8.zip", "wdj-tour-agent-floorplan"],
  ["fc-f6605f3bcd354a8a0b5185a5ed64c2fef1d249f1e7bdc398b59288fd2092d433.zip", "wdj-tour-voice"],
  ["fc-fc957021116542315401abdc72c00af09fb7646389f51d8aadf6ce03bca9be73.zip", "wdj-tour-voice-floorplan"],
]);

export function bundledTour(id) {
  return priorReleases.get(id);
}

const tourKeys = new Set(
  [...priorReleases.values(), "wendujia-short-tour", "wendujia-agent-opening"]
    .map((id) => id + "@1.2.0"),
);

export function isDefaultTour(template) {
  const key = template?.schema?.key ?? template?.framecraftKey ?? template?.key ?? template?.templateKey;
  return tourKeys.has(key);
}

// Only catalog choices opt into the upgrade. Saved jobs keep their snapshot.
export function selectsDefaultTour(pkg) {
  return isDefaultTour(pkg) || priorReleases.has(pkg?.id);
}
