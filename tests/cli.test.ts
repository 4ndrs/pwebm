import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "pwebm");
let home: string;

function run(command: string, ...args: string[]) {
  const result = spawnSync(command, args, {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home },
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

function createInput() {
  const input = run(
    "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
    "testsrc2=size=160x90:rate=12", "-t", "1", "-c:v", "ffv1", "input.mkv",
  );
  expect(input.status, input.stderr).toBe(0);
}

function streams(file: string) {
  const probe = run(
    "ffprobe", "-v", "error", "-count_frames", "-show_entries",
    "stream=codec_name,nb_read_frames", "-of", "json", file,
  );
  expect(probe.status, probe.stderr).toBe(0);
  return JSON.parse(probe.stdout).streams;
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

  test("encodes VP9 and shuts down without a socket error", () => {
    createInput();
    const encoded = pwebm("-i", "input.mkv", "output.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).toBe("");
    expect(existsSync(join(home, "pwebm.sock"))).toBe(false);

    expect(streams("output.webm")).toEqual([
      { codec_name: "vp9", nb_read_frames: "12" },
    ]);
  }, 30_000);

  test("uses the encoder set in the TOML file", () => {
    createInput();
    configure('encoder = "libvpx"');
    const encoded = pwebm("-i", "input.mkv", "configured.webm");
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(streams("configured.webm")).toEqual([
      { codec_name: "vp8", nb_read_frames: "12" },
    ]);
  }, 30_000);

  test("uses the configured video path and lets the CLI override the codec", () => {
    createInput();
    configure('videoPath = "~/clips"\nencoder = "libvpx"');
    const clips = join(home, "clips");
    mkdirSync(clips);

    const encoded = pwebm("-i", "input.mkv", "-c:v", "libvpx-vp9");
    expect(encoded.status, encoded.stderr).toBe(0);
    const files = readdirSync(clips);
    expect(files).toHaveLength(1);
    expect(files[0]).toEndWith(".webm");
    expect(streams(join(clips, files[0]))).toEqual([
      { codec_name: "vp9", nb_read_frames: "12" },
    ]);
  }, 30_000);
});
