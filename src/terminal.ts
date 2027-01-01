import { isWebm } from "./request";
import type { ArgsSchema } from "./schema/args";
import path from "node:path";
import { statSync } from "node:fs";

const out = process.stdout;
export const interactive = !!out.isTTY && process.env.TERM !== "dumb";
const color = !("NO_COLOR" in process.env) && process.env.TERM !== "dumb";
const rgb = /truecolor|24bit/.test(process.env.COLORTERM ?? "");
const palette = {
  mint: rgb ? "38;2;97;233;195" : "92",
  amber: rgb ? "38;2;255;205;121" : "93",
  muted: rgb ? "38;2;165;186;201" : "37",
  track: rgb ? "38;2;65;84;103" : "90",
  bold: "1",
  red: "91",
};

function paint(style: keyof typeof palette, text: string) {
  return color && text ? `\x1b[${palette[style]}m${text}\x1b[0m` : text;
}

export function safeText(text: string) {
  return text.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, "�");
}

export function diagnostic(text: string, error: boolean) {
  const clean = text.split("\n").map(safeText).join("\n");
  return process.stderr.isTTY ? paint(error ? "red" : "amber", clean) : clean;
}

function fit(text: string, width: number) {
  if (width <= 0) return "";
  if (Bun.stringWidth(text) <= width) return text;
  let result = "";
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    width -= Bun.stringWidth(segment);
    if (width < 1) break;
    result += segment;
  }
  return result + "…";
}

