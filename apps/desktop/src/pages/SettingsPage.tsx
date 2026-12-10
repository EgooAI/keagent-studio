import { recordAction } from "../lib/operationLog";
import { AccountPanel } from "../components/AccountPanel";
import { CloudLibrary } from "../components/CloudLibrary";
import { DesktopUpdates } from "../components/DesktopUpdates";
import DouyinAccounts from "../components/DouyinAccounts";
import { useEffect, useState } from "react";
import {
  Alert,
  Avatar,
  Button,
  Checkbox,
  Descriptions,
  Form,
  Grid,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Tabs,
  Tag,
  Upload,
  App,
} from "antd";
import {
  Mic,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UploadCloud,
  UserRound,
} from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import {
  authRequest,
  demoApi,
  isLive,
  type SessionUser,
} from "@keagent/api-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { VoiceLibraryPanel } from "../components/VoiceLibrary";
import {
  DiagnosticUpload,
  IncidentUpload,
} from "../components/DiagnosticUpload";
import { CreditsPanel } from "../components/CreditsPanel";
import { OpeningVideos } from "../components/OpeningVideos";
import { MusicLibrary } from "../components/MusicLibrary";
import { FrameCraftLibrary } from "../components/FrameCraftLibrary";
import { ThemeSettings } from "@keagent/theme";
import { creditSummaryQuery } from "../lib/creditSummary";
import { useExperimentalFeatures } from "../lib/experimentalFeatures";
import { platformLabels } from "@keagent/shared-types";
import { PageHeader } from "../components/common";
import { useWorkspace } from "../lib/workspace";
import "./settings.css";

function systemPreview(message: ReturnType<typeof App.useApp>["message"]) {
  if (!("speechSynthesis" in window)) {
    message.info("当前环境不支持系统语音试听");
    return;
  }
  window.speechSynthesis.cancel();
  const sample = new SpeechSynthesisUtterance(
    "你好，我是你的房产顾问。这套房源采光通透，期待和你一起发现理想的家。",
  );
  sample.lang = "zh-CN";
  window.speechSynthesis.speak(sample);
}

type BeikeAccountRecord = {
  loggedIn: boolean | null;
  accountName?: string | null;
  checkedAt: string;
  verificationRequired?: boolean;
};

