import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "@playwright/test";
import { expect, it, onTestFinished, vi } from "vitest";

const require = createRequire(import.meta.url);
const {
  previewMediaResponse,
  clearMediaCache,
} = require("./media-protocol.cjs");
const disk: typeof import("node:fs/promises") = require("node:fs/promises");
const localFS: typeof import("node:fs") = require("node:fs");
const videoFile = fileURLToPath(
  new URL("../public/media/demo-property.mp4", import.meta.url),
);
const original = await readFile(videoFile);
const size = original.length;
const workspace = "keagent://media/owner/jobs/example/final.mp4";
const published = "keagent://douyin/preview/example";

function serve(
  href: string,
  init?: RequestInit,
  lookup = async () => videoFile,
): Promise<Response> {
  const files = { media: lookup };
  return previewMediaResponse(new Request(href, init), new URL(href), {
    identity: files,
    publishing: files,
  });
}

it.each([workspace, published])(
  "delivers the requested bytes when seeking forward and back in %s",
  async (url) => {
    for (const [start, end] of [
      [0, 1023],
      [size - 32, size - 1],
      [2048, 2063],
    ]) {
      const response = await serve(url, {
        headers: { Range: `bytes=${start}-${end}`, Origin: "keagent://app" },
      });
      expect(response.status).toBe(206);
      expect(response.headers.get("Content-Range")).toBe(
        `bytes ${start}-${end}/${size}`,
      );
      expect(response.headers.get("Content-Length")).toBe(
        String(end - start + 1),
      );
      expect(response.headers.get("Accept-Ranges")).toBe("bytes");
      expect(response.headers.get("Content-Type")).toBe("video/mp4");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
        url === workspace ? "keagent://app" : null,
      );
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        original.subarray(start, end + 1),
      );
    }
  },
);

it("serves a full video and reports its full size for HEAD", async () => {
  const response = await serve(published);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Range")).toBeNull();
  expect(response.headers.get("Content-Length")).toBe(String(size));
  expect(Buffer.from(await response.arrayBuffer()).equals(original)).toBe(true);
  const head = await serve(published, {
    method: "HEAD",
    headers: { Range: "bytes=0-" },
  });
  expect(head.status).toBe(200);
  expect(head.headers.get("Content-Length")).toBe(String(size));
  expect(head.body).toBeNull();
});

