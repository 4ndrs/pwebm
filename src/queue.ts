import { activate, block, conflict, forget, remember, updateQueue, type Recovered } from "./recovery";
import { checkSources, captureSources } from "./retry";
import { seekRange } from "./request";
import { status } from "./status";
import type { QueueCommand } from "./schema/ipc";
import { basename } from "node:path";
import { safeText, interactive, TerminalProgress, type Pass } from "./terminal";
import { PublicationError } from "./webm-output";
import { EncodingError } from "./encoding-error";
import { ffmpeg } from "./ffmpeg";
import { logger } from "./logger";
import type { ArgsSchema } from "./schema/args";
import { parsedArgs } from "./args";
import { recordHistory, type HistoryRequest } from "./history";

type Request = HistoryRequest & {
  id: number;
  recoveryId?: number;
  existingOutput?: string;
  restored?: Recovered["restored"];
};

const store: {
  active?: Request;
  pause?: ReturnType<typeof Promise.withResolvers<void>>;
  nextId: number;
  total: number;
  abort: boolean;
  queue: Request[];
  processing: boolean;
} = {
  nextId: 1,
  total: 0,
  queue: [],
  abort: false,
  processing: false,
};

let terminal: TerminalProgress | undefined;
let refresh: (() => void) | undefined;

const start = (file: string, encoder: string, args: ArgsSchema) => {
  if (store.active) store.active.file = file;
  if (interactive) {
    terminal = new TerminalProgress(file, encoder, args, () => `${getProcessedCount()}/${store.total}`);
  }
};

const showProgress = (pass: Pass, tries = 1, percentage?: number) => {
  if (store.active) store.active.attempts = tries;
  const percent = percentage === undefined ? undefined : Math.max(0, Math.min(99, percentage));
  const message = percent === undefined ? `Processing the ${pass} pass` : `${percent}%`;
  const render = (onlyConsole: boolean) => {
    terminal?.update(pass, tries, percent);
    if (!onlyConsole || !terminal) {
      logger.info(`${getStatus()}: ${message}${tries > 1 ? ` (try ${tries})` : ""}`, {
        logToConsole: !terminal, onlyConsole,
      });
    }
  };
  refresh = () => render(true);
  render(false);
};

// Commit before the filesystem operation. A crash between publication and
// history must leave an ambiguous record, even if the output is later moved.
function publishing() {
  const request = store.active;
  if (!request?.recoveryId) return;
  if (request.restored) {
    const reason = conflict(request.args, request.restored);
    if (reason) throw new EncodingError(reason, reason);
  }
  block(request.recoveryId, "Publication interrupted. Check the destination.");
}

const done = () => {
  terminal?.done();
  logger.info(getStatus() + ": 100%", { logToConsole: !terminal });
  if (getProcessedCount() === store.total) logger.info("All encodings done");
};

function restore(jobs: Recovered[]) {
  if (jobs.some(job => job.paused)) store.pause = Promise.withResolvers<void>();
  for (const job of jobs) {
    store.queue.push({ ...job, id: store.nextId++, attempts: 0 });
    store.total++;
  }
}

const push = (args: ArgsSchema) => {
  if (store.abort) return false;
  if (parsedArgs.noLogFile) args.noHistory = true;
  const snapshot = remember(args, !!store.pause);
  if (snapshot === false) return false;
  store.queue.push({ id: store.nextId++, args, attempts: 0, ...snapshot });
  store.total++;
  status.refresh();
  refresh?.();
  return true;
};

function requests() {
  return store.active ? [store.active, ...store.queue] : store.queue;
}

const abortProcessing = async (unexpected = false) => {
  if (!store.processing || store.abort) return true;
  try {
    if (!unexpected) updateQueue(requests(), "stop");
  } catch {
    logger.error("Could not clear recovery. Queue stop refused. Check the recovery file and retry.");
    return false;
  }
  store.abort = true;
  store.pause?.resolve();
  terminal?.clear();
  const stopped = ffmpeg.kill();
  const cancelled = store.queue.splice(0);
  if (store.active) cancelled.push(store.active);
  if (!unexpected) recordHistory(cancelled, "cancelled");
  await stopped;
  return true;
};

