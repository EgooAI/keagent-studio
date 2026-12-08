import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { verifyImage, thumbnailImage } = require("./preview-images.cjs");
const jpeg = await readFile(
  new URL("../../public/media/interior-1.jpg", import.meta.url),
);
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keagent-image-check-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function chunk(type: string, payload: Buffer) {
  const bytes = Buffer.alloc(12 + payload.length);
  bytes.writeUInt32BE(payload.length);
  bytes.write(type, 4);
  payload.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function png(interlace: number, compressed: Buffer, depth = 1) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(9);
  header.writeUInt32BE(9, 4);
  header[8] = depth;
  header[12] = interlace;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", compressed.subarray(0, 2)),
    chunk("IDAT", compressed.subarray(2)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const plain = png(0, deflateSync(Buffer.alloc(27)));
// A 9 × 9 monochrome Adam7 image has seven passes of 4,4,2,6,4,10,12 bytes.
const interlaced = png(1, deflateSync(Buffer.alloc(42)));
const failure = {
  status: 422,
  code: "IMAGE_DECODE_FAILED",
  diagnosticDetail: "codec_error",
  technicalDetail: "图片数据损坏或无法完整解码",
};

it.each([
  ["plain", plain],
  ["Adam7", interlaced],
] as const)("verifies every %s PNG scanline in process", async (_, bytes) => {
  const file = path.join(root, "image.png");
  await writeFile(file, bytes);
  const execute = vi.fn();
  await expect(verifyImage(file, undefined, execute)).resolves.toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
});

it("rejects damaged chunks, zlib streams, IHDRs, scanlines and incomplete JPEGs before invoking FFmpeg", async () => {
  const badCRC = Buffer.from(plain);
  badCRC[32] ^= 1;
  const badSignature = Buffer.from(plain);
  badSignature[0] ^= 1;
  const scan = jpeg.indexOf(Buffer.from([0xff, 0xda])) + 2;
  const scanData = scan + jpeg.readUInt16BE(scan);
  const badFilter = Buffer.alloc(27);
  badFilter[3] = 5;
  const execute = vi.fn();
  const invalid = [
    badSignature,
    Buffer.alloc(80),
    Buffer.alloc(300, 85),
    badCRC,
    plain.subarray(0, -1),
    plain.subarray(0, -12),
    png(0, Buffer.from("bad")),
    png(0, deflateSync(Buffer.alloc(28))),
    png(1, deflateSync(Buffer.alloc(41))),
    png(0, deflateSync(badFilter)),
    png(0, deflateSync(Buffer.alloc(27)), 3),
    jpeg.subarray(0, -2),
    Buffer.concat([jpeg.subarray(0, scanData), Buffer.from([0xff, 0xd9])]),
    jpeg.subarray(0, 12),
    Buffer.from("ffd8ffd9", "hex"),
  ];
  for (const [i, bytes] of invalid.entries()) {
    const file = path.join(root, String(i));
    await writeFile(file, bytes);
    await expect(verifyImage(file, undefined, execute)).rejects.toMatchObject(
      failure,
    );
  }
  expect(execute).not.toHaveBeenCalled();
});

it("falls back to the decoder for complete JPEGs outside Electron and coalesces concurrent checks", async () => {
  const file = path.join(root, "image.jpg");
  const execute = vi.fn();
  await writeFile(file, jpeg);
  await Promise.all([
    verifyImage(file, undefined, execute),
    verifyImage(file, undefined, execute),
  ]);
  expect(execute).toHaveBeenCalledOnce();
});

it("uses native JPEG decoding, shares concurrent thumbnail builds, and only scales oversized sources", async ({
  onTestFinished,
}) => {
  require("electron");
  const electron = require.cache[require.resolve("electron")]!;
  const original = electron.exports;
  onTestFinished(() => {
    electron.exports = original;
  });
  const image = {
    isEmpty: () => false,
    getSize: () => ({ width: 1200, height: 900 }),
    resize: vi.fn().mockReturnThis(),
    toPNG: vi.fn(() => plain),
    toJPEG: vi.fn(() => jpeg),
  };
  electron.exports = { nativeImage: { createFromBuffer: vi.fn(() => image) } };
  const file = path.join(root, "source.jpg");
  const target = path.join(root, "small.png");
  const execute = vi.fn();
  await writeFile(file, jpeg);
  await verifyImage(file, undefined, execute);
  expect(execute).not.toHaveBeenCalled();
  await Promise.all([
    thumbnailImage(file, target),
    thumbnailImage(file, target),
  ]);
  expect(image.resize).toHaveBeenCalledExactlyOnceWith({
    width: 640,
    quality: "good",
  });
  expect(await readFile(target)).toEqual(plain);
  expect(await thumbnailImage(file, target)).toBe(target);
  expect(image.toPNG).toHaveBeenCalledOnce();
  await thumbnailImage(file, path.join(root, "large.jpg"), 1400);
  expect(image.resize).toHaveBeenCalledTimes(1);
  expect(image.toJPEG).toHaveBeenCalledExactlyOnceWith(90);
});
