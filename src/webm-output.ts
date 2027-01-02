import {
  accessSync,
  chmodSync,
  constants,
  lstatSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  type Stats,
} from "node:fs";
import path from "node:path";
import { CLI_NAME } from "./constants";
import { fromCwd, hasProtocol, TEMP_PATH } from "./paths";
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

// Return undefined for destinations that require direct FFmpeg output.
export function stageOutput(
  file: string,
  { cwd, inputs, subs, sizeLimit, retry }: ArgsSchema,
  duration: number | undefined,
  extension = ".webm",
) {
  try {
    const protectInput = (existing: Stats, input: string) => {
      const source = statSync(fromCwd(input, cwd), { throwIfNoEntry: false });
      if (source?.dev === existing.dev && source.ino === existing.ino) {
        throw new EncodingError(`Output would overwrite an input: ${file}`, "Output would overwrite an input");
      }
    };

    if (retry && !path.isAbsolute(file)) {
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
    if (retry && entry) {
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
    const staged = path.join(output.directory, "output" + extension);

    return {
      file: staged,
      get size() {
        try {
          return statSync(staged).size;
        } catch (error) {
          throw new EncodingError(`Could not check the size of ${file}: ${error}`, "Could not measure output size");
        }
      },
      publish() {
        try {
          if (existing) {
            chmodSync(staged, existing.mode & 0o777);
          }
          // A retry must never replace a file created while FFmpeg was running.
          if (retry) linkSync(staged, destination);
          else renameSync(staged, destination);
        } catch (error) {
          throw new EncodingError(`Could not publish ${file}: ${error}`, "Could not publish output");
        }
        logger.info(`Saved ${retry ? "retry" : "WebM"} to ${destination}`);
      },
      [Symbol.dispose]: output.dispose,
    };
  } catch (error) {
    if (error instanceof EncodingError) throw error;
    throw new EncodingError(`Could not prepare ${file}: ${error}`, "Could not prepare output");
  }
}
