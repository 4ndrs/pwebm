import { queue } from "./queue";
import { status } from "./status";
import { logger } from "./logger";
import { CLI_NAME, MAX_WEBM_ATTEMPTS } from "./constants";
import { cleanExit } from "./utils";
import { statSync, unlinkSync } from "fs";
import { ArgsSchema } from "./schema/args";
import { FFProbeSchema } from "./schema/ffprobe";
import { ProgressSchema } from "./schema/ffmpeg";
import { Subprocess as _Subprocess } from "bun";
import { TEMP_PATH, NULL_DEVICE_PATH } from "./paths";

import path from "path";

type Subprocess = _Subprocess<"ignore", "pipe", "pipe">;

let stderr: string;
let forceKilled = false;
let passLogFile: string | undefined;
let ffmpegProcess: Subprocess | undefined;

const encode = async (args: ArgsSchema) => {
  const duration = await deduceDuration(args);
  const startPass = (cmd: string[]) =>
    Bun.spawn({ cmd, cwd: args.cwd, stderr: "pipe" });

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

  const encoder = args.extraParams?.includes("-c:v")
    ? args.extraParams[args.extraParams.lastIndexOf("-c:v") + 1]
    : args.encoder;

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

    stderr = "";

    const singlePassProcess = startPass(cmd);

    ffmpegProcess = singlePassProcess;

    let previousProgressPercentage = 0;

    processStdout(singlePassProcess, (progress) => {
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
      // need duration
    });

    processStderr(singlePassProcess);

    await singlePassProcess.exited;

    if (ffmpegProcess.exitCode !== 0 && !forceKilled) {
      logger.error("\n" + stderr);

      logger.error(
        "Error processing the single pass, ffmpeg exited with code: " +
          ffmpegProcess.exitCode,
      );

      await cleanExit(1);
    }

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

  // this is just for convenience to quick burn subtitles for single input streams
  // picks the first input file and burns its subtitles to the output stream
  // this won't work with input seeking since they will be de-synced
  const subtitles = `subtitles=${escapeSpecialCharacters(args.inputs[0].file)}`;

  if (args.subs && args.vf) {
    vf[1] += "," + subtitles;
  } else if (args.subs) {
    vf.push("-vf", subtitles);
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
    outFile,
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

    stderr = "";

    const firstPassProcess = startPass(firstPassCmd);

    ffmpegProcess = firstPassProcess;

    processStderr(firstPassProcess);

    await firstPassProcess.exited;

    if (firstPassProcess.exitCode !== 0 && !forceKilled) {
      logger.error("\n" + stderr);

      logger.error(
        "Error processing the single pass, ffmpeg exited with code: " +
          ffmpegProcess.exitCode,
      );

      removePassLogFile();

      await cleanExit(1);
    }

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

    stderr = "";

    const secondPassProcess = startPass(secondPassCmd);

    ffmpegProcess = secondPassProcess;

    let previousProgressPercentage = 0;

    let oversizedBytes = 0;
    const progressDone = processStdout(secondPassProcess, (progress) => {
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

      if (
        limitInBytes !== 0 &&
        !oversizedBytes &&
        progress.totalSize > limitInBytes
      ) {
        oversizedBytes = progress.totalSize;
        secondPassProcess.kill("SIGKILL");
      }
    });

    await Promise.all([
      secondPassProcess.exited,
      progressDone,
      processStderr(secondPassProcess),
    ]);

    if (forceKilled) {
      return;
    }

    // Progress reports can be incomplete or redirected by --extra-params.
    if (!oversizedBytes && limitInBytes > 0 && secondPassProcess.exitCode === 0) {
      const output = statSync(path.resolve(args.cwd, outFile), {
        throwIfNoEntry: false,
      });
      if (output?.isFile() && output.size > limitInBytes) {
        oversizedBytes = output.size;
      }
    }

    if (!oversizedBytes) {
      break;
    }

    const offsetPercentage = Number(
      (((oversizedBytes - limitInBytes) / limitInBytes) * 100).toFixed(3),
    );

    logger.warn(
      `${queue.getStatus()}: {RED}File size is greater than the limit by ${offsetPercentage}% with ${triesCount === 1 ? "crf " + args.crf : "bitrate " + (bitrate / 1000).toFixed(2) + "K"}{/RED}`,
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
      logger.error(
        `Could not meet the ${args.sizeLimit} MiB size limit after ${triesCount} ${triesCount === 1 ? "attempt" : "attempts"}. ` +
          "The output may be incomplete. Increase the limit or use --size-limit 0 to disable it.",
      );
      ffmpegProcess = undefined;
      removePassLogFile();
      return cleanExit(1);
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

  if (ffmpegProcess.exitCode !== 0) {
    logger.error("\n" + stderr);

    logger.error(
      "Error processing the second pass, ffmpeg exited with code: " +
        ffmpegProcess.exitCode,
    );

    await cleanExit(1);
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

  status.updateSecondPass(100, triesCount);

  if (queueIsDone) {
    logger.info("All encodings done");
  }

  removePassLogFile();
};

const processStderr = async (process: Subprocess) => {
  for await (const chunk of process.stderr) {
    stderr += new TextDecoder().decode(chunk);
  }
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

  let file = passLogFile + "-0.log";

  try {
    logger.info("Deleting the pass log file: " + file);

    unlinkSync(file);

    passLogFile = undefined;
  } catch (error) {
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

const escapeSpecialCharacters = (value: string) =>
  value
    // Square brackets
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    // Single quotes
    .replace(/'/g, "\\\\\\'")
    // Semicolon
    .replace(/;/g, "\\;")
    // Colon
    .replace(/:/g, "\\\\:")
    // Comma
    .replace(/,/g, "\\,");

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
    logger.error("Error reading the input metadata");
    logger.error(error.message);

    return await cleanExit(1);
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
        throw new Error("Error reading the file " + file);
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
