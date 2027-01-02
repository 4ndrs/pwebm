import { queue } from "./queue";
import { logger } from "./logger";
import { ipcServer } from "./ipc/server";

type AssertNever = (value: never) => never;

export const assertNever: AssertNever = (value) => {
  throw new Error(`Unexpected value: ${value}`);
};

export const cleanExit = async (code: number, unexpected = false) => {
  logger.info("Exiting cleanly...");

  if (!await queue.abortProcessing(unexpected)) return;
  ipcServer.stop();
  process.exit(code);
};
