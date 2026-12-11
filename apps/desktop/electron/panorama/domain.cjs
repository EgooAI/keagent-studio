const { createHash } = require("node:crypto");
const { narrationLength } = require("../production/narration-length.mjs");

const templates = [
  {
    id: "standard-tour",
    version: "1",
    name: "标准房源带看",
    opening: "一起看看{title}。{facts}",
    scene: "这里是{room}。{description}",
    closing: "欢迎预约实地看房，具体情况以现场核验为准。",
  },
  {
    id: "tour",
    version: "1",
    name: "逐空间带看",
    opening: "今天带您看看{title}。{facts}",
    scene: "来到{room}。{description}",
    closing: "想了解这套房子的更多情况，欢迎联系经纪人。",
  },
  {
    id: "highlights",
    version: "1",
    name: "卖点先行",
    opening: "这套{title}，值得关注的是：{sellingPoints}。{facts}",
    scene: "接下来看看{room}。{description}",
    closing: "具体房屋情况，请以实地看房和核验资料为准。",
  },
  {
    id: "concise",
    version: "1",
    name: "简洁介绍",
    opening: "{title}。{facts}",
    scene: "{room}。{description}",
    closing: "欢迎预约实地看房。",
  },
];
const defaultConfig = {
  materialMode: "panorama",
  templateId: "standard-tour",
  language: "zh-CN",
  scriptProvider: "template",
  openingTemplate: templates[0].opening,
  sceneTemplate: templates[0].scene,
  closingTemplate: templates[0].closing,
  videoMode: "voiceover",
  ttsProvider: "system",
  voice: "",
  rate: 1,
  speed: 4,
  direction: 1,
  maxSweep: 100,
  aspectRatio: "9:16",
  resolution: "720p",
  subtitles: true,
  design: "standard",
  brandColor: "#167D8D",
  subtitleSize: "standard",
  leadSceneId: "",
  coverSceneId: "",
  coverTitle: "",
  agentName: "",
  agentContact: "",
};
const hash = (value) =>
  createHash("sha256")
    .update(
      typeof value === "string" || Buffer.isBuffer(value)
        ? value
        : JSON.stringify(value),
    )
    .digest("hex");
function ensure(condition, message) {
  if (!condition) throw new Error(message);
}
function text(value, label, max = 1000, countCharacters = false) {
  ensure(
    typeof value === "string" &&
      value.trim() &&
      (countCharacters ? Array.from(value.trim()).length : value.length) <= max,
    `${label}不能为空，且不能超过 ${max} 字`,
  );
  ensure(
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value),
    `${label}包含无效字符`,
  );
  return value.trim();
}
const renderLimits = { speed: [0.5, 45], rate: [0.5, 2], maxSweep: [1, 180] };
const renderLimitLabels = {
  speed: "镜头平移速度",
  rate: "配音语速",
  maxSweep: "单镜头最大转角",
};
const renderOverrideKeys = Object.keys(renderLimits);
function validateRenderValue(key, value) {
  const [min, max] = renderLimits[key];
  ensure(
    typeof value === "number" &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max,
    `${renderLimitLabels[key] || "制作参数"}超出允许范围（${min}–${max}）`,
  );
}
function renderOverrides(input) {
  if (input === undefined) return undefined;
  ensure(
    input &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      [Object.prototype, null].includes(Object.getPrototypeOf(input)),
    "制作节奏参数无效",
  );
  ensure(
    Object.keys(input).every((key) => renderOverrideKeys.includes(key)),
    "只允许调整镜头速度、配音语速和最大转角",
  );
  const entries = renderOverrideKeys
    .filter((key) => Object.hasOwn(input, key))
    .map((key) => {
      validateRenderValue(key, input[key]);
      return [key, input[key]];
    });
  return entries.length ? Object.fromEntries(entries) : undefined;
}
function currentVoiceId(voice) {
  return ["builtin-public-zh-vv-v2", "builtin-public-zh-qwen-plus"].includes(
    voice,
  )
    ? "builtin-public-zh-qwen-lingxin"
    : voice;
}
function currentSpeechConfig(config) {
  if (!["volcengine", "bailian"].includes(config?.ttsProvider)) return config;
  const voice = currentVoiceId(config.voice);
  if (config.ttsProvider === "bailian" && voice === config.voice) return config;
  const next = { ...config, ttsProvider: "bailian" };
  if (Object.hasOwn(next, "voice")) next.voice = voice;
  return next;
}
function backgroundMusic(input) {
  if (input === undefined) return;
  ensure(
    typeof input?.id === "string" &&
      /^(?:(?:warm|bright|calm)-v1|(?:cloud-)?[a-f0-9]{64}\.(?:mp3|wav))$/.test(
        input.id,
      ) &&
      Number.isInteger(input.volume) &&
      input.volume >= 0 &&
      input.volume <= 200 &&
      (input.ducking === undefined || typeof input.ducking === "boolean"),
    "背景音乐或音量无效",
  );
  return {
    id: input.id,
    volume: input.volume,
    ...(input.ducking === undefined ? {} : { ducking: input.ducking }),
  };
}

