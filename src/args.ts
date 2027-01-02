import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import {
  LICENSE,
  VERSION,
  HOMEPAGE,
  CLI_NAME,
  DESCRIPTION,
  MAX_WEBM_ATTEMPTS,
} from "./constants";

import { RecoveryCommand } from "./schema/recovery";
import { HistoryCommand, HistoryId } from "./schema/history";
import { safeText } from "./terminal";
import { config } from "./config";
import { QueueAction, QueueCommand, RequestAction } from "./schema/ipc";
import { ipcClient, requireIdle } from "./ipc/client";
import { ArgsSchema } from "./schema/args";

const RECOGNIZED_ARGS = [
  "-h",
  "--help",
  "-v",
  "--version",
  "-kill",
  "-status",
  "-i",
  "-ss",
  "-to",
  "-vf",
  "-c:v",
  "-deadline",
  "-crf",
  "-cpu-used",
  "-subs",
  "--subs-file",
  "--no-subs",
  "-sl",
  "--size-limit",
  "-ep",
  "--extra-params",
  "--video-path",
  "--no-log-file",
  "--no-retry",
  "--no-history",
  "--progress-details",
];

const printUsage = () => {
  const usage = `Usage: ${CLI_NAME} [options] [[infile options] -i infile]... [outfile options] [outfile] [extra params]

${DESCRIPTION}

The queue continues after a failed encode. The main instance exits with code 1 if any request failed.

Positional arguments:
  [outfile]                 The output file. Relative paths use the submitting directory, even when queued.
                            Regular local WebM files are replaced only after a successful encode.
                            If not specified, a generated unix timestamp as filename will be used
                            and saved to the directory set in the --video-path option

Options:
  -h, --help                 Show this help message
  -v, --version              Show version information
  -kill                      Terminate the running ${CLI_NAME} instance, if there is any
  --mpv-bridge               Print the bundled mpv bridge path when supported
  --queue                    List active and waiting requests with IDs
  --pause-queue              Finish the current request and hold waiting requests
  --resume-queue             Resume a paused queue
  --cancel ID                Cancel one request, leaving the rest of the queue intact
  --prioritize ID            Move a waiting request to the front of the queue
  --recovery                 List interrupted, waiting and blocked requests after a crash
  --restore-queue            Restart safe unfinished requests from the beginning
  --discard-recovery         Forget all unfinished requests without deleting media
  --history                  List recent encoding results, newest first
  --show ID                  Inspect one result by history ID
  --retry ID [options] [out] Queue a saved request again. Existing files are protected.
                             Override --size-limit, -crf, -cpu-used or -deadline
  --no-retry                 Keep a summary without saving retry or recovery settings
  --clear-history            Delete all saved results and retry settings, keeping media
  --no-history               Skip history and recovery for this request
  -status                    Show JSON status with the current request and queue total while encoding
  -i <input>                 The input file to encode
  -ss <start_time>           The start time (same as ffmpeg's -ss)
  -to <stop_time>            The stop time (same as ffmpeg's -to)
  -vf <filters>              The set of video filters to pass to ffmpeg
  -c:v <encoder>             The video encoder to use (default is ${config.encoder})
  -deadline {good,best}      The deadline for libvpx-vp9; good is the recommended one, best has the best
                             compression efficiency but takes the most time (default is ${config.deadline})
  -crf <value>               The crf to use (default is ${config.crf})
  -cpu-used {0,1,2,3,4,5}    The cpu-used for libvpx-vp9; a number between 0 and 5 inclusive, the higher
                             the number the faster the encoding will be with a quality trade-off (default is ${config.cpuUsed})
  -subs                      Burn subtitles from the first input into WebM
  --subs-file <path>         Burn an external subtitle file into WebM (requires libass)
                             Use source timestamps. With one input, seek before or after -i
                             With multiple inputs, seek after the inputs. Timestamp filters can shift cues
  --no-subs                  Disable subtitle burning for this request, even with subs = true
                             The last of -subs, --subs-file and --no-subs wins
  -sl, --size-limit <limit>  The size limit of the output file in MiB, use 0 for no limit (default is ${config.sizeLimit})
                             A positive limit requires a regular local file (file: also requires a known duration)
                             WebM encoding stops after at most ${MAX_WEBM_ATTEMPTS} attempts, including the initial encode
  --video-path <path>        The video path where the video files are stored (default is ${config.videoPath})
                             this is overridden if the output file is specified
  --progress-details         Show codec and encoding settings above terminal progress
  --no-log-file              Skip this process’s log and this request’s history and recovery
                              Starting a queue this way disables all three for the whole queue
  -ep, --extra-params <params>
                             The extra parameters to pass to ffmpeg, these will be appended making it
                             possible to override some defaults. This option has to be the last one, everything
                             will be passed as is to ffmpeg

Examples:
  ${CLI_NAME} --retry 42 --size-limit 6 new.webm
  ${CLI_NAME} --progress-details -i input.mkv clip.webm
  ${CLI_NAME} -i "/tmp/Videos/nijinosaki.mkv" -ss 00:00:02.268 -to 00:00:10.310
  ${CLI_NAME} -i "/tmp/Videos/nijinosaki.mkv" --size-limit 6 -subs --extra-params -map 0:a -c:a libopus -b:a 128k`;

  console.info(usage);
};

