import { expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url),
  { PanoramaWorkflow } = require("./workflow.cjs"),
  { PublicMusic } = require("./public-music.cjs"),
  { backgroundMusic } = require("./domain.cjs");
it("lists platform tracks separately, verifies lazy downloads, coalesces previews and preserves withdrawn task audio", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keagent-public-music-"));
  try {
    const data = Buffer.from("fixed audio fixture"),
      id = "cloud-" + createHash("sha256").update(data).digest("hex") + ".mp3";
    const track = {
      id,
      name: "平台测试",
      style: "轻快",
      scene: "探房",
      duration: 4,
    };
    let visible = true,
      offline = false,
      damaged = false,
      downloads = 0;
    const w = new PanoramaWorkflow(root, root, {}, vi.fn());
    const owner = w.owner("user");
    const api = async (route: string) => {
      if (offline) throw Error("offline");
      if (route.endsWith("/tracks")) return visible ? [track] : [];
      downloads++;
      return new Response(damaged ? Buffer.alloc(data.length) : data, {
        headers: { "Content-Length": String(data.length) },
      });
    };
    const check = (key: string) => {
      if (key !== owner) throw Error("账号已切换");
    };
    w.publicMusic = new PublicMusic(w, api, check);
    const list = await w.handle("user", "music-tracks");
    expect(list).toHaveLength(4);
    expect(list.find((t: { id: string }) => t.id === id)).toMatchObject({
      builtin: true,
      cloud: true,
      style: "轻快",
    });
    expect(downloads).toBe(0);
    expect(w.store(owner).musicTracks || []).toEqual([]);
    const [a, b] = await Promise.all([
      w.resolveMusic(owner, id),
      w.resolveMusic(owner, id),
    ]);
    expect(a).toBe(b);
    expect(downloads).toBe(1);
    expect(await readFile(a)).toEqual(data);
    expect(backgroundMusic({ id, volume: 22, ducking: true })).toEqual({
      id,
      volume: 22,
      ducking: true,
    });
    await w.batchMusic(owner, id);
    visible = false;
    await expect(w.batchMusic(owner, id)).rejects.toThrow("已下架");
    offline = true;
    expect(await w.resolveMusic(owner, id)).toBe(a);
    expect(await w.publicMusic.list(owner)).toEqual([]);
    expect(downloads).toBe(1);
    expect(() => w.mediaFile("other", new URL(list.at(-1).url))).toThrow(
      "无权访问",
    );
    await expect(w.resolveMusic(w.owner("other"), id)).rejects.toThrow(
      "账号已切换",
    );
    await writeFile(a, Buffer.alloc(data.length));
    await utimes(a, new Date(0), new Date(0));
    offline = false;
    damaged = true;
    await expect(w.resolveMusic(owner, id)).rejects.toThrow("校验失败");
    damaged = false;
    expect(await readFile(await w.resolveMusic(owner, id))).toEqual(data);
  } finally {
    await require("./local-store.cjs").closeAllSync();
    await rm(root, { recursive: true, force: true });
  }
});
