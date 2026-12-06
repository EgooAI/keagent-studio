import { setTimeout as delay } from "node:timers/promises";
import type { DouyinMessageStep } from "@keagent/shared-types";
import { PublishingError } from "../publishing/core";
import {
  isNavigationEvaluationError,
  type OpenCliPage,
} from "../publishing/runtime/browser/opencli-page";
import { conversation } from "./message-conversation";
const douyinProfile = /^https:\/\/www\.douyin\.com\/user\/[\w-]{1,256}$/;

export interface MessageInput {
  platform: "douyin";
  accountId: string;
  profileUrl: string;
  recipientName: string;
  text: string;
  requestKey: string;
  source?: { workId: string; commentId: string };
}

export interface MessageExecutionSteps {
  start(step: DouyinMessageStep): void;
  complete(): void;
}

const MESSAGE_STEP_INTERVAL_MS = 2000;
const MESSAGE_RECEIPT_INTERVAL_MS = 3000;

export function validateMessage(input: MessageInput) {
  if (
    !input ||
    input.platform !== "douyin" ||
    !/^[a-f0-9]{32}$/.test(input.accountId) ||
    !/^(?:[a-f0-9]{32}|[a-f0-9-]{36})$/i.test(input.requestKey) ||
    typeof input.profileUrl !== "string" ||
    !douyinProfile.test(input.profileUrl) ||
    typeof input.recipientName !== "string" ||
    input.recipientName.length > 256 ||
    typeof input.text !== "string" ||
    !input.text.trim() ||
    Array.from(input.text).length > 320
  )
    throw new PublishingError(
      "INVALID_INPUT",
      "私信的账号、收件人、正文或请求编号无效",
      422,
    );
}

function messageChat(
  page: OpenCliPage,
  url: URL,
  text: string,
  clock: { freshSince: number; submittedAt: number },
  signal: AbortSignal,
) {
  let afterProfileClick = false;
  const target = url.href;
  const script = (action: Parameters<typeof conversation>[0]) =>
    "(" +
    conversation.toString() +
    ")(" +
    [
      action,
      url.href,
      text,
      clock.freshSince,
      afterProfileClick,
      clock.submittedAt,
    ]
      .map((v) => JSON.stringify(v))
      .join(",") +
    ")";
  const run = async (action: Parameters<typeof conversation>[0]) => {
    signal.throwIfAborted();
    const navigating = action === "open";
    const startedAt =
      action === "open" ? new URL(page.getUrl() || "about:blank") : undefined;
    let state: ReturnType<typeof conversation>;
    try {
      state = await page.inspectDocument<ReturnType<typeof conversation>>(
        script(action),
        navigating,
      );
    } catch (error) {
      // Navigation may destroy the document that handled the click. Never replay that click.
      if (
        (!navigating &&
          action !== "inspect" &&
          action !== "history" &&
          action !== "receipt") ||
        !isNavigationEvaluationError(error)
      )
        throw error;
      // A new same-origin chat page or popup can replace the target document during its click.
      const arrived = new URL(page.getUrl() || "about:blank");
      const enteredChat =
        startedAt?.origin === url.origin &&
        startedAt.pathname.replace(/\/$/, "") === url.pathname &&
        arrived.origin === url.origin &&
        (page.inMessagePopup ||
          /^\/(?:chat|im|message)\/[^/]/.test(arrived.pathname));
      return {
        ready: enteredChat,
        reason: "loading",
        count: 0,
        messages: [] as string[],
        delivered: 0,
        historyReady: false,
        endRow: "",
        previousRow: "",
        newestFirst: false,
        newestOwn: "",
        stackMatchCount: 0,
        stackChat: false,
        stackEmpty: false,
        firstOwn: "",
        stackPreviewMatches: false,
        stackPreviewConflict: false,
        stackListReady: false,
        stackBlank: false,
        firstOwnTimeMatches: false,
        draftCleared: false,
        draftStillPresent: false,
        receiptTexts: [] as string[],
      };
    }
    if (state.reason === "restricted")
      throw new PublishingError(
        action === "submit" ? "DM_NOT_DISPATCHED" : "DM_CONTACT_RESTRICTED",
        "平台提示当前无法向这位用户发送私信。请在平台查看联系限制。",
      );
    if (state.reason === "login")
      throw new PublishingError(
        action === "submit" ? "DM_NOT_DISPATCHED" : "LOGIN_REQUIRED",
        "平台要求登录或验证，请在 温度家的「平台账号」页处理。",
      );
    return state;
  };
  async function openChat(read: "inspect" | "history" = "inspect") {
    afterProfileClick = false;
    await page.goto(target);
    let retried = false;
    let sawChatSurface = false;
    let lastReason = "";
    let idleChecks = 0;
    let remaining = 48;
    while (remaining-- > 0) {
      const state = await run(afterProfileClick ? read : "open");
      lastReason = state.reason;
      if (
        afterProfileClick &&
        lastReason !== "profile-idle" &&
        lastReason !== "loading"
      )
        sawChatSurface = true;
      if (
        (state.reason === "origin" &&
          !["", "about:blank"].includes(page.getUrl())) ||
        state.reason === "wrong-profile" ||
        (!afterProfileClick && state.reason === "recipient")
      )
        throw new PublishingError(
          "DM_ENTRY_MISSING",
          "平台打开的页面与评论者主页不符，未进入私信。",
        );
      if (state.ready) {
        if (afterProfileClick) return;
        afterProfileClick = true;
      }
      idleChecks = state.reason === "profile-idle" ? idleChecks + 1 : 0;
      if (
        idleChecks >= 24 &&
        !retried &&
        !sawChatSurface &&
        !page.inMessagePopup &&
        !clock.submittedAt &&
        read === "inspect"
      ) {
        // Only reopen the target profile before drafting, with no chat surface on screen.
        retried = true;
        afterProfileClick = false;
        idleChecks = 0;
        await page.goto(target);
        remaining = 48;
      }
      await delay(250, undefined, { signal });
    }
    if (afterProfileClick && lastReason === "recipient")
      throw new PublishingError(
        "DM_RECIPIENT_UNVERIFIED",
        "页面同时出现多个聊天输入框，无法确认收件人。",
      );
    throw afterProfileClick
      ? new PublishingError(
          "DM_EDITOR_MISSING",
          lastReason === "profile-idle"
            ? "已点击收件人主页的私信入口，等待后仍未出现聊天面板。"
            : "已点击私信入口，但未能核对此次会话的输入框。",
        )
      : new PublishingError(
          "DM_ENTRY_MISSING",
          "在收件人主页没有找到可用的私信入口。",
        );
  }
  return { script, run, openChat };
}