const processQueue = async () => {
  if (store.processing) {
    return;
  }

  store.processing = true;

  while (store.queue.length) {
    if (store.abort) {
      break;
    }

    if (store.pause) {
      logger.info("Queue paused. Run pwebm --resume-queue to continue.", { logToConsole: true });
      await store.pause.promise;
      continue;
    }

    const current = store.queue.shift()!;
    store.active = current;
    activate(current.recoveryId);
    current.sources = captureSources(current.args);
    current.started = performance.now();
    try {
      if (current.restored) {
        const reason = conflict(current.args, current.restored);
        if (reason) {
          block(current.recoveryId!, reason);
          logger.error(`${getStatus()}: ${reason}. Kept in recovery.`);
          process.exitCode = 1;
          continue;
        }
      }
      if (current.args.retry) checkSources(current.args, current.args.retry.sources);
      const recovery = current.restored ? "restored" : current.recoveryId ? "saved" : "normal";
      const outcome = await ffmpeg.encode(current.args, recovery, current);
      if (!store.abort) {
        forget(current.recoveryId);
        recordHistory(current, outcome);
      }
    } catch (error) {
      terminal?.clear();
      if (!(error instanceof EncodingError)) {
        throw error;
      }

      if (!store.abort) {
        const reason = error instanceof PublicationError
          ? error.summary
          : current.restored && conflict(current.args, current.restored);
        if (current.recoveryId && reason) {
          block(current.recoveryId, reason);
        } else {
          forget(current.recoveryId);
          recordHistory(current, error);
        }
      }
      const output = terminal ? terminal.name + ": " : "";
      logger.error(`${getStatus()}: ${output}${error.message}`);
      process.exitCode = 1;
    } finally {
      store.active = undefined;
      terminal?.clear();
      terminal = undefined;
      refresh = undefined;
    }
  }

  store.processing = false;
};

const getTotalCount = () => store.total;
const getProcessedCount = () => store.total - store.queue.length;
const getStatus = () => `Encoding ${getProcessedCount()} of ${store.total}`;

function describe({ id, args }: Request) {
  const input = args.inputs[0];
  const inputRange = seekRange(input);
  const outputRange = seekRange(args.output);
  const range = inputRange && outputRange
    ? ` [input ${inputRange}] [output ${outputRange}]`
    : inputRange || outputRange ? ` [${inputRange || outputRange}]` : "";
  const file = args.output?.file || input?.file || "input";
  const name = file.includes("://")
    ? basename(URL.parse(file)?.pathname ?? "") || "stream"
    : basename(file);
  const state = store.active?.id === id ? "encoding" : "waiting ";
  return safeText(`#${id}  ${state}  ${name}${range}`);
}

function list() {
  const lines = requests().map(describe);
  if (store.pause) lines.unshift("Queue paused");
  return lines.join("\n");
}

async function control(command: QueueCommand) {
  try {
    return await applyCommand(command);
  } catch {
    return { success: false, message: "Could not safely update queue recovery." };
  }
}

async function applyCommand(command: QueueCommand) {
  if (store.abort) return { success: false, message: "Queue is stopping." };
  if (!("id" in command)) {
    if (command.action === "--queue") return { success: true, message: list() };
    if (command.action === "--pause-queue") {
      updateQueue(requests(), "pause");
      store.pause ??= Promise.withResolvers<void>();
      return { success: true, message: "Queue paused. The current request can finish." };
    }
    updateQueue(requests(), "resume");
    store.pause?.resolve();
    store.pause = undefined;
    return { success: true, message: "Queue resumed" };
  }
  const { id } = command;
  if (command.action === "--cancel" && store.active?.id === id) {
    forget(store.active.recoveryId);
    store.active.recoveryId = undefined;
    terminal?.clear();
    await ffmpeg.kill();
    return { success: true, message: `Cancelled request #${id}` };
  }
  const index = store.queue.findIndex(request => request.id === id);
  if (index < 0) return { success: false, message: `No waiting request #${id}` };
  const request = store.queue[index];
  if (command.action === "--cancel") {
    forget(request.recoveryId);
    store.queue.splice(index, 1);
    store.total--;
    status.refresh();
    recordHistory(request, "cancelled");
    if (!store.queue.length && !store.active) store.pause?.resolve();
    refresh?.();
    return { success: true, message: `Cancelled request #${id}` };
  }
  const ordered = store.queue.toSpliced(index, 1);
  ordered.unshift(request);
  updateQueue(store.active ? [store.active, ...ordered] : ordered, "order");
  store.queue = ordered;
  return { success: true, message: `Request #${id} is next` };
}

export const queue = {
  restore,
  control,
  push,
  enqueue(args: ArgsSchema) {
    // A client connected before the listener stopped may still send data.
    return store.processing && push(args);
  },
  start,
  publishing,
  done,
  oversized(overage: string, bitrate?: number) {
    if (bitrate === undefined) terminal?.clear();
    else terminal?.retry(overage, bitrate);
  },
  showProgress,
  getStatus,
  processQueue,
  getTotalCount,
  abortProcessing,
  getProcessedCount,
};
