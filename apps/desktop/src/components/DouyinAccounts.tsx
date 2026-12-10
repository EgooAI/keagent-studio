import { useEffect, useRef, useState } from "react";
import { App, Alert, Button, Empty, Modal, Space, Tag } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  socialPlatformLabel,
  douyinApi,
  douyinDesktop,
  desktopPublishingAvailable,
  publishingMessage,
  useDouyinDesktop,
} from "../lib/douyin";
import type { DouyinAccount, SocialPlatform } from "@keagent/shared-types";
import { useExperimentalFeatures } from "../lib/experimentalFeatures";
const labels: Record<string, string> = {
  logged_in: "已登录",
  logged_out: "未登录",
  expired: "登录已过期",
  verification_required: "需要人工验证",
  risk_controlled: "平台风控",
  profile_unavailable: "本机登录资料不可用",
  unknown: "待检查",
};
const accountPlatforms: SocialPlatform[] = ["channels", "douyin"];
export default function DouyinAccounts() {
  const query = useQuery({
    queryKey: ["douyin", "accounts"],
    queryFn: douyinApi.accounts,
  });
  const desktop = useDouyinDesktop();
  const client = useQueryClient();
  const { message } = App.useApp();
  const { enableDouyin, enableLeads } = useExperimentalFeatures();
  const hasBoundDouyin =
    query.data?.items.some(
      (a) => (a.platform ?? "douyin") === "douyin" && !a.unboundAt,
    ) ?? false;
  const showDouyin = enableDouyin || enableLeads || hasBoundDouyin;
  const visiblePlatforms: SocialPlatform[] = showDouyin
    ? accountPlatforms
    : ["channels"];
  const [busy, setBusy] = useState("");
  const [removing, setRemoving] = useState<DouyinAccount>();
  const channelsIds = desktop.data?.channelsLoginAccountIds ?? [];
  const loginIds = [
    ...channelsIds,
    ...(desktop.data?.douyinLoginAccountIds ?? []),
  ];
  const loginError = desktop.data?.channelsLoginError;
  const confirmed = desktop.data?.confirmedPublishingLogin;
  const lastNotice = useRef(Date.now());
  useEffect(() => {
    if (confirmed && confirmed.at > lastNotice.current) {
      lastNotice.current = confirmed.at;
      void message.success("已登录 " + confirmed.name);
    }
  }, [confirmed, message]);
  async function run(
    method: string,
    accountId = "",
    platform?: SocialPlatform,
    action?: "close" | "closeLogin",
    purpose?: "social",
  ) {
    const operation = method + (accountId || platform || "");
    setBusy(operation);
    try {
      const result = await douyinDesktop<{ loginStatus?: string } | null>(
        method,
        { accountId, platform, action, purpose },
      );
      if (method === "account.check") {
        if (result?.loginStatus === "logged_in")
          message.success("发布账号已登录并保存");
        else message.info("发布登录尚未确认，请打开发布登录窗口。");
      }
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "CHECK_SUPERSEDED")
        message.error(publishingMessage(error, platform));
    } finally {
      await client.invalidateQueries({ queryKey: ["douyin"] });
      setBusy((current) => (current === operation ? "" : current));
    }
  }
  return (
    <section className="douyin-accounts">
      <div className="section-heading">
        <div>
          <h2>微信视频号与发布连接</h2>
          <p className="muted">
            {enableDouyin
              ? "每个平台在本机可绑定一个账号。换号请先解绑，再添加新账号。"
              : enableLeads
                ? "已开启 AI 获客，支持绑定微信视频号与抖音账号；每个平台在本机可绑定一个账号。"
                : "拿出手机微信扫一扫即可绑定视频号；成片合成后支持一键发布或整点定时排期。"}
          </p>
        </div>
        <Space wrap>
          {visiblePlatforms.map((platform) => (
            <Button
              data-diag="ui.DouyinAccounts.添加 账号"
              key={platform}
              type={platform === "channels" ? "primary" : "default"}
              disabled={
                !desktopPublishingAvailable() ||
                !!busy ||
                !desktop.data?.deviceId ||
                !query.data ||
                query.data.items.some(
                  (account) =>
                    account.deviceId === desktop.data?.deviceId &&
                    (account.platform ?? "douyin") === platform &&
                    !account.unboundAt,
                ) ||
                (platform === "channels" && !!loginIds.length)
              }
              loading={busy === "account.add" + platform}
              onClick={() => void run("account.add", "", platform)}
            >
              添加{socialPlatformLabel(platform)}账号
            </Button>
          ))}
        </Space>
      </div>
      {!desktopPublishingAvailable() && (
        <Alert type="info" title="请在桌面客户端登录和管理平台账号。" />
      )}
      {query.error && (
        <Alert
          type="error"
          title={publishingMessage(query.error)}
          action={
            <Button
              data-diag="ui.DouyinAccounts.重试"
              onClick={() => void query.refetch()}
            >
              重试
            </Button>
          }
        />
      )}
      {enableDouyin && (
        <p className="muted" style={{ marginBottom: 12 }}>
          说明：抖音发视频需要登录创作者中心（发视频用），读取评论与发私信需要登录抖音网页版（获客用），两者互不影响。
        </p>
      )}
      {loginIds.map((accountId) => (
        <Alert
          key={accountId}
          type="info"
          showIcon
          title={
            busy === "account.open" + accountId ||
            busy ===
              "account.add" +
                (channelsIds.includes(accountId) ? "channels" : "douyin")
              ? "正在打开登录窗口"
              : channelsIds.includes(accountId)
                ? "等待微信扫码登录"
                : "等待抖音账号登录"
          }
          description="请在弹出的温度家内置浏览器中完成登录。如更新版本后登录状态失效，重新登录原账号即可。"
          action={
            <Button
              data-diag="ui.DouyinAccounts.取消登录"
              size="small"
              disabled={busy === "browser.action" + accountId}
              onClick={() =>
                void run(
                  "browser.action",
                  accountId,
                  channelsIds.includes(accountId) ? "channels" : "douyin",
                  channelsIds.includes(accountId) ? "close" : "closeLogin",
                )
              }
            >
              取消登录
            </Button>
          }
        />
      ))}
      {loginError && (
        <Alert
          type="error"
          showIcon
          title="发布账号登录未完成"
          description={loginError.message}
        />
      )}
      {!loginIds.length &&
        !query.isPending &&
        !query.data?.items.some((a) =>
          visiblePlatforms.includes(a.platform ?? "douyin"),
        ) && (
          <Empty
            description={
              enableDouyin ? "尚未保存平台账号" : "尚未绑定微信视频号账号"
            }
          />
        )}
      {query.data?.items
        .filter((a) => visiblePlatforms.includes(a.platform ?? "douyin"))
        .slice()
        .sort(
          (a, b) =>
            accountPlatforms.indexOf(a.platform ?? "douyin") -
            accountPlatforms.indexOf(b.platform ?? "douyin"),
        )
        .map((account) => {
          const local = desktop.data?.deviceId === account.deviceId;
          const unavailable = !local || !!busy || loginIds.includes(account.id);
          return (
            <div className="douyin-account-row" key={account.id}>
              <div>
                <Tag
                  className={`settings-platform-${account.platform ?? "douyin"}`}
                >
                  {socialPlatformLabel(account.platform)}
                </Tag>
                <strong>{account.name}</strong>{" "}
                <Tag
                  color={
                    account.loginStatus === "logged_in" ? "green" : "default"
                  }
                >
                  {account.platform !== "channels" ? "发布：" : ""}
                  {account.platform !== "channels" && !account.publishCheckedAt
                    ? "待确认"
                    : labels[account.loginStatus] || "待检查"}
                </Tag>
                {account.platform !== "channels" && (
                  <Tag>
                    评论：
                    {labels[account.socialLoginStatus ?? account.loginStatus] ||
                      "待检查"}
                  </Tag>
                )}
                {!local && <Tag>其他设备</Tag>}
                <p className="muted">
                  {account.platformUserId
                    ? `${(account.platform ?? "douyin") === "douyin" ? "抖音号" : socialPlatformLabel(account.platform) + " ID"}：${account.platformUserId} · `
                    : ""}
                  最近检查：
                  {new Date(account.lastCheckedAt).toLocaleString("zh-CN")}
                </p>
              </div>
              <Space wrap>
                <Button
                  disabled={
                    !local || (!!busy && busy !== "account.check" + account.id)
                  }
                  loading={busy === "account.open" + account.id}
                  onClick={() =>
                    void run(
                      "account.open",
                      account.id,
                      account.platform ?? "douyin",
                    )
                  }
                >
                  {loginIds.includes(account.id)
                    ? "显示登录窗口"
                    : account.platform === "channels"
                      ? "扫码登录"
                      : "登录（发视频用）"}
                </Button>
                <Button
                  disabled={unavailable}
                  loading={busy === "account.check" + account.id}
                  onClick={() =>
                    void run("account.check", account.id, account.platform)
                  }
                >
                  {account.platform === "channels" ? "检查并保存" : "检查状态"}
                </Button>
                {account.platform !== "channels" && (
                  <Button
                    data-diag="ui.DouyinAccounts.评论登录"
                    disabled={unavailable}
                    onClick={() =>
                      void run(
                        "account.open",
                        account.id,
                        "douyin",
                        undefined,
                        "social",
                      )
                    }
                  >
                    登录（获客用）
                  </Button>
                )}
                <Button
                  data-diag="ui.DouyinAccounts.解绑"
                  danger
                  disabled={unavailable}
                  onClick={() => setRemoving(account)}
                >
                  解绑
                </Button>
              </Space>
            </div>
          );
        })}
      <Modal
        className="settings-action-modal"
        centered
        width={500}
        title={`解绑这个${socialPlatformLabel(removing?.platform)}账号？`}
        open={!!removing}
        okText="解绑并清除本机登录资料"
        confirmLoading={!!busy}
        okButtonProps={{ danger: true }}
        onCancel={() => setRemoving(undefined)}
        onOk={async () => {
          if (removing) await run("account.unbind", removing.id);
          setRemoving(undefined);
        }}
      >
        <p>只清除该账号在当前设备的登录资料，历史发布记录保留。</p>
      </Modal>
    </section>
  );
}
