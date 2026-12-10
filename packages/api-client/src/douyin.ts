import { ServiceRequestError, serviceRequest } from "./transport";
import type {
  DouyinAccount,
  PublishPlatform,
  CommentObservation,
  DouyinDesktopState,
  DouyinPublishInput,
  DouyinPublishRecord,
  DouyinPublishStartResult,
  DouyinWorkspace,
  DouyinWorkspaceStatus,
  ArtifactReviewState,
  DouyinBatchInput,
  DouyinQueue,
} from "@keagent/shared-types";
declare global {
  interface Window {
    /* Publishing is a bounded preload capability, never a generic Electron bridge. */
  }
}
interface Envelope<T> {
  ok: boolean;
  data: T;
  error?: { message: string; code?: string; status: number };
}
function unwrap<T>(reply: Envelope<T>): T {
  if (!reply.ok)
    throw new ServiceRequestError(
      reply.error?.message || "平台操作失败",
      reply.error?.status || 0,
      reply.error?.code,
    );
  return reply.data;
}
export async function desktopCloud<T>(
  service: "douyin" | "collection",
  operation: string,
  input: unknown = {},
): Promise<T> {
  if (window.desktop?.request)
    return unwrap(
      (await window.desktop.request(`${service}.cloud`, [
        operation,
        input,
      ])) as Envelope<T>,
    );
  return serviceRequest<T>(`/v1/${service}/${operation}`, input);
}
function cloud<T>(operation: string, input?: unknown) {
  return desktopCloud<T>("douyin", operation, input);
}
export async function douyinDesktop<T>(
  method: string,
  input: unknown = {},
): Promise<T> {
  if (!window.desktop?.publishing)
    throw new ServiceRequestError(
      "请使用桌面客户端执行此操作",
      409,
      "DESKTOP_REQUIRED",
    );
  return unwrap(
    (await window.desktop.publishing.request(method, input)) as Envelope<T>,
  );
}
export const douyinApi = {
  publishQuota: (accountId: string) =>
    cloud<{ limit: number; retryAt?: number }>("records/quota", { accountId }),
  observe: (accountId: string, url: string, screenshotOnIssue = false) =>
    douyinDesktop<CommentObservation>("observation.start", {
      accountId,
      url,
      screenshotOnIssue,
    }),
  observations: () => douyinDesktop<CommentObservation[]>("observation.list"),
  cancelObservation: (id: string) =>
    douyinDesktop<null>("observation.cancel", { id }),
  observationScreenshot: (id: string) =>
    douyinDesktop<string>("observation.screenshot", { id }),
  accounts: async () => {
    const { items } = await cloud<{ items: DouyinAccount[] }>("accounts/list");
    return {
      items: items.filter((account) =>
        ["douyin", "channels"].includes(account.platform ?? "douyin"),
      ),
    };
  },
  workspace: (input: {
    platform?: PublishPlatform;
    search?: string;
    review?: ArtifactReviewState;
    status?: DouyinWorkspaceStatus;
    offset: number;
    limit: number;
  }) => cloud<DouyinWorkspace>("workspace", input),
  records: (
    artifactId = "",
    offset = 0,
    platform?: PublishPlatform,
    limit = 20,
  ) =>
    cloud<{ items: DouyinPublishRecord[]; total: number }>("records/list", {
      artifactId,
      platform,
      offset,
      limit,
    }),
  record: (id: string) => cloud<DouyinPublishRecord>("records/get", { id }),
  reconcile: (
    id: string,
    published: boolean,
    url?: string,
    correctAccepted = false,
  ) =>
    cloud<DouyinPublishRecord>("records/reconcile", {
      id,
      published,
      ...(url ? { url } : {}),
      ...(correctAccepted && { correctAccepted: true }),
    }),
  state: () => douyinDesktop<DouyinDesktopState>("state"),
  start: (input: DouyinPublishInput) =>
    douyinDesktop<DouyinPublishStartResult>("publish.start", input),
  batch: (input: DouyinBatchInput) =>
    douyinDesktop<DouyinQueue>("publish.batch", input),
  queue: (
    action:
      | "pause"
      | "resume"
      | "resume-message"
      | "cancel"
      | "repair"
      | "return-to-todo"
      | "defer-review"
      | "defer-all-review"
      | "clear-interrupted"
      | "confirm-sent"
      | "confirm-failed",
    id?: string,
  ) => douyinDesktop<DouyinQueue>("publish.queue", { action, id }),
};