function BeikeAccount() {
  const { message } = App.useApp();
  const [busy, setBusy] = useState<"login" | "check">();
  const client = useQueryClient();
  const [failedOperation, setFailedOperation] = useState("");
  const [failedAction, setFailedAction] = useState("");
  const queryKey = ["beike-account-record"];
  const {
    data: record,
    isPending,
    isError,
  } = useQuery({
    queryKey,
    queryFn: () =>
      window.desktop!.request(
        "beikeBrowser.record",
      ) as Promise<BeikeAccountRecord | null>,
    gcTime: 0,
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: false,
  });
  let status = "待检查";
  if (isPending) status = "读取中";
  else if (isError) status = "记录读取失败";
  else if (record?.verificationRequired) status = "待人工验证";
  else if (record?.loggedIn === null) status = "检查失败";
  else if (record) status = record.loggedIn ? "已登录" : "未登录";
  async function run(action: "login" | "check") {
    if (!window.desktop || busy) return;
    const operationId = crypto.randomUUID();
    setFailedOperation("");
    setBusy(action);
    const showFailure = (text: string) => {
      message.error(text);
      setFailedOperation(operationId);
      setFailedAction(action);
      void window
        .desktop!.request("diagnostics.ui", [
          { action: "beike_feedback", operationId },
        ])
        .catch(() => {});
    };
    try {
      const result = (await window.desktop.request(`beikeBrowser.${action}`, [
        {
          operationId,
          retryOf:
            failedAction === action ? failedOperation || undefined : undefined,
        },
      ])) as BeikeAccountRecord & { error?: string };
      await client.invalidateQueries({ queryKey });
      if (result.loggedIn === null)
        (result.verificationRequired ? message.info : showFailure)(
          result.error ||
            (result.verificationRequired
              ? "贝壳需要人工验证，请点击登录贝壳账号。"
              : "未能确认贝壳登录状态，请重试"),
        );
    } catch (error) {
      const text = error instanceof Error ? error.message : "贝壳账号操作失败";
      if (/AbortError|贝壳浏览器操作已结束|贝壳浏览器窗口已关闭/.test(text))
        message.info("已结束本次贝壳操作");
      else showFailure(text);
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <section className="settings-row" aria-label="贝壳账号">
      <div>
        {failedOperation && (
          <IncidentUpload key={failedOperation} operationId={failedOperation} />
        )}
        <h3>
          贝壳找房{" "}
          {record?.loggedIn && (record.accountName || "账号标识未显示")}{" "}
          <Tag
            color={
              record?.loggedIn
                ? "green"
                : isError || record?.loggedIn === null
                  ? "red"
                  : undefined
            }
          >
            {status}
          </Tag>
        </h3>
        {record && (
          <p>
            最近检查：
            <time dateTime={record.checkedAt}>
              {new Date(record.checkedAt).toLocaleString("zh-CN", {
                hour12: false,
              })}
            </time>
          </p>
        )}
        <p role="status">
          {busy === "check"
            ? "正在后台检查贝壳登录状态…"
            : busy
              ? "请在贝壳窗口完成提示，关闭窗口可取消。"
              : "按房源号查房或获取 VR 链接时会打开贝壳浏览器，可在窗口内登录或完成人工验证。"}
        </p>
      </div>
      <Space wrap>
        <Button
          loading={busy === "login"}
          disabled={!!busy || isPending}
          onClick={() => void run("login")}
        >
          登录贝壳账号
        </Button>
        <Button
          loading={busy === "check"}
          disabled={!!busy || isPending}
          onClick={() => void run("check")}
        >
          检查贝壳登录状态
        </Button>
      </Space>
    </section>
  );
}

export default function SettingsPage({
  onLogout,
}: {
  onLogout?: () => Promise<void>;
}) {
  const { message } = App.useApp();
  const { section } = useParams();
  const navigate = useNavigate();
  const screens = Grid.useBreakpoint();
  const { data } = useWorkspace();
  const experimental = useExperimentalFeatures();
  const creditSummary = useQuery({
    ...creditSummaryQuery,
    enabled: isLive,
  });
  const account = useQuery({
    queryKey: ["settings-account"],
    queryFn: () => authRequest<SessionUser>("session"),
    enabled: isLive && (section === "account" || section === "overview"),
    retry: false,
  });
  const [creator, setCreator] = useState(false);
  const [assetName, setAssetName] = useState("");
  const [fileName, setFileName] = useState("");
  const [authorized, setAuthorized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<{
    id: string;
    name: string;
  } | null>(null);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  if (!data) return null;
  async function act(action: () => Promise<unknown>, success?: string) {
    try {
      await action();
      if (success) message.success(success);
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : "操作失败，请重试",
      );
    }
  }
  function openCreator() {
    setCreator(true);
    setAssetName("");
    setFileName("");
    setAuthorized(false);
  }
  async function createAsset() {
    if (!assetName.trim() || !fileName || !authorized) {
      message.warning("请填写名称、选择本人素材并确认授权");
      return;
    }
    setBusy(true);
    try {
      const voice = await demoApi.addVoice(assetName.trim());
      await demoApi.updateVoice(voice.id, {
        description: `模拟样本：${fileName}`,
      });
      setCreator(false);
      message.success("已创建模拟处理任务；素材不会上传");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "创建失败");
    } finally {
      setBusy(false);
    }
  }
  const voiceList = (
    <>
      <div className="settings-section-head">
        <div>
          <h2>我的声音</h2>
          <p>创建本人的专属音色，在视频中保持一致的表达。</p>
        </div>
        <Button
          type="primary"
          icon={<Plus size={15} />}
          onClick={() => openCreator()}
        >
          创建音色
        </Button>
      </div>
      <Alert
        type="info"
        title="音色创建为模拟处理；试听使用设备系统语音，不代表真实声音克隆效果。"
        style={{ marginBottom: 20 }}
      />
      {data.voices.map((voice) => (
        <div key={voice.id} className="settings-row">
          <Space size={15}>
            <Avatar
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
              size={44}
              icon={<Mic size={20} />}
            />
            <div>
              <strong>{voice.name}</strong>{" "}
              {voice.isDefault && <Tag color="blue">默认</Tag>}
              <p style={{ color: "#667085", margin: "5px 0 0" }}>
                {voice.status === "processing"
                  ? "模拟处理中…"
                  : voice.description}
              </p>
            </div>
          </Space>
          <Space wrap>
            <Button
              size="small"
              icon={<Play size={13} />}
              disabled={voice.status !== "ready"}
              onClick={() => systemPreview(message)}
            >
              试听
            </Button>
            <Button
              size="small"
              onClick={() => setRenaming({ id: voice.id, name: voice.name })}
            >
              重命名
            </Button>
            {!voice.isDefault && (
              <Button
                size="small"
                disabled={voice.status !== "ready"}
                onClick={() =>
                  void act(
                    () => demoApi.updateVoice(voice.id, { isDefault: true }),
                    "已设为默认音色",
                  )
                }
              >
                设为默认
              </Button>
            )}
            <Popconfirm
              title="删除这个音色？"
              description="正在使用的音色将受到引用保护。"
              onConfirm={() =>
                act(() => demoApi.removeVoice(voice.id), "音色已删除")
              }
              okText="删除"
              cancelText="取消"
            >
              <Button
                size="small"
                danger
                aria-label={`删除${voice.name}`}
                icon={<Trash2 size={14} />}
              />
            </Popconfirm>
          </Space>
        </div>
      ))}
    </>
  );
  const accountSettings = isLive ? (
    <AccountPanel
      name={data.profile.name}
      avatar={data.profile.avatar}
      account={account.data}
      onLogout={onLogout}
    />
  ) : (
    <>
      <h2>账号信息</h2>
      <div className="settings-profile">
        <Avatar
          size={64}
          style={{
            background: "var(--accent-soft)",
            color: "var(--accent)",
            fontSize: 25,
          }}
        >
          {Array.from(data.profile.name.trim())[0] || <UserRound size={24} />}
        </Avatar>
        <div>
          <strong>{data.profile.name}</strong>
          <p>
            个人演示工作区 <Tag>演示模式</Tag>
          </p>
        </div>
      </div>
      <Descriptions
        column={1}
        items={[
          {
            key: "type",
            label: "账号类型",
            children: "前端演示账号",
          },
          {
            key: "scope",
            label: "数据范围",
            children: "仅保存在当前浏览器或桌面应用的数据目录中",
          },
          {
            key: "auth",
            label: "认证状态",
            children: isLive
              ? account.isError
                ? "身份读取失败，请刷新或重新登录"
                : "由认证服务验证登录，密钥和登录凭据不会在设置页展示"
              : "未接入真实认证服务，不存储真实登录凭据",
          },
        ]}
      />
      {!isLive && (
        <Alert
          type="info"
          showIcon
          title="当前无需真实账号即可体验全部前端流程。正式注册、登录和权限将在后续接入后端时实现。"
          style={{ marginTop: 20 }}
        />
      )}
    </>
  );
  const demoConnections = (
    <>
      <h2>平台账号</h2>
      <p>当前连接仅用于演示，不会打开平台登录或读取真实会话。</p>
      {(["channels", "douyin"] as const).map((platform) => {
        const account = data.accounts.find(
          (item) => item.platform === platform,
        );
        return (
          <div key={platform} className="settings-row">
            <div>
              <h3 style={{ fontSize: 16, margin: "0 0 7px" }}>
                {platformLabels[platform]}{" "}
                {account?.connected ? (
                  <Tag color="green">模拟已连接</Tag>
                ) : (
                  <Tag>未连接</Tag>
                )}
              </h3>
              <p style={{ color: "#667085", margin: 0 }}>
                {account?.name ?? "尚未添加演示账号"}
              </p>
              {account && (
                <small style={{ color: "#667085" }}>
                  最近检查：
                  {new Date(account.lastCheckedAt).toLocaleString("zh-CN")}
                </small>
              )}
            </div>
            <Space wrap>
              <Button
                onClick={() =>
                  void act(
                    () => demoApi.connectAccount(platform),
                    "模拟连接已更新",
                  )
                }
              >
                {account?.connected ? "检查连接" : "模拟连接"}
              </Button>
              {account?.connected && (
                <Popconfirm
                  title="断开这个演示账号？"
                  description="未完成的发布任务将无法使用该账号。"
                  onConfirm={() =>
                    act(
                      () => demoApi.disconnectAccount(account.id),
                      "账号已断开",
                    )
                  }
                  okText="断开"
                  cancelText="取消"
                >
                  <Button danger>断开连接</Button>
                </Popconfirm>
              )}
            </Space>
          </div>
        );
      })}
    </>
  );
  const storage = (
    <>
      {isLive && window.desktop ? <CloudLibrary /> : <h2>本地存储与下载</h2>}
      <Descriptions
        column={1}
        items={[
          {
            key: "size",
            label: isLive ? "当前工作区资料" : "演示业务数据",
            children: `${(new Blob([JSON.stringify(data)]).size / 1024).toFixed(1)} KB`,
          },
          {
            key: "resources",
            label: isLive ? "可选制作模板" : "已安装资源",
            children: isLive
              ? `${data.resources.filter((item) => item.production && item.published).length} 个（由管理员上架，无需安装）`
              : `${data.resources.filter((item) => item.installed).length} 个（模拟安装状态）`,
          },
          {
            key: "storage",
            label: "存储方式",
            children: isLive
              ? "保存的个人素材和完成的成片可同步到云端素材库。草稿、制作进度和平台登录状态保存在本机。"
              : "仅临时保存在当前浏览器中",
          },
        ]}
      />
      {!isLive && (
        <>
          <Alert
            type="warning"
            title="重置会清除本环境的演示房源、任务、草稿和设置，恢复初始示例。不会删除磁盘上的用户文件。"
            style={{ margin: "24px 0" }}
          />
          <Popconfirm
            title="重置所有演示数据？"
            description="当前演示草稿和修改将被清除，无法撤销。"
            onConfirm={() => act(() => demoApi.resetDemo(), "演示数据已重置")}
            okText="确认重置"
            cancelText="取消"
          >
            <Button danger icon={<RefreshCw size={15} />}>
              重置演示数据
            </Button>
          </Popconfirm>
        </>
      )}
    </>
  );
  const privacy = (
    <>
      <h2>隐私和授权</h2>
      <div className="settings-notice">
        <ShieldCheck color="var(--accent)" size={24} />
        <div>
          <strong>使用本人素材，保留明确授权</strong>
          <p>
            {isLive
              ? "本人声音须确认授权后才提交复刻。在这里删除声音不会自动退还声音复刻名额，删除前请确认。存入素材库的开场视频可在同账号下同步。平台账号由本人在客户端登录，发布前确认目标账号和成片。"
              : "使用本人声音素材需要确认授权。当前演示不上传选择的文件，不读取平台真实账号，也不向陌生用户发送消息。"}
          </p>
        </div>
      </div>
      <Descriptions
        column={1}
        items={[
          {
            key: "files",
            label: "上传资料",
            children: isLive
              ? "本人声音仅在明确上传和授权后提交。逐镜写稿会提交所选房源图片；整篇口播仅提交房源文字资料和可选的开场原话。"
              : "当前仅在本地选择文件，记录示例名称并模拟处理",
          },
          {
            key: "platform",
            label: "平台会话",
            children: isLive
              ? "在客户端登录微信视频号和抖音账号后即可发布，登录状态仅保存在本机。"
              : "演示模式，不会保存您的平台登录信息",
          },
          {
            key: "ai",
            label: "AI 智能服务",
            children: isLive
              ? "带看文案和配音使用云端智能服务生成；经纪人开场使用您选择的本机视频和原声。"
              : "演示模式，文案与视频结果均为示例数据",
          },
        ]}
      />
    </>
  );
  const about = (
    <>
      <h2>关于 温度家</h2>
      <div className="settings-profile">
        <img src="./keagent-icon.png" width="54" height="54" alt="" />
        <div>
          <img
            className="brand-img-light"
            src="./brand-wordmark.png"
            alt="温度家"
            style={{ height: 28, width: "auto", objectFit: "contain" }}
          />
          <img
            className="brand-img-dark"
            src="./brand-wordmark-light.png"
            alt="温度家"
            style={{ height: 28, width: "auto", objectFit: "contain" }}
          />
        </div>
      </div>
      <p style={{ color: "#667085", maxWidth: 640, lineHeight: 1.8 }}>
        {isLive
          ? "面向房产经纪人的内容生产工作台。支持后台公共模板、原始 VR 全景素材、配音与本地视频合成，并可将正式成果交接至发布中心。"
          : "面向房产经纪人的内容生产工作台。当前提供前端演示操作与模拟任务流程。"}
      </p>
      <DesktopUpdates />
      {isLive && window.desktop && (
        <div className="diagnostics-about-link">
          <div>
            <strong>诊断与日志</strong>
            <p className="muted">
              查看本机近 7 天操作记录、本机故障现场，或上传诊断日志给技术支持。
            </p>
          </div>
          <Button onClick={() => navigate("/settings/diagnostics")}>
            前往诊断与日志
          </Button>
        </div>
      )}
    </>
  );
  const availableCredits =
    (creditSummary.data?.purchased?.available ?? 0) +
    (creditSummary.data?.granted?.available ?? 0);

  const overview = (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div
        className="panel flagship-glass"
        style={{ padding: "22px 26px" }}
      >
        {isLive ? (
          <>
            <DouyinAccounts />
            {window.desktop && <BeikeAccount />}
          </>
        ) : (
          demoConnections
        )}
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
          gap: 20,
        }}
      >
        <section
          className="obsidian-pod"
          style={{
            padding: "22px 26px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <div>
            <h2 style={{ margin: "0 0 6px" }}>创作积分能量舱</h2>
            <p className="obsidian-muted" style={{ margin: 0 }}>
              {isLive ? (
                <>
                  当前可用余额{" "}
                  <strong style={{ color: "var(--accent)", fontSize: 22 }}>
                    {creditSummary.data
                      ? availableCredits.toLocaleString("zh-CN")
                      : "—"}
                  </strong>{" "}
                  积分（合成失败或中途取消均全额自动退回）。
                </>
              ) : (
                "当前为演示环境，正式登录后可在此输入兑换码充值并查看明细。"
              )}
            </p>
          </div>
          <div>
            <Button
              type="primary"
              onClick={() => navigate("/settings/credits")}
            >
              前往积分兑换与消耗明细 →
            </Button>
          </div>
        </section>

        <section
          className="panel flagship-glass"
          style={{ padding: "22px 26px" }}
        >
          <ThemeSettings
            onSaved={(ok) => recordAction(ok ? "theme_saved" : "theme_failed")}
          />
        </section>
      </div>

      <details
        className="panel flagship-glass"
        style={{
          padding: "16px 24px",
          background: "rgba(248, 250, 252, 0.78)",
        }}
      >
        <summary
          style={{
            cursor: "pointer",
            fontWeight: 650,
            color: "var(--muted)",
            userSelect: "none",
          }}
        >
          实验与扩展功能（默认已折叠收起防误触：AI 获客 / 抖音多平台开关 / 诊断日志）
        </summary>
        <div
          style={{
            marginTop: 14,
            paddingTop: 14,
            borderTop: "1px solid var(--line)",
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 16,
            }}
          >
            <div>
              <strong>开启「AI 获客（内测版）」侧栏入口</strong>
              <p className="muted" style={{ margin: "2px 0 0" }}>
                目前尚在内测打磨阶段，功能不稳定。日常制作与发微信视频号无需开启。
              </p>
            </div>
            <Switch
              aria-label="开启 AI 获客侧栏入口"
              checked={experimental.enableLeads}
              onChange={(checked) =>
                experimental.update({ enableLeads: checked })
              }
            />
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 16,
            }}
          >
            <div>
              <strong>显示「抖音」多平台发布与账号连接选项</strong>
              <p className="muted" style={{ margin: "2px 0 0" }}>
                默认收起以专注微信视频号发布；开启后可在平台连接与发布面板中选用抖音。
              </p>
            </div>
            <Switch
              aria-label="显示抖音多平台选项"
              checked={experimental.enableDouyin}
              onChange={(checked) =>
                experimental.update({ enableDouyin: checked })
              }
            />
          </div>

          <Space wrap style={{ paddingTop: 4 }}>
            <Button size="small" onClick={() => navigate("/settings/account")}>
              个人账号安全
            </Button>
            <Button size="small" onClick={() => navigate("/settings/storage")}>
              存储与云端素材库
            </Button>
            {window.desktop && (
              <Button
                size="small"
                onClick={() => navigate("/settings/framecraft")}
              >
                模板库详情
              </Button>
            )}
            <Button size="small" onClick={() => navigate("/settings/privacy")}>
              隐私和授权
            </Button>
            {isLive && window.desktop && (
              <Button
                size="small"
                onClick={() => navigate("/settings/diagnostics")}
              >
                诊断与日志
              </Button>
            )}
            <Button size="small" onClick={() => navigate("/settings/about")}>
              软件更新与关于
            </Button>
          </Space>
        </div>
      </details>
    </div>
  );

  const items = [
    { key: "overview", label: "偏好总览", children: overview },
    { key: "account", label: "个人面板", children: accountSettings },
    { key: "appearance", label: "开场视频库", children: <OpeningVideos /> },
    { key: "music", label: "背景音乐库", children: <MusicLibrary /> },
    ...(window.desktop
      ? [
          {
            key: "framecraft",
            label: "模板引擎",
            children: <FrameCraftLibrary />,
          },
        ]
      : []),
    {
      key: "voices",
      label: "声音与音色",
      children: isLive ? <VoiceLibraryPanel /> : voiceList,
    },
    {
      key: "platforms",
      label: "平台账号",
      children: isLive ? (
        <>
          <DouyinAccounts />
          {window.desktop && <BeikeAccount />}
        </>
      ) : (
        demoConnections
      ),
    },
    {
      key: "credits",
      label: "积分与兑换",
      children: isLive ? (
        <CreditsPanel />
      ) : (
        <>
          <h2>我的积分</h2>
          <p className="muted">
            演示模式未接入积分；正式版按 AI 服务调用消耗积分。
          </p>
        </>
      ),
    },
    {
      key: "theme",
      label: "主题设置",
      children: (
        <ThemeSettings
          onSaved={(ok) => recordAction(ok ? "theme_saved" : "theme_failed")}
        />
      ),
    },
    { key: "storage", label: "存储管理", children: storage },
    { key: "privacy", label: "隐私和授权", children: privacy },
    ...(isLive && window.desktop
      ? [
          {
            key: "diagnostics",
            label: "诊断与日志",
            children: section === "diagnostics" ? <DiagnosticUpload /> : null,
          },
        ]
      : []),
    { key: "about", label: "软件更新与关于", children: about },
  ];
  return (
    <div className="settings-page">
      <PageHeader
        title="偏好与账号"
        description="集中管理微信视频号与贝壳找房连接、创作积分及流光界面外观；低频与内测功能已为你折叠收起。"
      />
      <section className="settings-workspace" aria-label="工作区设置">
        <Tabs
          tabPlacement={screens.lg ? "start" : "top"}
          activeKey={
            !section
              ? "overview"
              : items.some((item) => item.key === section)
                ? section
                : "about"
          }
          onChange={(key) => navigate(`/settings/${key}`)}
          items={items.map(({ key, label, children }) => ({
            key,
            label,
            children: (
              <div className={`settings-content settings-${key}`}>
                {children}
              </div>
            ),
          }))}
        />
      </section>
      <Modal
        className="settings-action-modal"
        centered
        width={540}
        title="创建我的音色"
        open={!!creator}
        onCancel={() => setCreator(false)}
        onOk={() => void createAsset()}
        confirmLoading={busy}
        okText="开始模拟处理"
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          title="仅演示资料提交过程，文件不会离开你的设备。"
          style={{ marginBottom: 20 }}
        />
        <Form layout="vertical">
          <Form.Item label="名称" htmlFor="settings-demo-voice-name" required>
            <Input
              data-diag-change="edit.SettingsPage.名称"
              id="settings-demo-voice-name"
              aria-required="true"
              value={assetName}
              maxLength={40}
              onChange={(event) => setAssetName(event.target.value)}
              placeholder="例如：我的日常口播音色"
            />
          </Form.Item>
          <Form.Item
            label="本人声音样本"
            htmlFor="settings-demo-voice-file"
            required
          >
            <Upload
              id="settings-demo-voice-file"
              className="settings-voice-upload"
              accept="audio/*"
              showUploadList={false}
              beforeUpload={(file) => {
                if (
                  !file.type.startsWith("audio/") ||
                  file.size > 20 * 1024 * 1024
                ) {
                  message.error("请选择正确类型且不超过 20 MB 的素材");
                  return false;
                }
                setFileName(file.name);
                return false;
              }}
            >
              <Button icon={<UploadCloud aria-hidden="true" size={24} />}>
                {fileName || "选择本人素材"}
              </Button>
            </Upload>
          </Form.Item>
          <Checkbox
            checked={authorized}
            onChange={(event) => setAuthorized(event.target.checked)}
          >
            我确认这是本人的素材，或已获得明确使用授权。
          </Checkbox>
        </Form>
      </Modal>
      <Modal
        className="settings-action-modal"
        centered
        width={460}
        title="重命名"
        open={!!renaming}
        onCancel={() => setRenaming(null)}
        onOk={() => {
          if (!renaming?.name.trim()) {
            message.warning("名称不能为空");
            return;
          }
          void act(async () => {
            await demoApi.updateVoice(renaming.id, {
              name: renaming.name.trim(),
            });
            setRenaming(null);
          }, "名称已更新");
        }}
        okText="保存"
      >
        <label
          className="settings-rename-label"
          htmlFor="settings-rename-input"
        >
          新的名称
        </label>
        <Input
          id="settings-rename-input"
          aria-required="true"
          value={renaming?.name}
          maxLength={40}
          onChange={(event) =>
            setRenaming((current) =>
              current ? { ...current, name: event.target.value } : current,
            )
          }
        />
      </Modal>
    </div>
  );
}
