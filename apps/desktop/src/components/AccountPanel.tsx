import { useState } from "react";
import { Alert, App, Avatar, Button, Input, Modal, Space, Tag } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { authRequest, demoApi, type SessionUser } from "@keagent/api-client";
import { creditSummaryQuery } from "../lib/creditSummary";
import { PhoneVerification } from "./PhoneVerification";

export function AccountPanel({
  name,
  account,
  onLogout,
}: {
  name: string;
  account?: SessionUser;
  onLogout?: () => Promise<void>;
}) {
  const { message } = App.useApp(),
    client = useQueryClient();
  const phone = useQuery({
    queryKey: ["phone-status"],
    queryFn: () => authRequest<{ phone: string | null }>("phone.status"),
    retry: false,
  });
  const credits = useQuery(creditSummaryQuery);
  const [action, setAction] = useState<"nickname" | "bind" | "password">(),
    [draft, setDraft] = useState(""),
    [busy, setBusy] = useState(false);
  const balance =
    (credits.data?.purchased?.available ?? 0) +
    (credits.data?.granted?.available ?? 0);
  const recent = (credits.data?.ledger ?? [])
    .filter((row) => row.kind === "capture" || row.kind === "release")
    .slice(0, 4);
  async function save() {
    const nick = draft.trim();
    if (!nick || Array.from(nick).length > 32) {
      void message.warning("昵称需为 1–32 个字符");
      return;
    }
    setBusy(true);
    try {
      await demoApi.updateProfile({ name: nick });
      await client.invalidateQueries({ queryKey: ["workspace"] });
      setAction(undefined);
      void message.success("工作台昵称已更新");
    } catch (e) {
      void message.error(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="personal-panel" aria-label="个人面板">
      <div className="personal-panel-head">
        <Avatar size={56}>{Array.from(name)[0] || "我"}</Avatar>
        <div>
          <h2>{name || "个人账号"}</h2>
          <span>{account?.email}</span>
          {account && (
            <Tag>{account.role === "admin" ? "管理员账号" : "用户账号"}</Tag>
          )}
        </div>
        <Button
          onClick={() => {
            setDraft(name);
            setAction("nickname");
          }}
        >
          修改昵称
        </Button>
      </div>
      <section>
        <h3>账号安全</h3>
        <div className="personal-panel-line">
          <span>登录手机号</span>
          <strong>
            {phone.data?.phone ||
              (phone.isPending
                ? "正在读取…"
                : phone.isError
                  ? "暂不可用"
                  : "未绑定")}
          </strong>
          {phone.isError ? (
            <Button onClick={() => void phone.refetch()}>重新读取</Button>
          ) : (
            !phone.isPending &&
            !phone.data?.phone && (
              <Button onClick={() => setAction("bind")}>绑定手机号</Button>
            )
          )}
        </div>
        <div className="personal-panel-line">
          <span>登录密码</span>
          <Button
            disabled={!phone.data?.phone}
            onClick={() => setAction("password")}
          >
            验证码修改密码
          </Button>
        </div>
        {!phone.isPending && !phone.isError && !phone.data?.phone && (
          <small>绑定手机号后可使用短信登录和修改密码。</small>
        )}
      </section>
      <section>
        <div className="personal-panel-line">
          <h3>我的积分</h3>
          <Link to="/settings/credits">充值／兑换</Link>
        </div>
        <div className="personal-panel-line">
          <span>可用创作积分</span>
          <strong>
            {credits.data ? balance.toLocaleString("zh-CN") : "—"}
          </strong>
        </div>
        <div className="personal-panel-line">
          <h4>最近消耗与退还</h4>
          <Link to="/settings/credits">全部流水</Link>
        </div>
        {credits.isError ? (
          <Alert
            type="warning"
            title="积分暂不可用"
            action={
              <Button onClick={() => void credits.refetch()}>重试</Button>
            }
          />
        ) : recent.length ? (
          recent.map((row, i) => (
            <div className="personal-panel-line" key={i}>
              <span>
                {new Date(row.createdAt).toLocaleDateString("zh-CN")}{" "}
                <Tag>{row.kind === "capture" ? "消耗" : "退还"}</Tag>
              </span>
              <strong>
                {Math.abs(
                  row.kind === "capture"
                    ? (row.metadata?.spent ?? row.amount)
                    : row.amount,
                )}{" "}
                积分
              </strong>
            </div>
          ))
        ) : (
          <small>
            {credits.isPending ? "正在读取流水…" : "暂无消耗或退还记录"}
          </small>
        )}
      </section>
      {onLogout && (
        <Space>
          <Button
            onClick={() =>
              void onLogout().catch((e) => message.error(e.message))
            }
          >
            退出登录
          </Button>
        </Space>
      )}
      <Modal
        title="修改工作台昵称"
        open={action === "nickname"}
        onCancel={() => setAction(undefined)}
        onOk={() => void save()}
        okText="保存"
        confirmLoading={busy}
      >
        <label>
          工作台昵称
          <Input
            aria-label="工作台昵称"
            value={draft}
            maxLength={32}
            onChange={(e) => setDraft(e.target.value)}
            onPressEnter={() => !busy && void save()}
          />
        </label>
      </Modal>
      <Modal
        title={action === "bind" ? "绑定手机号" : "验证码修改密码"}
        open={action === "bind" || action === "password"}
        footer={null}
        onCancel={() => setAction(undefined)}
        destroyOnHidden
      >
        {(action === "bind" || action === "password") && (
          <PhoneVerification
            key={action}
            purpose={action}
            bound={phone.data?.phone || undefined}
            onDone={() => {
              if (action === "password") {
                window.dispatchEvent(
                  new CustomEvent("keagent:unauthorized", {
                    detail: { message: "密码已修改，请重新登录" },
                  }),
                );
              } else {
                void phone.refetch();
                void message.success("手机号已绑定，可以用短信验证码登录");
              }
              setAction(undefined);
            }}
          />
        )}
      </Modal>
    </section>
  );
}
