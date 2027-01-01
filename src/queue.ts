import { status } from "./status";
import type { QueueCommand } from "./schema/ipc";
import { basename } from "node:path";
import { safeText, interactive, TerminalProgress, type Pass } from "./terminal";
import { EncodingError } from "./encoding-error";
import { ffmpeg } from "./ffmpeg";
import { logger } from "./logger";
import { ArgsSchema } from "./schema/args";

type Request = { id: number; args: ArgsSchema };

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
  if (interactive) {
    terminal = new TerminalProgress(file, encoder, args, () => `${getProcessedCount()}/${store.total}`);
  }
};

const showProgress = (pass: Pass, tries = 1, percentage?: number) => {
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
  store.queue.push({ id: store.nextId++, args });
  store.total++;
  status.refresh();
  if (!store.abort) refresh?.();
};

const abortProcessing = async () => {
  if (!store.processing) {
    return;
  }

  store.abort = true;
  store.pause?.resolve();

  terminal?.clear();
  await ffmpeg.kill();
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
    try {
      await ffmpeg.encode(current.args);
    } catch (error) {
      terminal?.clear();
      if (!(error instanceof EncodingError)) {
        throw error;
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

function seekRange(seek?: ArgsSchema["output"]) {
  if (!seek?.startTime && !seek?.stopTime) return "";
  return `${seek.startTime ?? "0"} – ${seek.stopTime ?? "end"}`;
}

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
  const requests = store.active ? [store.active, ...store.queue] : store.queue;
  const lines = requests.map(describe);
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
    if (!store.queue.length && !store.active) store.pause?.resolve();
    refresh?.();
    return { success: true, message: `Cancelled request #${id}` };
  }
  store.queue.unshift(request);
  return { success: true, message: `Request #${id} is next` };
}

export const queue = {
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
