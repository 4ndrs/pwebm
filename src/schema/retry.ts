import path from "node:path";
import { z } from "zod";
import { HistoryTime, SourceStamps } from "./history";
import { ArgsSchema } from "./args";

const RetryLocation = z.object({
  file: z.string().refine(file => {
    if (/[?#\x00]/.test(file) || file.includes("://")) return false;
    // Windows rooted paths can change drives. Exclude network shares and devices too.
    return process.platform === "win32" ? /^[a-z]:[\\/][^:]*$/i.test(file) : path.isAbsolute(file);
  }),
  startTime: HistoryTime.optional(),
  stopTime: HistoryTime.optional(),
});

// Multi-file muxers would leave segments in the temporary staging directory.
export const RetryOutput = RetryLocation.refine(({ file }) =>
  /\.(webm|mkv|mp4|mov|avi)$/i.test(file));

// Extra arguments may include paths, credentials or other outputs. Keep only
// known options with a constrained value and preserve their original order.
const extraValues: Record<string, RegExp> = {
  "-map": /^\d+(?::[vasd])?(?::\d+)?\??$/,
  "-c:a": /^(copy|libopus|libvorbis|aac|flac|opus)$/,
  "-c:v": /^(libvpx(-vp9)?|libx26[45]|ffv1)$/,
  "-c:s": /^(copy|webvtt|srt|ass)$/,
  "-b:a": /^\d+(\.\d+)?[kKmM]?$/,
  "-ac": /^\d+$/,
  "-preset": /^(ultrafast|superfast|veryfast|faster|fast|medium|slow|slower|veryslow)$/,
};

function supportedExtras(values: string[]) {
  for (let i = 0; i < values.length; i++) {
    const flag = values[i];
    if (["-an", "-sn", "-dn"].includes(flag)) continue;
    if (!Object.hasOwn(extraValues, flag) || !extraValues[flag].test(values[++i])) return false;
  }
  return true;
}

export const RetrySettings = z.object({
  sources: SourceStamps,
  inputs: z.array(RetryLocation).min(1),
  output: RetryOutput,
  encoder: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  crf: z.number(),
  sizeLimit: z.number(),
  cpuUsed: ArgsSchema.shape.cpuUsed,
  deadline: ArgsSchema.shape.deadline,
  subs: z.union([z.boolean(), RetryLocation.shape.file]),
  vf: z.string().regex(/^crop=\d+:\d+:\d+:\d+$/).optional(),
  extraParams: z.array(z.string()).refine(supportedExtras).optional(),
});
