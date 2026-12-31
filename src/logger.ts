import { diagnostic, safeText } from "./terminal";
import os from "os";
import path from "path";

import { parsedArgs } from "./args";
import { CONFIG_PATH } from "./paths";
import { CLI_NAME, LOG_FILE_NAME } from "./constants";
import { existsSync, mkdirSync, appendFileSync } from "fs";

type Level = "INFO" | "ERROR" | "WARN" | "DEBUG";

const LEVELS_FOR_CONSOLE: Level[] = ["ERROR"];

const logFile = path.join(CONFIG_PATH, LOG_FILE_NAME);

if (!existsSync(CONFIG_PATH)) {
  mkdirSync(CONFIG_PATH, { recursive: true });
}

const writeToFile = (message: string, level: Level) => {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, "0");
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const seconds = String(now.getSeconds()).padStart(2, "0");
  const milliseconds = String(now.getMilliseconds()).padStart(3, "0");

  const timestamp = `${year}-${month}-${day} ${hours}:${minutes}:${seconds}.${milliseconds}`;
  const logMessage = `${timestamp} ${os.hostname()} ${CLI_NAME}[${process.pid}]: ${level}: ${message}\n`;

  appendFileSync(logFile, logMessage, "utf-8");
};

type Options = { logToConsole?: boolean; onlyConsole?: boolean };

const log = (message: string, level: Level, options?: Options) => {
  if (LEVELS_FOR_CONSOLE.includes(level) || options?.logToConsole || options?.onlyConsole) {
    if (level === "ERROR" || level === "WARN") {
      process.stderr.write(diagnostic(message, level === "ERROR") + "\n");
    } else {
      process.stdout.write(safeText(message) + "\n");
    }
  }
  if (!options?.onlyConsole && !parsedArgs.noLogFile) writeToFile(message, level);
};

export const logger: {
  [key in Lowercase<Level>]: (message: string, options?: Options) => void;
} = {
  info: (message, options) => log(message, "INFO", options),
  warn: (message, options) => log(message, "WARN", options),
  error: (message, options) => log(message, "ERROR", options),
  debug: (message, options) => log(message, "DEBUG", options),
};

logger.info("Started");
