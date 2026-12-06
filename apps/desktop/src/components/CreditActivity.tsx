import { Alert, Button, Space, Table, Tag } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { authRequest } from "@keagent/api-client";
import { factoryRequest, type FactoryDetail } from "./factoryClient";

interface CreditActivityItem {
  id: string;
  op: string;
  stage?: string;
  state: "held" | "captured" | "released";
  taskId?: string;
  batchId?: string;
  unit?: "request" | "kilo_char";
  quantity?: number;
  unitPrice?: number;
  characters?: number;
  priceVersion?: string;
  spent: number;
  held: number;
  released: number;
  releaseReason?: string;
  createdAt: string;
  settledAt?: string;
}

interface CreditActivityResponse {
  items: CreditActivityItem[];
  hasMore: boolean;
  totalSpent?: number;
  estimate?: { credits: number; version: string };
}

const stageLabels: Record<string, string> = {
  "script-narration": "房源资料整篇口播",
  "script-vision": "看图写文案",
  video_produce: "视频制作",
  video_publish: "平台发布",
  script: "AI 文案",
  tts: "云端配音",
  "opening-submit": "AI 开场视频",
  opening: "AI 开场视频",
  voice_clone: "声音复刻",
  image_expand: "AI 扩图（已下线）",
};

const reasonLabels: Record<string, string> = {
  operation_failed: "操作未完成",
  provider_rejected: "智能服务暂未受理请求",
  provider_cancelled: "智能服务已取消任务",
  manual: "管理员核对后退回",
  stale_hold: "预扣超过处理期限已退回",
  removed: "已移除音色",
  unused: "退回未使用的积分",
};

const stateLabels = { held: "预扣中", captured: "已实扣", released: "已退回" };
const stateColors = {
  held: "processing",
  captured: "success",
  released: "default",
};
const formatNumber = (value: number) => value.toLocaleString("zh-CN");
const formatVersion = (version: string) =>
  version === "default" ? "默认价目" : `价目 ${version}`;

export function CreditActivity() {
  const [params] = useSearchParams();
  const taskId = params.get("taskId") || undefined;
  const batchId = params.get("batchId") || undefined;
  return (
    <ActivityList
      key={`${taskId ?? ""}|${batchId ?? ""}`}
      taskId={taskId}
      batchId={batchId}
    />
  );
}

