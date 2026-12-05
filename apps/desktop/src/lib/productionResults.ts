import type { ProductionTask } from "@keagent/shared-types";

export function productionResults(task: ProductionTask): ProductionTask[] {
  const results = new Map<number, ProductionTask>();
  for (const history of task.history ?? []) {
    if (history.videoUrl)
      results.set(history.revision, {
        ...task,
        productionRevision: history.revision,
        scriptRevision: history.scriptRevision ?? 0,
        script: history.script,
        videoUrl: history.videoUrl,
        coverUrl: history.coverUrl,
        status: "succeeded",
        progress: 100,
      });
  }
  if (task.status === "succeeded" && task.videoUrl)
    results.set(task.productionRevision, task);
  return [...results.values()].sort(
    (a, b) => b.productionRevision - a.productionRevision,
  );
}

export function theaterProgress(row: {
  phase: string;
  progress?: number;
}): number {
  if (row.phase === "pending") return 10;
  if (row.phase === "preparing") return 25;
  if (row.phase === "queued") return 8;
  if (row.phase === "archiving") return 98;
  if (row.phase === "done" || row.phase === "archived") return 100;
  const raw = Number.isFinite(row.progress)
    ? Math.max(0, Math.min(100, Math.round(row.progress!)))
    : 0;
  return Math.max(10, Math.min(96, raw));
}
