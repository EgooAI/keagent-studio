import { recordAction } from "../lib/operationLog";
import { useEffect, useRef, useState } from "react";
import { App, Button, Space } from "antd";
import { Mic, UploadCloud } from "lucide-react";
import { MediaDrop } from "./MediaDrop";
import { localVoiceSample, voiceAccept } from "../lib/voiceLibrary";

export function VoiceSampleInput({
  file,
  onChange,
  onWorking,
  disabled,
}: {
  file?: File;
  onChange: (file?: File) => void;
  onWorking: (value: boolean) => void;
  disabled: boolean;
}) {
  const { message } = App.useApp();
  const picker = useRef<HTMLInputElement>(null);
  const generation = useRef(0),
    dispose = useRef<() => void>(() => {}),
    stop = useRef<() => void>(() => {});
  const [phase, setPhase] = useState<
    "idle" | "waiting" | "recording" | "preparing"
  >("idle");
  const [meter, setMeter] = useState(0),
    [elapsed, setElapsed] = useState(0),
    [url, setURL] = useState("");
  useEffect(
    () => () => {
      generation.current++;
      dispose.current();
    },
    [],
  );
  useEffect(() => {
    const next = file ? URL.createObjectURL(file) : "";
    setURL(next);
    return () => {
      if (next) URL.revokeObjectURL(next);
    };
  }, [file]);
  function finish(id: number, error?: unknown) {
    if (id !== generation.current) return;
    dispose.current();
    dispose.current = () => {};
    setPhase("idle");
    onWorking(false);
    if (error) {
      const text =
        error instanceof DOMException && error.name === "NotFoundError"
          ? "未检测到麦克风，请检查连接或直接上传本地录音文件"
          : error instanceof DOMException && error.name === "NotReadableError"
            ? "麦克风正被其他软件占用，请关闭后重试或直接上传本地录音文件"
            : error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
              ? error.message
              : "无法读取录音文件，请换用常见的 MP3、WAV 或 M4A 录音重试";
      void message.error(text);
    }
  }
  async function prepare(source: File, id: number, mic = false) {
    setPhase("preparing");
    onWorking(true);
    try {
      const sample = await localVoiceSample(source, mic);
      if (id === generation.current) {
        recordAction("sample_ready");
        onChange(sample);
      }
      finish(id);
    } catch (error) {
      recordAction("sample_failed");
      finish(id, error);
    }
  }
  function select(files: File[]) {
    if (files.length !== 1) return;
    recordAction("sample_file");
    onChange();
    void prepare(files[0], ++generation.current);
  }
  async function record() {
    const id = ++generation.current;
    recordAction("mic_start");
    setPhase("waiting");
    onWorking(true);
    onChange();
    setElapsed(0);
    setMeter(0);
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error("当前环境无法使用麦克风，请选择录音文件");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const release = () => stream.getTracks().forEach((track) => track.stop());
      if (id !== generation.current) {
        release();
        return;
      }
      dispose.current = release;
      const ctx = new AudioContext(),
        analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const samples = new Uint8Array(analyser.fftSize);
      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
      let timer: ReturnType<typeof setInterval>;
      const recorder = new MediaRecorder(stream);
      dispose.current = () => {
        clearInterval(timer);
        recorder.onstop = null;
        if (recorder.state !== "inactive") recorder.stop();
        release();
        void ctx.close().catch(() => {});
      };
      const parts: BlobPart[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      recorder.onstop = () => {
        if (id !== generation.current) return;
        recordAction("mic_stop");
        dispose.current();
        dispose.current = () => {};
        void prepare(
          new File(parts, "本人录音.webm", { type: recorder.mimeType }),
          id,
          true,
        );
      };
      recorder.onerror = () =>
        finish(id, Error("录音中断，请检查麦克风并重录"));
      stop.current = () => {
        if (recorder.state !== "inactive") recorder.stop();
      };
      recorder.start(250);
      recordAction("mic_ready");
      setPhase("recording");
      const begin = performance.now();
      timer = setInterval(() => {
        const sec = (performance.now() - begin) / 1000;
        setElapsed(Math.min(30, sec));
        analyser.getByteTimeDomainData(samples);
        setMeter(
          Math.min(1, Math.max(...samples.map((v) => Math.abs(v - 128))) / 64),
        );
        if (sec >= 30) stop.current();
      }, 100);
    } catch (error) {
      const denied =
        error instanceof DOMException && error.name === "NotAllowedError";
      recordAction(denied ? "blocked_mic" : "mic_failed");
      finish(
        id,
        denied
          ? Error(
              "麦克风权限未开启，请在系统设置中允许 温度家 使用麦克风，或选择本地录音",
            )
          : error,
      );
    }
  }
  return (
    <div className="voice-capture">
      <MediaDrop
        label="或拖入一个音频文件（最大 10 MB）"
        disabled={disabled || phase !== "idle"}
        onFiles={select}
      >
        <input
          ref={picker}
          type="file"
          id="settings-voice-file"
          hidden
          accept={voiceAccept}
          onChange={(e) => {
            select(Array.from(e.target.files || []));
            e.target.value = "";
          }}
        />
        <Button
          data-diag="ui.VoiceSampleInput.选择录音文件"
          icon={<UploadCloud size={16} />}
          disabled={disabled || phase !== "idle"}
          onClick={() => picker.current?.click()}
        >
          选择录音文件
        </Button>
        <Button
          icon={<Mic size={16} />}
          disabled={disabled || phase === "preparing" || phase === "waiting"}
          onClick={() =>
            phase === "recording" ? stop.current() : void record()
          }
        >
          {phase === "recording" ? "结束录音" : file ? "重新录音" : "直接录音"}
        </Button>
      </MediaDrop>
      {phase === "recording" && (
        <Space>
          <meter aria-label="麦克风音量" max={1} value={meter} />
          <span>{elapsed.toFixed(1)} / 30 秒</span>
        </Space>
      )}
      {phase === "waiting" && <small role="status">正在请求麦克风权限…</small>}
      {phase === "preparing" && <small role="status">正在准备声音样本…</small>}
      {url && (
        <>
          <span>{file?.name}</span>
          <audio src={url} controls aria-label="试听本人录音" />
        </>
      )}
    </div>
  );
}
