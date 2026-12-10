import { expect, it } from "vitest";
import { channelsDescription, normalizeHashtags } from "./douyin";

it("splits pasted hashtags, keeps first-use order and limits the list", () => {
  expect(
    normalizeHashtags(["#好房#昆明好房#房源实拍", "好房，刚需、房源实拍"]),
  ).toEqual(["好房", "昆明好房", "房源实拍", "刚需"]);
  expect(
    normalizeHashtags(Array.from({ length: 31 }, (_, i) => String(i))),
  ).toHaveLength(30);
});

it("formats WeChat Channels description as title, description, then hashtags without blank gaps", () => {
  expect(
    channelsDescription("巫家坝新上大四房", "建面149平东南向。", [
      "巫家坝",
      "#昆明买房",
    ]),
  ).toBe("巫家坝新上大四房\n建面149平东南向。\n#巫家坝 #昆明买房 ");
  expect(channelsDescription("巫家坝新上大四房", "", ["巫家坝"])).toBe(
    "巫家坝新上大四房\n#巫家坝 ",
  );
  expect(channelsDescription("巫家坝新上大四房", "   ", ["巫家坝"])).toBe(
    "巫家坝新上大四房\n#巫家坝 ",
  );
  expect(channelsDescription("巫家坝新上大四房", "建面149平东南向。", [])).toBe(
    "巫家坝新上大四房\n建面149平东南向。",
  );
});
