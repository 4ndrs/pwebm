import { sep } from "node:path";
import { z } from "zod";
import { config } from "../config";
import { expandHome } from "../paths";
import { SourceStamps } from "./history";
import { ConfigSchema } from "./config";

function expandSubtitleHome(file: string) {
  for (const prefix of ["~", "$HOME"]) {
    if (file === prefix || file.startsWith(prefix + "/") || file.startsWith(prefix + sep)) {
      return expandHome(file);
    }
  }
  return file;
}

export const ArgsSchema = ConfigSchema.merge(
  z.object({
    // Capture the caller's directory before sending the request to the queue.
    cwd: z.string().default(() => process.cwd()),
    inputs: z.array(
      z.object({
        file: z.string().transform(expandHome),
        stopTime: z.string().optional(),
        startTime: z.string().optional(),
      }),
    ),
    output: z
      .object({
        file: z.string().transform(expandHome).optional(),
        stopTime: z.string().optional(),
        startTime: z.string().optional(),
      })
      .optional(),
    retry: z.object({ id: z.int().positive(), sources: SourceStamps }).optional(),
    noHistory: z.boolean().default(false),
    vf: z.string().optional(),
    extraParams: z.array(z.string()).optional(),
    // the next ones come from the config schema
    // we are just replacing the defaults with the values loaded from the config file
    crf: ConfigSchema.shape.crf.default(config.crf),
    subs: ConfigSchema.shape.subs
      .or(z.string().min(1).transform(expandSubtitleHome))
      .default(config.subs),
    encoder: ConfigSchema.shape.encoder.default(config.encoder),
    cpuUsed: ConfigSchema.shape.cpuUsed.default(config.cpuUsed),
    deadline: ConfigSchema.shape.deadline.default(config.deadline),
    progressDetails: ConfigSchema.shape.progressDetails.default(config.progressDetails),
    saveQueue: ConfigSchema.shape.saveQueue.default(config.saveQueue),
    saveRetry: ConfigSchema.shape.saveRetry.default(config.saveRetry),
    historyLimit: ConfigSchema.shape.historyLimit.default(config.historyLimit),
    noLogFile: ConfigSchema.shape.noLogFile.default(config.noLogFile),
    sizeLimit: ConfigSchema.shape.sizeLimit.default(config.sizeLimit),
    videoPath: ConfigSchema.shape.videoPath.default(config.videoPath),
  }),
);

export type ArgsSchema = z.infer<typeof ArgsSchema>;
