import { EncodingError } from "./encoding-error";
import { stageWebmOutput } from "./webm-output";
import { queue } from "./queue";
import { status } from "./status";
import { logger } from "./logger";
import { decideWebmRetry } from "./webm-retry";
import { CLI_NAME } from "./constants";
import { accessSync, constants, statSync, unlinkSync } from "fs";
import { ArgsSchema } from "./schema/args";
import { FFProbeSchema } from "./schema/ffprobe";
import { ProgressSchema } from "./schema/ffmpeg";
import { Subprocess as _Subprocess } from "bun";
import { TEMP_PATH, NULL_DEVICE_PATH } from "./paths";

import path from "path";

type Subprocess = _Subprocess<"ignore", "pipe", "pipe">;

let forceKilled = false;
let passLogFile: string | undefined;
let ffmpegProcess: Subprocess | undefined;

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

const encode = async (args: ArgsSchema) => {
  try {
    await encodeRequest(args);
  } finally {
    ffmpegProcess = undefined;
    removePassLogFile();
  }
};

const encodeRequest = async (args: ArgsSchema) => {
  const { duration, metadata } = deduceDuration(args);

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

  const override = extraParams.lastIndexOf("-c:v");
  const encoder = override === -1 ? args.encoder : extraParams[override + 1];
  if (!encoder) {
    throw new EncodingError("Missing video encoder after -c:v");
  }

  const isWebmEncoder = encoder.includes("libvpx");

  const outFile =
    args.output?.file ||
    path.join(
      args.videoPath,
      generateRandomFilename() + (isWebmEncoder ? ".webm" : ".mkv"),
    );

  const userMapping = !!args.extraParams?.includes("-map");

  if (!isWebmEncoder) {
    // if the encoder is not for webms (libvpx/libvpx-vp9), let's just do a single pass with the copied streams
    // the goal here is to copy everything (audio, subtitles, attachments, etc) as is, and encode the video stream
    // with the crf value in constant quality mode, if map is used in extra params, we will drop our mappings
    // this is an escape hatch for users that sometimes want to use other encoders like libx264 with copied streams (me)

    const mappings = userMapping
      ? []
      : args.inputs.flatMap((_, index) => ["-map", index.toString()]);

    const cmd = [
      "ffmpeg",
      "-hide_banner",
      "-progress",
      "pipe:1",
      ...inputs,
      ...outputSeeking,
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
      outFile,
      "-y",
    ];

    logger.info(
      queue.getStatus() + ": " + "{BLUE}Processing the single pass{/BLUE}",
      {
        logToConsole: true,
        fancyConsole: {
          colors: true,
          noNewLine: true,
          clearPreviousLine: true,
        },
      },
    );

    status.updateSinglePass();

    logger.info("Executing: " + cmd.join(" "));

    let previousProgressPercentage = 0;
    await runPass("single", cmd, args.cwd, (progress) => {
      if (duration === undefined) return;
      const newProgressPercentage = Math.trunc(
        (progress.outTime * 100) / duration,
      );

      if (Number.isFinite(newProgressPercentage) && newProgressPercentage !== previousProgressPercentage) {
        // only log unique percentage progress
        logger.info(
          `${queue.getStatus()}: {BLUE}${newProgressPercentage}%{/BLUE}`,
          {
            logToConsole: true,
            fancyConsole: {
              colors: true,
              noNewLine: true,
              clearPreviousLine: true,
            },
          },
        );

        status.updateSinglePass(newProgressPercentage);

        previousProgressPercentage = newProgressPercentage;
      }
    });

    if (forceKilled) {
      return;
    }

    const queueIsDone = queue.getProcessedCount() === queue.getTotalCount();

    logger.info(queue.getStatus() + ": {GREEN}100%{/GREEN}", {
      logToConsole: true,
      fancyConsole: {
        colors: true,
        noNewLine: queueIsDone ? false : true,
        clearPreviousLine: true,
      },
    });

    status.updateSinglePass(100);

    if (queueIsDone) {
      logger.info("All encodings done");
    }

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
        throw new EncodingError(`Cannot read subtitle file: ${args.subs}`);
      }
    }

    let subtitles = `subtitles=filename=${escapeSubtitleFilename(file)}`;
    const start = args.inputs.length === 1 && args.inputs[0].startTime;
    // With -copyts, input seeking already leaves frames on the source clock.
    const copyTimestamps = extraParams.lastIndexOf("-copyts") > extraParams.lastIndexOf("-nocopyts");
    if (start && !copyTimestamps) {
      const us = seekMicroseconds(start);
      if (Number.isSafeInteger(us) && us > 0) {
        const input = metadata?.[0] ?? probeLocalSubtitleInput(args);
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

  using output = stageWebmOutput(outFile, args);
  if (!output && duration === undefined && args.sizeLimit > 0) {
    throw new EncodingError(
      "Cannot enforce a WebM size limit on direct output without a known duration. " +
        "Use a regular local file, set -to after the inputs or disable the limit with --size-limit 0.",
    );
  }

  passLogFile = path.join(TEMP_PATH, CLI_NAME + "2pass");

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
    passLogFile,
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
    passLogFile,
    ...extraParams,
    output?.file ?? outFile,
    "-y",
  ];

  // Start with constant quality, then target a bitrate if the WebM is too large.
  const limitInBytes = args.sizeLimit * 1024 ** 2;
  let bitrate = 0;
  let triesCount = 1;

  while (true) {
    logger.info(
      `${queue.getStatus()}: {BLUE}Processing the first pass${triesCount > 1 ? ` {YELLOW}(try ${triesCount}){/YELLOW}` : ""}{/BLUE}`,
      {
        logToConsole: true,
        fancyConsole: {
          colors: true,
          noNewLine: true,
          clearPreviousLine: true,
        },
      },
    );

    status.updateFirstPass(triesCount);

    logger.info("Executing: " + firstPassCmd.join(" "));

    await runPass("first", firstPassCmd, args.cwd);

    if (forceKilled) {
      return;
    }

    logger.info(
      `${queue.getStatus()}: {BLUE}Processing the second pass${triesCount > 1 ? ` {YELLOW}(try ${triesCount}){/YELLOW}` : ""}{/BLUE}`,
      {
        logToConsole: true,
        fancyConsole: {
          colors: true,
          noNewLine: true,
          clearPreviousLine: true,
        },
      },
    );

    status.updateSecondPass(undefined, triesCount);

    logger.info("Executing: " + secondPassCmd.join(" "));

    let previousProgressPercentage = 0;
    const onProgress = (progress: ProgressSchema) => {
      if (duration === undefined) return;
      const newProgressPercentage = Math.trunc(
        (progress.outTime * 100) / duration,
      );

      if (Number.isFinite(newProgressPercentage) && newProgressPercentage !== previousProgressPercentage) {
        // only log unique percentage progress
        logger.info(
          `${queue.getStatus()}: {BLUE}${newProgressPercentage}%${triesCount > 1 ? ` {YELLOW}(try ${triesCount}){/YELLOW}` : ""}{/BLUE}`,
          {
            logToConsole: true,
            fancyConsole: {
              colors: true,
              noNewLine: true,
              clearPreviousLine: true,
            },
          },
        );

        status.updateSecondPass(newProgressPercentage, triesCount);

        previousProgressPercentage = newProgressPercentage;
      }
    };

    const oversizedBytes = await runPass(
      "second", secondPassCmd, args.cwd, onProgress, limitInBytes,
    );

    if (forceKilled) {
      return;
    }

    // Progress reports can be incomplete or redirected by --extra-params.
    const outputBytes = oversizedBytes || (output && limitInBytes > 0 ? output.size : 0);
    const decision = decideWebmRetry({
      attempt: triesCount,
      bitrate,
      duration,
      limitInBytes,
      outputBytes,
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

    logger.warn(
      `${queue.getStatus()}: {RED}${warning} (${setting}){/RED}`,
      {
        logToConsole: true,
        noDefaultColors: true,
        fancyConsole: {
          colors: true,
          noNewLine: false,
          clearPreviousLine: true,
        },
      },
    );

    if (decision.action === "stop") {
      throw new EncodingError(
        `Could not meet the ${args.sizeLimit} MiB size limit after ${triesCount} ${triesCount === 1 ? "attempt" : "attempts"}. ` +
          (duration === undefined
            ? "Cannot calculate a retry bitrate without a known duration. Set -to after the inputs, increase the limit or use --size-limit 0 to disable it."
            : "Increase the limit or use --size-limit 0 to disable it."),
      );
    }

    bitrate = decision.nextBitrate;
    for (const pass of [firstPassCmd, secondPassCmd]) {
      if (triesCount === 1) {
        pass[pass.lastIndexOf("-crf") + 1] = "10";
      }
      pass[pass.lastIndexOf("-b:v") + 1] = bitrate.toString();
    }

    logger.warn(
      `${queue.getStatus()}: {RED}Retrying with bitrate ${(bitrate / 1000).toFixed(2)}K{/RED}`,
      {
        logToConsole: true,
        noDefaultColors: true,
        fancyConsole: {
          colors: true,
          noNewLine: false,
          clearPreviousLine: false,
        },
      },
    );

    triesCount++;
  }

  output?.publish();
  const queueIsDone = queue.getProcessedCount() === queue.getTotalCount();

  logger.info(queue.getStatus() + ": {GREEN}100%{/GREEN}", {
    logToConsole: true,
    fancyConsole: {
      colors: true,
      noNewLine: queueIsDone ? false : true,
      clearPreviousLine: true,
    },
  });

  status.updateSecondPass(100, triesCount);

  if (queueIsDone) {
    logger.info("All encodings done");
  }
};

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
    throw new EncodingError(`Could not start FFmpeg for the ${pass} pass: ${error}`);
  }
  ffmpegProcess = child;

  // Drain both streams before starting another pass or reporting a failure.
  let oversizedBytes = 0;
  const [code, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
    processStdout(child, (progress) => {
      onProgress?.(progress);
      if (limitInBytes !== 0 && !oversizedBytes && progress.totalSize > limitInBytes) {
        oversizedBytes = progress.totalSize;
        child.kill("SIGKILL");
      }
    }),
  ]);

  if (code !== 0 && !forceKilled && !oversizedBytes) {
    throw new EncodingError(
      `FFmpeg failed during the ${pass} pass (exit code ${code}).\n${stderr.trimEnd()}`,
    );
  }
  return oversizedBytes;
};

