import { interactive, TerminalProgress, type Pass } from "./terminal";
import { EncodingError } from "./encoding-error";
import { ffmpeg } from "./ffmpeg";
import { logger } from "./logger";
import { ArgsSchema } from "./schema/args";

const store: {
  total: number;
  abort: boolean;
  queue: ArgsSchema[];
  processing: boolean;
} = {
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
  store.queue.push(args);
  store.total++;
  if (!store.abort) refresh?.();
};

const abortProcessing = async () => {
  if (!store.processing) {
    return;
  }

  store.abort = true;

  terminal?.clear();
  await ffmpeg.kill();
};

const processQueue = async () => {
  if (store.processing) {
    return;
  }

  store.processing = true;

  while (getProcessedCount() < store.total) {
    if (store.abort) {
      break;
    }

    const current = store.queue.shift();

    if (!current) {
      continue;
    }

    try {
      await ffmpeg.encode(current);
    } catch (error) {
      terminal?.clear();
      if (!(error instanceof EncodingError)) {
        throw error;
      }

      const output = terminal ? terminal.name + ": " : "";
      logger.error(`${getStatus()}: ${output}${error.message}`);
      process.exitCode = 1;
    } finally {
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

export const queue = {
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
