import { lstatSync, statSync } from "node:fs";
import { config } from "./config";
import { EncodingError } from "./encoding-error";
import { expandHome, fromCwd, hasProtocol } from "./paths";
import type { ArgsSchema } from "./schema/args";
import { RetryOutput, RetrySettings } from "./schema/retry";

function absolute(file: string, cwd: string) {
  if (file === "-" || hasProtocol(file)) return "";
  return fromCwd(file, cwd);
}

// Retain filesystem identity and timestamps without reading entire videos.
function sourceStamps(args: Pick<ArgsSchema, "inputs" | "subs" | "cwd">) {
  const files = args.inputs.map(input => input.file);
  if (typeof args.subs === "string") files.push(args.subs);
  try {
    return files.map(file => {
      const stat = statSync(absolute(file, args.cwd), { bigint: true });
      if (!stat.isFile()) throw new Error();
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    });
  } catch {
    return undefined;
  }
}

export function captureSources(args: ArgsSchema) {
  if (!config.saveRetry || !config.historyLimit || !args.saveRetry || !args.historyLimit ||
      args.noHistory || args.noLogFile) return;
  return args.retry?.sources ?? sourceStamps(args);
}

export function checkSources(args: Pick<ArgsSchema, "inputs" | "subs" | "cwd">, expected: string[]) {
  const actual = sourceStamps(args);
  if (!actual) throw new EncodingError("An input or subtitle is missing or unavailable.", "Missing input or subtitle");
  if (actual.length !== expected.length || actual.some((value, i) => value !== expected[i])) {
    throw new EncodingError("An input or subtitle has changed since this request.", "Input or subtitle changed");
  }
}

export function retrySettings(args: ArgsSchema, sources?: string[], file = args.output?.file) {
  if (!file || !sources) return;
  return RetrySettings.safeParse({
    ...args,
    sources,
    inputs: args.inputs.map(input => ({ ...input, file: absolute(input.file, args.cwd) })),
    output: { ...args.output, file: absolute(file, args.cwd) },
    subs: typeof args.subs === "string" ? absolute(args.subs, args.cwd) : args.subs,
  }).data;
}

export function restoreRetry(id: number, stored: unknown, overrides: Partial<ArgsSchema>) {
  const saved = RetrySettings.safeParse(stored);
  if (!saved.success) throw new Error(`History #${id} has no retry settings. Older, private or unsupported requests cannot be retried.`);
  const { sources, output, ...options } = saved.data;
  checkSources({ ...options, cwd: process.cwd() }, sources);
  if (overrides.output?.file) output.file = absolute(expandHome(overrides.output.file), process.cwd());
  if (!RetryOutput.safeParse(output).success) {
    throw new Error("Choose a local single-file destination (.webm, .mkv, .mp4, .mov or .avi).");
  }
  if (lstatSync(output.file, { throwIfNoEntry: false })) {
    throw new Error("Output already exists. Supply a new output filename.");
  }
  return { ...options, ...overrides, output, retry: { id, sources } };
}
