import { expect, it } from "vitest";
import { createInitialWorkspace } from "../../../../packages/api-client/src/fixtures";
import { productionResults, theaterProgress } from "./productionResults";

it("新修订未完成时仍可访问旧成片，并分开显示各修订", () => {
  const task = createInitialWorkspace().tasks[0];
  const old = {
    revision: task.productionRevision,
    scriptRevision: task.scriptRevision,
    script: task.script,
    videoUrl: task.videoUrl,
    coverUrl: task.coverUrl,
  };
  task.history = [old];
  task.productionRevision = 2;
  task.status = "awaiting_review";
  delete task.videoUrl;
  expect(
    productionResults(task).map((result) => result.productionRevision),
  ).toEqual([1]);
  expect(productionResults(task)[0].script).toBe(old.script);
  task.status = "succeeded";
  task.videoUrl = "/media/new.mp4";
  expect(
    productionResults(task).map((result) => result.productionRevision),
  ).toEqual([2, 1]);
});

it("keeps render theater progress monotonic across pending, preparing, queued, running, archiving, and done phases", () => {
  expect(theaterProgress({ phase: "pending", progress: 0 })).toBe(5);
  expect(theaterProgress({ phase: "preparing", progress: 0 })).toBe(15);
  expect(theaterProgress({ phase: "queued", progress: 0 })).toBe(20);
  expect(theaterProgress({ phase: "running", progress: 0 })).toBe(25);
  expect(theaterProgress({ phase: "running", progress: Number.NaN })).toBe(25);
  expect(theaterProgress({ phase: "running", progress: 54 })).toBe(54);
  expect(theaterProgress({ phase: "running", progress: 100 })).toBe(96);
  expect(theaterProgress({ phase: "archiving", progress: 100 })).toBe(98);
  expect(theaterProgress({ phase: "done", progress: 100 })).toBe(100);
});