const logMissingArg = (arg: string) =>
  console.error(`The ${arg} flag requires an argument`);

const logInvalidNumber = (arg: string, value: number) =>
  console.error(
    `The ${arg} flag requires a number. "${value}" is not a valid number`,
  );

const argv = Bun.argv.slice(2);

const recovery = RecoveryCommand.safeParse(argv[0]).data;
export const restoring = recovery === "--restore-queue";
export let recovered: import("./recovery").Recovered[] = [];
if (recovery) {
  if (argv.length !== 1) {
    console.error("Usage: pwebm " + argv[0]);
    process.exit(1);
  }
  const { recoveryCommand } = await import("./recovery");
  try {
    await requireIdle();
    recovered = recoveryCommand(recovery);
  } catch {
    console.error("Could not access recovery. Check for a running queue or a damaged or non-private store.");
    process.exit(1);
  }
  if (!restoring) process.exit();
  if (!recovered.length) process.exit(1);
}

if (["--history", "--show", "--clear-history"].includes(argv[0])) {
  const command = HistoryCommand.safeParse(argv);
  if (!command.success) {
    console.error(`Usage: pwebm ${argv[0]}${argv[0] === "--show" ? " ID" : ""}`);
    process.exit(1);
  }
  const { historyCommand } = await import("./history");
  process.exit(historyCommand(command.data));
}

if (argv.length === 1 && argv[0] === "--mpv-bridge") {
  if (process.platform !== "win32") {
    const bridge = join(import.meta.dir, "..", "pwebm-bridge.run");
    try {
      accessSync(bridge, constants.X_OK);
      console.info(bridge);
    } catch {
      // A copy without executable permissions can still use -status.
    }
  }
  process.exit();
}

const needsId = RequestAction.safeParse(argv[0]).success;
if (needsId || QueueAction.safeParse(argv[0]).success) {
  const [action, value] = argv;
  const command = QueueCommand.safeParse({ action, id: Number(value) });
  if (!command.success || argv.length !== (needsId ? 2 : 1) || (needsId && !/^[1-9]\d*$/.test(value))) {
    console.error(`Usage: pwebm ${action}${needsId ? " ID" : ""}`);
    process.exit(1);
  }
  try {
    console.info(await ipcClient.sendMessage({ type: "queue", data: command.data }));
  } catch (error) {
    console.error(error instanceof Error && "code" in error && error.code === "ENOENT"
      ? "No current main instance running"
      : safeText(error instanceof Error ? error.message : "Queue command failed"));
    process.exit(1);
  }
  process.exit();
}

let rawArgs: Partial<ArgsSchema> = recovered[0]?.args ?? {};
const retry = argv[0] === "--retry";
const retryId = retry ? HistoryId.safeParse(argv[1]).data : undefined;
if (retry && !retryId) {
  console.error("Usage: pwebm --retry ID [options] [output]");
  process.exit(1);
}

let skip = false;
let isExtraParam = false;
let seeking: { startTime?: string; stopTime?: string } | undefined;

const skipNext = () => (skip = true);