it("identifies an extracted cover frame only to the trusted preview origin", async ({
  onTestFinished,
}) => {
  const folder = await mkdtemp(path.join(tmpdir(), "keagent-poster-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, "poster-frame.jpg");
  await writeFile(
    file,
    await readFile(new URL("../public/media/interior-1.jpg", import.meta.url)),
  );
  const url = workspace.replace("final.mp4", "cover.jpg");
  for (const origin of ["keagent://app", "https://untrusted.invalid"]) {
    const response = await serve(
      url,
      { method: "HEAD", headers: { Origin: origin } },
      async () => file,
    );
    expect(response.headers.get("X-Preview-Poster")).toBe(
      origin === "keagent://app" ? "video-frame" : null,
    );
  }
});

it.each([
  `bytes=${size - 16}-`,
  "bytes=-16",
  `bytes=${size - 16}-${size + 100}`,
])("reads up to the last byte for %s", async (range) => {
  const response = await serve(workspace, { headers: { Range: range } });
  expect(response.status).toBe(206);
  expect(response.headers.get("Content-Range")).toBe(
    `bytes ${size - 16}-${size - 1}/${size}`,
  );
  expect(Buffer.from(await response.arrayBuffer())).toEqual(
    original.subarray(-16),
  );
});

it.each([`bytes=${size}-`, "bytes=-0", "bytes=9-3"])(
  "rejects an unsatisfiable range %s",
  async (range) => {
    const response = await serve(published, { headers: { Range: range } });
    expect(response.status).toBe(416);
    expect(response.headers.get("Content-Range")).toBe(`bytes */${size}`);
    expect(response.headers.get("Content-Length")).toBe("0");
    expect(response.body).toBeNull();
  },
);

it.each([workspace, published])(
  "checks the media reference before disclosing a size or range for %s",
  async (url) => {
    const lookup = vi.fn(async () => {
      throw Error("unavailable");
    });
    const response = await serve(
      url,
      { headers: { Range: "bytes=0-1" } },
      lookup,
    );
    expect(lookup).toHaveBeenCalledOnce();
    expect(response.status).toBe(403);
    expect(response.headers.get("Content-Range")).toBeNull();
  },
);

it.each([
  ["ENOENT", 404],
  ["EACCES", 403],
  ["ECONNRESET", 503],
  ["IMAGE_DECODE_FAILED", 422],
  ["NO_SESSION", 401],
] as const)(
  "returns a sanitized status for protected previews with %s",
  async (code, status) => {
    const result = await serve(
      published,
      { method: "HEAD", headers: { Origin: "keagent://app" } },
      async () => {
        throw Object.assign(Error("private material"), {
          code,
          ...(status === 401 || status === 422 ? { status } : {}),
        });
      },
    );
    expect(result.status).toBe(status);
    expect(result.headers.get("Access-Control-Allow-Origin")).toBe(
      "keagent://app",
    );
    expect(result.headers.get("Content-Length")).toBeNull();
    expect(result.body).toBeNull();
  },
);

const hash = "a".repeat(64);
const assetURL = "keagent://media/owner/assets/" + hash + ".jpg";
it.each([
  "assets/" + hash + ".jpg",
  "thumbnail/" + hash + ".png",
  "cache/frame-" + hash + ".jpg",
])(
  "serves authenticated full, range and metadata requests for %s from memory",
  async (relative) => {
    const root = await mkdtemp(path.join(tmpdir(), "keagent-image-cache-"));
    onTestFinished(async () => {
      vi.restoreAllMocks();
      clearMediaCache();
      await rm(root, { recursive: true, force: true });
    });
    const file = path.join(root, path.basename(relative));
    const href = "keagent://media/owner/" + relative;
    await writeFile(file, "12345");
    const lookup = vi.fn(async () => file);
    const read = vi.spyOn(disk, "readFile");
    const blob = vi.spyOn(localFS, "openAsBlob");
    const get = (init?: RequestInit) => serve(href, init, lookup);
    expect(await (await get()).text()).toBe("12345");
    expect(await (await get()).text()).toBe("12345");
    const range = await get({ headers: { Range: "bytes=1-3" } });
    expect(range.status).toBe(206);
    expect(range.headers.get("Content-Range")).toBe("bytes 1-3/5");
    expect(range.headers.get("Cache-Control")).toBe("no-store");
    expect(await range.text()).toBe("234");
    expect((await get({ method: "HEAD" })).body).toBeNull();
    expect((await get({ headers: { Range: "bytes=5-" } })).status).toBe(416);
    expect(lookup).toHaveBeenCalledTimes(5);
    expect(read).toHaveBeenCalledTimes(1);
    expect(blob).not.toHaveBeenCalled();
    const denied = await serve(href, undefined, async () => {
      throw Object.assign(Error(), { status: 401 });
    });
    expect(denied.status).toBe(401);
    expect(denied.body).toBeNull();

    await writeFile(file, "67890");
    await utimes(file, 1000, 1000);
    expect(await (await get()).text()).toBe("67890");
    await writeFile(file, "new size");
    await utimes(file, 1000, 1000);
    expect(await (await get()).text()).toBe("new size");
    clearMediaCache();
    expect(await (await get()).text()).toBe("new size");
    expect(read).toHaveBeenCalledTimes(4);
  },
);

it("does not retain mutable previews, published files or images above the per-file limit", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "keagent-cache-limits-"));
  onTestFinished(async () => {
    vi.restoreAllMocks();
    clearMediaCache();
    await rm(root, { recursive: true, force: true });
  });
  const file = path.join(root, "cover.jpg");
  const blob = vi.spyOn(localFS, "openAsBlob");
  await writeFile(file, "cover");
  for (const href of [
    workspace.replace("final.mp4", "cover.jpg"),
    assetURL.replace("//media", "//douyin"),
    assetURL,
  ]) {
    if (href === assetURL)
      await writeFile(file, Buffer.alloc(4 * 1024 * 1024 + 1));
    for (let i = 0; i < 2; i++) {
      const r = await serve(
        href,
        { headers: { Range: "bytes=0-0" } },
        async () => file,
      );
      expect(r.status).toBe(206);
      await r.arrayBuffer();
    }
  }
  expect(blob).toHaveBeenCalledTimes(6);
});

