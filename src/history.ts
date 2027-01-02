import { isWebm, videoEncoder, seekRange } from "./request";
import type { HistoryCommand } from "./schema/history";
import type { EncodingError } from "./encoding-error";
import { Database } from "bun:sqlite";
import { closeSync, existsSync, openSync } from "node:fs";
import { basename, join } from "node:path";
import { config } from "./config";
import { CONFIG_PATH } from "./paths";
import type { ArgsSchema } from "./schema/args";
import { fileSize, historyLine, interactive, localOutput, outputBytes, safeText } from "./terminal";

const path = join(CONFIG_PATH, "history.sqlite");

export type HistoryRequest = {
  args: ArgsSchema;
  file?: string;
  attempts: number;
  started?: number;
};

type Result = {
  state: "completed" | "cancelled" | "failed";
  name: string;
  reason?: string;
  inputRanges: (string | null)[];
  finished: string;
  elapsed: number;
  bytes?: number;
  attempts: number;
  limit?: number;
  outputRange?: string;
};

function outputName(file?: string) {
  if (!file) return "generated output";
  const local = localOutput(file);
  if (!local || /[?#]/.test(local) || file.includes("://")) return "stream";
  return safeText(basename(local)).slice(0, 256);
}

function range(seek: ArgsSchema["output"]) {
  if (!seek?.startTime && !seek?.stopTime) return;
  // Seek arguments are passed through to FFmpeg and may contain arbitrary text.
  if ([seek.startTime, seek.stopTime].some(t => t && !/^[\d:.+-]{1,32}(?:us|ms|s)?$/.test(t))) return;
  return seekRange(seek);
}

type Outcome = "completed" | "cancelled" | EncodingError;

function summarize({ args, file, attempts, started }: HistoryRequest, outcome: Outcome): Result {
  return {
    name: outputName(file ?? args.output?.file),
    state: typeof outcome === "string" ? outcome : "failed",
    reason: typeof outcome === "string" ? undefined : outcome.summary,
    inputRanges: args.inputs.map(input => range(input) ?? null),
    finished: new Date().toISOString(),
    elapsed: started === undefined ? 0 : performance.now() - started,
    bytes: outcome === "completed" && file ? outputBytes(file, args.cwd) : undefined,
    attempts,
    limit: isWebm(videoEncoder(args)) ? args.sizeLimit : undefined,
    outputRange: range(args.output),
  };
}

export function recordHistory(request: HistoryRequest | HistoryRequest[], outcome: Outcome) {
  if (!config.historyLimit) return;
  try {
    const requests = Array.isArray(request) ? request : [request];
    const visible = requests.filter(({ args }) => !args.noHistory && !args.noLogFile && args.historyLimit);
    if (visible.length) save(visible.map(item => summarize(item, outcome)));
  } catch {
    console.error("Could not save encoding history.");
  }
}

function save(results: Result[]) {
  if (!existsSync(path)) closeSync(openSync(path, "wx", 0o600));
  using db = new Database(path);
  db.run("CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, result TEXT NOT NULL)");
  db.transaction(() => {
    const insert = db.query("INSERT INTO history (result) VALUES (?)");
    for (const result of results) insert.run(JSON.stringify(result));
    db.run("DELETE FROM history WHERE id IN (SELECT id FROM history ORDER BY id DESC LIMIT -1 OFFSET ?)", [config.historyLimit]);
  })();
}

function localTimestamp(iso: string) {
  const date = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join("-");
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(":");
  return day + " " + time;
}

function format(id: number, result: Result, detail: boolean) {
  const { name, elapsed, bytes, attempts, limit, outputRange } = result;
  const finished = localTimestamp(result.finished);
  const size = fileSize(bytes);
  const time = (elapsed / 1000).toFixed(2) + " s";
  const title = `#${id}  ${result.state}  ${name}`;
  if (!detail && interactive) return historyLine(id, result.state, name, size, time, finished);
  if (!detail) return [title, size, time, finished].filter(Boolean).join("  ");
  return [
    title,
    result.reason && "Reason  " + result.reason,
    ...result.inputRanges.map((value, i, inputs) =>
      value && (inputs.length === 1 ? "Input range  " : "Input " + (i + 1) + " range  ") + value),
    "Finished  " + finished,
    "Elapsed  " + time,
    "Attempts  " + attempts,
    bytes !== undefined && `Size  ${size} (${bytes} bytes)`,
    limit !== undefined && (limit > 0 ? `Size limit  ${limit} MiB` : "Size limit  disabled"),
    outputRange && "Output range  " + outputRange,
  ].filter(Boolean).join("\n");
}

export function historyCommand(command: HistoryCommand) {
  try {
    return runCommand(command);
  } catch {
    console.error("Could not access encoding history.");
    return 1;
  }
}

function runCommand([action, value]: HistoryCommand) {
  const detail = action === "--show";
  if (action === "--clear-history") {
    if (existsSync(path)) {
      using db = new Database(path);
      db.run("DELETE FROM history");
    }
    console.info("Encoding history cleared.");
    return 0;
  }
  if (existsSync(path)) {
    using db = new Database(path, { readonly: true });
    const sql = "SELECT id, result FROM history " + (detail ? "WHERE id = ?" : "ORDER BY id DESC");
    const rows = db.query<{ id: number; result: string }, number[]>(sql).all(...(detail ? [value] : []));
    if (rows.length) {
      for (const row of rows) console.info(format(row.id, JSON.parse(row.result), detail));
      return 0;
    }
  }
  if (detail) {
    console.error(`No history entry #${value}.`);
    return 1;
  }
  console.info("No encoding history.");
  return 0;
}