function ActivityList({
  taskId,
  batchId,
}: {
  taskId?: string;
  batchId?: string;
}) {
  const [page, setPage] = useState(1);
  const activity = useQuery({
    queryKey: ["credit-activity", taskId, batchId, page],
    queryFn: () =>
      authRequest<CreditActivityResponse>("credits.activity", [
        { taskId, batchId, page },
      ]),
    retry: false,
  });
  const data = activity.data;
  // A remake can reuse all audio and reach archiving without an AI usage entry.
  const localTask = useQuery({
    queryKey: ["factory-detail", taskId],
    queryFn: () => factoryRequest<FactoryDetail>("detail", { id: taskId }),
    enabled:
      !!window.desktop && !!taskId && activity.isSuccess && !data?.estimate,
    retry: false,
  });
  const localEstimate = taskId ? localTask.data?.billingEstimate : undefined;
  const estimate =
    data?.estimate ??
    (localEstimate && {
      credits: localEstimate.estimatedCredits,
      version: localEstimate.estimateVersion,
    });
  return (
    <section aria-label="任务账单" className="settings-credit-usage">
      <header className="settings-section-head">
        <h3>
          {taskId ? "视频任务账单" : batchId ? "视频批次账单" : "任务账单"}
        </h3>
        <Button
          data-diag="ui.CreditActivity.刷新"
          aria-label="刷新任务账单"
          loading={activity.isFetching}
          onClick={() => void activity.refetch()}
        >
          刷新
        </Button>
      </header>
      {(taskId || batchId) && (
        <Space wrap>
          <Link to="/settings/credits">全部积分</Link>
          {!!window.desktop && (
            <Link
              to={
                taskId
                  ? `/studio?${new URLSearchParams({ taskId, from: "publish", ...(batchId ? { batchId } : {}) })}`
                  : `/publish?${new URLSearchParams({ tab: "production", ...(batchId ? { batchId } : {}) })}`
              }
            >
              {taskId ? "查看视频任务" : "查看批次任务"}
            </Link>
          )}
        </Space>
      )}
      {data?.totalSpent !== undefined && (
        <p>
          当前已结算 {formatNumber(data.totalSpent)} 积分
          {estimate && (
            <>
              {" "}
              · 制作预估 {formatNumber(estimate.credits)} 积分（
              {formatVersion(estimate.version)}）
            </>
          )}
        </p>
      )}
      {activity.isError ? (
        <Alert
          type="error"
          showIcon
          title="任务账单加载失败"
          description={activity.error.message}
          action={
            <Button
              data-diag="ui.CreditActivity.重试"
              onClick={() => void activity.refetch()}
            >
              重试
            </Button>
          }
        />
      ) : (
        <Table<CreditActivityItem>
          size="small"
          rowKey="id"
          tableLayout="fixed"
          dataSource={data?.items ?? []}
          loading={activity.isPending}
          pagination={false}
          locale={{ emptyText: "暂无账单记录" }}
          scroll={{ x: 640 }}
          columns={[
            {
              title: "计费阶段",
              key: "stage",
              width: 124,
              render: (_, item) => (
                <Space vertical size={2}>
                  <span>{stageLabels[item.stage ?? item.op] ?? item.op}</span>
                  {item.taskId && !taskId && (
                    <Link
                      to={`/settings/credits?${new URLSearchParams({ taskId: item.taskId })}`}
                    >
                      查看对应视频任务
                    </Link>
                  )}
                  {item.batchId && !batchId && (
                    <Link
                      to={`/settings/credits?${new URLSearchParams({ batchId: item.batchId })}`}
                    >
                      查看所属批次
                    </Link>
                  )}
                </Space>
              ),
            },
            {
              title: "计费用量",
              key: "quantity",
              render: (_, item) => {
                if (item.quantity === undefined) return "—";
                if (item.unit !== "kilo_char")
                  return `${formatNumber(item.quantity)} 次`;
                return item.characters === undefined
                  ? `按 ${formatNumber(item.quantity)} 千字计费`
                  : `${formatNumber(item.characters)} 字 · 按 ${formatNumber(item.quantity)} 千字计费`;
              },
            },
            {
              title: "结算价目",
              key: "price",
              width: 124,
              render: (_, item) => (
                <Space vertical size={2}>
                  {item.unitPrice !== undefined && (
                    <span>
                      {formatNumber(item.unitPrice)} 积分 /{" "}
                      {item.unit === "kilo_char" ? "千字" : "次"}
                    </span>
                  )}
                  <span className="muted">
                    {item.priceVersion ? formatVersion(item.priceVersion) : "—"}
                  </span>
                </Space>
              ),
            },
            {
              title: "积分结算",
              key: "settlement",
              width: 136,
              render: (_, item) => (
                <Space vertical size={2}>
                  <Tag color={stateColors[item.state]}>
                    {stateLabels[item.state]}
                  </Tag>
                  {item.held > 0 && (
                    <span>冻结 {formatNumber(item.held)} 积分</span>
                  )}
                  {item.state === "captured" && (
                    <span>消耗 {formatNumber(item.spent)} 积分</span>
                  )}
                  {item.released > 0 && (
                    <span>
                      退回 {formatNumber(item.released)} 积分 ·{" "}
                      {reasonLabels[item.releaseReason ?? ""] ?? "原因未记录"}
                    </span>
                  )}
                </Space>
              ),
            },
            {
              title: "时间（北京时间）",
              key: "time",
              width: 140,
              render: (_, item) =>
                new Date(item.settledAt || item.createdAt).toLocaleString(
                  "zh-CN",
                  {
                    timeZone: "Asia/Shanghai",
                  },
                ),
            },
          ]}
        />
      )}
      {(page > 1 || data?.hasMore) && (
        <Space style={{ marginTop: 12 }}>
          <Button
            data-diag="ui.CreditActivity.上一页"
            disabled={page === 1 || activity.isFetching}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </Button>
          <span>第 {page} 页</span>
          <Button
            data-diag="ui.CreditActivity.下一页"
            disabled={!data?.hasMore || activity.isFetching}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </Space>
      )}
    </section>
  );
}