function elapsed(start: number) {
  const seconds = Math.floor((performance.now() - start) / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

export function localOutput(file: string) {
  if (file === "-") return;
  if (file.startsWith("file:")) return file.slice(5);
  if (path.isAbsolute(file) || !/^[a-z][a-z0-9+.-]*:/i.test(file)) return file;
}

export function outputBytes(file: string, cwd: string) {
  try {
    const local = localOutput(file);
    if (!local) return;
    const stat = statSync(path.isAbsolute(local) ? local : cwd + path.sep + local);
    if (stat.isFile()) return stat.size;
  } catch {
    // Successful direct output may have no local file to measure.
  }
}

export function fileSize(bytes?: number) {
  if (bytes === undefined) return "";
  return bytes >= 1024 ** 2
    ? (bytes / 1024 ** 2).toFixed(2) + " MiB"
    : (bytes / 1024).toFixed(2) + " KiB";
}

export type Pass = "first" | "second" | "single";
const available = () => Math.max(1, (out.columns || 78) - 1);
const clear = "\r\x1b[K";

// Reserve the last column to avoid wrapping. Never cut an ANSI escape in half.
function bounded(line: string, width: number) {
  return Bun.stringWidth(line) > width ? fit(Bun.stripANSI(line), width) : line;
}

export function historyLine(
  id: number, state: "completed" | "cancelled" | "failed", name: string,
  size: string, time: string, finished: string,
) {
  const width = available();
  const style = state === "completed" ? "mint" : state === "failed" ? "red" : "amber";
  const prefix = ("#" + id).padEnd(5) + " " + state.padEnd(9) + "  ";
  const suffix = [
    width >= 46 && (size || "—").padStart(11),
    width >= 58 && time.padStart(9),
    width >= 76 && finished.slice(0, 16).replace("T", " ") + "Z",
  ].filter(Boolean).join("  ");
  const room = width - prefix.length - (suffix ? suffix.length + 2 : 0);
  const label = fit(name, room);
  const gap = " ".repeat(Math.max(0, room - Bun.stringWidth(label)));
  const line = paint(style, prefix) + label + (suffix ? gap + "  " + paint("muted", suffix) : "");
  return bounded(line, width);
}

export class TerminalProgress {
  private start = performance.now();
  readonly name: string;
  private timer?: ReturnType<typeof setInterval>;
  private draw?: () => void;
  private details?: string;
  private headerShown = false;
  private drawnWidth = 0;
  private resize = () => this.draw?.();

  private erase(width: number) {
    // When the terminal shrinks, the previous line can wrap below the cursor.
    return this.drawnWidth > width ? "\r\x1b[J" : clear;
  }

  constructor(
    private file: string,
    encoder: string,
    private args: ArgsSchema,
    private position: () => string,
  ) {
    this.name = safeText(path.basename(file.replace(/^file:/, "")));
    if (args.progressDetails) {
      const codec = new Map([
        ["libvpx-vp9", "VP9"], ["libvpx", "VP8"], ["libx264", "H.264"],
      ]).get(encoder) ?? safeText(encoder);
      const settings = isWebm(encoder)
        ? args.sizeLimit > 0 ? `${args.sizeLimit} MiB limit` : "no size limit"
        : args.extraParams?.length ? `CRF ${args.crf}` : "audio copied";
      this.details = codec + "  ·  " + settings;
    }
  }

  update(pass: Pass, attempt: number, percent?: number) {
    if (!this.draw) out.on("resize", this.resize);
    this.draw = () => {
      const width = available();
      const detailed = width >= 34 && this.details;
      if (detailed && !this.headerShown) {
        const info = fit(detailed, width - 14);
        const name = fit(this.name, width - 6 - Bun.stringWidth(info));
        out.write(clear + paint("mint", "▂▆▄ ") + paint("bold", name) + "  " + paint("muted", info) + "\n");
        this.headerShown = true;
      }
      const stage = pass === "single" ? "single pass" : pass === "first" ? "pass 1/2" : "pass 2/2";
      const count = this.position();
      const retry = attempt > 1 ? `try ${attempt}  ` : "";
      const time = elapsed(this.start);
      const known = percent !== undefined;
      const showStage = !known || detailed || width >= 54;
      const showTime = known
        ? width >= 54 || (detailed && width >= 40)
        : width >= count.length + retry.length + stage.length + time.length + 4 + (width >= 34 && !detailed ? 8 : 0);
      const suffix = [
        known ? paint("bold", String(percent).padStart(2) + "%") : "",
        showStage ? known ? paint("muted", stage) : stage : "",
        showTime ? paint("muted", time) : "",
      ].filter(Boolean).join("  ");
      let room = width - count.length - retry.length - 2 - Bun.stringWidth(suffix);
      const name = !detailed && width >= 34 ? fit(this.name, room - (known ? 9 : 2)) : "";
      if (name) room -= Bun.stringWidth(name) + 2;
      const size = Math.min(detailed ? 27 : 21, room - 2);
      let bar = "";
      if (known && size >= 5) {
        const filled = Math.floor(percent * size / 100);
        bar = paint("mint", "━".repeat(filled)) +
          paint("track", (color ? "━" : "─").repeat(size - filled)) + "  ";
      }
      const line = paint("mint", count) + "  " + (name ? paint("bold", name) + "  " : "") +
        paint("amber", retry) + bar + suffix;
      // Anchor the cursor before a narrower terminal can reflow the bar.
      const next = bounded(line, width);
      out.write(this.erase(width) + next + "\r");
      this.drawnWidth = Bun.stringWidth(next);
    };
    this.draw();
    this.timer ??= setInterval(() => this.draw?.(), 1000).unref();
  }

  clear() {
    clearInterval(this.timer);
    this.timer = undefined;
    if (this.draw) {
      out.off("resize", this.resize);
      out.write(this.erase(available()));
      this.drawnWidth = 0;
    }
    this.draw = undefined;
  }

  retry(overage: string, bitrate: number) {
    this.clear();
    this.headerShown = false;
    const width = available();
    const target = width < 31 ? "retry" : `retry at ${Number((bitrate / 1000).toFixed(2))} kb/s`;
    const info = width >= overage.length + target.length + 16 ? overage + "  ·  " + target : target;
    const name = fit(this.name, width - info.length - 4);
    const line = paint("amber", "↻ " + name) + "  " + paint("muted", info);
    out.write(bounded(line, width) + "\n");
  }

  done() {
    this.clear();
    const width = available();
    const count = this.position();
    const size = fileSize(outputBytes(this.file, this.args.cwd));
    const info = [width >= 30 && size, width >= 54 && elapsed(this.start)].filter(Boolean).join("  ·  ");
    const name = fit(this.name, width - count.length - 4 - (info ? info.length + 2 : 0));
    const line = paint("mint", "✓ ") + paint("muted", count) + "  " + name +
      (info ? paint("muted", "  " + info) : "");
    out.write(bounded(line, width) + "\n");
  }
}
