import { afterEach, expect, it, vi } from "vitest";
import { readDraft, saveDraft } from "./studioDraft";
import {
  recentHashtags,
  rememberHashtags,
  forgetHashtag,
} from "./hashtagHistory";
afterEach(() => vi.unstubAllGlobals());
it("retains six shots for their owner, clears on submission and ignores malformed drafts", () => {
  const store = new Map<string, string>();
  const old = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: old.get.bind(old),
    removeItem: old.delete.bind(old),
  });
  vi.stubGlobal("localStorage", {
    getItem: store.get.bind(store),
    setItem: store.set.bind(store),
    removeItem: store.delete.bind(store),
  });
  const d = {
    wizardStep: 2 as const,
    propertyIds: ["p"],
    sceneIdsByProperty: { p: ["1", "2", "3", "4", "5", "6"] },
    legacyTemplateIds: [],
    additionalMixes: [],
    templateSource: "framecraft" as const,
    framecraftPackageId: "selected-package",
    framecraftCover: {path: "owner-a/cover.jpg", name: "客厅.jpg"},
    musicId: "",
    musicVolume: 15,
    excluded: [],
  };
  old.set("keagent.studio-draft.v1.a", JSON.stringify(d));
  expect(readDraft("a")).toEqual(d);
  expect(old.size).toBe(0);
  saveDraft("a", d);
  expect(readDraft("a")).toEqual(d);
  expect(readDraft("b")).toBeUndefined();
  const [key] = store.keys();
  store.set(key, "{}");
  expect(readDraft("a")).toBeUndefined();
  saveDraft("a");
  expect(store.size).toBe(0);
});
it("remembers normalized recent topics per owner and removes individual entries", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: store.get.bind(store),
    setItem: store.set.bind(store),
  });
  vi.stubGlobal("window", new EventTarget());
  rememberHashtags("a", ["#好房#昆明好房"]);
  rememberHashtags("a", ["刚需", "好房"]);
  expect(recentHashtags("a")).toEqual(["刚需", "好房", "昆明好房"]);
  expect(recentHashtags("b")).toEqual([]);
  forgetHashtag("a", "刚需");
  expect(recentHashtags("a")).toEqual(["好房", "昆明好房"]);
});
