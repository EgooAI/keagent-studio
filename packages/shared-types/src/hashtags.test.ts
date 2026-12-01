import { expect, it } from "vitest";
import { normalizeHashtags } from "./douyin";

it("splits pasted hashtags, keeps first-use order and limits the list", () => {
  expect(
    normalizeHashtags(["#好房#昆明好房#房源实拍", "好房，刚需、房源实拍"]),
  ).toEqual(["好房", "昆明好房", "房源实拍", "刚需"]);
  expect(
    normalizeHashtags(Array.from({ length: 31 }, (_, i) => String(i))),
  ).toHaveLength(30);
});
