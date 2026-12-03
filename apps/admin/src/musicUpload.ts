const limit = 50 * 1024 * 1024;

// Keep MP3 uploads compressed. Other browser-supported formats become portable stereo PCM.
// This also removes embedded cover images and container metadata from the resulting WAVE.
export async function prepareMusicFile(file: File): Promise<File> {
  if (!file.size || file.size > limit)
    throw Error("请选择 50 MB 以内的音乐文件");
  if (/\.mp3$/i.test(file.name)) return file;
  const decoder = new OfflineAudioContext(2, 1, 32000);
  let decoded: AudioBuffer;
  try {
    decoded = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw Error("浏览器无法解码这首音乐，请使用 MP3 或 WAV 重试");
  }
  const channels = Math.min(2, decoded.numberOfChannels),
    frames = decoded.length;
  const bytes = frames * channels * 2;
  if (!frames || bytes + 44 > limit)
    throw Error("转换后的音乐超过 50 MB，请使用压缩的 MP3 上传");
  if (decoded.numberOfChannels > channels) {
    const mixer = new OfflineAudioContext(channels, frames, decoded.sampleRate);
    const source = mixer.createBufferSource();
    source.buffer = decoded;
    source.connect(mixer.destination);
    source.start();
    decoded = await mixer.startRendering();
  }
  const wav = new ArrayBuffer(44 + bytes),
    view = new DataView(wav);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, decoded.sampleRate, true);
  view.setUint32(28, decoded.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, bytes, true);
  const tracks = Array.from({ length: channels }, (_, i) =>
    decoded.getChannelData(i),
  );
  let offset = 44;
  for (let i = 0; i < frames; i++)
    for (const channel of tracks) {
      const sample = Math.min(1, Math.max(-1, channel[i]));
      view.setInt16(
        offset,
        Math.round(sample * (sample < 0 ? 32768 : 32767)),
        true,
      );
      offset += 2;
    }
  return new File([wav], file.name.replace(/\.[^.]+$/, "") + ".wav", {
    type: "audio/wav",
  });
}
