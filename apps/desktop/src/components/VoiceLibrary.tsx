import { recordAction } from "../lib/operationLog";
import { VoiceSampleInput } from "./VoiceSampleInput";
import { reportPreview, usePreviewPlayback } from "./MediaPreview";
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tag,
} from "antd";
import {
  AudioLines,
  Mic,
  Play,
  RefreshCw,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { authRequest } from "@keagent/api-client";
import type { PersonalVoice, VoiceUpload } from "@keagent/shared-types";
import { creditPricingQuery } from "../lib/creditSummary";
import {
  audioBlobURL,
  encodeRecording,
  useVoiceLibrary,
  voiceFormat,
} from "../lib/voiceLibrary";
import "../pages/style-hub.css";

const WAVE_BARS = [6, 13, 19, 10, 18, 12, 8, 16, 11];

const statusLabels = {
  submitting: "提交中 / 待核对",
  processing: "正在复刻",
  ready: "可使用",
  failed: "复刻失败",
  unknown: "结果待核对",
};

export function VoiceLibraryPanel() {
  const { message } = App.useApp();
  const client = useQueryClient();
  const library = useVoiceLibrary();
  const pricing = useQuery(creditPricingQuery);
  const clonePrice = pricing.data?.prices.voice_clone;
  const ttsPrice = pricing.data?.prices.tts_per_kilo_char;
  const clonePriceText =
    clonePrice !== undefined
      ? `复刻 ${clonePrice} 积分／次`
      : pricing.isPending
        ? "正在读取复刻价格"
        : "暂时无法获取复刻价格";
  const [publicVoice, setPublicVoice] = useState<string>();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [language, setLanguage] = useState<PersonalVoice["language"]>("zh-CN");
  const [file, setFile] = useState<File>();
  const [sampleBusy, setSampleBusy] = useState(false);
  const [acceptedPrice, setAcceptedPrice] = useState<number>();
  const authorized = clonePrice !== undefined && acceptedPrice === clonePrice;
  const [busy, setBusy] = useState(false);
  const [audioURL, setAudioURL] = useState("");
  const [sampleId, setSampleId] = useState("");
  const [sampleLabel, setSampleLabel] = useState("");
  const preview = usePreviewPlayback("voice", audioURL, sampleId);
  const requestKey = useRef(crypto.randomUUID());
  const pendingVoices = useRef<PersonalVoice[]>([]);
  pendingVoices.current =
    library.data?.voices.filter((voice) => voice.status === "processing") || [];

  useEffect(() => {
    let refreshing = false;
    const timer = window.setInterval(async () => {
      if (refreshing || pendingVoices.current.length === 0) return;
      refreshing = true;
      try {
        await Promise.allSettled(
          pendingVoices.current.map((voice) =>
            authRequest("voice.refresh", [{ id: voice.id }]),
          ),
        );
        await client.invalidateQueries({ queryKey: ["personal-voices"] });
      } finally {
        refreshing = false;
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [client]);

  useEffect(
    () => () => {
      if (audioURL.startsWith("blob:")) URL.revokeObjectURL(audioURL);
    },
    [audioURL],
  );

  async function act(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
      await client.invalidateQueries({ queryKey: ["personal-voices"] });
    } catch (error) {
      void message.error(error instanceof Error ? error.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function listen(
    method: "voice.preview-public" | "voice.preview",
    id: string,
    label: string,
  ) {
    const sample = await authRequest<{ audio: string; mime: string }>(method, [
      { id },
    ]);
    try {
      const url = audioBlobURL(sample.audio, sample.mime);
      setSampleId(id);
      setSampleLabel(label);
      setAudioURL(url);
    } catch {
      reportPreview("voice", "decode", id);
      throw new Error("收到的音色样音无法解码，请检查样音文件。");
    }
  }

  function resetUpload() {
    setName("");
    setFile(undefined);
    setSampleBusy(false);
    setAcceptedPrice(undefined);
    setLanguage("zh-CN");
    requestKey.current = crypto.randomUUID();
    setOpen(true);
  }

  async function create() {
    if (
      sampleBusy ||
      !library.data?.cloneEnabled ||
      !file ||
      !authorized ||
      !name.trim()
    ) {
      recordAction("blocked_voice");
      void message.warning("请填写名称、选择录音并确认授权");
      return;
    }
    await act(async () => {
      recordAction("voice_consent");
      const created = await authRequest<PersonalVoice>("voice.create", [
        {
          provider: "bailian",
          name: name.trim(),
          language,
          authorized,
          format: voiceFormat(file),
          audio: await encodeRecording(file),
          requestKey: requestKey.current,
        } satisfies VoiceUpload,
      ]);
      setOpen(false);
      setFile(undefined);
      void message.info(
        created.status === "ready"
          ? "音色已创建，可以试听并在「影像工坊」中使用"
          : "已提交创建，请稍后刷新列表查看状态，无需重复上传",
      );
    });
  }

  const selectedPublicName =
    library.data?.publicVoices.find((v) => v.id === publicVoice)?.name ??
    "公共音色";

  return (
    <>
      <header className="style-section-head">
        <div className="style-section-title-group">
          <h2>声音与音色</h2>
          <p>
            安静房间录制 10–20
            秒自然讲房原声即可复刻专属声纹，也可免费试听公共顾问音色。
          </p>
        </div>
        <div className="style-section-actions">
          <span className="style-price-note">{clonePriceText}</span>
          <Button
            data-diag="ui.VoiceLibrary.上传本人声音"
            type="primary"
            icon={<Mic size={15} />}
            onClick={resetUpload}
            disabled={busy}
          >
            上传本人声音
          </Button>
        </div>
      </header>

      <div className="voice-studio-grid">
        <section className="voice-personal-zone" aria-label="我的专属音色">
          <div className="voice-zone-head">
            <h3>
              <AudioLines size={16} aria-hidden="true" />
              我的专属音色
            </h3>
            <Button
              data-diag="ui.VoiceLibrary.刷新列表"
              size="small"
              icon={<RefreshCw size={13} />}
              onClick={() => void library.refetch()}
              loading={library.isFetching}
            >
              刷新列表
            </Button>
          </div>
          <p className="voice-tts-note">
            {ttsPrice === undefined
              ? "使用专属音色配音按每次云端合成的字数计费。"
              : `使用专属音色配音每千字 ${ttsPrice} 积分，每次云端合成按千字向上取整。`}
            试听不消耗应用积分。
          </p>

          {library.isPending ? (
            <div style={{ padding: "24px 0", textAlign: "center" }}>
              <Spin />
            </div>
          ) : library.isError ? (
            <Alert
              type="error"
              showIcon
              title="无法加载音色"
              description={library.error.message}
            />
          ) : (
            <>
              {!library.data?.cloneEnabled && (
                <Alert
                  type="info"
                  showIcon
                  title="声音复刻暂未开通"
                  description="请联系管理员开通云端声音复刻服务后，即可上传本人录音。"
                />
              )}
              {library.data?.voices.length === 0 ? (
                <div className="voice-empty-surface">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="尚未创建专属音色"
                  />
                </div>
              ) : (
                <div className="voice-card-list">
                  {library.data?.voices.map((voice) => (
                    <div key={voice.id} className="voice-item-card">
                      <div className="voice-item-main">
                        <span
                          className={`voice-item-icon${
                            voice.status === "ready"
                              ? " is-ready"
                              : voice.status === "failed"
                                ? " is-failed"
                                : ""
                          }`}
                          aria-hidden="true"
                        >
                          <Mic size={17} />
                        </span>
                        <div className="voice-item-info">
                          <div className="voice-item-title-row">
                            <strong>{voice.name}</strong>
                            <Tag
                              color={
                                voice.status === "ready"
                                  ? "green"
                                  : voice.status === "failed"
                                    ? "red"
                                    : "default"
                              }
                            >
                              {statusLabels[voice.status]}
                            </Tag>
                          </div>
                          <span className="voice-item-meta">
                            {voice.language === "zh-CN"
                              ? "中文录音"
                              : "英文录音"}
                            {voice.error && ` · ${voice.error}`}
                          </span>
                        </div>
                      </div>
                      <Space wrap size={8}>
                        <Button
                          data-diag="ui.VoiceLibrary.试听本人音色"
                          size="small"
                          type={voice.status === "ready" ? "default" : "dashed"}
                          icon={<Play size={13} />}
                          disabled={voice.status !== "ready" || busy}
                          onClick={() =>
                            void act(() =>
                              listen("voice.preview", voice.id, voice.name),
                            )
                          }
                        >
                          试听本人音色
                        </Button>
                        <Button
                          data-diag="ui.VoiceLibrary.刷新状态"
                          size="small"
                          icon={<RefreshCw size={13} />}
                          loading={busy}
                          onClick={() =>
                            void act(async () => {
                              await authRequest("voice.refresh", [
                                { id: voice.id },
                              ]);
                            })
                          }
                        >
                          刷新状态
                        </Button>
                        <Popconfirm
                          title="移除这个音色？"
                          description="此音色将无法用于新的配音。已有成片仍可播放。"
                          onConfirm={() =>
                            act(async () => {
                              await authRequest("voice.remove", [
                                { id: voice.id },
                              ]);
                            })
                          }
                        >
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<Trash2 size={13} />}
                            disabled={busy || voice.status === "submitting"}
                          >
                            移除
                          </Button>
                        </Popconfirm>
                      </Space>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </section>

        <aside className="voice-public-card" aria-label="公共音色">
          <h3>
            <Volume2 size={16} aria-hidden="true" />
            公共音色
          </h3>
          <p>由管理员配置并上架，制作视频时可直接选用或与专属音色自由切换。</p>
          <div className="voice-public-controls">
            <Select
              aria-label="公共音色"
              className="settings-voice-select"
              placeholder="请选择已上架的公共音色"
              value={publicVoice}
              options={(library.data?.publicVoices || []).map((voice) => ({
                value: voice.id,
                label: voice.name,
              }))}
              onChange={setPublicVoice}
            />
            <Button
              data-diag="ui.VoiceLibrary.试听公共音色"
              icon={<Play size={14} />}
              disabled={!publicVoice || busy || !library.data?.cloudEnabled}
              onClick={() =>
                publicVoice &&
                void act(() =>
                  listen(
                    "voice.preview-public",
                    publicVoice,
                    selectedPublicName,
                  ),
                )
              }
              block
            >
              试听公共音色
            </Button>
          </div>
          {library.data?.publicVoices?.length === 0 && (
            <p className="voice-item-meta">管理员尚未上架公共音色。</p>
          )}
          {library.data && !library.data.cloudEnabled && (
            <p className="voice-item-meta">
              云端配音服务暂未开通，请联系管理员处理。
            </p>
          )}
        </aside>
      </div>

      {audioURL && (
        <div
          className="voice-audition-dock"
          role="region"
          aria-label="音色试听"
        >
          <div className="voice-audition-meta">
            <div className="voice-waveform-strip" aria-hidden="true">
              {WAVE_BARS.map((h, idx) => (
                <span key={idx} style={{ height: h }} />
              ))}
            </div>
            <strong>音色试听{sampleLabel ? ` · ${sampleLabel}` : ""}</strong>
          </div>
          <div className="voice-audition-player">
            <audio
              key={audioURL + preview.attempt}
              src={audioURL}
              controls
              autoPlay
              onError={(event) =>
                void preview.failed(event.currentTarget.error?.code)
              }
            />
            {preview.message && (
              <small role="alert">
                {preview.message}{" "}
                <Button
                  data-diag="ui.VoiceLibrary.重试试听"
                  size="small"
                  type="link"
                  onClick={preview.retry}
                >
                  重试试听
                </Button>
              </small>
            )}
            <Button
              size="small"
              type="text"
              aria-label="关闭试听"
              icon={<X size={14} />}
              onClick={() => setAudioURL("")}
            />
          </div>
        </div>
      )}

      <Modal
        className="settings-action-modal"
        centered
        width={590}
        title="上传本人声音"
        open={open}
        onCancel={() => !busy && setOpen(false)}
        onOk={() => void create()}
        okButtonProps={{
          disabled:
            !name.trim() ||
            sampleBusy ||
            !authorized ||
            !file ||
            clonePrice === undefined ||
            !library.data?.cloneEnabled,
        }}
        destroyOnHidden
        confirmLoading={busy}
        okText={
          clonePrice === undefined
            ? "确认复刻"
            : `确认复刻 · ${clonePrice} 积分`
        }
        cancelButtonProps={{ disabled: busy }}
        closable={!busy}
        maskClosable={!busy}
      >
        <Form layout="vertical" disabled={busy}>
          <div className="settings-voice-fields">
            <Form.Item label="音色名称" htmlFor="settings-voice-name" required>
              <Input
                data-diag-change="edit.VoiceLibrary.音色名称"
                id="settings-voice-name"
                aria-required="true"
                placeholder="请输入音色名称"
                value={name}
                maxLength={40}
                onChange={(e) => {
                  setName(e.target.value);
                  requestKey.current = crypto.randomUUID();
                }}
              />
            </Form.Item>
            <Form.Item label="录音语言" htmlFor="settings-voice-language">
              <Select
                id="settings-voice-language"
                value={language}
                options={[
                  { value: "zh-CN", label: "中文" },
                  { value: "en-US", label: "英语" },
                ]}
                onChange={(value) => {
                  setLanguage(value);
                  requestKey.current = crypto.randomUUID();
                }}
              />
            </Form.Item>
          </div>
          {!library.data?.cloneEnabled && (
            <Alert
              type="info"
              title="可在本机录音与试听，开通声音复刻后即可提交"
            />
          )}
          <Alert
            type="info"
            showIcon
            className="settings-voice-guidance"
            title={<strong>请用接近真人开场的声音录制</strong>}
            description="请在安静处用开场视频中的语气、语速和音量自然说话。建议录制 10–15 秒，可上传 5–30 秒，其中至少有 5 秒连续清晰的人声。请避开背景音乐、回声和他人说话声，提交前先试听。"
          />
          <Form.Item label="本人录音" htmlFor="settings-voice-file" required>
            {open && (
              <VoiceSampleInput
                file={file}
                disabled={busy}
                onWorking={setSampleBusy}
                onChange={(sample) => {
                  setFile(sample);
                  setAcceptedPrice(undefined);
                  requestKey.current = crypto.randomUUID();
                }}
              />
            )}
          </Form.Item>
          <Checkbox
            disabled={clonePrice === undefined || !file || sampleBusy}
            checked={authorized}
            onChange={(event) =>
              setAcceptedPrice(event.target.checked ? clonePrice : undefined)
            }
          >
            我确认有权使用这段录音，已试听并认可录音质量，同意提交给阿里云百炼进行声音复刻。我已了解本次费用，以及录音质量对复刻效果的影响。
          </Checkbox>
          <div className="settings-voice-cost">
            <strong>
              {clonePrice === undefined
                ? clonePriceText
                : `本次复刻 ${clonePrice} 积分`}
            </strong>
            {clonePrice !== undefined && clonePrice > 0 && (
              <div>
                如果录音质量影响效果，更换录音重新复刻将按届时价格再次计费。
              </div>
            )}
          </div>
        </Form>
      </Modal>
    </>
  );
}
