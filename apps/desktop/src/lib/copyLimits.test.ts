import { describe, expect, it } from "vitest";
import {
  checkListingLine1,
  checkListingLine3,
  checkListingReason,
  checkSegmentLength,
  checkShortTourLines,
  defaultListingSpecs,
  estimateSpeechSeconds,
  joinListingCustomLines,
  joinShortTourTitle,
  splitListingCustomLines,
  splitShortTourTitle,
} from "./copyLimits";

describe("copyLimits", () => {
  it("uses the saved template range for narration in review and production", () => {
    const { validateSegments } = require("../../electron/panorama/domain.cjs");
    const snapshot = {
      schema: {
        copy_plan: {
          body: { fields: [{ key: "body", chars: { min: 150, max: 200 } }] },
        },
      },
    };
    const segment = {
      id: "narration",
      kind: "narration" as const,
      sceneId: "s1",
      text: "",
    };
    for (const count of [149, 150, 170, 200, 201]) {
      segment.text = "房".repeat(count - 1) + "🏡";
      const valid = count >= 150 && count <= 200;
      expect(checkSegmentLength(segment, "zh-CN", snapshot)).toMatchObject({
        min: 150,
        max: 200,
        count,
        valid,
      });
      const validate = () =>
        validateSegments([segment], [segment], "zh-CN", snapshot);
      if (valid) expect(validate()).toEqual([segment]);
      else {
        expect(validate).toThrow(`配音文案须为 150–200 字，当前 ${count} 字`);
        expect(
          validateSegments([segment], [segment], "zh-CN", snapshot, {
            forReview: true,
          }),
        ).toEqual([segment]);
      }
    }
  });

  it("validates and splits all three listing-frame cover lines", () => {
    expect(checkListingLine1("一").valid).toBe(false);
    expect(checkListingLine1("云康园小区").valid).toBe(true);
    expect(
      checkListingLine1("这是一个超过十四个字的超级长小区标题").valid,
    ).toBe(false);
    expect(checkListingReason("太短").valid).toBe(false);
    expect(checkListingReason("南北通透大三居").valid).toBe(true);
    expect(
      checkListingReason("这是一句明显超过十二个字的封面卖点短句").valid,
    ).toBe(false);
    expect(checkListingLine3("三居").valid).toBe(false);
    expect(checkListingLine3("建面128㎡，3室2厅").valid).toBe(true);
    expect(defaultListingSpecs({ areaSqm: 128, layout: "3室2厅" })).toBe(
      "建面128㎡，3室2厅",
    );
    expect(splitListingCustomLines("", "默认小区", "建面90㎡")).toEqual([
      "默认小区",
      "建面90㎡",
    ]);
    const joined = joinListingCustomLines("定制小区", "建面135㎡，南北三居");
    expect(splitListingCustomLines(joined, "默认小区", "建面90㎡")).toEqual([
      "定制小区",
      "建面135㎡，南北三居",
    ]);
    expect(
      splitListingCustomLines(
        joinListingCustomLines("", ""),
        "默认小区",
        "建面90㎡",
      ),
    ).toEqual(["", ""]);
  });

  it("splits and validates short-tour two-line cover titles", () => {
    const [l1, l2] = splitShortTourTitle("云康园小区\n南北通透大五居", "", "");
    expect(l1).toBe("云康园小区");
    expect(l2).toBe("南北通透大五居");
    expect(joinShortTourTitle(l1, l2)).toBe("云康园小区\n南北通透大五居");
    expect(checkShortTourLines(l1, l2).valid).toBe(true);
    expect(checkShortTourLines("一", l2).valid).toBe(false);
    expect(checkShortTourLines(l1, "短").valid).toBe(false);
    expect(checkShortTourLines(l1, "").valid).toBe(true);
  });

  it("enforces 80–120 chars for zh-CN narration and 8–80 for scene segments", () => {
    const okNarration =
      "这套房子位于核心板块，南北通透采光充足，客厅开间宽敞带观景阳台，三室两厅布局方正实用，主卧自带独立卫生间，周边地铁商超学校齐全，业主诚意出售看房方便，欢迎预约实地了解详情。";
    expect(
      checkSegmentLength(
        { id: "1", kind: "narration", text: okNarration, sceneId: "s1" },
        "zh-CN",
      ).valid,
    ).toBe(true);
    expect(
      checkSegmentLength(
        { id: "1", kind: "narration", text: "太短了", sceneId: "s1" },
        "zh-CN",
      ).valid,
    ).toBe(false);
    expect(
      checkSegmentLength(
        {
          id: "2",
          kind: "scene",
          text: "推门进来是开阔的南向大客厅，整面落地窗采光通透。",
          sceneId: "s1",
        },
        "zh-CN",
      ).valid,
    ).toBe(true);
    expect(estimateSpeechSeconds(okNarration, "zh-CN", 1)).toBeGreaterThan(15);
  });
});
