import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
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

function createInput() {
  const input = run(
    "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
    "testsrc2=size=160x90:rate=12", "-t", "1", "-c:v", "ffv1", "input.mkv",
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
    const fifo = run("mkfifo", "input.fifo");
    expect(fifo.status, fifo.stderr).toBe(0);
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "output.webm"],
      { ...sandbox(), stdout: "ignore", stderr: "ignore" },
    );

    const stopIfStuck = setTimeout(() => main.kill("SIGTERM"), 15_000);
    try {
      const deadline = Date.now() + 5_000;
      while (!existsSync(join(home, "pwebm.sock"))) {
        if (main.exitCode !== null || Date.now() >= deadline) {
          throw new Error("The main instance did not start listening");
        }
        await Bun.sleep(10);
      }

      const status = pwebm("-status");
      expect(status.status, status.stderr).toBe(0);
      expect(JSON.parse(status.stdout)).toMatchObject({
        stage: "FIRST-PASS",
        current: 1,
        total: 1,
        tries: 1,
      });

      const queued = pwebm("-i", "input.fifo", "-to", "1", "next.webm");
      expect(queued.status, queued.stderr).toBe(0);
      const updated = pwebm("-status");
      expect(updated.status, updated.stderr).toBe(0);
      expect(JSON.parse(updated.stdout)).toEqual({
        ...JSON.parse(status.stdout),
        total: 2,
      });

      const stop = pwebm("-kill");
      expect(stop.status, stop.stderr).toBe(0);
      expect(await main.exited).toBe(0);
    } finally {
      clearTimeout(stopIfStuck);
      if (main.exitCode === null) main.kill("SIGTERM");
      await main.exited;
    }
  }, 30_000);

  test("encodes VP9 and shuts down without a socket error", () => {
    createInput();
    const encoded = pwebm("-i", "input.mkv", "output.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).toBe("");
    expect(existsSync(join(home, "pwebm.sock"))).toBe(false);

    expectVideo("output.webm", "vp9");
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