function openingCaptions(cues, duration = 30) {
  ensure(Array.isArray(cues) && cues.length <= 300, "开场字幕格式无效");
  let previous = 0;
  return cues.map((cue) => {
    ensure(
      cue &&
        Number.isFinite(cue.start) &&
        Number.isFinite(cue.end) &&
        cue.start >= previous &&
        cue.end > cue.start &&
        cue.end <= duration + 0.001,
      "开场字幕时间必须在视频内，且不能重叠",
    );
    previous = cue.end;
    return {
      start: cue.start,
      end: cue.end,
      text: text(cue.text, "开场字幕", 100),
    };
  });
}
function config(input, personalTemplates = []) {
  ensure(input && typeof input === "object", "缺少制作配置");
  input = currentSpeechConfig(input);
  const c = Object.fromEntries(
    Object.keys(defaultConfig).map((key) => [
      key,
      input[key] ?? defaultConfig[key],
    ]),
  );
  if (input.backgroundMusic !== undefined)
    c.backgroundMusic = backgroundMusic(input.backgroundMusic);
  if (input.voiceVolume !== undefined) {
    ensure(
      Number.isInteger(input.voiceVolume) &&
        input.voiceVolume >= 0 &&
        input.voiceVolume <= 300,
      "配音音量无效",
    );
    c.voiceVolume = input.voiceVolume;
  }
  if (input.cameraMode !== undefined) {
    ensure(["panorama", "spatial"].includes(input.cameraMode), "镜头模式无效");
    c.cameraMode = input.cameraMode;
  }
  if (
    typeof input.framecraftPackageId === "string" &&
    input.framecraftPackageId
  ) {
    c.framecraftPackageId = input.framecraftPackageId;
    if (
      input.framecraftParams &&
      typeof input.framecraftParams === "object" &&
      !Array.isArray(input.framecraftParams)
    ) {
      c.framecraftParams = { ...input.framecraftParams };
    }
  }
  if (typeof input.framecraftKey === "string" && input.framecraftKey) {
    c.framecraftKey = input.framecraftKey;
  }
  if (
    typeof input.framecraftCoverImage === "string" &&
    input.framecraftCoverImage
  ) {
    c.framecraftCoverImage = input.framecraftCoverImage;
  }
  if (
    input.framecraftCopy &&
    typeof input.framecraftCopy === "object" &&
    !Array.isArray(input.framecraftCopy)
  ) {
    c.framecraftCopy = { ...input.framecraftCopy };
  }
  ensure(
    [...templates, ...personalTemplates].some((t) => t.id === c.templateId),
    "文案模板不存在",
  );
  ensure(["zh-CN", "en-US"].includes(c.language), "请选择支持的语言");
  ensure(
    c.materialMode === "panorama",
    "视频制作仅支持原始 VR 全景图，请重新选择房源生成文案",
  );
  ensure(["template", "ai"].includes(c.scriptProvider), "文案生成方式无效");
  ensure(
    ["system", "bailian", "personal"].includes(c.ttsProvider),
    "配音服务无效",
  );
  ensure(["voiceover", "avatar"].includes(c.videoMode), "视频模板无效");
  for (const key of ["openingTemplate", "sceneTemplate", "closingTemplate"])
    c[key] = text(c[key], "文案模板", 1500);
  ensure(typeof c.voice === "string" && c.voice.length <= 150, "声音无效");
  if (input.openingVideo !== undefined) {
    ensure(
      c.videoMode === "avatar" &&
        typeof input.openingVideo === "string" &&
        /^[a-f0-9]{64}$/.test(input.openingVideo) &&
        !input.openingClip &&
        !input.openingPhoto &&
        !input.roomOpening,
      "开场视频引用无效",
    );
    c.openingVideo = input.openingVideo;
    if (input.openingFit !== undefined && c.aspectRatio === "9:16") {
      ensure(
        ["contain", "cover"].includes(input.openingFit),
        "开场画幅选择无效",
      );
      c.openingFit = input.openingFit;
    }
    if (input.pace && c.language === "zh-CN" && c.ttsProvider !== "system") {
      const { targetCps, baseCps, speaker } = input.pace;
      ensure(
        Number.isFinite(targetCps) &&
          targetCps >= 1 &&
          targetCps <= 14 &&
          Number.isFinite(baseCps) &&
          baseCps >= 2 &&
          baseCps <= 7 &&
          typeof speaker === "string" &&
          speaker.length <= 160,
        "语速标定数据无效",
      );
      c.pace = { targetCps, baseCps, speaker };
    }
    if (input.openingCaptions !== undefined)
      c.openingCaptions = openingCaptions(input.openingCaptions);
  }
  if (input.openingClip !== undefined) {
    ensure(
      (c.videoMode === "avatar" || input.openingPhoto !== undefined) &&
        typeof input.openingClip === "string" &&
        /^[a-f0-9]{64}$/.test(input.openingClip),
      "真人开场素材引用无效",
    );
    c.openingClip = input.openingClip;
  }
  if (input.openingPhoto !== undefined) {
    ensure(
      (c.openingClip || (input.openingLocation && c.videoMode === "avatar")) &&
        c.ttsProvider !== "system" &&
        typeof input.openingPhoto === "string" &&
        /^[a-f0-9]{64}$/.test(input.openingPhoto),
      "MiniMax 开场需要参考素材、经纪人照片和百炼配音",
    );
    c.openingPhoto = input.openingPhoto;
  }
  if (input.openingLocation !== undefined) {
    const { source, asset } = input.openingLocation || {};
    ensure(
      c.openingPhoto &&
        !c.openingClip &&
        ["property", "fixed", "personal"].includes(source) &&
        (asset === undefined || /^[a-f0-9]{64}\.(jpg|png)$/.test(asset)) &&
        (source === "property" || asset),
      "MiniMax 开场地点图无效",
    );
    c.openingLocation = { source, asset };
  }
  if (input.roomOpening === true) {
    ensure(!c.openingClip && !c.openingPhoto, "房源开场不能使用其他开场素材");
    c.roomOpening = true;
  }
  for (const key of renderOverrideKeys)
    validateRenderValue(key, Object.hasOwn(input, key) ? input[key] : c[key]);
  ensure([1, -1].includes(c.direction), "旋转方向无效");
  ensure(
    ["9:16", "16:9"].includes(c.aspectRatio) &&
      ["720p", "1080p"].includes(c.resolution),
    "输出规格无效",
  );
  ensure(typeof c.subtitles === "boolean", "字幕开关无效");
  ensure(
    ["standard", "classic", "short-tour"].includes(c.design),
    "画面样式无效",
  );
  ensure(/^#[a-fA-F0-9]{6}$/.test(c.brandColor), "品牌色需为六位十六进制颜色");
  ensure(["standard", "large"].includes(c.subtitleSize), "字幕大小无效");
  for (const key of ["leadSceneId", "coverSceneId"])
    ensure(
      typeof c[key] === "string" && (!c[key] || /^[a-f0-9-]{36}$/.test(c[key])),
      "代表性镜头无效",
    );
  for (const key of ["coverTitle", "agentName", "agentContact"])
    c[key] = optionalText(c[key], "封面或经纪人信息", 120);
  return c;
}
function optionalText(value, label, max) {
  ensure(typeof value === "string", `${label}无效`);
  return value.trim() ? text(value, label, max) : "";
}
function facts(property, language = "zh-CN") {
  const en = language === "en-US";
  return [
    property.areaSqm > 0
      ? en
        ? `${property.areaSqm} square metres`
        : `面积${property.areaSqm}平方米`
      : "",
    property.layout,
    property.priceCents > 0
      ? en
        ? `CNY ${property.priceCents / 100}`
        : `总价${property.priceCents / 1000000}万元`
      : "",
  ]
    .filter(Boolean)
    .join(en ? ", " : "，");
}
function fill(template, values) {
  return template.replace(/\{([^{}]+)\}/g, (_, key) => {
    ensure(Object.hasOwn(values, key), `未知模板变量：${key}`);
    return values[key];
  });
}
function segments(property, scenes, c) {
  ensure(scenes.length > 0 && scenes.length <= 20, "请导入 1–20 张全景图");
  const en = c.language === "en-US";
  const values = {
    title: text(property.title, "房源名称", 200),
    facts: facts(property, c.language),
    sellingPoints:
      (property.sellingPoints || []).join(en ? ", " : "，") ||
      (en ? "please review the room details" : "各空间的实际情况"),
    room: "",
    description: "",
  };
  return [
    ...(c.openingVideo
      ? []
      : [
          {
            id: "opening",
            kind: "opening",
            sceneId: c.leadSceneId || scenes[0].id,
            text: fill(c.openingTemplate, values),
          },
        ]),
    ...scenes.map((scene) => ({
      id: scene.id,
      kind: "scene",
      sceneId: scene.id,
      text: fill(c.sceneTemplate, {
        ...values,
        room: text(scene.room, "空间名称", 80),
        description: optionalText(scene.description, "空间说明", 1500),
      }),
    })),
    {
      id: "closing",
      kind: "closing",
      sceneId:
        c.design === "standard"
          ? c.leadSceneId || scenes[0].id
          : scenes.at(-1).id,
      text: fill(c.closingTemplate, values),
    },
  ];
}
function validateSegments(
  input,
  expected,
  language,
  snapshot,
  { forReview = false } = {},
) {
  ensure(
    Array.isArray(input) && input.length === expected.length,
    "文案段落数量已变化，请重新生成",
  );
  return expected.map((s, i) => {
    ensure(input[i].id === s.id, "文案与空间不匹配");
    const isNarration = s.kind === "narration";
    const segment = {
      ...s,
      text: text(
        input[i].text,
        "分段文案",
        isNarration ? 4000 : 2000,
        isNarration,
      ),
    };
    const length = narrationLength(segment, language, snapshot);
    if (length && !forReview)
      ensure(
        length.valid,
        `配音文案须为 ${length.min}–${length.max} 字，当前 ${length.count} 字`,
      );
    return segment;
  });
}
function sentences(value, wholeSentences = false) {
  const sentenceSplitter = new Intl.Segmenter("zh-CN", {
    granularity: "sentence",
  });
  const phrases = [...sentenceSplitter.segment(value)]
    .map(({ segment }) => segment.trim())
    .filter(Boolean);
  if (wholeSentences) return phrases;
  const wordSplitter = new Intl.Segmenter("zh-CN", { granularity: "word" });
  return phrases.flatMap((segment) => {
    const chunks = [];
    let current = "";
    for (const { segment: word } of wordSplitter.segment(segment.trim())) {
      if (
        current &&
        Array.from(current + word).length > 32 &&
        /[\p{L}\p{N}]/u.test(word)
      ) {
        chunks.push(current.trim());
        current = "";
      }
      current += word;
    }
    if (current.trim()) chunks.push(current.trim());
    return chunks;
  });
}
function motion(start, duration, c) {
  ensure(
    Number.isFinite(start) && Number.isFinite(duration) && duration > 0,
    "镜头参数无效",
  );
  const sweep = Math.min(duration * c.speed, c.maxSweep) * c.direction;
  return { start, end: start + sweep, sweep, duration };
}
function audioKey(segment, c) {
  return hash([
    c.ttsProvider === "system" ? "tts-v2" : "qwen-audio-3.1-tts-plus",
    ...(c.pace ? ["calibrated-narration-v2", c.pace] : []),
    ...(segment.kind === "narration" ? ["sentence-pacing-v1"] : []),
    segment.text,
    c.ttsProvider,
    c.voice,
    c.language,
    c.rate,
  ]);
}
module.exports = {
  templates,
  defaultConfig,
  currentVoiceId,
  currentSpeechConfig,
  backgroundMusic,
  config,
  renderOverrides,
  renderOverrideKeys,
  openingCaptions,
  ensure,
  text,
  optionalText,
  facts,
  hash,
  fill,
  segments,
  validateSegments,
  sentences,
  motion,
  audioKey,
};
