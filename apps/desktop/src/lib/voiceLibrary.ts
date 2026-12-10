import { useQuery } from "@tanstack/react-query";
import { authRequest, isLive } from "@keagent/api-client";
import type { VoiceLibrary, VoiceUpload } from "@keagent/shared-types";

export function useVoiceLibrary() {
  return useQuery({
    queryKey: ["personal-voices"],
    queryFn: async () => {
      const library = await authRequest<VoiceLibrary>("voice.list");
      if (
        !Array.isArray(library?.voices) ||
        (library.publicVoices != null && !Array.isArray(library.publicVoices))
      )
        throw new Error("音色列表暂时无法读取，请刷新列表重试。");
      return library;
    },
    enabled: isLive,
    retry: false,
    refetchInterval: 10000,
  });
}
export function voiceFormat(
  file: Pick<File, "name" | "size">,
): VoiceUpload["format"] {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  if (
    !["wav", "mp3", "m4a"].includes(extension || "") ||
    file.size === 0 ||
    file.size > 10 * 1024 * 1024
  )
    throw new Error("请选择不超过10 MB的 WAV、MP3 或 M4A 录音");
  return extension as VoiceUpload["format"];
}
export function validateRecordingDuration(duration: number) {
  if (!Number.isFinite(duration) || duration < 5 || duration > 30)
    throw new Error("录音需要5–30秒，建议使用10–15秒的清晰单人讲话");
}
export async function validateRecording(file: File) {
  voiceFormat(file);
  const url = URL.createObjectURL(file);
  const audio = new Audio();
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(
        () => reject(new Error("无法读取录音，请转换为 WAV 或 MP3 后重试")),
        10000,
      );
      audio.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      audio.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("无法解码录音，请检查音频文件"));
      };
      audio.src = url;
    });
    validateRecordingDuration(audio.duration);
  } finally {
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
}
export async function encodeRecording(file: File): Promise<string> {
  voiceFormat(file);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取录音失败"));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}
export function audioBlobURL(audio: string, mime: string) {
  const type = mime.split(";", 1)[0].trim().toLowerCase();
  const aliases: Record<string, string> = {
    "audio/mp3": "audio/mpeg",
    "audio/x-mp3": "audio/mpeg",
    "audio/x-m4a": "audio/mp4",
    "audio/m4a": "audio/mp4",
    "audio/x-flac": "audio/flac",
    "audio/wave": "audio/wav",
    "audio/x-wav": "audio/wav",
  };
  const contentType = aliases[type] || type;
  if (
    !audio.trim() ||
    audio.length > 8 * 1024 * 1024 ||
    ![
      "audio/wav",
      "audio/mpeg",
      "audio/ogg",
      "application/ogg",
      "audio/mp4",
      "audio/aac",
      "audio/webm",
      "audio/flac",
    ].includes(contentType)
  )
    throw new Error("试听音频格式无效");
  const bytes = Uint8Array.from(atob(audio), (character) =>
    character.charCodeAt(0),
  );
  return URL.createObjectURL(new Blob([bytes], { type: contentType }));
}

export const voiceAccept = ".wav,.mp3,.m4a,.aac,.flac,.ogg,.webm";

export async function localVoiceSample(
  file: File,
  microphone = false,
): Promise<File> {
  if (
    !microphone &&
    (!voiceAccept
      .split(",")
      .includes("." + file.name.split(".").pop()?.toLowerCase()) ||
      file.size > 10 * 1024 * 1024)
  )
    throw Error("请选择不超过 10 MB 的支持格式录音");
  const name = file.name.replace(/\.[^.]+$/, "") + ".wav";
  if (!microphone && window.desktop?.importMedia) {
    const audio = (await window.desktop.importMedia("voice.prepare", [
      file,
    ])) as string;
    return new File(
      [Uint8Array.from(atob(audio), (ch) => ch.charCodeAt(0))],
      name,
      { type: "audio/wav" },
    );
  }
  const decoder = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw Error("无法识别这段录音文件，请换用常见的 MP3、WAV 或 M4A 录音重试");
  } finally {
    await decoder.close();
  }
  const duration = microphone
    ? Math.min(30, decoded.duration)
    : decoded.duration;
  validateRecordingDuration(duration);
  const rate = 24000,
    frames = Math.round(duration * rate);
  const offline = new OfflineAudioContext(1, frames, rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const bytes = new ArrayBuffer(44 + frames * 2),
    view = new DataView(bytes);
  function tag(offset: number, text: string) {
    for (let i = 0; i < text.length; i++)
      view.setUint8(offset + i, text.charCodeAt(i));
  }
  tag(0, "RIFF");
  view.setUint32(4, 36 + frames * 2, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++)
    view.setInt16(
      44 + 2 * i,
      Math.round(
        Math.max(-1, Math.min(1, samples[i])) *
          (samples[i] < 0 ? 32768 : 32767),
      ),
      true,
    );
  return new File([bytes], name, { type: "audio/wav" });
}
