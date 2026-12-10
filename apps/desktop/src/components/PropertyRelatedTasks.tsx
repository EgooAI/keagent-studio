import { Empty, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Clapperboard } from "lucide-react";
import { Link } from "react-router-dom";
import { isLive } from "@keagent/api-client";
import { statusLabels, type ProductionTask } from "@keagent/shared-types";
import { formatDate, StatusTag } from "./common";
import { factoryRequest, type FactoryList } from "./factoryClient";
import { FactoryPhaseTag } from "./FactoryResult";
import "./property-related-tasks.css";

export function PropertyRelatedTasks({
  propertyId,
  tasks,
}: {
  propertyId: string;
  tasks: ProductionTask[];
}) {
  const useDesktopLive = isLive && !!window.desktop;
  const liveQuery = useQuery({
    queryKey: ["property-related-tasks", propertyId],
    queryFn: () => factoryRequest<FactoryList>("list", { page: 1 }),
    enabled: useDesktopLive,
    retry: false,
  });

  if (useDesktopLive) {
    const rows = (liveQuery.data?.rows ?? []).filter(
      (row) => row.propertyId === propertyId,
    );
    return (
      <section
        className="panel property-related-tasks"
        aria-labelledby="related-tasks-title"
      >
        <h2 id="related-tasks-title">关联制作任务</h2>
        {liveQuery.isPending ? (
          <div style={{ padding: "24px 0", textAlign: "center" }}>
            <Spin />
          </div>
        ) : rows.length ? (
          <table aria-labelledby="related-tasks-title">
            <thead>
              <tr>
                <th scope="col">成片风格</th>
                <th scope="col">创建时间</th>
                <th scope="col">状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const createdAt = formatDate(row.createdAt);
                const target =
                  row.artifactId &&
                  (row.phase === "done" || row.phase === "archived")
                    ? `/publish/${row.artifactId}`
                    : `/studio?taskId=${encodeURIComponent(row.id)}&from=publish${row.phase === "review" ? "&review=1" : ""}`;
                return (
                  <tr key={row.id}>
                    <td>
                      <span className="related-task-mode">
                        <span className="related-task-icon">
                          <Clapperboard size={20} aria-hidden="true" />
                        </span>
                        {row.templateName}
                      </span>
                    </td>
                    <td>
                      <time dateTime={row.createdAt}>{createdAt}</time>
                    </td>
                    <td>
                      <FactoryPhaseTag phase={row.phase} />
                    </td>
                    <td>
                      <Link
                        className="related-task"
                        to={target}
                        aria-label={`查看任务：${row.templateName}，${createdAt}`}
                      >
                        {row.phase === "done" || row.phase === "archived"
                          ? "查看成片"
                          : row.phase === "review"
                            ? "去审阅文稿"
                            : "查看任务"}{" "}
                        <ArrowUpRight size={15} aria-hidden="true" />
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="这套房源还没有制作任务"
          />
        )}
      </section>
    );
  }

  return (
    <section
      className="panel property-related-tasks"
      aria-labelledby="related-tasks-title"
    >
      <h2 id="related-tasks-title">关联生成任务</h2>
      {tasks.length ? (
        <table aria-labelledby="related-tasks-title">
          <thead>
            <tr>
              <th scope="col">视频模式</th>
              <th scope="col">创建时间</th>
              <th scope="col">状态</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((task) => {
              const mode =
                task.configSnapshot.videoMode === "avatar"
                  ? "经纪人露脸"
                  : "纯口播";
              const createdAt = formatDate(task.createdAt);
              return (
                <tr key={task.id}>
                  <td>
                    <span className="related-task-mode">
                      <span className="related-task-icon">
                        <Clapperboard size={20} aria-hidden="true" />
                      </span>
                      {mode}
                    </span>
                  </td>
                  <td>
                    <time dateTime={task.createdAt}>{createdAt}</time>
                  </td>
                  <td>
                    <StatusTag
                      status={task.status}
                      label={statusLabels[task.status]}
                    />
                  </td>
                  <td>
                    <Link
                      className="related-task"
                      to={`/studio/tasks/${task.id}`}
                      aria-label={`查看任务：${mode}，${createdAt}`}
                    >
                      查看任务 <ArrowUpRight size={15} aria-hidden="true" />
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="还没有生成任务"
        />
      )}
    </section>
  );
}
