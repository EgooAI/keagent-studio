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
  ) {
    const sample = await authRequest<{ audio: string; mime: string }>(method, [
      { id },
    ]);
    try {
      const url = audioBlobURL(sample.audio, sample.mime);
      setSampleId(id);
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
          ? "音色已创建，可以试听并在「AI 视频工厂」中使用"
          : "已提交创建，请稍后刷新列表查看状态，无需重复上传",
      );
    });
  }
  return (
    <>
      <header className="settings-section-head">
        <h2>声音与音色</h2>
        <Space wrap>
          <span className="muted">{clonePriceText}</span>
          <Button
            data-diag="ui.VoiceLibrary.上传本人声音"
            type="primary"
            onClick={resetUpload}
            disabled={busy}
          >
            上传本人声音
          </Button>
        </Space>
      </header>
      <p>选择管理员提供的公共音色，或上传录音创建本人的专属声音。</p>
      <section className="settings-public-voices">
        <h3>公共音色</h3>
        <p>由管理员配置并上架。制作时可选择公共音色或自己的专属音色。</p>
        <Space wrap>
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
            disabled={!publicVoice || busy || !library.data?.cloudEnabled}
            onClick={() =>
              publicVoice &&
              void act(() => listen("voice.preview-public", publicVoice))
            }
          >
            试听公共音色
          </Button>
        </Space>
        {library.data?.publicVoices?.length === 0 && (
          <p>管理员尚未上架公共音色。</p>
        )}
        {library.data && !library.data.cloudEnabled && (
          <p>云端配音服务暂未开通，请联系管理员处理。</p>
        )}
      </section>
      <div className="settings-section-head">
        <h3>我的专属音色</h3>
        <Button
          data-diag="ui.VoiceLibrary.刷新列表"
          onClick={() => void library.refetch()}
        >
          刷新列表
        </Button>
      </div>
      <p className="muted">
        {ttsPrice === undefined
          ? "使用专属音色配音按每次云端合成的字数计费。"
          : `使用专属音色配音每千字 ${ttsPrice} 积分，每次云端合成按千字向上取整。`}
        试听不消耗应用积分。
      </p>
      {library.isPending ? (
        <Spin />
      ) : library.isError ? (
        <Alert
          type="error"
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
              style={{ marginBottom: 16 }}
            />
          )}
          {library.data?.voices.length === 0 && (
            <Empty description="尚未创建专属音色" />
          )}
          {library.data?.voices.map((voice) => (
            <div key={voice.id} className="settings-row">
              <div>
                <strong>{voice.name}</strong>{" "}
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
                <p>
                  {voice.language === "zh-CN" ? "中文录音" : "英文录音"}
                  {voice.error && ` · ${voice.error}`}
                </p>
              </div>
              <Space wrap>
                <Button
                  data-diag="ui.VoiceLibrary.刷新状态"
                  loading={busy}
                  onClick={() =>
                    void act(async () => {
                      await authRequest("voice.refresh", [{ id: voice.id }]);
                    })
                  }
                >
                  刷新状态
                </Button>
                <Button
                  data-diag="ui.VoiceLibrary.试听本人音色"
                  disabled={voice.status !== "ready" || busy}
                  onClick={() =>
                    void act(() => listen("voice.preview", voice.id))
                  }
                >
                  试听本人音色
                </Button>
                <Popconfirm
                  title="移除这个音色？"
                  description="此音色将无法用于新的配音。已有成片仍可播放。"
                  onConfirm={() =>
                    act(async () => {
                      await authRequest("voice.remove", [{ id: voice.id }]);
                    })
                  }
                >
                  <Button
                    danger
                    disabled={busy || voice.status === "submitting"}
                  >
                    移除
                  </Button>
                </Popconfirm>
              </Space>
            </div>
          ))}
        </>
      )}
      {audioURL && (
        <div style={{ marginTop: 20 }}>
          <p>音色试听</p>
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
              <button
                data-diag="ui.VoiceLibrary.重试试听"
                type="button"
                onClick={preview.retry}
              >
                重试试听
              </button>
            </small>
          )}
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
