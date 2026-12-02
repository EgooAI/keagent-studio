import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function renderDouyinCover(
  source: string,
  destination: string,
  signal?: AbortSignal,
) {
  // The creator's portrait slot uses a 3:4 center crop. Fit the entire approved
  // cover inside that frame and fill only the margins with a blurred backdrop.
  const filter = [
    "[0:v]split=2[background][image]",
    "[background]scale=108:144:force_original_aspect_ratio=increase,crop=108:144,gblur=sigma=5,scale=1080:1440,setsar=1[canvas]",
    "[image]scale=1080:1440:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[foreground]",
    "[canvas][foreground]overlay=(W-w)/2:(H-h)/2,format=yuvj444p",
  ].join(";");
  await run(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-y",
      "-i",
      source,
      "-filter_complex",
      filter,
      "-frames:v",
      "1",
      "-q:v",
      "2",
      "-map_metadata",
      "-1",
      destination,
    ],
    { signal, timeout: 30000, windowsHide: true },
  );
}
