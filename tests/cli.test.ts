import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "pwebm");
let home: string;

function sandbox() {
  return {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home },
  };
}

function run(command: string, ...args: string[]) {
  const result = spawnSync(command, args, {
    ...sandbox(),
    encoding: "utf8",
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  return result;
}

function pwebm(...args: string[]) {
  return run(process.execPath, cli, ...args);
}

async function withQueue(main: Bun.Subprocess, check: () => Promise<void>) {
  const stopIfStuck = setTimeout(() => main.kill("SIGTERM"), 15_000);
  try {
    const deadline = Date.now() + 5_000;
    while (!existsSync(join(home, "pwebm.sock"))) {
      if (main.exitCode !== null || Date.now() >= deadline) {
        throw new Error("The main instance did not start listening");
      }
      await Bun.sleep(10);
    }

    await check();
  } finally {
    clearTimeout(stopIfStuck);
    if (main.exitCode === null) main.kill("SIGTERM");
    await main.exited;
  }
}

function configure(toml: string) {
  const dir = join(home, ".config", "pwebm");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.toml"), toml);
}

function generatedWebm(directory: string) {
  const files = readdirSync(directory);
  expect(files).toHaveLength(1);
  expect(files[0]).toEndWith(".webm");
  return join(directory, files[0]);
}

function createInput(...muxerOptions: string[]) {
  const input = run(
    "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
    "testsrc2=size=160x90:rate=12", "-t", "1", "-c:v", "ffv1", ...muxerOptions, "input.mkv",
  );
  expect(input.status, input.stderr).toBe(0);
}

function expectVideo(file: string, codec: string, frames = 12) {
  const probe = run(
    "ffprobe", "-v", "error", "-count_frames", "-show_entries",
    "stream=codec_name,nb_read_frames", "-of", "json", file,
  );
  expect(probe.status, probe.stderr).toBe(0);
  expect(JSON.parse(probe.stdout).streams).toEqual([
    { codec_name: codec, nb_read_frames: String(frames) },
  ]);
}

function hasSubtitlesFilter() {
  if (process.platform === "win32") return false;
  home = mkdtempSync("/tmp/pwebm-test-");
  try {
    const filters = run("ffmpeg", "-hide_banner", "-filters");
    if (filters.status !== 0) throw new Error(filters.stderr);
    return /\bsubtitles\s+V->V/.test(filters.stdout);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// Windows uses a shared named pipe that TMPDIR cannot isolate.
describe.skipIf(process.platform === "win32")("pwebm CLI", () => {
  beforeEach(() => {
    // Keep Unix socket paths short even on macOS.
    home = mkdtempSync("/tmp/pwebm-test-");
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  test.each(["-v", "--version"])("%s credits the author and contributors", (flag) => {
    const result = pwebm(flag);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("@");
    const license = readFileSync(join(import.meta.dir, "..", "LICENSE"), "utf8")
      .replaceAll("\r\n", "\n");
    const lines = result.stdout.trim().split("\n");
    expect(lines[0]).toStartWith("pwebm version ");
    expect(lines[1]).toMatch(/^Copyright \(c\) \d{4}-\d{4} 4ndrs$/);
    expect(lines[2]).toMatch(/^Copyright \(c\) \d{4}(-\d{4})? pwebm contributors$/);
    expect(license).toContain(lines.slice(1, 3).join("\n"));
    expect(lines).toContain("Licensed under the MIT License");
    expect(lines).toContain("https://github.com/4ndrs/pwebm");
  });

  test("rejects a missing input argument", () => {
    const result = pwebm("-i");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("The -i flag requires an argument");
  });

  test("rejects malformed TOML before starting an encode", () => {
    configure("crf = [");
    const result = pwebm("-i", "input.mkv");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Error parsing the config file");
    expect(result.stderr).toContain("config.toml");
  });

  test("identifies the invalid option in valid TOML", () => {
    configure("cpuUsed = 6");
    const result = pwebm("-i", "input.mkv");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Error in option "cpuUsed"');
  });

  test("status includes newly queued requests before the active pass advances", async () => {
    // Hold FFmpeg at the first pass without relying on encoding speed.
    const terminal = join(home, "terminal");
    const fifo = run("mkfifo", "input.fifo");
    expect(fifo.status, fifo.stderr).toBe(0);
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "output.webm"],
      { ...sandbox(), stdout: Bun.file(terminal), stderr: "ignore" },
    );

    await withQueue(main, async () => {
      const status = pwebm("-status");
      expect(status.status, status.stderr).toBe(0);
      expect(JSON.parse(status.stdout)).toMatchObject({
        stage: "FIRST-PASS",
        current: 1,
        total: 1,
        tries: 1,
      });

      for (const total of [2, 3]) {
        const queued = pwebm("-i", "input.fifo", "-to", "1", `next-${total}.webm`);
        expect(queued.status, queued.stderr).toBe(0);
        const updated = pwebm("-status");
        expect(updated.status, updated.stderr).toBe(0);
        expect(JSON.parse(updated.stdout)).toEqual({ ...JSON.parse(status.stdout), total });
        expect(Bun.stripANSI(readFileSync(terminal, "utf8"))).toEndWith(
          `\rEncoding 1 of ${total}: Processing the first pass`,
        );
      }
      const log = readFileSync(join(home, ".config", "pwebm", "pwebm.log"), "utf8");
      expect(log.match(/Processing the first pass/g)).toHaveLength(1);

      const stop = pwebm("-kill");
      expect(stop.status, stop.stderr).toBe(0);
      expect(await main.exited).toBe(0);
      expect(existsSync(join(home, "output.webm"))).toBe(false);
      expect(readdirSync(home).filter((file) => file.startsWith(".pwebm-"))).toEqual([]);
    });
  }, 30_000);

  test("a queue refresh keeps the displayed percentage and retry attempt", async () => {
    createInput();
    const terminal = join(home, "terminal");
    // Pause the second attempt at a known percentage before running FFmpeg.
    writeFileSync(join(home, "ffmpeg"), `#!/bin/sh
set -eu
case " $* " in
  *" -pass 2 "*)
    if [ -f attempted ] && [ ! -f release ]; then
      printf 'total_size=1024\\nout_time_us=500000\\nprogress=continue\\n'
      while [ ! -f release ]; do
        [ -d "$HOME" ] && kill -0 "$PPID" || exit 1
        sleep 0.02
      done
    fi
    touch attempted
    ;;
esac
exec "$REAL_FFMPEG" "$@"
`, { mode: 0o700 });
    const { cwd, env } = sandbox();
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.mkv", "-crf", "10", "-sl", "0.01", "limited.webm"],
      {
        cwd, stdout: Bun.file(terminal), stderr: "pipe",
        env: { ...env, PATH: `${home}:${env.PATH}`, REAL_FFMPEG: Bun.which("ffmpeg")! },
      },
    );
    const errors = new Response(main.stderr).text();
    const display = () => Bun.stripANSI(readFileSync(terminal, "utf8"));
    await withQueue(main, async () => {
      try {
        const deadline = Date.now() + 5_000;
        while (!display().endsWith("Encoding 1 of 1: 50% (try 2)")) {
          if (main.exitCode !== null || Date.now() >= deadline) {
            throw new Error(`Retry did not reach 50%: ${display()}`);
          }
          await Bun.sleep(10);
        }
        const queued = pwebm("-i", "missing.mkv", "missing.webm");
        expect(queued.status, queued.stderr).toBe(0);
        expect(display()).toEndWith("\rEncoding 1 of 2: 50% (try 2)");
        expect(JSON.parse(pwebm("-status").stdout)).toEqual({
          stage: "SECOND-PASS", tries: 2, percentage: 50, current: 1, total: 2,
        });
      } finally {
        writeFileSync(join(home, "release"), "");
      }
      expect(await main.exited).toBe(1);
      expect(display()).toEndWith("Encoding 1 of 2: 100%\n");
      expect(display()).not.toContain("missing.mkv");
      expect(Bun.stripANSI(await errors)).toMatch(/Encoding 2 of 2: .*missing.mkv/);
    });
  }, 30_000);

  test("queued encodes use the submitting directory for relative paths", async () => {
    createInput();
    const first = join(home, "first");
    mkdirSync(first);
    const fifo = run("mkfifo", "first/input.fifo");
    expect(fifo.status, fifo.stderr).toBe(0);

    // One pass reads the FIFO once. The queued request must probe input.mkv in home.
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "-c:v", "ffv1", "first.mkv"],
      { ...sandbox(), cwd: first, stdout: "ignore", stderr: "pipe" },
    );
    await withQueue(main, async () => {
      const queued = pwebm("-i", "input.mkv", "queued.webm");
      expect(queued.status, queued.stderr).toBe(0);
      // The next request depends on the previous output and uses a generated name.
      const clips = join(home, "clips");
      mkdirSync(clips);
      const next = pwebm("-i", "queued.webm", "-c:v", "ffv1", "--video-path", "clips");
      expect(next.status, next.stderr).toBe(0);
      expect(existsSync(join(home, "queued.webm"))).toBe(false);

      const feed = run("sh", "-c", "cat input.mkv > first/input.fifo");
      expect(feed.status, feed.stderr).toBe(0);
      expect(await main.exited, await new Response(main.stderr).text()).toBe(0);
      expectVideo("first/first.mkv", "ffv1");
      expectVideo("queued.webm", "vp9");
      const files = readdirSync(clips);
      expect(files).toHaveLength(1);
      expectVideo(join(clips, files[0]), "ffv1");
      expect(existsSync(join(first, "queued.webm"))).toBe(false);
      expect(existsSync(join(home, "pwebm.sock"))).toBe(false);
    });
  }, 30_000);

  test("failed requests do not discard later encodes or hide the failure", async () => {
    createInput();
    const fifo = run("mkfifo", "input.fifo");
    expect(fifo.status, fifo.stderr).toBe(0);
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "-c:v", "ffv1", "first.mkv"],
      { ...sandbox(), stdout: "pipe", stderr: "pipe" },
    );
    const progress = new Response(main.stdout).text();
    const errors = new Response(main.stderr).text();
    await withQueue(main, async () => {
      for (const args of [
        ["-i", "missing.mkv", "missing.webm"],
        ["-i", "input.mkv", "-vf", "no_such_filter", "invalid.webm"],
        ["-i", "input.mkv", "-sl", "0.00000001", "file:tiny.webm", "-ep", "-progress", "/dev/null"],
        ["-i", "input.mkv", "--extra-params", "-c:v"],
        ["-i", "input.mkv", "last.webm"],
      ]) {
        const queued = pwebm(...args);
        expect(queued.status, queued.stderr).toBe(0);
      }

      const feed = run("sh", "-c", "cat input.mkv > input.fifo");
      expect(feed.status, feed.stderr).toBe(0);
      expect(await main.exited).toBe(1);
      expectVideo("first.mkv", "ffv1");
      expectVideo("last.webm", "vp9");
      const stdout = Bun.stripANSI(await progress);
      expect(stdout).toContain("Encoding 1 of 6: 100%\n");
      expect(stdout).toContain("Encoding 3 of 6: Processing the first pass\n");
      const stderr = await errors;
      expect(stderr).toContain("Encoding 2 of 6");
      expect(stderr).toContain("missing.mkv");
      expect(stderr).toContain("Encoding 3 of 6");
      expect(stderr).toContain("no_such_filter");
      expect(stderr).toContain("Encoding 4 of 6");
      expect(stderr).toContain("Could not meet");
      expect(stderr).toContain("Encoding 5 of 6");
      expect(stderr).toContain("-c:v");
      expect(existsSync(join(home, "pwebm.sock"))).toBe(false);
      expect(existsSync(join(home, "pwebm2pass-0.log"))).toBe(false);
    });
  }, 30_000);

  test.skipIf(!hasSubtitlesFilter())("queued --subs-file keeps cues aligned with output seeking", async () => {
    const input = run(
      "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
      "color=black:size=320x180:rate=12:duration=4", "-c:v", "ffv1", "input.mkv",
    );
    expect(input.status, input.stderr).toBe(0);
    const name = "it's a,b:[c];d\\e.srt \t";
    mkdirSync(join(home, "subs", "nested"), { recursive: true });
    symlinkSync("subs/nested", join(home, "link"));
    writeFileSync(join(home, "subs", name), "1\n00:00:02,000 --> 00:00:03,000\nVISIBLE TEXT\n");

    const fifo = run("mkfifo", "subs/input.fifo");
    expect(fifo.status, fifo.stderr).toBe(0);
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "-c:v", "ffv1", "first.mkv"],
      { ...sandbox(), cwd: join(home, "subs"), stdout: "ignore", stderr: "pipe" },
    );
    const errors = new Response(main.stderr).text();
    await withQueue(main, async () => {
      const queued = pwebm(
        "-i", "input.mkv", "-ss", "1", "-to", "4", "-vf", "scale=320:180",
        "--no-subs", "--subs-file", "link/../" + name, "clip.webm",
      );
      expect(queued.status, queued.stderr).toBe(0);
      const feed = run("sh", "-c", "cat input.mkv > subs/input.fifo");
      expect(feed.status, feed.stderr).toBe(0);
      expect(await main.exited, await errors).toBe(0);
    });

    // The source cue at 2–3 seconds must appear at 1–2 seconds in the clip.
    const decoded = spawnSync("ffmpeg", [
      "-v", "error", "-i", "clip.webm", "-pix_fmt", "gray", "-f", "rawvideo", "-",
    ], { ...sandbox(), maxBuffer: 3_000_000, timeout: 15_000 });
    expect(decoded.status, decoded.stderr.toString()).toBe(0);
    const pixels = 320 * 180;
    expect(decoded.stdout.length).toBe(36 * pixels);
    for (const frame of [6, 18, 30]) {
      const data = decoded.stdout.subarray(frame * pixels, (frame + 1) * pixels);
      expect(data.some((value) => value > 100)).toBe(frame === 18);
    }
  }, 30_000);

  test.each([
    ["~local.srt", "./~local.srt"],
    ["~/~local.srt", "symlink.webm"],
    ["$HOME/~local.srt", "hardlink.webm"],
    ["./~local.srt", "file:~local.srt"],
  ])(
    "protects external subtitles %s when the output is %s",
    (subtitle, output) => {
      createInput();
      const cue = "1\n00:00:00,000 --> 00:00:01,000\nKEEP ME\n";
      const source = join(home, "~local.srt");
      writeFileSync(source, cue);
      symlinkSync("~local.srt", join(home, "symlink.webm"));
      linkSync(source, join(home, "hardlink.webm"));

      const result = pwebm("-i", "input.mkv", "--subs-file", subtitle, output);
      expect(readFileSync(source, "utf8")).toBe(cue);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("overwrite an input");
    },
  );

  test("--subs-file requires a path before the next flag", () => {
    const result = pwebm("-i", "input.mkv", "--subs-file", "--no-subs");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("The --subs-file flag requires an argument");
  });

  test("--no-subs overrides configured subtitles for one request", () => {
    configure("subs = true");
    createInput();
    const encoded = pwebm("-i", "input.mkv", "--no-subs", "plain.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expectVideo("plain.webm", "vp9");

    const next = pwebm("-i", "input.mkv", "configured.webm");
    expect(next.status).toBe(1);
    expect(next.stderr).toMatch(/subtitl/i);
  }, 30_000);

  test("queued requests use the last subtitle flag or their configured default", async () => {
    configure("subs = true");
    createInput();
    const fifo = run("mkfifo", "input.fifo");
    expect(fifo.status, fifo.stderr).toBe(0);
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "-c:v", "ffv1", "first.mkv"],
      { ...sandbox(), stdout: "ignore", stderr: "pipe" },
    );
    const errors = new Response(main.stderr).text();
    await withQueue(main, async () => {
      for (const args of [
        ["--subs-file", "missing.srt", "missing.webm"],
        ["-subs", "--subs-file", "missing.srt", "--no-subs", "plain.webm"],
        ["configured.webm"],
        ["--no-subs", "--subs-file", "ignored.srt", "-subs", "enabled.webm"],
      ]) {
        const queued = pwebm("-i", "input.mkv", ...args);
        expect(queued.status, queued.stderr).toBe(0);
      }

      const feed = run("sh", "-c", "cat input.mkv > input.fifo");
      expect(feed.status, feed.stderr).toBe(0);
      expect(await main.exited).toBe(1);
      expectVideo("first.mkv", "ffv1");
      expectVideo("plain.webm", "vp9");
      const stderr = await errors;
      expect(stderr).toContain("Encoding 2 of 5");
      expect(stderr).toContain("missing.srt");
      expect(stderr).not.toContain("ignored.srt");
      expect(existsSync(join(home, "missing.webm"))).toBe(false);
      expect(stderr).toContain("Encoding 4 of 5");
      expect(stderr).toContain("Encoding 5 of 5");
      expect(stderr).toMatch(/subtitl/i);
      expect(existsSync(join(home, "configured.webm"))).toBe(false);
      expect(existsSync(join(home, "enabled.webm"))).toBe(false);
    });
  }, 30_000);

  test("encodes VP9 and shuts down without a socket error", () => {
    createInput();
    const encoded = pwebm("-i", "input.mkv", "output.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).toBe("");
    expect(existsSync(join(home, "pwebm.sock"))).toBe(false);

    expectVideo("output.webm", "vp9");
  }, 30_000);

  test("an oversized attempt preserves an existing destination", () => {
    createInput();
    const clips = join(home, "clips");
    mkdirSync(clips);
    const destination = join(clips, "saved.webm");
    writeFileSync(destination, "previous output");

    const failed = pwebm("-i", "input.mkv", "-sl", "0.00000001", "clips/saved.webm");
    expect(failed.status).toBe(1);
    expect(readFileSync(destination, "utf8")).toBe("previous output");
    expect(readdirSync(clips)).toEqual(["saved.webm"]);
  }, 30_000);

  test("a successful retry replaces the destination and retains its mode", () => {
    createInput();
    const destination = join(home, "replace.webm");
    writeFileSync(destination, "previous output", { mode: 0o600 });
    const encoded = pwebm("-i", "input.mkv", "-crf", "10", "-sl", "0.01", destination);
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).toContain("Retrying with bitrate");
    expect(statSync(destination).mode & 0o777).toBe(0o600);
    expectVideo(destination, "vp9");
  }, 30_000);

  test("refuses to publish over an input through a symbolic link", () => {
    createInput();
    symlinkSync("input.mkv", join(home, "alias.webm"));
    const encoded = pwebm("-i", "input.mkv", "alias.webm");
    expect(encoded.status).toBe(1);
    expect(encoded.stderr).toContain("overwrite an input");
    expectVideo("input.mkv", "ffv1");
    expectVideo("alias.webm", "ffv1");
  }, 30_000);

  test("resolves directory links before parent components in input and output paths", () => {
    createInput();
    mkdirSync(join(home, "media", "nested"), { recursive: true });
    symlinkSync("media/nested", join(home, "jump"));

    const first = pwebm("-i", "input.mkv", "jump/../source.webm");
    expect(first.status, first.stderr).toBe(0);
    expectVideo("media/source.webm", "vp9");
    expect(existsSync(join(home, "source.webm"))).toBe(false);

    const same = pwebm("-i", "jump/../source.webm", "media/source.webm");
    expect(same.status).toBe(1);
    expect(same.stderr).toContain("overwrite an input");
  }, 30_000);

  test("encodes a finite input without duration metadata within the size limit", () => {
    createInput("-live", "1");
    const probe = run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", "input.mkv");
    expect(probe.status, probe.stderr).toBe(0);
    expect(JSON.parse(probe.stdout).format).not.toHaveProperty("duration");

    const encoded = pwebm("-i", "input.mkv", "-sl", "0.1", "output.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stdout).not.toMatch(/NaN|Infinity/);
    expect(statSync(join(home, "output.webm")).size).toBeLessThanOrEqual(0.1 * 1024 ** 2);
    expectVideo("output.webm", "vp9");
  }, 30_000);

  test("encodes an MJPEG stream without start time or duration", () => {
    const input = run(
      "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=12",
      "-frames:v", "12", "-c:v", "mjpeg", "-threads", "1", "-f", "mjpeg", "input.mjpg",
    );
    expect(input.status, input.stderr).toBe(0);
    const probe = run("ffprobe", "-v", "error", "-show_format", "-of", "json", "input.mjpg");
    expect(probe.status, probe.stderr).toBe(0);
    const { format } = JSON.parse(probe.stdout);
    expect(format).not.toHaveProperty("start_time");
    expect(format).not.toHaveProperty("duration");

    const encoded = pwebm("-i", "input.mjpg", "output.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expectVideo("output.webm", "vp9");
  }, 30_000);

  test.each(["", "file:"])("rejects a trailing slash on %smissing output", (prefix) => {
    createInput();
    const encoded = pwebm("-i", "input.mkv", prefix + "missing.webm/");
    expect(encoded.status).toBe(1);
    expect(existsSync(join(home, "missing.webm"))).toBe(false);
  }, 30_000);

  test.each(["", "file:"])("preserves a dangling link at %slink/", (prefix) => {
    createInput();
    const link = join(home, "link");
    symlinkSync("nonexistent.webm", link);
    const encoded = pwebm("-i", "input.mkv", prefix + "link/");
    expect(encoded.status).toBe(1);
    expect(readlinkSync(link)).toBe("nonexistent.webm");
    expect(existsSync(join(home, "nonexistent.webm"))).toBe(false);
  }, 30_000);

  test("a trailing backslash is part of a Unix output filename", () => {
    createInput();
    const encoded = pwebm("-i", "input.mkv", "file:clip.webm\\");
    expect(encoded.status, encoded.stderr).toBe(0);
    expectVideo("clip.webm\\", "vp9");
  }, 30_000);

  test("a file: retry verifies the complete WebM with redirected progress", () => {
    createInput();
    const clips = join(home, "clips");
    mkdirSync(clips);
    const destination = join(clips, "saved.webm");
    writeFileSync(destination, "previous output", { mode: 0o600 });
    const encoded = pwebm(
      "-i", "input.mkv", "-crf", "10", "-sl", "0.01", `file:${destination}`,
      "-ep", "-progress", "/dev/null",
    );
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).toContain("Retrying with bitrate");
    expect(statSync(destination).size).toBeLessThanOrEqual(0.01 * 1024 ** 2);
    expect(statSync(destination).mode & 0o777).toBe(0o600);
    expectVideo(destination, "vp9");
    expect(readdirSync(clips)).toEqual(["saved.webm"]);
  }, 30_000);

  test("file: output cannot replace a hard link to an input", () => {
    createInput();
    linkSync(join(home, "input.mkv"), join(home, "alias.webm"));
    const encoded = pwebm("-i", "file:input.mkv", "file:alias.webm");
    expect(encoded.status).toBe(1);
    expect(encoded.stderr).toContain("overwrite an input");
    expectVideo("alias.webm", "ffv1");
  }, 30_000);

  test("cancelling a file: encode preserves the destination and removes staging", async () => {
    const fifo = run("mkfifo", "input.fifo");
    expect(fifo.status, fifo.stderr).toBe(0);
    const destination = join(home, "saved.webm");
    writeFileSync(destination, "previous output");
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "file:saved.webm"],
      { ...sandbox(), stdout: "ignore", stderr: "ignore" },
    );
    await withQueue(main, async () => {
      expect(JSON.parse(pwebm("-status").stdout).stage).toBe("FIRST-PASS");
      expect(pwebm("-kill").status).toBe(0);
      expect(await main.exited).toBe(0);
      expect(readFileSync(destination, "utf8")).toBe("previous output");
      expect(readdirSync(home).filter((file) => file.startsWith(".pwebm-"))).toEqual([]);
    });
  }, 30_000);

  test("an impossible limit preserves file: output with redirected progress", () => {
    createInput();
    const destination = join(home, "direct.webm");
    writeFileSync(destination, "previous output");
    const encoded = pwebm(
      "-i", "input.mkv", "-sl", "0.001", "file:direct.webm", "-ep", "-progress", "/dev/null",
    );
    expect(encoded.status).toBe(1);
    expect(encoded.stderr).toContain("Could not meet the 0.001 MiB size limit");
    expect(readFileSync(destination, "utf8")).toBe("previous output");
    expect(readdirSync(home).filter((file) => file.startsWith(".pwebm-"))).toEqual([]);
  }, 30_000);

  test("a size limit preserves file: output without duration or FFmpeg progress", () => {
    createInput("-live", "1");
    const destination = join(home, "direct.webm");
    writeFileSync(destination, "previous output");
    const encoded = pwebm(
      "-i", "input.mkv", "-sl", "0.001", "file:direct.webm", "-ep", "-progress", "/dev/null",
    );
    expect(encoded.stdout).not.toContain("Processing");
    expect(encoded.status).toBe(1);
    expect(readFileSync(destination, "utf8")).toBe("previous output");
  }, 30_000);

  test("unlimited file: output still writes directly", () => {
    createInput();
    const destination = join(home, "direct.webm");
    writeFileSync(destination, "previous output");
    linkSync(destination, join(home, "alias.webm"));
    const encoded = pwebm("-i", "input.mkv", "-sl", "0", "file:direct.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expectVideo("alias.webm", "vp9");
  }, 30_000);

  test("a positive WebM limit rejects direct output even with a known duration", () => {
    createInput();
    for (const destination of ["/dev/null", "file:/dev/null", "pipe:1"]) {
      const rejected = pwebm("-i", "input.mkv", destination, "-ep", "-progress", "/dev/null");
      expect(rejected.status, destination).toBe(1);
      expect(rejected.stdout).not.toContain("Processing");
      expect(rejected.stderr).toContain("regular local file");
      expect(rejected.stderr).toContain("--size-limit 0");
    }
  }, 30_000);

  test("an output stop time does not make a device verifiable", () => {
    createInput("-live", "1");
    for (const options of [[], ["-to", "1"]]) {
      const rejected = pwebm("-i", "input.mkv", ...options, "/dev/null");
      expect(rejected.status).toBe(1);
      expect(rejected.stdout).not.toContain("Processing");
      expect(rejected.stderr).toContain("--size-limit 0");
    }
    const unlimited = pwebm("-i", "input.mkv", "-sl", "0", "/dev/null");
    expect(unlimited.status, unlimited.stderr).toBe(0);
  }, 30_000);

  test("a millisecond stop time allows file: output without input duration", () => {
    createInput("-live", "1");
    const encoded = pwebm("-i", "input.mkv", "-to", "500ms", "file:clip.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stdout).not.toMatch(/NaN|Infinity/);
    expectVideo("clip.webm", "vp9", 6);
  }, 30_000);

  test("numeric seek times accept leading ASCII whitespace without input duration", () => {
    createInput("-live", "1");
    const encoded = pwebm("-i", "input.mkv", "-ss", "\t0.25", "-to", " 0.75", "file:clip.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expectVideo("clip.webm", "vp9", 6);
  }, 30_000);

  test("WebM retries use the full duration between suffixed timestamps", () => {
    createInput("-live", "1");
    const encoded = pwebm(
      "-i", "input.mkv", "-ss", "0.25s", "-to", "750400us", "-sl", "0.001", "limited.webm",
    );
    // 0.001 MiB over 500.4 ms gives 16,763 bits/s. Rounding to 500 ms gives 16,777.
    expect(encoded.stderr).toContain("Retrying with bitrate 16.76K");
  }, 30_000);

  test("unknown duration omits live progress and a failed limit leaves the queue running", async () => {
    createInput("-live", "1");
    const clips = join(home, "clips");
    mkdirSync(clips);
    const destination = join(clips, "saved.webm");
    writeFileSync(destination, "previous output");

    // Hold the first encode after a synthetic progress record until status has been read.
    writeFileSync(join(home, "ffmpeg"), `#!/bin/sh
set -eu
for arg in "$@"; do
  if [ "$arg" = first.mkv ]; then
    printf 'total_size=1024\nout_time_us=500000\nprogress=continue\n'
    touch ready
    while [ ! -f release ]; do
      [ -d "$HOME" ] && kill -0 "$PPID" || exit 1
      sleep 0.02
    done
  fi
done
exec "$REAL_FFMPEG" "$@"
`, { mode: 0o700 });
    const { cwd, env } = sandbox();
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.mkv", "-c:v", "ffv1", "first.mkv"],
      {
        cwd, stdout: "pipe", stderr: "pipe",
        env: { ...env, PATH: `${home}:${env.PATH}`, REAL_FFMPEG: Bun.which("ffmpeg")! },
      },
    );
    const progress = new Response(main.stdout).text();
    const errors = new Response(main.stderr).text();
    await withQueue(main, async () => {
      try {
        const deadline = Date.now() + 5_000;
        while (!existsSync(join(home, "ready"))) {
          if (main.exitCode !== null || Date.now() >= deadline) {
            throw new Error("FFmpeg did not signal progress");
          }
          await Bun.sleep(10);
        }
        const tiny = pwebm("-i", "input.mkv", "-sl", "0.001", destination);
        expect(tiny.status, tiny.stderr).toBe(0);
        const bounded = pwebm("-i", "input.mkv", "-to", "0.5", "last.webm");
        expect(bounded.status, bounded.stderr).toBe(0);

        const status = pwebm("-status");
        expect(status.status, status.stderr).toBe(0);
        expect(JSON.parse(status.stdout)).toEqual({ stage: "SINGLE-PASS", current: 1, total: 3 });
      } finally {
        writeFileSync(join(home, "release"), "");
      }

      expect(await main.exited).toBe(1);
      expect(await progress).not.toMatch(/NaN|Infinity/);
      const stderr = Bun.stripANSI(await errors);
      expect(stderr).toContain("Encoding 2 of 3: Could not meet the 0.001 MiB size limit after 1 attempt.");
      expect(stderr).toContain("duration");
      expect(stderr).toContain("-to");
      expect(stderr).not.toMatch(/Retrying with bitrate|NaN|Infinity/);
      expect(readFileSync(destination, "utf8")).toBe("previous output");
      expect(readdirSync(clips)).toEqual(["saved.webm"]);
      expectVideo("first.mkv", "ffv1");
      expectVideo("last.webm", "vp9", 6);
    });
  }, 30_000);

  test("stops retrying an unreachable WebM size limit", () => {
    createInput();
    const encoded = pwebm("-i", "input.mkv", "--size-limit", "0.001", "tiny.webm");
    expect(encoded.status).toBe(1);
    expect(encoded.stderr).toContain("Could not meet the 0.001 MiB size limit");
    expect(encoded.stderr).toMatch(/\(bitrate \d+\.\d+K\)/);
    const retries = encoded.stderr.match(/Retrying with bitrate/g) ?? [];
    expect(retries.length).toBeGreaterThan(0);
    expect(retries.length).toBeLessThan(10);
    expect(encoded.stderr).toContain(`after ${retries.length + 1} attempts.`);
    expect(existsSync(join(home, "tiny.webm"))).toBe(false);
    expect(existsSync(join(home, "pwebm.sock"))).toBe(false);
    expect(existsSync(join(home, "pwebm2pass-0.log"))).toBe(false);
  }, 30_000);

  test("checks the completed WebM when FFmpeg progress is redirected", () => {
    createInput();
    const encoded = pwebm(
      "-i", "input.mkv", "-sl", "0.00000001", "tiny.webm",
      "--extra-params", "-progress", "/dev/null",
    );
    expect(encoded.status).toBe(1);
    expect(encoded.stderr).toContain("size limit after 1 attempt.");
  }, 30_000);

  test("does not retry at zero bitrate when the target rounds down to zero", () => {
    createInput();
    const encoded = pwebm("-i", "input.mkv", "-sl", "0.00000001", "tiny.webm");
    expect(encoded.status).toBe(1);
    expect(Bun.stripANSI(encoded.stderr)).toMatch(
      /Encoding 1 of 1: Output reached \d+(?:\.\d+)? KiB, exceeding a limit of less than 1 byte \(CRF 24\)/,
    );
    expect(encoded.stderr).not.toContain("%");
    expect(encoded.stderr).toContain("size limit after 1 attempt.");
    expect(encoded.stderr).not.toContain("Retrying with bitrate");
  }, 30_000);

  test("stops when lowering the bitrate would repeat the previous target", () => {
    createInput();
    // A long requested duration gives a 1 bit/s target for the short clip.
    const encoded = pwebm(
      "-i", "input.mkv", "-to", "8000", "-sl", "0.001", "small.webm",
    );
    expect(encoded.status).toBe(1);
    expect(encoded.stderr).toContain("size limit after 2 attempts.");
    expect(encoded.stderr.match(/Retrying with bitrate/g)).toHaveLength(1);
  }, 30_000);

  test("retries an oversized WebM and produces a playable file within the limit", () => {
    createInput();
    const encoded = pwebm("-i", "input.mkv", "-crf", "10", "-sl", "0.01", "limited.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(Bun.stripANSI(encoded.stderr)).toMatch(
      /Encoding 1 of 1: Output exceeds the limit by \d+(?:\.\d+)?% \(CRF 10\)/,
    );
    expect(encoded.stderr).toContain("Retrying with bitrate");
    expect(statSync(join(home, "limited.webm")).size).toBeLessThanOrEqual(0.01 * 1024 ** 2);
    expectVideo("limited.webm", "vp9");
  }, 30_000);

  test("a zero CLI size limit disables a restrictive configured limit", () => {
    createInput();
    configure("sizeLimit = 0.001");
    const encoded = pwebm("-i", "input.mkv", "-sl", "0", "unlimited.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).not.toContain("Retrying with bitrate");
    expectVideo("unlimited.webm", "vp9");
  }, 30_000);

  test("output seeking works without an explicit output filename", () => {
    createInput();
    configure('videoPath = "~/clips"');
    const clips = join(home, "clips");
    mkdirSync(clips);

    const encoded = pwebm("-i", "input.mkv", "-to", "00:00:00.500");
    expect(encoded.status, encoded.stderr).toBe(0);
    expectVideo(generatedWebm(clips), "vp9", 6);
  }, 30_000);

  test("uses the encoder set in the TOML file", () => {
    createInput();
    configure('encoder = "libvpx"');
    const encoded = pwebm("-i", "input.mkv", "configured.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expectVideo("configured.webm", "vp8");
  }, 30_000);

  test("uses the configured video path and lets the CLI override the codec", () => {
    createInput();
    configure('videoPath = "~/clips"\nencoder = "libvpx"');
    const clips = join(home, "clips");
    mkdirSync(clips);

    const encoded = pwebm("-i", "input.mkv", "-c:v", "libvpx-vp9");
    expect(encoded.status, encoded.stderr).toBe(0);
    expectVideo(generatedWebm(clips), "vp9");
  }, 30_000);
});
