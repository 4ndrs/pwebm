import { checkSources, captureSources } from "./retry";
import { seekRange } from "./request";
import { status } from "./status";
import type { LiveAction, QueueCommand } from "./schema/ipc";
import { basename } from "node:path";
import { safeText, interactive, TerminalProgress, type Pass } from "./terminal";
import { EncodingError } from "./encoding-error";
import { ffmpeg } from "./ffmpeg";
import { logger } from "./logger";
import type { ArgsSchema } from "./schema/args";
import { parsedArgs } from "./args";
import { recordHistory, type HistoryRequest } from "./history";

type Request = HistoryRequest & { id: number };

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

const done = () => {
  terminal?.done();
  logger.info(getStatus() + ": 100%", { logToConsole: !terminal });
  if (getProcessedCount() === store.total) logger.info("All encodings done");
};

const push = (args: ArgsSchema) => {
  if (parsedArgs.noLogFile) args.noHistory = true;
  store.queue.push({ id: store.nextId++, args, attempts: 0 });
  store.total++;
  status.refresh();
  if (!store.abort) refresh?.();
};

const abortProcessing = async () => {
  if (!store.processing || store.abort) {
    return;
  }

  store.abort = true;
  store.pause?.resolve();
  terminal?.clear();
  const stopped = ffmpeg.kill();
  const cancelled = store.queue.splice(0);
  if (store.active) cancelled.push(store.active);
  recordHistory(cancelled, "cancelled");
  await stopped;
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
    current.sources = captureSources(current.args);
    current.started = performance.now();
    try {
      if (current.args.retry) checkSources(current.args, current.args.retry.sources);
      const outcome = await ffmpeg.encode(current.args);
      if (!store.abort) recordHistory(current, outcome);
    } catch (error) {
      terminal?.clear();
      if (!(error instanceof EncodingError)) {
        throw error;
      }

      if (!store.abort) recordHistory(current, error);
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

function requestLabel({ args }: Request) {
  const input = args.inputs[0];
  const inputRange = seekRange(input);
  const outputRange = seekRange(args.output);
  const ranges = inputRange && outputRange
    ? ["input " + inputRange, "output " + outputRange]
    : [inputRange || outputRange].filter(Boolean);
  const file = args.output?.file || input?.file || "input";
  const name = file.includes("://")
    ? basename(URL.parse(file)?.pathname ?? "") || "stream"
    : basename(file);
  return { label: safeText(name), ranges: ranges.map(safeText) };
}

function orderedRequests() {
  return store.active ? [store.active, ...store.queue] : store.queue;
}

const session = crypto.randomUUID();

function liveQueue() {
  return {
    session, paused: !!store.pause, progress: status.getStatus(),
    requests: orderedRequests().map(request => ({
      id: request.id, active: request === store.active, ...requestLabel(request),
    })),
  };
}

function applyLiveAction(command: LiveAction) {
  if (command.session !== session || store.abort) return false;
  if ("id" in command) {
    if (command.active !== (store.active?.id === command.id)) return false;
  } else if ((command.action === "--resume-queue") !== !!store.pause) return false;
  // No await between checking the selected request and dispatching the action.
  return queue.control(command).then(result => result.success);
}

function describe(request: Request) {
  const { id } = request;
  const state = store.active?.id === id ? "encoding" : "waiting ";
  const { label, ranges } = requestLabel(request);
  return `#${id}  ${state}  ${label}` + ranges.map(range => ` [${range}]`).join("");
}

function list() {
  const lines = orderedRequests().map(describe);
  if (store.pause) lines.unshift("Queue paused");
  return lines.join("\n");
}

async function control(command: QueueCommand) {
  if (!("id" in command)) {
    if (command.action === "--queue") return { success: true, message: list() };
    if (command.action === "--pause-queue") {
      store.pause ??= Promise.withResolvers<void>();
      return { success: true, message: "Queue paused. The current request can finish." };
    }
    store.pause?.resolve();
    store.pause = undefined;
    return { success: true, message: "Queue resumed" };
  }
  const { id } = command;
  if (command.action === "--cancel" && store.active?.id === id) {
    terminal?.clear();
    await ffmpeg.kill();
    return { success: true, message: `Cancelled request #${id}` };
  }
  const index = store.queue.findIndex(request => request.id === id);
  if (index < 0) return { success: false, message: `No waiting request #${id}` };
  const [request] = store.queue.splice(index, 1);
  if (command.action === "--cancel") {
    store.total--;
    status.refresh();
    recordHistory(request, "cancelled");
    if (!store.queue.length && !store.active) store.pause?.resolve();
    refresh?.();
    return { success: true, message: `Cancelled request #${id}` };
  }
  store.queue.unshift(request);
  return { success: true, message: `Request #${id} is next` };
}

export const queue = {
  liveQueue,
  applyLiveAction,
  control,
  push,
  start,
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
