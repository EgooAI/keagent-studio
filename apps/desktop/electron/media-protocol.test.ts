import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "@playwright/test";
import { expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { previewMediaResponse } = require("./media-protocol.cjs");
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