export async function verifyExistingSocialMessage(
  page: OpenCliPage,
  input: {
    profileUrl: string;
    submittedAt: number;
    matchesText: (body: string) => boolean;
  },
  signal: AbortSignal,
): Promise<boolean> {
  if (
    !douyinProfile.test(input.profileUrl) ||
    !Number.isSafeInteger(input.submittedAt) ||
    input.submittedAt <= 0 ||
    input.submittedAt > Date.now()
  )
    return false;
  const clock = { freshSince: 0, submittedAt: input.submittedAt };
  const { run, openChat } = messageChat(
    page,
    new URL(input.profileUrl),
    "",
    clock,
    signal,
  );
  await openChat("history");
  let previousMatch = "";
  for (let i = 0; i < 20; i++) {
    const snapshot = await run("receipt");
    const matches = snapshot.receiptTexts.filter(input.matchesText);
    const match = matches.length === 1 ? matches[0] : "";
    if (match && match === previousMatch) return true;
    previousMatch = match;
    await delay(300, undefined, { signal });
  }
  return false;
}

export async function sendSocialMessage(
  page: OpenCliPage,
  input: MessageInput,
  signal: AbortSignal,
  beforeSubmit: () => Promise<void>,
  steps?: MessageExecutionSteps,
) {
  validateMessage(input);
  const url = new URL(input.profileUrl);
  const clock = { freshSince: 0, submittedAt: 0 };
  const { script, run, openChat } = messageChat(
    page,
    url,
    input.text,
    clock,
    signal,
  );
  async function startStep(step: DouyinMessageStep) {
    const interval =
      step === "verify_conversation"
        ? MESSAGE_RECEIPT_INTERVAL_MS
        : MESSAGE_STEP_INTERVAL_MS;
    await delay(interval, undefined, { signal });
    steps?.start(step);
  }
  await startStep("open_conversation");
  await openChat();
  let baseline = await run("focus");
  const blankList = (state: Awaited<ReturnType<typeof run>>) =>
    state.stackBlank &&
    state.stackListReady &&
    !state.stackPreviewMatches &&
    !state.stackPreviewConflict;
  let blankSince = 0;
  let stableBlank = false;
  for (
    let i = 0;
    i < 8 && baseline.stackChat && !baseline.endRow && !baseline.stackEmpty;
    i++
  ) {
    if (blankList(baseline)) {
      if (!blankSince) blankSince = Date.now();
      if (Date.now() - blankSince >= 800) {
        stableBlank = true;
        break;
      }
    } else blankSince = 0;
    await delay(250, undefined, { signal });
    baseline = await run("inspect");
  }
  if (!baseline.ready)
    throw new PublishingError(
      "DM_EDITOR_MISSING",
      "刚打开的私信窗口已切换，未输入正文。",
    );
  steps?.complete();
  await startStep("fill_message");
  await page.replaceText(
    input.text,
    'textarea,input[type=text],[contenteditable=true],[contenteditable="plaintext-only"]',
    {
      origin: url.origin,
      signal,
      stillReady: script("focused") + ".ready",
    },
  );
  let draft = await run("draft");
  for (let attempt = 0; !draft.ready && attempt < 6; attempt++) {
    await delay(250, undefined, { signal });
    draft = await run("draft");
  }
  if (!draft.ready)
    throw new PublishingError(
      "DM_DRAFT_UNCONFIRMED",
      "未能在目标会话的输入框中核实私信正文，已停止发送。",
    );
  steps?.complete();
  await startStep("trigger_send");
  await beforeSubmit();
  clock.submittedAt = Date.now();
  const submission = await run("submit");
  const enter =
    !submission.ready && submission.reason === "enter"
      ? await page.pressMessageEnter(
          url.origin,
          signal,
          script("enter") + ".ready",
        )
      : false;
  if (!submission.ready && !enter)
    throw new PublishingError(
      "DM_NOT_DISPATCHED",
      "目标会话内没有可用的发送按钮，或草稿已改变",
    );
  // A stable empty timeline or its last known row anchors the independent history read.
  const stackUnchanged =
    baseline.stackChat &&
    submission.stackChat &&
    baseline.endRow === submission.endRow &&
    baseline.stackMatchCount === submission.stackMatchCount;
  const knownEmpty =
    baseline.stackEmpty && (submission.stackEmpty || submission.stackBlank);
  const weakEmpty = stableBlank && blankList(submission);
  type Snapshot = Awaited<ReturnType<typeof run>>;
  function newStackRow(state: Snapshot) {
    if (
      !stackUnchanged ||
      !state.ready ||
      !state.newestOwn ||
      state.stackMatchCount <= baseline.stackMatchCount
    )
      return "";
    if (
      baseline.endRow &&
      state.previousRow === baseline.endRow &&
      (!state.newestFirst || state.endRow !== baseline.endRow)
    )
      return state.newestOwn;
    return knownEmpty ? state.firstOwn : "";
  }
  function firstAfterBlank(state: Snapshot) {
    return stackUnchanged &&
      weakEmpty &&
      state.ready &&
      !state.stackPreviewConflict
      ? state.firstOwn
      : "";
  }
  const submittedIds = new Set<string>();
  let shownDelivered = false,
    firstShown = "",
    draftStillPresent = false;
  if (!baseline.historyReady) clock.freshSince = clock.submittedAt;
  const previousCount = baseline.historyReady ? baseline.count : 0;
  const previousDelivered = baseline.historyReady ? baseline.delivered : 0;
  const historyAction = "history";
  for (let i = 0; i < 20; i++) {
    const shown = await run(historyAction);
    draftStillPresent = shown.draftStillPresent;
    if (newStackRow(shown)) break;
    if (shown.draftCleared && shown.firstOwnTimeMatches)
      firstShown = firstAfterBlank(shown);
    if (firstShown) break;
    if (shown.count > previousCount) {
      for (const id of shown.messages)
        if (!baseline.messages.includes(id)) submittedIds.add(id);
      shownDelivered = shown.delivered > previousDelivered;
      if (submittedIds.size || shownDelivered) break;
    }
    await delay(250, undefined, { signal });
  }
  steps?.complete();
  await startStep("verify_conversation");
  let confirmed = false,
    reopened = false;
  for (let attempt = 0; attempt < 2 && !confirmed; attempt++) {
    try {
      await openChat(historyAction);
      reopened = true;
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof PublishingError &&
        ["LOGIN_REQUIRED", "DM_CONTACT_RESTRICTED"].includes(error.code)
      )
        break;
      continue;
    }
    for (let i = 0; i < 20; i++) {
      const result = await run(historyAction);
      const newId = result.messages.some((id) => submittedIds.has(id));
      if (
        newStackRow(result) ||
        (firstShown && firstAfterBlank(result) === firstShown) ||
        (result.ready &&
          result.count > previousCount &&
          (newId || (shownDelivered && result.delivered > previousDelivered)))
      ) {
        confirmed = true;
        break;
      }
      await delay(300, undefined, { signal });
    }
  }
  if (confirmed) return;
  if (enter === "unobserved")
    throw new PublishingError(
      "DM_OUTCOME_UNKNOWN",
      "无法确认这条私信是否已发出，请打开抖音聊天记录核对，系统不会自动重发。",
    );
  if (draftStillPresent)
    throw new PublishingError(
      "DM_OUTCOME_UNKNOWN",
      "私信似乎尚未发出（输入框仍保留草稿），请打开抖音聊天记录核对，系统不会自动重发。",
    );
  if (!reopened)
    throw new PublishingError(
      "DM_OUTCOME_UNKNOWN",
      "无法确认私信是否已发出，请打开抖音聊天记录核对，系统不会自动重发。",
    );
  throw new PublishingError(
    "DM_OUTCOME_UNKNOWN",
    "无法确认私信是否已发出，请打开抖音聊天记录核对，系统不会自动重发。",
  );
}
