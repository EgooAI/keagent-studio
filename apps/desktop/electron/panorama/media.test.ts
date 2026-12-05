import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { panoramaShots, cameraCommands, spatialRuns } = require("./media.cjs");
const { parseOutTimeUs } = require("./media-command.cjs");

it("ignores N/A and negative ffmpeg progress timestamps while parsing valid microseconds", () => {
  expect(parseOutTimeUs("out_time_us=N/A")).toBeUndefined();
  expect(parseOutTimeUs("out_time_us=N/A\r")).toBeUndefined();
  expect(parseOutTimeUs("out_time_us=-577014")).toBeUndefined();
  expect(parseOutTimeUs("frame=12")).toBeUndefined();
  expect(parseOutTimeUs("out_time_us=0")).toBe(0);
  expect(parseOutTimeUs("out_time_us=2500000\r")).toBe(2.5);
});

it("renders uploaded opening captions at the original timestamps without a scene label", () => {
  const { openingSubtitles } = require("./media.cjs");
  const ass = openingSubtitles(
    { duration: 3, captions: [{ start: 0.8, end: 2.45, text: "今天看房" }] },
    1080,
    1920,
  );
  expect(ass).toContain("0:00:00.80,0:00:02.45,Caption");
  expect(ass).toContain(",70,&H00FFFFFF,&H00FFFFFF,&H00000000");
  expect(ass).toContain(",1,7.5,0,2,40,40,480,1");
  expect(ass).not.toMatch(/^Dialogue: .*?,Label,/m);
});

it("keeps the full three-bedroom sentence on screen as two lines in one timed event", () => {
  const {
    openingCaptionLines,
  } = require("../production/opening-caption-lines.mjs");
  const { openingSubtitles } = require("./media.cjs");
  const text = "今天带大家看一套朝南的三居室，";
  const lines = openingCaptionLines(text).split("\n");
  expect(lines).toHaveLength(2);
  expect(lines.join("")).toBe("今天带大家看一套朝南的三居室");
  expect(lines[1]).toContain("三居室");
  const ass = openingSubtitles(
    { duration: 6, captions: [{ start: 1.24, end: 5.12, text }] },
    1080,
    1920,
  );
  expect(ass.match(/^Dialogue:/gm)).toHaveLength(1);
  expect(ass).toContain(lines.join("\\N"));
});

const scenes = [
  { id: "living", yaw: 170, direction: 1 },
  { id: "bedroom", yaw: 40, direction: -1 },
];

describe("spatial shot planning", () => {
  const job = {
    config: { design: "short-tour" },
    scenes: scenes.map((scene, index) => ({
      ...scene,
      spatial: { panoIndex: index },
    })),
  };
  const audio = [
    { kind: "opening", sceneId: "living", duration: 2.365792 },
    { kind: "scene", sceneId: "living", duration: 2.874625 },
    { kind: "scene", sceneId: "bedroom", duration: 3.260792 },
    { kind: "closing", sceneId: "bedroom", duration: 3.253875 },
  ];
  it("keeps the final room and closing in one physical movement with exact frame trims", () => {
    const runs = spatialRuns(job, audio, true);
    expect(runs).toHaveLength(2);
    expect(runs[0].segments).toEqual([
      { index: 1, offsetFrames: 0, frames: 86 },
    ]);
    expect(runs[1].segments).toEqual([
      { index: 2, offsetFrames: 0, frames: 98 },
      { index: 3, offsetFrames: 98, frames: 98 },
    ]);
    expect(runs[1].frames).toBe(196);
    expect(runs[1].duration).toBeCloseTo(6.514667);
    expect(
      runs.reduce(
        (total: number, run: { frames: number }) => total + run.frames,
        71,
      ),
    ).toBe(
      Math.round(
        audio.reduce((total, segment) => total + segment.duration, 0) * 30,
      ),
    );
  });
  it("includes room opening but rejects any selected scene without geometry", () => {
    expect(spatialRuns(job, audio, false)[0].frames).toBe(157);
    expect(() => spatialRuns({ ...job, scenes }, audio, false)).toThrow(
      "VR 空间",
    );
  });
});

it("cycles centered sweeps independently of the narration and cuts the last shot at the audio end", () => {
  const config = { speed: 25, aspectRatio: "16:9", openingVideo: "agent" };
  const opening = { kind: "opening", duration: 2, captions: [] };
  const shots = panoramaShots(
    scenes,
    [
      opening,
      { kind: "scene", duration: 3, captions: [] },
      {
        kind: "closing",
        duration: 8,
        captions: [{ text: "跨镜头", start: 0, end: 3 }],
      },
    ],
    config,
  );
  expect(shots[0]).toBe(opening);
  expect(
    shots
      .slice(1)
      .map((s: any) => [s.sceneId, s.duration, s.camera.start, s.camera.end]),
  ).toEqual([
    ["living", 3, 154, 178],
    ["living", 1, 178, 186],
    ["bedroom", 4, 56, 24],
    ["living", 3, 154, 178],
  ]);
  expect(shots[2].captions).toEqual([{ text: "跨镜头", start: 0, end: 1 }]);
  expect(shots[3].captions).toEqual([{ text: "跨镜头", start: 0, end: 2 }]);
});

describe("FFmpeg camera commands", () => {
  const angles = (commands: string) =>
    commands
      .trim()
      .split("\n")
      .map((line) => Number(line.match(/yaw ([-\d.]+);/)![1]));

  it.each([25, 30])("applies one yaw update per frame at %i fps", (fps) => {
    const commands = cameraCommands({ start: 0, sweep: 30 }, fps, fps, 30)
      .trim()
      .split("\n");
    expect(commands).toHaveLength(fps - 1);
    for (const [index, command] of commands.entries()) {
      const triggerUs = Math.round(Number(command.split(" ")[0]) * 1_000_000);
      // The render filter truncates frame PTS to whole microseconds.
      expect(triggerUs).toBeGreaterThan(Math.floor((index * 1_000_000) / fps));
      expect(triggerUs).toBeLessThanOrEqual(
        Math.floor(((index + 1) * 1_000_000) / fps),
      );
    }
  });

  it.each([1, -1])(
    "keeps turning through the panorama boundary in direction %s",
    (direction) => {
      const output = angles(
        cameraCommands(
          { start: 530 * direction, sweep: 40 * direction, duration: 2 },
          21,
          10,
          20,
        ),
      );
      expect(output).toHaveLength(20);
      expect(output[0]).toBe(172 * direction);
      expect(output.at(-1)).toBe(-150 * direction);
      for (const [index, angle] of output.entries()) {
        expect(angle).toBeGreaterThanOrEqual(-180);
        expect(angle).toBeLessThanOrEqual(180);
        if (index) {
          let delta = angle - output[index - 1];
          if (delta > 180) delta -= 360;
          if (delta < -180) delta += 360;
          expect(delta).toBeCloseTo(2 * direction);
        }
      }
    },
  );

  it("preserves the classic camera's hold after reaching its sweep cap", () => {
    const output = angles(
      cameraCommands({ start: 175, sweep: 10, duration: 2 }, 21, 10, 20),
    );
    expect(output.slice(0, 5)).toEqual([177, 179, -179, -177, -175]);
    expect(output.slice(5)).toEqual(Array(15).fill(-175));
  });
});