const processStdout = async (
  process: Subprocess,
  onProgress: (progress: ProgressSchema) => void,
) => {
  for await (const chunk of process.stdout) {
    const text = new TextDecoder().decode(chunk);

    const data: Record<string, string> = {};

    text.split("\n").forEach((line) => {
      const [key, value] = line.split("=");

      if (!key || !value) {
        return;
      }

      data[key.trim()] = value.trim();
    });

    const parsedProgress = ProgressSchema.safeParse(data);

    if (!parsedProgress.success) {
      // values can be N/A, skip them to keep showing the previous values
      continue;
    }

    onProgress(parsedProgress.data);
  }
};

const kill = async () => {
  if (!ffmpegProcess || ffmpegProcess.killed) {
    return;
  }

  logger.info(`Killing ffmpeg (PID: ${ffmpegProcess.pid})`);

  forceKilled = true;
  ffmpegProcess.kill("SIGKILL");

  await ffmpegProcess.exited;

  logger.warn("ffmpeg was killed");

  logger.info(queue.getStatus() + ": {RED}Killed{/RED}", {
    logToConsole: true,
    fancyConsole: {
      colors: true,
      noNewLine: false,
      clearPreviousLine: true,
    },
  });

  removePassLogFile();
};

const removePassLogFile = () => {
  if (!passLogFile) {
    return;
  }

  const file = passLogFile + "-0.log";
  passLogFile = undefined;

  try {
    logger.info("Deleting the pass log file: " + file);

    unlinkSync(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }

    logger.error("Couldn't delete pass log file: " + file);

    if (error instanceof Error) {
      logger.error(error.message);
    }
  }
};