it("evicts the least recently used file when cached bytes exceed 32 MiB", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "keagent-cache-lru-"));
  const bytes = Buffer.alloc(4 * 1024 * 1024);
  onTestFinished(async () => {
    clearMediaCache();
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });
  const read = vi.spyOn(disk, "readFile");
  async function get(index: number) {
    const id = String(index).padStart(64, "0") + ".jpg";
    const r = await serve(
      "keagent://media/owner/assets/" + id,
      { headers: { Range: "bytes=0-0" } },
      async () => path.join(root, id),
    );
    expect(r.status).toBe(206);
    await r.arrayBuffer();
  }
  for (let i = 0; i < 9; i++) {
    await writeFile(
      path.join(root, String(i).padStart(64, "0") + ".jpg"),
      bytes,
    );
    if (i === 8) await get(0);
    await get(i);
  }
  await get(0);
  expect(read).toHaveBeenCalledTimes(9);
  await get(1);
  expect(read).toHaveBeenCalledTimes(10);
});

it("discards a previous session's disk read that finishes after clearMediaCache", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "keagent-cache-session-"));
  onTestFinished(async () => {
    clearMediaCache();
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });
  const file = path.join(root, "session.jpg");
  await writeFile(file, "session");
  const read = vi.spyOn(disk, "readFile").mockImplementationOnce(async () => {
    clearMediaCache();
    return Buffer.from("session");
  });
  const get = () => serve(assetURL, undefined, async () => file);
  expect((await get()).status).toBe(403);
  expect(await (await get()).text()).toBe("session");
  expect(read).toHaveBeenCalledTimes(2);
});

// The four sources play sequentially, with a separate deadline for each seek and end check.
it("seeks forward, backward and plays through the end of workspace and published videos, local WAV and MP3 in Electron", async ({
  onTestFinished,
}) => {
  const profile = await mkdtemp(path.join(tmpdir(), "keagent-preview-test-"));
  onTestFinished(() =>
    rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  const fixture = fileURLToPath(
    new URL("../../../tests/fixtures/media-preview.cjs", import.meta.url),
  );
  const wav = Buffer.alloc(44 + 16000 * 2 * 4);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  await writeFile(path.join(profile, "preview.wav"), wav);
  const desktop = await _electron.launch({
    executablePath: require("electron"),
    args: [fixture, "--user-data-dir=" + profile],
  });
  try {
    const page = await desktop.firstWindow();
    for (const src of [
      workspace,
      published,
      "keagent://media/owner/preview.wav",
      "keagent://media/owner/preview.mp3",
    ]) {
      const tag = /\.(wav|mp3)$/.test(src) ? "audio" : "video";
      const video = page.locator(tag);
      await video.evaluate((el: HTMLVideoElement, url) => {
        el.src = url;
        return el.play();
      }, src);
      await page.waitForFunction(
        (tag) =>
          document.querySelector<HTMLMediaElement>(tag)!.currentTime > 0.1,
        tag,
      );
      for (const fraction of [0.8, 0.2, 0.95]) {
        const time = await video.evaluate((el: HTMLVideoElement, fraction) => {
          el.pause();
          const target = el.duration * fraction;
          el.currentTime = target;
          return target;
        }, fraction);
        await page.waitForFunction(
          ({ target, tag }) => {
            const el = document.querySelector<HTMLMediaElement>(tag)!;
            return (
              !el.seeking &&
              el.readyState >= 2 &&
              Math.abs(el.currentTime - target) < 0.05
            );
          },
          { target: time, tag },
          { timeout: 4000 },
        );
      }
      await video.evaluate((el: HTMLVideoElement) => el.play());
      await page.waitForFunction(
        (tag) => document.querySelector<HTMLMediaElement>(tag)!.ended,
        tag,
        { timeout: 4000 },
      );
      expect(
        await video.evaluate((el: HTMLVideoElement) => el.error?.message),
      ).toBeUndefined();
    }
  } finally {
    await desktop.close();
  }
}, 60000);
