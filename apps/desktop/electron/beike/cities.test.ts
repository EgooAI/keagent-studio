import { expect, it } from "vitest";
import { createRequire } from "node:module";
import provinces from "./provinces.json";
import slugs from "./cities.json";
const { listingURL } = createRequire(import.meta.url)("./browser.cjs");
it("offers each supported city once and routes a Kunming listing through its own city", () => {
  expect(
    Object.values(provinces)
      .flatMap((province) => Object.keys(province))
      .sort(),
  ).toEqual(Object.keys(slugs).sort());
  expect(provinces.云南省.昆明).toBe("kunming");
  expect(listingURL("昆明", "106119255736")).toBe(
    "https://m.ke.com/km/ershoufang/106119255736.html",
  );
  expect(() => listingURL("", "106119255736")).toThrow();
});
