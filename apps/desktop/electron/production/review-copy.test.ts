import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { scriptChanged, reuseReview } = require("./review-copy.cjs");

function makeFrameCraftItem({
  id = "fc-1",
  videoMode = "voiceover",
  openingVideo,
  copyPart = "builtin.copy-tour",
  copyPlan = { min_chars: 80, max_chars: 120 },
  framecraftCopy,
}: {
  id?: string;
  videoMode?: "avatar" | "voiceover";
  openingVideo?: string;
  copyPart?: string;
  copyPlan?: Record<string, unknown>;
  framecraftCopy?: Record<string, string>;
}) {
  return {
    property: { id: "p-1", title: "中海寰宇天下", community: "中海寰宇天下" },
    setup: { pacePreset: "match" },
    scenes: [{ id: "s1", room: "客厅", yaw: 0, pitch: 0, direction: 1 }],
    segments: [
      {
        id: "narration",
        sceneId: "s1",
        kind: "narration",
        text: "刚才说的那套大房子，就是中海寰宇天下这套。",
      },
    ],
    revision: 1,
    templateVersion: "1.0.0",
    templateSnapshot: {
      id,
      engine: "framecraft",
      framecraftPackageId: id,
      schema: {
        parts: { copy: copyPart },
        copy_plan: copyPlan,
      },
      production: {
        config: { videoMode, rate: 1 },
      },
    },
    config: {
      templateId: id,
      framecraftPackageId: id,
      language: "zh-CN",
      videoMode,
      ...(openingVideo ? { openingVideo } : {}),
      ...(framecraftCopy ? { framecraftCopy } : {}),
      design: "short-tour",
      coverTitle: "中海寰宇天下\n四室两厅",
      voice: "v1",
      ttsProvider: "bailian",
      rate: 1,
    },
  };
}

describe("FrameCraft review-copy template switching", () => {
  it("keeps the reviewed voice volume unless the next template specifies one", () => {
    const draft = makeFrameCraftItem({});
    Object.assign(draft.config, { voiceVolume: 0 });
    const next = makeFrameCraftItem({});
    const workflow = { scenes: (_owner: string, scenes: unknown[]) => scenes };
    const reuse = () => reuseReview(workflow, "owner-1", draft, draft, next, {});
    expect(reuse().config.voiceVolume).toBe(0);
    Object.assign(next.config, { voiceVolume: 160 });
    expect(reuse().config.voiceVolume).toBe(160);
  });

  it("detects scriptChanged when switching between avatar opening and pure voiceover FrameCraft templates", () => {
    const avatarDraft = makeFrameCraftItem({
      id: "fc-avatar",
      videoMode: "avatar",
      openingVideo: "a".repeat(64),
    });
    const voiceoverNext = makeFrameCraftItem({
      id: "fc-voice",
      videoMode: "voiceover",
    });

    expect(scriptChanged(avatarDraft, voiceoverNext)).toBe(true);
    expect(scriptChanged(voiceoverNext, avatarDraft)).toBe(true);
  });

  it("does not trigger scriptChanged when only switching visual style with identical mode and copy plan", () => {
    const voice1 = makeFrameCraftItem({
      id: "fc-voice-1",
      videoMode: "voiceover",
      copyPart: "builtin.copy-tour",
    });
    const voice2 = makeFrameCraftItem({
      id: "fc-voice-2",
      videoMode: "voiceover",
      copyPart: "builtin.copy-tour",
    });

    expect(scriptChanged(voice1, voice2)).toBe(false);
  });

  it("preserves and syncs framecraftCopy when reusing review copy across template changes", () => {
    const draft = makeFrameCraftItem({
      id: "fc-avatar",
      videoMode: "avatar",
      openingVideo: "a".repeat(64),
      framecraftCopy: {
        cover_title: "中海寰宇天下",
        cover_subtitle: "建面149平 · 四室两厅",
        body: "刚才说的那套大房子，就是中海寰宇天下这套。",
      },
    });
    const next = makeFrameCraftItem({
      id: "fc-voice",
      videoMode: "voiceover",
    });
    const fakeWorkflow = {
      scenes: (_owner: string, s: unknown[]) => s,
    };

    const updated = reuseReview(fakeWorkflow, "owner-1", draft, draft, next, {
      texts: ["推门进来就是中海寰宇天下149平宽敞客厅。"],
    });

    expect(updated.config.openingVideo).toBeUndefined();
    expect(updated.config.videoMode).toBe("voiceover");
    expect(updated.config.framecraftCopy).toMatchObject({
      cover_subtitle: "建面149平 · 四室两厅",
      body: "推门进来就是中海寰宇天下149平宽敞客厅。",
    });
  });
});
