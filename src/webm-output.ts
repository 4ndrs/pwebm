import fs, {
  accessSync,
  chmodSync,
  closeSync,
  openSync,
  constants,
  lstatSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import path from "node:path";
import { CLI_NAME } from "./constants";
import { fromCwd, hasProtocol, outputIdentity, TEMP_PATH } from "./paths";
import { EncodingError } from "./encoding-error";
import { logger } from "./logger";
import type { ArgsSchema } from "./schema/args";

function temporaryDirectory(prefix: string) {
  const directory = mkdtempSync(prefix);
  const cleanup = () => {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch (error) {
      logger.error(`Could not remove temporary directory ${directory}: ${error}`);
    }
  };
  // Signal handlers can terminate the process before the encode unwinds.
  process.once("exit", cleanup);

  return {
    directory,
    dispose() {
      process.off("exit", cleanup);
      cleanup();
    },
  };
}

// FFmpeg appends the output stream index to the prefix. Keep every pass
// and retry in one private directory, regardless of stream order.
export function createPassLogs() {
  try {
    const logs = temporaryDirectory(path.join(TEMP_PATH, CLI_NAME + "2pass-"));
    return {
      prefix: path.join(logs.directory, "pass"),
      [Symbol.dispose]: logs.dispose,
    };
  } catch (error) {
    throw new EncodingError(`Could not prepare FFmpeg pass logs: ${error}`, "Could not prepare FFmpeg pass logs");
  }
}

// The filesystem and recovery database cannot commit together. Once
// publication starts, a failed flush must leave the saved marker in place.
export class PublicationError extends EncodingError {}

function syncPath(file: string, directory = false) {
  if (directory && process.platform === "win32") return;
  try {
    const fd = openSync(file, directory ? constants.O_RDONLY : constants.O_WRONLY);
    try {
      fs.fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (directory && error instanceof Error && "code" in error &&
        ["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(String(error.code))) return;
    throw new PublicationError(`Could not sync ${file}: ${error}`, "Could not sync output");
  }
}

export function syncDirectOutput(file: string, cwd: string) {
  try {
    const destination = realpathSync.native(fromCwd(file, cwd));
    if (!statSync(destination).isFile()) return;
    syncPath(destination);
    syncPath(path.dirname(destination), true);
  } catch (error) {
    if (error instanceof PublicationError) throw error;
    throw new PublicationError(`Could not sync ${file}: ${error}`, "Could not sync output");
  }
}

// Return undefined for destinations that require direct FFmpeg output.
export function stageOutput(
  file: string,
  { cwd, inputs, subs, sizeLimit, retry }: ArgsSchema,
  duration: number | undefined,
  restored: boolean,
  singlePass?: { extension: string; existing?: string },
) {
  try {
    const replay = !!retry || restored;
    const protectInput = (existing: Stats, input: string) => {
      const source = statSync(fromCwd(input, cwd), { throwIfNoEntry: false });
      if (source?.dev === existing.dev && source.ino === existing.ino) {
        throw new EncodingError(`Output would overwrite an input: ${file}`, "Output would overwrite an input");
      }
    };

    if (replay && !path.isAbsolute(file)) {
      throw new EncodingError("Retry requires a local destination", "Invalid retry destination");
    }
    const fileProtocol = file.startsWith("file:");
    const protocol = hasProtocol(file);
    const stageProtocol = fileProtocol && sizeLimit > 0 && duration !== undefined;
    if (file === "-" || (protocol && !stageProtocol)) {
      // FFmpeg cannot detect a collision with a file opened by the subtitle filter.
      if (fileProtocol && typeof subs === "string") {
        const existing = statSync(fromCwd(file.slice(5), cwd), { throwIfNoEntry: false });
        if (existing) protectInput(existing, subs);
      }
      return;
    }

    const requested = fromCwd(fileProtocol ? file.slice(5) : file, cwd);
    // basename would strip a directory separator and allow replacing a dangling link.
    if (requested.endsWith("/") || requested.endsWith(path.sep)) {
      throw new EncodingError(`Expected an output filename, got a directory path: ${file}`, "Expected an output filename");
    }
    const entry = lstatSync(requested, { throwIfNoEntry: false });
    // Keep direct FFmpeg writes for existing ordinary single-pass outputs.
    // A new single-pass output must stay exclusive through publication.
    if (entry && singlePass && !replay) {
      if (singlePass.existing && singlePass.existing === outputIdentity(requested)) return;
      throw new PublicationError("Output appeared or changed while waiting. Choose another filename.", "Output appeared or changed");
    }
    if (replay && entry) {
      throw new EncodingError("Retry output already exists. Supply a new filename.", "Output already exists");
    }
    const destination = entry
      ? realpathSync.native(requested)
      : path.join(realpathSync.native(path.dirname(requested)), path.basename(requested));
    const existing = entry && statSync(destination);
    if (existing && !existing.isFile()) {
      return;
    }

    if (existing) {
      // Staging hides the final path from FFmpeg's own same-file check.
      for (const input of inputs) {
        protectInput(existing, input.file.replace(/^file:/, ""));
      }
      if (typeof subs === "string") protectInput(existing, subs);
      accessSync(destination, constants.W_OK);
    }

    // Stage on the destination filesystem for atomic publication.
    const output = temporaryDirectory(path.join(path.dirname(destination), ".pwebm-"));
    const staged = path.join(output.directory, "output" + (singlePass?.extension ?? ".webm"));
    const exclusive = replay || !!singlePass;
    if (exclusive) {
      // Detect unsupported filesystems before encoding. Only the final
      // link to the destination can protect against a late arrival.
      const probe = path.join(output.directory, "probe");
      const link = path.join(output.directory, "probe-link");
      try {
        closeSync(openSync(probe, "wx", 0o600));
        fs.linkSync(probe, link);
        unlinkSync(link);
        unlinkSync(probe);
      } catch (error) {
        output.dispose();
        const Failure = restored ? PublicationError : EncodingError;
        throw new Failure(
          `Could not verify hard links for ${file}. Choose a writable destination that supports hard links. ${error}`,
          "Could not verify hard links",
        );
      }
    }

    return {
      file: staged,
      get size() {
        try {
          return statSync(staged).size;
        } catch (error) {
          throw new EncodingError(`Could not check the size of ${file}: ${error}`, "Could not measure output size");
        }
      },
      publish(durable: boolean) {
        try {
          if (existing) {
            chmodSync(staged, existing.mode & 0o777);
          }
          if (durable) syncPath(staged);
          if (exclusive) fs.linkSync(staged, destination);
          else renameSync(staged, destination);
          if (durable) syncPath(path.dirname(destination), true);
        } catch (error) {
          if (error instanceof PublicationError) throw error;
          throw new PublicationError(`Could not publish ${file}: ${error}`, "Could not publish output");
        }
        logger.info(`Saved ${retry ? "retry" : "output"} to ${destination}`);
      },
      [Symbol.dispose]: output.dispose,
    };
  } catch (error) {
    if (error instanceof EncodingError) throw error;
    throw new EncodingError(`Could not prepare ${file}: ${error}`, "Could not prepare output");
  }
}
