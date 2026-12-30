import { EncodingError } from "./encoding-error";
import { stageWebmOutput } from "./webm-output";
import { queue } from "./queue";
import { status } from "./status";
import { logger } from "./logger";
import { CLI_NAME, MAX_WEBM_ATTEMPTS } from "./constants";
import { accessSync, constants, unlinkSync } from "fs";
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
  const duration = await deduceDuration(args);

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
      const newProgressPercentage = Math.trunc(
        (progress.outTime * 100) / duration,
      );

      if (newProgressPercentage !== previousProgressPercentage) {
        // only log unique percentage progress
        logger.info(
          `${queue.getStatus()}: {BLUE}${Math.trunc((progress.outTime * 100) / duration)}%{/BLUE}`,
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

    const subtitles = `subtitles=filename=${escapeSubtitleFilename(file)}`;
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

  using output = stageWebmOutput(outFile, args);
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
      const newProgressPercentage = Math.trunc(
        (progress.outTime * 100) / duration,
      );

      if (newProgressPercentage !== previousProgressPercentage) {
        // only log unique percentage progress
        logger.info(
          `${queue.getStatus()}: {BLUE}${Math.trunc((progress.outTime * 100) / duration)}%${triesCount > 1 ? ` {YELLOW}(try ${triesCount}){/YELLOW}` : ""}{/BLUE}`,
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

    let oversizedBytes = await runPass(
      "second", secondPassCmd, args.cwd, onProgress, limitInBytes,
    );

    if (forceKilled) {
      return;
    }

    // Progress reports can be incomplete or redirected by --extra-params.
    if (output && !oversizedBytes && limitInBytes > 0) {
      const size = output.size;
      if (size > limitInBytes) {
        oversizedBytes = size;
      }
    }

    if (!oversizedBytes) {
      break;
    }

    const offsetPercentage = Number(
      (((oversizedBytes - limitInBytes) / limitInBytes) * 100).toFixed(3),
    );

    const warning = offsetPercentage >= 1000
      ? `Output reached ${formatSize(oversizedBytes)}, exceeding a limit of ${formatSize(limitInBytes)}`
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

    const nextBitrate =
      triesCount === 1
        ? Math.floor((limitInBytes / duration) * 8)
        : bitrate - Math.floor((Math.max(offsetPercentage, 0.02) / 100) * bitrate);

    if (
      triesCount >= MAX_WEBM_ATTEMPTS ||
      !Number.isFinite(nextBitrate) ||
      nextBitrate <= 0 ||
      nextBitrate === bitrate
    ) {
      throw new EncodingError(
        `Could not meet the ${args.sizeLimit} MiB size limit after ${triesCount} ${triesCount === 1 ? "attempt" : "attempts"}. ` +
          "Increase the limit or use --size-limit 0 to disable it.",
      );
    }

    bitrate = nextBitrate;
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
  const parts = timestamp.split(":").map(Number);

  let seconds = 0;

  while (parts.length) {
    seconds = seconds * 60 + (parts.shift() || 0);
  }

  return Number(seconds.toFixed(3));
};

// Escape the filename for the filter option, then for the enclosing filtergraph.
const escapeSubtitleFilename = (file: string) =>
  file.replace(/[\\':\s]/g, "\\$&").replace(/[\\'\[\],;\s]/g, "\\$&");

const deduceDuration = async (args: ArgsSchema) => {
  // if output seeking stop time is set with no output start time, the
  // duration will be the stop time
  if (args.output?.stopTime && !args.output?.startTime) {
    return getSeconds(args.output.stopTime);
  } else if (args.output?.startTime && args.output?.stopTime) {
    // if both output seeking start and stop times are set, let's remove
    // the start time from the stop time
    return getSeconds(args.output.stopTime) - getSeconds(args.output.startTime);
  }

  const { data: metadata, error } = getInputMetadata(args);

  if (error) {
    throw new EncodingError("Error reading the input metadata: " + error.message);
  }

  // the following is a very simplistic approach to deduce the duration
  // but should work for most cases

  // the duration is only used for bitrate calculation for size limited
  // webms and the percentage that is shown during the encoding process

  // no output seeking, let's just pick the longest
  const durations = getInputDurations(args.inputs, metadata);

  return Math.max(...durations);
};

const getInputDurations = (
  inputs: ArgsSchema["inputs"],
  metadata: FFProbeSchema[],
) =>
  metadata.map((input, index) => {
    if (inputs[index].startTime && inputs[index].stopTime) {
      return (
        getSeconds(inputs[index].stopTime) - getSeconds(inputs[index].startTime)
      );
    }

    if (inputs[index].startTime) {
      return input.format.duration - getSeconds(inputs[index].startTime);
    }

    if (inputs[index].stopTime) {
      return getSeconds(inputs[index].stopTime);
    }

    return input.format.duration;
  });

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