for (let index = retry ? 2 : restoring ? 1 : 0; index < argv.length; index++) {
  const arg = argv[index];

  if (skip) {
    skip = false;
    continue;
  }

  if (isExtraParam) {
    rawArgs.extraParams?.push(arg);
    continue;
  }

  if (retry && arg.startsWith("-") && ![
    "-sl", "--size-limit", "-crf", "-deadline", "-cpu-used", "--progress-details",
    "--no-history", "--no-log-file", "--no-retry",
  ].includes(arg)) {
    console.error(`Unsupported retry option: ${safeText(arg)}`);
    process.exit(1);
  }

  if (arg.startsWith("-") && !RECOGNIZED_ARGS.includes(arg)) {
    printUsage();

    console.error(`Unrecognized argument: ${safeText(arg)}`);

    process.exit(1);
  }

  if (["-h", "--help"].includes(arg)) {
    printUsage();

    process.exit();
  }

  if (["-v", "--version"].includes(arg)) {
    const license = await Bun.file(new URL("../LICENSE", import.meta.url)).text();
    const notices = license
      .split(/\r?\n/)
      .filter((line) => line.startsWith("Copyright (c) "));

    console.info(
      [
        `${CLI_NAME} version ${VERSION}`,
        ...notices,
        `Licensed under the ${LICENSE} License`,
        HOMEPAGE,
      ].join("\n"),
    );
    process.exit();
  }

  if (arg === "-kill") {
    try {
      await ipcClient.sendMessage({ type: "kill" });

      console.info("Main instance successfully killed");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        console.error("Couldn't kill the main instance");
      }

      process.exit(1);
    }

    process.exit();
  }

  if (arg === "-status") {
    try {
      const status = await ipcClient.sendMessage({ type: "status" });

      console.info(JSON.stringify(status, null, 2));
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code !== "ENOENT"
      ) {
        console.error("Couldn't get the status of the main instance");
      }

      process.exit(1);
    }

    process.exit();
  }

  if (!arg.startsWith("-") && !arg.startsWith("--")) {
    if (rawArgs.output?.file) {
      console.error("Only one output file is allowed");

      console.debug(
        `Current output file: ${safeText(rawArgs.output.file)}, new file: ${safeText(arg)}`,
      );

      process.exit(1);
    }

    if (!rawArgs.output) {
      rawArgs.output = {};
    }

    rawArgs.output.file = arg;

    continue;
  }

  if (arg === "-ss") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    if (!seeking) {
      seeking = {};
    }

    seeking.startTime = argv[index + 1];

    skipNext();

    continue;
  }

  if (arg === "-to") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    if (!seeking) {
      seeking = {};
    }

    seeking.stopTime = argv[index + 1];

    skipNext();

    continue;
  }

  if (arg === "-i") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    if (!rawArgs.inputs) {
      rawArgs.inputs = [];
    }

    rawArgs.inputs.push({
      file: argv[index + 1],
      ...seeking,
    });

    seeking = undefined;

    skipNext();

    continue;
  }

  if (arg === "--subs-file") {
    const file = argv[index + 1];
    if (!file || file.startsWith("-")) {
      logMissingArg(arg);
      process.exit(1);
    }

    rawArgs.subs = file;
    skipNext();
    continue;
  }

  if (arg === "-subs" || arg === "--no-subs") {
    rawArgs.subs = arg === "-subs";

    continue;
  }

  if (arg === "-sl" || arg === "--size-limit") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    const sizeLimit = Number(argv[index + 1]);

    if (isNaN(sizeLimit)) {
      logInvalidNumber(arg, sizeLimit);

      process.exit(1);
    }

    rawArgs.sizeLimit = sizeLimit;

    skipNext();

    continue;
  }

  if (arg === "-ep" || arg === "--extra-params") {
    if (argv[index + 1] === undefined) {
      logMissingArg(arg);

      process.exit(1);
    }

    isExtraParam = true;

    rawArgs.extraParams = [];

    continue;
  }

  if (arg === "--video-path") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    rawArgs.videoPath = argv[index + 1];

    skipNext();

    continue;
  }

  if (arg === "--progress-details") {
    rawArgs.progressDetails = true;
    continue;
  }

  if (arg === "--no-retry") {
    rawArgs.saveRetry = false;
    continue;
  }

  if (arg === "--no-history") {
    rawArgs.noHistory = true;
    continue;
  }

  if (arg === "--no-log-file") {
    rawArgs.noLogFile = true;

    continue;
  }

  if (arg === "-crf") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    const crf = Number(argv[index + 1]);

    if (isNaN(crf)) {
      logInvalidNumber(arg, crf);

      process.exit(1);
    }

    rawArgs.crf = crf;

    skipNext();

    continue;
  }

  if (arg === "-cpu-used") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    const cpuUsed = Number(argv[index + 1]);

    if (isNaN(cpuUsed)) {
      logInvalidNumber(arg, cpuUsed);

      process.exit(1);
    }

    if (ArgsSchema.shape.cpuUsed.safeParse(cpuUsed).success === false) {
      console.error(
        `The ${arg} flag requires a number between 0 and 5 inclusive. "${cpuUsed}" is out of that range`,
      );

      process.exit(1);
    }

    rawArgs.cpuUsed = cpuUsed as 0 | 1 | 2 | 3 | 4 | 5;

    skipNext();

    continue;
  }

  if (arg === "-deadline") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    if (!["good", "best"].includes(argv[index + 1])) {
      console.error(
        `The ${arg} flag requires either "good" or "best". "${argv[index + 1]}" is not a valid value`,
      );

      process.exit(1);
    }

    rawArgs.deadline = argv[index + 1] as "good" | "best";

    skipNext();

    continue;
  }

  if (arg === "-c:v") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    rawArgs.encoder = argv[index + 1];

    skipNext();

    continue;
  }

  if (arg === "-vf") {
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("-")) {
      logMissingArg(arg);

      process.exit(1);
    }

    rawArgs.vf = argv[index + 1];

    skipNext();

    continue;
  }
}

if (seeking) {
  rawArgs.output = { ...rawArgs.output, ...seeking };

  seeking = undefined;
}

if (retryId) {
  const { loadRetry } = await import("./history");
  const { restoreRetry } = await import("./retry");
  try {
    rawArgs = restoreRetry(retryId, loadRetry(retryId), rawArgs);
  } catch (error) {
    console.error(safeText(error instanceof Error ? error.message : "Could not retry request."));
    process.exit(1);
  }
}

if (!rawArgs.inputs) {
  printUsage();

  // if the user isn't using any of the quick actions we require the -i flag
  console.error("Input file is required");

  process.exit(1);
}

const parsed = ArgsSchema.safeParse(rawArgs);

if (!parsed.success) {
  console.error("Error parsing the arguments");

  console.error(JSON.stringify(parsed.error.flatten().fieldErrors, null, 2));

  process.exit(1);
}

export const parsedArgs = parsed.data;
