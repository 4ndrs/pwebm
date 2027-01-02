import { Database } from "bun:sqlite";
import { closeSync, fstatSync, lstatSync, openSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { config } from "./config";
import { CONFIG_PATH, outputIdentity } from "./paths";
import { captureSources, checkSources, retrySettings } from "./retry";
import { isWebm, outputFile, videoEncoder } from "./request";
import { ArgsSchema } from "./schema/args";
import { EncodingError } from "./encoding-error";
import { RecoveryRow, RecoverySettings, type RecoveryCommand } from "./schema/recovery";
import { safeText } from "./terminal";

function directoryStamp(file: string) {
  const stat = statSync(dirname(file), { bigint: true });
  if (!stat.isDirectory()) throw new Error("Invalid output directory.");
  return `${stat.dev}:${stat.ino}`;
}

const path = join(CONFIG_PATH, "recovery.sqlite");
let store: { db: Database; dev: number; ino: number } | undefined;

function privateFile() {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink > 1 || (process.platform !== "win32" &&
      (stat.uid !== process.getuid?.() || stat.mode & 0o077))) {
    throw new Error("Recovery requires a private file.");
  }
  return stat;
}

function currentStore() {
  const stat = privateFile();
  if (!store || stat.dev !== store.dev || stat.ino !== store.ino) {
    throw new Error("Recovery file changed.");
  }
  return store.db;
}

