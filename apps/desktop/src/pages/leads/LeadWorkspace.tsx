import { Alert, Button, Empty, Skeleton, Space, Tag } from "antd";
import { useQuery } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { creatorHubApi } from "@keagent/api-client";
import { desktopPublishingAvailable } from "../../lib/douyin";
import { leadUrl } from "./navigation";
import type { SocialPlatform } from "@keagent/shared-types";
import Works from "./Works";
import Review from "./Review";
import Todo from "./Todo";
import AccountQueue from "./AccountQueue";
import { LeadTrialNotice, leadTrialQuery } from "./leadTrial";
import "./workspace.css";

export default function LeadWorkspace() {
  return desktopPublishingAvailable() ? (
    <AccountWorkspace />
  ) : (
    <Alert
      showIcon
      type="info"
      title="请在 AI来客桌面客户端打开 AI 获客"
      description="在桌面端可以查看已保存的作品、评论、线索和本机账号队列。"
    />
  );
}

function AccountWorkspace() {
  const { area = "todo" } = useParams();
  const [params] = useSearchParams();
  const platform: SocialPlatform = "douyin";
  const logged = useQuery({
    queryKey: ["creatorhub", "status"],
    queryFn: creatorHubApi.status,
    retry: false,
    refetchInterval: 15000,
  });
  const account = logged.data?.accounts.find(
    (a) => (a.platform || "douyin") === "douyin",
  );
  const trial = useQuery({
    ...leadTrialQuery,
    enabled: !!account && !logged.isError,
  });
  const requested = params.get("accountId");
  if (params.has("platform") && params.get("platform") !== platform)
    return (
      <Navigate
        replace
        to={leadUrl("todo", { platform, accountId: account?.id ?? "" })}
      />
    );
  if (account && requested && requested !== account.id) {
    // Abandon actions and filters from links for a previous account.
    return (
      <Navigate
        replace
        to={leadUrl("todo", { platform, accountId: account.id })}
      />
    );
  }
  const canOperate = !!account && !logged.isError;
  const scope = { platform, accountId: account?.id ?? "" };
  const title =
    area === "works"
      ? "作品与评论"
      : area === "review"
        ? "线索审核"
        : area === "queue"
          ? "账号队列"
          : "我的待办";
  return (
    <section className="lead-workspace">
      <header className="lead-context">
        <strong>AI 获客</strong>
        <span>抖音</span>
        {account && (
          <Space className="lead-account-field" wrap>
            <UserRound size={17} aria-hidden="true" />
            <strong>{account.nickname}</strong>
            <Tag color={canOperate ? "green" : "default"}>
              {canOperate ? "已登录" : "登录状态待确认"}
            </Tag>
          </Space>
        )}
        {trial.data && <LeadTrialNotice trial={trial.data} />}
      </header>

      <nav className="lead-mobile-nav" aria-label="AI 获客子页面">
        {(["todo", "works", "review", "queue"] as const).map((a, i) => (
          <Link
            key={a}
            aria-current={a === area ? "page" : undefined}
            to={leadUrl(a, scope)}
          >
            {["我的待办", "作品与评论", "线索审核", "账号队列"][i]}
          </Link>
        ))}
      </nav>
      {logged.error && (
        <Alert
          showIcon
          type="warning"
          title="读取本机登录状态失败"
          description={logged.error.message}
          action={<Button onClick={() => logged.refetch()}>重试</Button>}
        />
      )}
      {logged.isPending ? (
        <Skeleton active />
      ) : !account ? (
        <>
          <h1>{title}</h1>
          {!logged.isError && (
            <Empty
              className="lead-account-empty"
              description="当前平台暂无已登录的账号"
            >
              <Link to="/settings/platforms">前往平台账号</Link>
            </Empty>
          )}
        </>
      ) : (
        <div key={platform + account.id}>
          {area === "works" ? (
            <Works
              {...scope}
              accountName={account.nickname}
              canOperate={canOperate}
            />
          ) : area === "review" ? (
            <Review {...scope} canOperate={canOperate} />
          ) : area === "queue" ? (
            <AccountQueue {...scope} accountName={account.nickname} />
          ) : (
            <Todo {...scope} canOperate={canOperate} />
          )}
        </div>
      )}
    </section>
  );
}
