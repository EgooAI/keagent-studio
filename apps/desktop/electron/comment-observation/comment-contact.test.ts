import { expect, it } from "vitest";
import { publicCommenterProfile } from "./comment-contact";

it("accepts only a public profile on the selected platform", () => {
  const douyin = "https://www.douyin.com/user/MS4wLjAB";
  const xhs = "https://www.xiaohongshu.com/user/profile/" + "a".repeat(24);
  expect(publicCommenterProfile(douyin + "/", "douyin")).toBe(douyin);
  expect(() => publicCommenterProfile(xhs, "douyin")).toThrow();
  for (const url of [
    douyin.replace(".com/", ".com.example/"),
    douyin + "?target=elsewhere",
    douyin + "/settings",
  ])
    expect(() => publicCommenterProfile(url, "douyin")).toThrow();
});