// Only this database stays exclusively locked across encodes. History remains
// available to other processes. Each transition commits independently.
function open(create: boolean) {
  if (store) return currentStore();
  let created;
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    if (!create) return;
    const fd = openSync(path, "wx", 0o600);
    try {
      created = fstatSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  const { dev, ino, size } = privateFile();
  if (created ? (created.dev !== dev || created.ino !== ino || size !== 0) : size === 0) {
    throw new Error("Unexpected recovery file.");
  }
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.run("PRAGMA busy_timeout=0");
    db.run("PRAGMA locking_mode=EXCLUSIVE");
    db.run("PRAGMA synchronous=FULL");
    db.run("PRAGMA secure_delete=ON");
    db.run("BEGIN EXCLUSIVE");
    if (created) {
      db.run("PRAGMA application_id=0x50575131"); // PWQ1
      db.run(`CREATE TABLE jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, settings TEXT NOT NULL,
        phase TEXT NOT NULL DEFAULT 'waiting', paused INTEGER NOT NULL, position INTEGER, blocked TEXT)`);
    } else {
      const header = db.query<{ application_id: number }, []>("PRAGMA application_id").get();
      if (header?.application_id !== 0x50575131) throw new Error("Unknown recovery database.");
      if (db.query<{ quick_check: string }, []>("PRAGMA quick_check").get()?.quick_check !== "ok") {
        throw new Error("Damaged recovery database.");
      }
    }
    db.run("COMMIT");
    store = { db, dev, ino };
    process.once("exit", () => db.close());
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function busy(error: unknown) {
  return error instanceof Error && "code" in error &&
    /^SQLITE_(BUSY|LOCKED)/.test(String(error.code));
}

// Socket locations can differ across invocations sharing a home. Take the
// existing recovery lock even for a private or otherwise ineligible main.
// Never create a database solely to check for a competing restore.
export function claimQueue() {
  try {
    open(false);
    return true;
  } catch (error) {
    // A genuinely unavailable store can still allow ordinary unsaved work.
    return !busy(error);
  }
}

// Only preserve direct single-pass overwrite behavior for the same entry
// that existed when the request was submitted. Recheck at encoding time.
function existingOutput(args: ArgsSchema, file: string) {
  if (args.retry || isWebm(videoEncoder(args))) return;
  try {
    return outputIdentity(file);
  } catch {
    // Let stageOutput report a lookup error as a per-request failure.
    return;
  }
}

export function remember(args: ArgsSchema, paused: boolean) {
  if (!config.saveQueue || !args.saveQueue) return;
  const file = outputFile(args);
  const settings = retrySettings(args, captureSources(args), file);
  if (!settings) return;
  try {
    const directory = directoryStamp(settings.output.file);
    const db = open(true)!;
    const id = Number(db.query("INSERT INTO jobs(settings, paused) VALUES (?, ?)")
      .run(JSON.stringify({ ...settings, directory, retryOf: args.retry?.id }), Number(paused)).lastInsertRowid);
    return { recoveryId: id, file, existingOutput: existingOutput(args, settings.output.file) };
  } catch (error) {
    // A concurrent first writer may have created the file after claimQueue.
    if (busy(error) || (error instanceof Error && "code" in error && error.code === "EEXIST")) return false;
    console.error("Could not save queue recovery. Continuing without recovery for this request.");
  }
}

export function activate(id?: number) {
  if (id) currentStore().run("UPDATE jobs SET phase='interrupted' WHERE id=?", [id]);
}

export function forget(id?: number) {
  if (id) currentStore().run("DELETE FROM jobs WHERE id=?", [id]);
}

type Saved = { recoveryId?: number };

export function updateQueue(requests: Saved[], action: "stop" | "pause" | "resume" | "order") {
  const ids = requests.flatMap(request => request.recoveryId ? [request.recoveryId] : []);
  if (!ids.length) return;
  const db = currentStore();
  db.transaction(() => {
    const positions = ids.toSorted((a, b) => a - b);
    for (const [index, id] of ids.entries()) {
      if (action === "stop") forget(id);
      else if (action === "order") db.run("UPDATE jobs SET position=? WHERE id=?", [positions[index], id]);
      else db.run("UPDATE jobs SET paused=? WHERE id=?", [Number(action === "pause"), id]);
    }
  })();
}

type Restored = { sources: string[]; directory: string };

export function conflict(args: ArgsSchema, restored: Restored) {
  try {
    checkSources(args, restored.sources);
    const file = args.output!.file!;
    if (lstatSync(file, { throwIfNoEntry: false })) return "Output already exists";
    if (directoryStamp(file) !== restored.directory) return "Output directory changed";
  } catch (error) {
    return error instanceof EncodingError ? error.summary : "Output location unavailable";
  }
}

export function block(id: number, reason: string) {
  currentStore().run("UPDATE jobs SET blocked=? WHERE id=?", [reason, id]);
}

export type Recovered = { args: ArgsSchema; recoveryId: number; restored: Restored; paused: boolean };

export function recoveryCommand(action: RecoveryCommand): Recovered[] {
  const db = open(false);
  if (action === "--discard-recovery") {
    db?.run("DELETE FROM jobs");
    console.info("Recovery discarded.");
    return [];
  }
  const rows = RecoveryRow.array().parse(db?.query(
    "SELECT * FROM jobs ORDER BY coalesce(position,id)"
  ).all() ?? []);
  if (!rows.length) console.info("No unfinished requests.");
  const lines: string[] = [];

  const jobs: Recovered[] = [];
  const destinations = new Set<string>();
  for (const row of rows) {
    let settings;
    try {
      settings = RecoverySettings.parse(JSON.parse(row.settings));
    } catch {
      lines.push("blocked  Invalid recovery settings");
      continue;
    }
    const { sources, directory, retryOf, ...saved } = settings;
    const args = ArgsSchema.parse({
      ...saved,
      retry: retryOf ? { id: retryOf, sources } : undefined,
    });
    const restored = { sources, directory };
    const name = basename(saved.output.file);
    const destination = directory + "/" + name;
    const reason = row.blocked || conflict(args, restored) ||
      (destinations.has(destination) ? "Duplicate destination" : undefined);
    if (reason) {
      if (!row.blocked && action === "--restore-queue") block(row.id, reason);
      lines.push(safeText(`blocked  ${name}  ${reason}`));
      continue;
    }
    destinations.add(destination);
    lines.push(safeText(`${row.phase}  ${name}`));
    jobs.push({ args, recoveryId: row.id, restored, paused: !!row.paused });
  }
  if (jobs.some(job => job.paused)) console.info("Queue paused");
  for (const line of lines) console.info(line);
  return jobs;
}
