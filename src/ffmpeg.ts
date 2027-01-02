import { outputFile, videoEncoder, isWebm } from "./request";
import { EncodingError } from "./encoding-error";
import { createPassLogs, stageOutput, syncDirectOutput } from "./webm-output";
import { interactive } from "./terminal";
import { queue } from "./queue";
import { status } from "./status";
import { logger } from "./logger";
import { decideWebmRetry, probeWebmAudio } from "./webm-retry";
import { accessSync, constants, statSync } from "fs";
import { ArgsSchema } from "./schema/args";
import { FFProbeSchema } from "./schema/ffprobe";
import { ProgressSchema } from "./schema/ffmpeg";
import { Subprocess as _Subprocess } from "bun";
import { NULL_DEVICE_PATH } from "./paths";

import path from "path";

type Subprocess = _Subprocess<"ignore", "pipe", "pipe">;

let forceKilled = false;
let activeProcess: Subprocess | undefined;

function formatSize(bytes: number) {
  if (bytes < 1) return "less than 1 byte";

  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${Number(bytes.toFixed(bytes < 10 ? 2 : 1))} ${units[unit]}`;
}

type Recovery = "normal" | "saved" | "restored";

type Output = { file?: string; existingOutput?: string };

const encode = async (args: ArgsSchema, recovery: Recovery, output: Output): Promise<"cancelled" | "completed"> => {
  try {
    await encodeRequest(args, recovery, output);
    return forceKilled ? "cancelled" : "completed";
  } finally {
    status.reset();
    activeProcess = undefined;
    forceKilled = false;
  }
};

const encodeRequest = async (args: ArgsSchema, recovery: Recovery, target: Output) => {
  const outFile = target.file ?? outputFile(args);
  const restored = recovery === "restored";
  function publish(output: ReturnType<typeof stageOutput>) {
    if (output) {
      queue.publishing();
      output.publish(recovery !== "normal");
    } else if (recovery !== "normal") {
      // Direct writes were marked before launching FFmpeg.
      syncDirectOutput(outFile, args.cwd);
    }
    queue.done();
  }

  const { duration, metadata } = await deduceDuration(args);
  if (forceKilled) return;

  const inputs = args.inputs.flatMap((input) => {
    const result = [];

    if (input.startTime) {
      result.push("-ss", input.startTime);
    }

    if (input.stopTime) {
      result.push("-to", input.stopTime);
    }

    result.push("-i", input.file);

    return result;
  });

  const outputSeeking = [];

  if (args.output?.startTime) {
    outputSeeking.push("-ss", args.output.startTime);
  }

  if (args.output?.stopTime) {
    outputSeeking.push("-to", args.output.stopTime);
  }

  const vf = args.vf ? ["-vf", args.vf] : [];
  const extraParams = args.extraParams || [];

  const encoder = videoEncoder(args);
  if (!encoder) {
    throw new EncodingError("Missing video encoder after -c:v", "Missing video encoder");
  }

  const isWebmEncoder = isWebm(encoder);

  queue.start(outFile, encoder, args);
  const userMapping = !!args.extraParams?.includes("-map");

  if (!isWebmEncoder) {
    // if the encoder is not for webms (libvpx/libvpx-vp9), let's just do a single pass with the copied streams
    // the goal here is to copy everything (audio, subtitles, attachments, etc) as is, and encode the video stream
    // with the crf value in constant quality mode, if map is used in extra params, we will drop our mappings
    // this is an escape hatch for users that sometimes want to use other encoders like libx264 with copied streams (me)

    const mappings = userMapping
      ? []
      : args.inputs.flatMap((_, index) => ["-map", index.toString()]);

    // With output seeking, copied audio can report the source clock in
    // -progress. Measure the first output video's timestamps instead.
    const videoClock = ffmpeg.hasMuxStats && args.output?.startTime && duration !== undefined &&
      !extraParams.some(arg => arg === "-progress" || arg.startsWith("-stats_mux_pre"));
    using output = args.retry || recovery !== "normal"
      ? stageOutput(outFile, args, duration, restored, { extension: path.extname(outFile), existing: target.existingOutput })
      : undefined;
    if (!output) queue.publishing();
    const cmd = [
      "ffmpeg",
      "-hide_banner",
      ...(videoClock ? [] : ["-progress", "pipe:1"]),
      ...inputs,
      ...outputSeeking,
      ...(videoClock ? ["-stats_mux_pre:v:0", "pipe:1", "-stats_mux_pre_fmt:v:0", "video_time={t}"] : []),
      ...mappings,
      "-c",
      "copy",
      "-c:v",
      args.encoder,
      "-crf",
      args.crf.toString(),
      ...vf,
      "-b:v",
      "0",
      "-preset",
      "veryslow", // veryslow is used here as the preset, can be changed with extra params which takes precedence
      ...extraParams,
      output?.file ?? outFile,
      "-y",
    ];

    const report = startProgress("single", duration);
    logger.info("Executing: " + cmd.join(" "));
    await runPass("single", cmd, args.cwd, report);

    if (forceKilled) {
      return;
    }

    publish(output);
    status.updateSinglePass(100);

    return;
  }

  if (args.subs) {
    let file = args.inputs[0].file;
    if (typeof args.subs === "string") {
      // Preserve symlink/.. components for the filesystem to resolve.
      file = path.isAbsolute(args.subs) ? args.subs : args.cwd + path.sep + args.subs;
      try {
        accessSync(file, constants.R_OK);
      } catch {
        throw new EncodingError(`Cannot read subtitle file: ${args.subs}`, "Could not read subtitles");
      }
    }

    let subtitles = `subtitles=filename=${escapeSubtitleFilename(file)}`;
    const start = args.inputs.length === 1 && args.inputs[0].startTime;
    // With -copyts, input seeking already leaves frames on the source clock.
    const copyTimestamps = extraParams.lastIndexOf("-copyts") > extraParams.lastIndexOf("-nocopyts");
    if (start && !copyTimestamps) {
      const us = seekMicroseconds(start);
      if (Number.isSafeInteger(us) && us > 0) {
        const input = metadata?.[0] ?? await probeLocalSubtitleInput(args);
        if (forceKilled) return;
        const offset = subtitleOffset(us, input);
        // setpts can discard frame durations. Take pixels from the rendered
        // branch but keep the original frames as the only timing reference.
        // repeatlast=0 prevents framesync from combining the two clocks.
        subtitles = "split[base][render];[render]" +
          `setpts='PTS+${offset}',${subtitles},setpts='PTS-${offset}'[burned];` +
          "[base][burned]blend=all_opacity=0:repeatlast=0";
      }
    }
    if (args.vf) vf[1] += "," + subtitles;
    else vf.push("-vf", subtitles);
  }

  // we don't want any of these
  // i could explicitly just map the video stream, but want ffmpeg pick it automatically
  // as the default, if the codec options are used or any mapping, we will skip these
  const noAudio = extraParams.includes("-c:a") || userMapping ? [] : ["-an"];
  const noSoftSubs = extraParams.includes("-c:s") || userMapping ? [] : ["-sn"];

  const noDataStreams =
    extraParams.includes("-c:d") || userMapping ? [] : ["-dn"];

  const cmd = [
    "ffmpeg",
    "-hide_banner",
    "-progress",
    "pipe:1",
    ...inputs,
    ...outputSeeking,
    "-c:v",
    args.encoder,
    "-crf",
    args.crf.toString(),
    "-deadline",
    args.deadline,
    "-cpu-used",
    args.cpuUsed.toString(),
    ...vf,
    "-b:v",
    "0",
    "-row-mt",
    "1",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
  ];

  using output = stageOutput(outFile, args, duration, restored);
  if (!output && args.sizeLimit > 0) {
    throw new EncodingError(
      "Cannot verify the complete WebM size on direct output. " +
        "Use a regular local file or disable the limit with --size-limit 0.",
      "Cannot verify the size of direct output",
    );
  }

  if (!output) queue.publishing();
  using passLogs = createPassLogs();

  const firstPassCmd = [
    ...cmd,
    "-dn",
    "-sn",
    "-an", // first pass doesn't need audio
    "-f",
    "null",
    "-pass",
    "1",
    "-passlogfile",
    passLogs.prefix,
    ...extraParams,
    NULL_DEVICE_PATH,
    "-y",
  ];

  const secondPassCmd = [
    ...cmd,
    ...noAudio,
    ...noSoftSubs,
    ...noDataStreams,
    "-f",
    "webm",
    "-pass",
    "2",
    "-passlogfile",
    passLogs.prefix,
    ...extraParams,
    output?.file ?? outFile,
    "-y",
  ];

  // Start with constant quality, then target a bitrate if the WebM is too large.
  const limitInBytes = args.sizeLimit * 1024 ** 2;
  let bitrate = 0;
  let triesCount = 1;
  // Unlabeled complex filter outputs can include audio even with -an.
  let measureAudio = extraParams.length > 0;

  while (true) {
    queue.showProgress("first", triesCount);

    status.updateFirstPass(triesCount);

    logger.info("Executing: " + firstPassCmd.join(" "));

    await runPass("first", firstPassCmd, args.cwd);

    if (forceKilled) {
      return;
    }

    const report = startProgress("second", duration, triesCount);
    logger.info("Executing: " + secondPassCmd.join(" "));

    let progressEnded = false;
    const onProgress = (progress: ProgressSchema) => {
      progressEnded = progress.progress === "end";
      report(progress);
    };

    const oversizedBytes = await runPass(
      "second", secondPassCmd, args.cwd, onProgress, limitInBytes,
    );

    if (forceKilled) {
      return;
    }

    // Progress reports can be incomplete or redirected by --extra-params.
    const outputBytes = oversizedBytes || (output && limitInBytes > 0 ? output.size : 0);
    const audio = measureAudio && output && duration !== undefined && outputBytes > limitInBytes
      ? probeWebmAudio(output.file)
      : undefined;
    // A killed pass may have muxed only part of the audio. The next oversized
    // file can give a tighter bound without projecting VBR or short tracks.
    measureAudio = measureAudio && oversizedBytes > 0 && !progressEnded;
    const decision = decideWebmRetry({
      attempt: triesCount,
      bitrate,
      duration,
      limitInBytes,
      outputBytes,
      audio,
    });
    if (decision.action === "accept") {
      break;
    }

    const { offsetPercentage } = decision;
    const warning = offsetPercentage >= 1000
      ? `Output reached ${formatSize(outputBytes)}, exceeding a limit of ${formatSize(limitInBytes)}`
      : `Output exceeds the limit by ${offsetPercentage}%`;
    const setting = triesCount === 1
      ? `CRF ${args.crf}`
      : `bitrate ${(bitrate / 1000).toFixed(2)}K`;

    queue.oversized(
      `${formatSize(outputBytes)} > ${formatSize(limitInBytes)}`,
      decision.action === "stop" ? undefined : decision.nextBitrate,
    );
    logger.warn(
      `${queue.getStatus()}: ${warning} (${setting})`,
      { logToConsole: !interactive || !process.stderr.isTTY || decision.action === "stop" },
    );

    if (decision.action === "stop") {
      throw new EncodingError(
        `Could not meet the ${args.sizeLimit} MiB size limit after ${triesCount} ${triesCount === 1 ? "attempt" : "attempts"}. ` +
          (duration === undefined
            ? "Cannot calculate a retry bitrate without a known duration. Set -to after the inputs, increase the limit or use --size-limit 0 to disable it."
            : decision.audioTooLarge
              ? "Output audio leaves no usable video bitrate. Lower the audio bitrate, increase the limit or use --size-limit 0 to disable it."
              : "Increase the limit or use --size-limit 0 to disable it."),
        decision.audioTooLarge ? "Could not meet the size limit with this audio" : "Could not meet the size limit",
      );
    }

    bitrate = decision.nextBitrate;
    for (const pass of [firstPassCmd, secondPassCmd]) {
      if (triesCount === 1) {
        pass[pass.lastIndexOf("-crf") + 1] = "10";
        // Move our bitrate after all user options, just before the output
        // and -y. A later stream specifier such as -b:v:0 would win otherwise.
        const target = pass.splice(cmd.lastIndexOf("-b:v"), 2);
        pass.splice(-2, 0, ...target);
      }
      pass[pass.lastIndexOf("-b:v") + 1] = bitrate.toString();
    }

    logger.warn(
      `${queue.getStatus()}: Retrying with bitrate ${(bitrate / 1000).toFixed(2)}K`,
      { logToConsole: !interactive || !process.stderr.isTTY },
    );

    triesCount++;
  }

  publish(output);
  status.updateSecondPass(100, triesCount);
};

function startProgress(pass: "single" | "second", duration: number | undefined, tries = 1) {
  function publish(percent?: number) {
    queue.showProgress(pass, tries, percent);
    if (pass === "single") status.updateSinglePass(percent);
    else status.updateSecondPass(percent, tries);
  }

  let previous = 0;
  publish(duration === undefined ? undefined : 0);
  return ({ outTime }: ProgressSchema) => {
    if (duration === undefined) return;
    // Copied audio can run ahead of video. Reserve 100 for successful completion.
    const percent = Math.min(99, Math.trunc(outTime * 100 / duration));
    if (percent > previous) {
      publish(percent);
      previous = percent;
    }
  };
}

const runPass = async (
  pass: "single" | "first" | "second",
  cmd: string[],
  cwd: string,
  onProgress?: (progress: ProgressSchema) => void,
  limitInBytes = 0,
) => {
  let child: Subprocess;
  try {
    child = Bun.spawn({ cmd, cwd, stderr: "pipe" });
  } catch (error) {
    throw new EncodingError(`Could not start FFmpeg for the ${pass} pass: ${error}`, "Could not start FFmpeg");
  }
  activeProcess = child;

  // Drain both streams before starting another pass or reporting a failure.
  let oversizedBytes = 0;
  const [code, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
    processStdout(child, (progress) => {
      onProgress?.(progress);
      if (limitInBytes !== 0 && !oversizedBytes && progress.totalSize !== undefined && progress.totalSize > limitInBytes) {
        oversizedBytes = progress.totalSize;
        child.kill("SIGKILL");
      }
    }),
  ]);

  if (code !== 0 && !forceKilled && !oversizedBytes) {
    throw new EncodingError(
      `FFmpeg failed during the ${pass} pass (exit code ${code}).\n${stderr.trimEnd()}`,
      `FFmpeg failed during the ${pass} pass`,
    );
  }
  return oversizedBytes;
};

const processStdout = async (
  process: Subprocess,
  onProgress: (progress: ProgressSchema) => void,
) => {
  // Pipe reads can split one FFmpeg record or combine several records.
  const decoder = new TextDecoder();
  let remainder = "";
  let fields: Record<string, string> = {};
  for await (const chunk of process.stdout) {
    const lines = (remainder + decoder.decode(chunk, { stream: true })).split("\n");
    remainder = lines.pop()!;
    for (const line of lines) {
      const [key, value] = line.trim().split("=");
      if (!key || !value) continue;
      if (key === "video_time") {
        const outTime = Number(value);
        if (Number.isFinite(outTime)) onProgress({ outTime, progress: "continue", totalSize: undefined });
        continue;
      }
      fields[key] = value.trim();
      if (key !== "progress") continue;
      const parsed = ProgressSchema.safeParse(fields);
      fields = {};
      if (parsed.success) onProgress(parsed.data);
    }
  }
};

const kill = async () => {
  if (!activeProcess || forceKilled) return;

  // An oversized pass may already be stopping. Suppress its retry as well.
  forceKilled = true;
  if (activeProcess.killed) return;
  const position = queue.getStatus();
  logger.info(`Stopping request process (PID: ${activeProcess.pid})`);

  activeProcess.kill("SIGKILL");

  await activeProcess.exited;

  logger.info(position + ": Killed", { logToConsole: true });
};

const getSeconds = (timestamp: string) => {
  // FFmpeg accepts a decimal value or a clock time, followed by an optional unit.
  const match = /^((?:(?:\d+:)?[0-5]?\d:[0-5]?\d|[ \t\n\v\f\r]*\+?\d+)(?:\.\d*)?)(ms|us|s)?$/.exec(timestamp);
  if (!match) return NaN;

  const [, time, unit] = match;
  const value = time.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0);
  const divisor = unit === "ms" ? 1_000 : unit === "us" ? 1_000_000 : 1;
  return value / divisor;
};

// FFmpeg discards fractional microseconds before rescaling an input seek.
function seekMicroseconds(timestamp: string) {
  const digits = timestamp.endsWith("us") ? 0 : timestamp.endsWith("ms") ? 3 : 6;
  const truncated = timestamp.replace(/\.(\d+)/, (_, fraction: string) =>
    "." + fraction.slice(0, digits)
  );
  return Math.round(getSeconds(truncated) * 1_000_000);
}

// An output stop time normally skips probing. Never open a pipe or network
// stream a second time just to refine subtitle timing.
async function probeLocalSubtitleInput(args: ArgsSchema) {
  const file = args.inputs[0].file.replace(/^file:/, "");
  const local = path.isAbsolute(file) ? file : args.cwd + path.sep + file;
  try {
    if (statSync(local).isFile()) return (await getInputMetadata(args)).data?.[0];
  } catch {
    // Let FFmpeg handle inputs that cannot be inspected as local files.
  }
}

function subtitleOffset(us: number, input?: FFProbeSchema) {
  // Fall back to the filter clock for unprobed inputs or a custom time base.
  const rate = "if(eq(TB,1/round(1/TB)),round(1/TB),1/TB)";
  let offset = `round(${us}*${rate}/1000000)`;
  const startUs = Math.round(Number(input?.format.start_time ?? 0) * 1_000_000);
  if (!input || !Number.isSafeInteger(startUs)) return offset;
  const start = BigInt(startUs);
  const clocks = new Set(input.streams.flatMap(stream =>
    stream.codec_type === "video" && stream.time_base ? [stream.time_base] : []
  ));
  for (const clock of clocks) {
    if (!/^[1-9]\d*\/[1-9]\d*$/.test(clock)) continue;
    const [num, den] = clock.split("/").map(BigInt);
    const divisor = num * 1_000_000n;
    // FFmpeg rounds each absolute origin to the nearest tick, ties away
    // from zero. Rounding just the seek loses a tick on some shifted inputs.
    const ticks = (time: bigint) =>
      (time * den + (time < 0n ? -divisor : divisor) / 2n) / divisor;
    const delta = ticks(start + BigInt(us)) - ticks(start);
    // Let FFmpeg select the video stream, including explicit -map overrides.
    offset = `if(eq(TB,${clock}),${delta},${offset})`;
  }
  return offset;
}

// Escape the filename for the filter option, then for the enclosing filtergraph.
const escapeSubtitleFilename = (file: string) =>
  file.replace(/[\\':\s]/g, "\\$&").replace(/[\\'\[\],;\s]/g, "\\$&");

function segmentDuration(end: number | undefined, startTime?: string) {
  if (end === undefined) return undefined;
  const seconds = end - (startTime ? getSeconds(startTime) : 0);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

const deduceDuration = async (args: ArgsSchema) => {
  if (args.output?.stopTime) {
    return { duration: segmentDuration(getSeconds(args.output.stopTime), args.output.startTime) };
  }

  const { data: metadata, error } = await getInputMetadata(args);
  if (forceKilled) return { duration: undefined };
  if (error) {
    throw new EncodingError("Error reading the input metadata: " + error.message, "Could not read input metadata");
  }

  // The longest input is only a usable estimate if every input has a known end.
  let longest = 0;
  for (const [index, input] of args.inputs.entries()) {
    const end = input.stopTime ? getSeconds(input.stopTime) : metadata[index].format.duration;
    const duration = segmentDuration(end, input.startTime);
    if (duration === undefined) return { duration, metadata };
    longest = Math.max(longest, duration);
  }
  return { duration: segmentDuration(longest, args.output?.startTime), metadata };
};

const getInputMetadata = async ({ inputs, cwd }: ArgsSchema) => {
  const inputsMetadata: FFProbeSchema[] = [];

  try {
    for (const { file } of inputs) {
      const probe = Bun.spawn([
        "ffprobe",
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-print_format",
        "json",
        file,
      ], { cwd, stderr: "pipe" });
      // Keep IPC responsive even when a pipe or remote input stalls.
      activeProcess = probe;
      const [code, stdout, stderr] = await Promise.all([
        probe.exited, probe.stdout.text(), probe.stderr.text(),
      ]);
      if (code !== 0 || forceKilled) {
        const reason = stderr.trim();
        throw new Error(reason || "Error reading the file " + file);
      }

      const parsedOutput = FFProbeSchema.safeParse(
        JSON.parse(stdout),
      );

      if (!parsedOutput.success) {
        throw new Error(
          "Error parsing the output from ffprobe: " +
            JSON.stringify(parsedOutput.error.flatten().fieldErrors, null, 2),
        );
      }

      inputsMetadata.push(parsedOutput.data);
    }
  } catch (error) {
    if (error instanceof Error) {
      return {
        data: null,
        error,
      };
    }
    throw error;
  }

  return {
    error: null,
    data: inputsMetadata,
  };
};

export const ffmpeg = { kill, encode, hasMuxStats: false };
