import { App, Alert, Button, Input, Table, Tabs } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Coins, Gift, RefreshCw } from "lucide-react";
import { authRequest, ServiceRequestError } from "@keagent/api-client";
import {
  creditOpLabels,
  creditSummaryQuery,
  type CreditSummary,
} from "../lib/creditSummary";
import CreditUsage from "./CreditUsage";
import { CreditActivity } from "./CreditActivity";
import CreditPackOffers from "./CreditPackOffers";

const ledgerLabels: Record<string, string> = {
  grant: "发放",
  redeem: "兑换",
  hold: "预扣",
  capture: "实扣",
  release: "退回",
  adjust: "调整",
  expire: "过期",
};

const sourceLabels: Record<string, string> = {
  account_open_grant: "开号赠送",
  referral_grant: "转介绍奖励",
  topup_order: "账号充值",
};

export function CreditsPanel() {
  const [params] = useSearchParams();
  if (params.get("taskId") || params.get("batchId")) return <CreditActivity />;
  return <CreditWallet />;
}

function CreditWallet() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [detailTab, setDetailTab] = useState<"activity" | "ledger">("activity");
  const summary = useQuery(creditSummaryQuery);

  async function refreshAll() {
    setRefreshingAll(true);
    try {
      await Promise.all([
        summary.refetch(),
        queryClient.invalidateQueries({ queryKey: ["credits-usage"] }),
        queryClient.invalidateQueries({ queryKey: ["credit-activity"] }),
      ]);
    } finally {
      setRefreshingAll(false);
    }
  }

  async function redeem() {
    const trimmed = code.trim();
    if (!trimmed) {
      message.warning("请输入兑换码");
      return;
    }
    setRedeeming(true);
    try {
      const result = await authRequest<{ amount: number }>("credits.redeem", [
        { code: trimmed },
      ]);
      message.success(`兑换成功，到账 ${result.amount} 积分`);
      setCode("");
      await queryClient.invalidateQueries({
        queryKey: creditSummaryQuery.queryKey,
      });
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : "兑换失败，请重试",
      );
    } finally {
      setRedeeming(false);
    }
  }

  const purchased = summary.data?.purchased;
  const granted = summary.data?.granted;

  const ledgerTable = (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>
        开始制作时会先预扣积分，制作完成后正式扣除；失败或取消会自动退回。
      </p>
      <Table
        size="small"
        rowKey="ledgerKey"
        tableLayout="fixed"
        dataSource={(summary.data?.ledger ?? []).map((entry, index) => ({
          ...entry,
          ledgerKey: `${entry.kind}-${entry.createdAt}-${index}`,
        }))}
        pagination={{ pageSize: 8, hideOnSinglePage: true }}
        scroll={{ x: 560 }}
        columns={[
          {
            title: "类型",
            dataIndex: "kind",
            width: 78,
            render: (kind: string) => ledgerLabels[kind] ?? kind,
          },
          {
            title: "余额变动",
            dataIndex: "amount",
            width: 82,
            render: (amount: number) => (
              <span style={{ color: amount >= 0 ? "#12b76a" : "#f04438" }}>
                {amount >= 0 ? `+${amount}` : amount}
              </span>
            ),
          },
          {
            title: "实际消耗",
            width: 82,
            render: (record: NonNullable<CreditSummary["ledger"]>[number]) =>
              record.kind === "capture" ? (record.metadata?.spent ?? "—") : "—",
          },
          {
            title: "说明",
            ellipsis: true,
            render: (record: NonNullable<CreditSummary["ledger"]>[number]) =>
              sourceLabels[record.metadata?.source || ""] ||
              record.metadata?.note ||
              creditOpLabels[record.op] ||
              record.op ||
              "—",
          },
          {
            title: "时间",
            dataIndex: "createdAt",
            width: 146,
            render: (createdAt: string) =>
              new Date(createdAt).toLocaleString("zh-CN", {
                timeZone: "Asia/Shanghai",
              }),
          },
        ]}
      />
      {summary.data && (summary.data.ledger?.length ?? 0) === 0 && (
        <p className="muted">
          暂无流水。积分不足时请联系管理员充值，或在上方输入兑换码兑换。
        </p>
      )}
    </div>
  );

  return (
    <>
      <header className="settings-section-head">
        <h2>我的积分</h2>
        <Button
          data-diag="ui.CreditsPanel.刷新"
          aria-label="刷新积分余额"
          icon={<RefreshCw size={16} />}
          onClick={() => void refreshAll()}
          loading={summary.isFetching || refreshingAll}
        >
          刷新
        </Button>
      </header>
      <p>
        每条视频制作完成后正式扣费，每成功发布到一个平台再扣一次。失败或取消且未生成成片的任务会自动退回预扣积分。
      </p>
      {summary.error && (
        <Alert
          type="error"
          showIcon
          title="无法读取积分余额"
          description={summary.error.message}
          style={{ marginBottom: 20 }}
        />
      )}
      <div className="settings-credit-balances" aria-busy={summary.isPending}>
        <div>
          <span>
            <Coins size={17} aria-hidden="true" />
            充值积分
          </span>
          <strong>
            {summary.data
              ? (purchased?.available ?? 0).toLocaleString("zh-CN")
              : "—"}
          </strong>
        </div>
        <div>
          <span>
            <Gift size={17} aria-hidden="true" />
            赠送积分
          </span>
          <strong>
            {summary.data
              ? (granted?.available ?? 0).toLocaleString("zh-CN")
              : "—"}
          </strong>
          {granted?.nextExpiry && (
            <small>
              {new Date(granted.nextExpiry).toLocaleDateString("zh-CN")} 过期
            </small>
          )}
        </div>
        {(purchased?.held ?? 0) + (granted?.held ?? 0) > 0 && (
          <div>
            <span>处理中</span>
            <strong>
              {((purchased?.held ?? 0) + (granted?.held ?? 0)).toLocaleString(
                "zh-CN",
              )}
            </strong>
          </div>
        )}
      </div>
      <CreditPackOffers />
      <div className="settings-redemption">
        <Input
          aria-label="兑换码"
          placeholder="输入兑换码"
          value={code}
          maxLength={64}
          onChange={(event) => setCode(event.target.value)}
          onPressEnter={() => void redeem()}
          allowClear
        />
        <Button
          data-diag="ui.CreditsPanel.兑换"
          type="primary"
          loading={redeeming}
          onClick={() => void redeem()}
        >
          兑换
        </Button>
      </div>
      <CreditUsage opLabels={creditOpLabels} />
      <Tabs
        style={{ marginTop: 12 }}
        activeKey={detailTab}
        onChange={(key) => setDetailTab(key as "activity" | "ledger")}
        items={[
          {
            key: "activity",
            label: "任务账单",
            children: <CreditActivity embedded />,
          },
          {
            key: "ledger",
            label: "原始积分流水",
            children: ledgerTable,
          },
        ]}
      />
    </>
  );
}

export function isInsufficientCredits(error: unknown): boolean {
  return (
    error instanceof ServiceRequestError &&
    error.code === "CREDITS_INSUFFICIENT"
  );
}