const generateRandomFilename = () =>
  Date.now() +
  Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, "0");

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
function probeLocalSubtitleInput(args: ArgsSchema) {
  const file = args.inputs[0].file.replace(/^file:/, "");
  const local = path.isAbsolute(file) ? file : args.cwd + path.sep + file;
  try {
    if (statSync(local).isFile()) return getInputMetadata(args).data?.[0];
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

const deduceDuration = (args: ArgsSchema) => {
  if (args.output?.stopTime) {
    return { duration: segmentDuration(getSeconds(args.output.stopTime), args.output.startTime) };
  }

  const { data: metadata, error } = getInputMetadata(args);
  if (error) {
    throw new EncodingError("Error reading the input metadata: " + error.message);
  }

  // The longest input is only a usable estimate if every input has a known end.
  let longest = 0;
  for (const [index, input] of args.inputs.entries()) {
    const end = input.stopTime ? getSeconds(input.stopTime) : metadata[index].format.duration;
    const duration = segmentDuration(end, input.startTime);
    if (duration === undefined) return { duration, metadata };
    longest = Math.max(longest, duration);
  }
  return { duration: longest || undefined, metadata };
};

const getInputMetadata = ({ inputs, cwd }: ArgsSchema) => {
  const inputsMetadata: FFProbeSchema[] = [];

  try {
    inputs.forEach(({ file }) => {
      const ffprobeProcess = Bun.spawnSync([
        "ffprobe",
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-print_format",
        "json",
        file,
      ], { cwd });

      if (!ffprobeProcess.success) {
        const reason = ffprobeProcess.stderr.toString().trim();
        throw new Error(reason || "Error reading the file " + file);
      }

      const parsedOutput = FFProbeSchema.safeParse(
        JSON.parse(ffprobeProcess.stdout.toString()),
      );

      if (!parsedOutput.success) {
        throw new Error(
          "Error parsing the output from ffprobe: " +
            JSON.stringify(parsedOutput.error.flatten().fieldErrors, null, 2),
        );
      }

      inputsMetadata.push(parsedOutput.data);
    });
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

export const ffmpeg = { kill, encode };
