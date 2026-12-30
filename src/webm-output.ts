import {
  accessSync,
  chmodSync,
  constants,
  lstatSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  type Stats,
} from "node:fs";
import path from "node:path";
import { EncodingError } from "./encoding-error";
import { logger } from "./logger";
import type { ArgsSchema } from "./schema/args";

// Return undefined for destinations that require direct FFmpeg output.
export function stageWebmOutput(
  file: string,
  { cwd, inputs, subs, sizeLimit }: ArgsSchema,
  duration: number | undefined,
) {
  try {
    // Let the filesystem follow symlinks before interpreting any ".." segments.
    const fromCwd = (name: string) =>
      path.isAbsolute(name) ? name : cwd + path.sep + name;
    const protectInput = (existing: Stats, input: string) => {
      const source = statSync(fromCwd(input), { throwIfNoEntry: false });
      if (source?.dev === existing.dev && source.ino === existing.ino) {
        throw new EncodingError(`Output would overwrite an input: ${file}`);
      }
    };

    const fileProtocol = file.startsWith("file:");
    const protocol = !path.isAbsolute(file) && /^[a-z][a-z0-9+.-]*:/i.test(file);
    const stageProtocol = fileProtocol && sizeLimit > 0 && duration !== undefined;
    if (file === "-" || (protocol && !stageProtocol)) {
      // FFmpeg cannot detect a collision with a file opened by the subtitle filter.
      if (fileProtocol && typeof subs === "string") {
        const existing = statSync(fromCwd(file.slice(5)), { throwIfNoEntry: false });
        if (existing) protectInput(existing, subs);
      }
      return;
    }

    const requested = fromCwd(fileProtocol ? file.slice(5) : file);
    // basename would strip a directory separator and allow replacing a dangling link.
    if (requested.endsWith("/") || requested.endsWith(path.sep)) {
      throw new EncodingError(`Expected an output filename, got a directory path: ${file}`);
    }
    const entry = lstatSync(requested, { throwIfNoEntry: false });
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

    // Use the same filesystem so a single rename publishes the completed file.
    const directory = mkdtempSync(path.join(path.dirname(destination), ".pwebm-"));
    const staged = path.join(directory, "output.webm");
    const cleanup = () => {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch (error) {
        logger.error(`Could not remove temporary output in ${directory}: ${error}`);
      }
    };
    // Signal handlers can terminate the process before the encode unwinds.
    process.once("exit", cleanup);

    return {
      file: staged,
      get size() {
        try {
          return statSync(staged).size;
        } catch (error) {
          throw new EncodingError(`Could not check the size of ${file}: ${error}`);
        }
      },
      publish() {
        try {
          if (existing) {
            chmodSync(staged, existing.mode & 0o777);
          }
          renameSync(staged, destination);
        } catch (error) {
          throw new EncodingError(`Could not publish ${file}: ${error}`);
        }
        logger.info(`Saved WebM to ${destination}`);
      },
      [Symbol.dispose]() {
        process.off("exit", cleanup);
        cleanup();
      },
    };
  } catch (error) {
    if (error instanceof EncodingError) throw error;
    throw new EncodingError(`Could not prepare ${file}: ${error}`);
  }
}
