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
} from "node:fs";
import path from "node:path";
import { EncodingError } from "./encoding-error";
import { logger } from "./logger";
import type { ArgsSchema } from "./schema/args";

// FFmpeg protocols, pipes and devices must be written directly.
export function stageWebmOutput(file: string, { cwd, inputs }: ArgsSchema) {
  if (file === "-" || (!path.isAbsolute(file) && /^[a-z][a-z0-9+.-]*:/i.test(file))) {
    return;
  }

  try {
    // Let the filesystem follow symlinks before interpreting any ".." segments.
    const fromCwd = (name: string) =>
      path.isAbsolute(name) ? name : cwd + path.sep + name;
    const requested = fromCwd(file);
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
        const source = statSync(fromCwd(input.file.replace(/^file:/, "")), {
          throwIfNoEntry: false,
        });
        if (source?.dev === existing.dev && source.ino === existing.ino) {
          throw new EncodingError(`Output would overwrite an input: ${file}`);
        }
      }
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
