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

let activeProgress: string | undefined;

const renderProgress = (message: string, onlyConsole: boolean) => {
  logger.info(`${getStatus()}: {BLUE}${message}{/BLUE}`, {
    logToConsole: true,
    onlyConsole,
    fancyConsole: { colors: true, noNewLine: true, clearPreviousLine: true },
  });
};

const showProgress = (message: string, tries = 1) => {
  activeProgress = tries > 1 ? `${message} {YELLOW}(try ${tries}){/YELLOW}` : message;
  renderProgress(activeProgress, false);
};

const push = (args: ArgsSchema) => {
  store.queue.push(args);
  store.total++;
  if (activeProgress && !store.abort) {
    renderProgress(activeProgress, true);
  }
};

const abortProcessing = async () => {
  if (!store.processing) {
    return;
  }

  store.abort = true;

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
      if (!(error instanceof EncodingError)) {
        throw error;
      }

      logger.error(`${getStatus()}: ${error.message}`);
      process.exitCode = 1;
    } finally {
      activeProgress = undefined;
    }
  }

  store.processing = false;
};

const getTotalCount = () => store.total;
const getProcessedCount = () => store.total - store.queue.length;
const getStatus = () => `Encoding ${getProcessedCount()} of ${store.total}`;

export const queue = {
  push,
  showProgress,
  getStatus,
  processQueue,
  getTotalCount,
  abortProcessing,
  getProcessedCount,
};
