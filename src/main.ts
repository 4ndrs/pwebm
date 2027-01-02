import { claimQueue } from "./recovery";
import { ffmpeg } from "./ffmpeg";
import { queue } from "./queue";
import { logger } from "./logger";
import { CLI_NAME } from "./constants";
import { cleanExit } from "./utils";
import { ipcServer } from "./ipc/server";
import { ipcClient, requireIdle } from "./ipc/client";
import { parsedArgs, recovered, restoring } from "./args";

const argv = Bun.argv.slice(2);

logger.info("argv: " + argv.join(" "));

process.title = CLI_NAME;

process.on("SIGINT", () => {
  logger.warn("Received SIGINT, aborting processing");

  cleanExit(130);
});

process.on("SIGTERM", () => {
  logger.warn("Received SIGTERM, aborting processing");

  cleanExit(143);
});

process.on("SIGHUP", () => {
  logger.warn("Received SIGHUP, aborting processing");

  cleanExit(129);
});

process.on("uncaughtException", (error) => {
  let message = error.message;

  message = error.stack ? `${message}\n${error.stack}` : message;

  logger.error("Uncaught exception: " + message);

  cleanExit(1, true);
});

process.on("unhandledRejection", (reason) => {
  let message: string;

  if (reason instanceof Error) {
    message = reason.message;

    message = reason.stack ? `${message}\n${reason.stack}` : message;
  } else {
    message = JSON.stringify(reason, null, 2);
  }

  logger.error("Unhandled rejection: " + message);

  cleanExit(1, true);
});

// let's check if ffmpeg and ffprobe are available before encoding anything
try {
  const ffmpegProcess = Bun.spawnSync(["ffmpeg", "-hide_banner", "-version"]);

  if (!ffmpegProcess.success) {
    throw new Error(ffmpegProcess.stderr.toString());
  }
  // FFmpeg 6 introduced per-stream mux statistics (libavformat 60).
  const version = /^libavformat\s+(\d+)\./m.exec(ffmpegProcess.stdout.toString());
  ffmpeg.hasMuxStats = Number(version?.[1]) >= 60;
} catch (error) {
  logger.error(
    "Error checking ffmpeg executable" +
      (error instanceof Error ? `: ${error.message}` : ""),
  );

  process.exit(1);
}

try {
  const ffprobeProcess = Bun.spawnSync(["ffprobe", "-hide_banner", "-version"]);

  if (!ffprobeProcess.success) {
    throw new Error(ffprobeProcess.stderr.toString());
  }
} catch (error) {
  logger.error(
    "Error checking ffprobe executable" +
      (error instanceof Error ? `: ${error.message}` : ""),
  );

  process.exit(1);
}

async function startQueue() {
  if (restoring) {
    await requireIdle(true);
  } else {
    try {
      await ipcClient.sendMessage({
        // Older queues must reject retries rather than ignore their output protections.
        type: parsedArgs.retry ? "retry" : "enqueue",
        data: parsedArgs,
      });
      logger.info("Sent the encoding parameters to the already running instance", {
        logToConsole: true,
      });
      return;
    } catch (error) {
      // A lost acknowledgement can mean the request is already in the queue.
      if (!(error instanceof Error && "code" in error &&
          (error.code === "ENOENT" || error.code === "ECONNREFUSED"))) {
        const action = parsedArgs.retry ? "retry" : "submission";
        logger.error(`Could not confirm ${action} with the running queue. Check its version and queue before retrying.`);
        process.exit(1);
      }
      if (error.code === "ECONNREFUSED") await requireIdle(true);
    }
  }

  ipcServer.start();
  if (restoring) queue.restore(recovered);
  else if (!claimQueue() || !queue.push(parsedArgs)) {
    ipcServer.stop();
    logger.error("Another queue owns recovery. Check the running instance.");
    process.exit(1);
  }
  await queue.processQueue();
  ipcServer.stop();
}

await startQueue();
