import { createConnection, createServer } from "node:net";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  renameSync,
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

async function terminalEncode(args: string[], cols = 80, env = {}) {
  const chunks: Uint8Array[] = [];
  const closed = Promise.withResolvers<void>();
  const child = Bun.spawn([process.execPath, cli, ...args], {
    cwd: home,
    env: { ...sandbox().env, TERM: "xterm-256color", COLORTERM: "truecolor", ...env },
    terminal: {
      cols,
      data: (_, bytes) => { chunks.push(bytes.slice()); },
      exit: () => closed.resolve(),
    },
    timeout: 15_000,
  });
  const code = await child.exited;
  await closed.promise;
  child.terminal!.close();
  return { code, text: Buffer.concat(chunks).toString() };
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

function passLogEntries() {
  return readdirSync(home).filter((name) => name.startsWith("pwebm2pass"));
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

function createAudioInput() {
  const input = run(
    "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=12",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "2", "-c:v", "ffv1", "-c:a", "pcm_s16le", "audio.mkv",
  );
  expect(input.status, input.stderr).toBe(0);
}

function probeStreams(file: string) {
  const probe = run(
    "ffprobe", "-v", "error", "-count_frames", "-show_entries",
    "stream=codec_name,nb_read_frames", "-of", "json", file,
  );
  expect(probe.status, probe.stderr).toBe(0);
  return JSON.parse(probe.stdout).streams;
}

function expectOpusOutput(limit: number, tracks = 1) {
  expect(statSync(join(home, "audio.webm")).size).toBeLessThanOrEqual(limit * 1024 ** 2);
  expect(probeStreams("audio.webm")).toEqual([
    { codec_name: "vp9", nb_read_frames: "24" },
    ...Array(tracks).fill({ codec_name: "opus", nb_read_frames: expect.stringMatching(/^10[01]$/) }),
  ]);
}

function expectVideo(file: string, codec: string, frames = 12) {
  expect(probeStreams(file)).toEqual([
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

  test("compact terminal progress leaves a WebM result in scrollback", async () => {
    createInput();
    const { code, text } = await terminalEncode(["-i", "input.mkv", "./clip.webm"]);
    expect(code, text).toBe(0);
    const plain = Bun.stripANSI(text);
    expect(plain).toContain("1/1  clip.webm  pass 1/2");
    expect(plain).toContain("pass 2/2");
    expect(text).toContain("\x1b[38;2;97;233;195m━");
    expect(plain).not.toContain("100%");
    expect(plain.trim()).toMatch(/✓ 1\/1  clip.webm  [\d.]+ KiB  ·  00:\d\d$/);
  });

  test("details show single-pass settings without color or filename controls", async () => {
    createInput();
    const name = "雪\x1b[2J\nclip.mkv";
    const { code, text } = await terminalEncode(
      ["--progress-details", "-i", "input.mkv", "-c:v", "ffv1", name], 60, { NO_COLOR: "1" },
    );
    expect(code, text).toBe(0);
    expect(text).not.toContain("\x1b[2J");
    expect(text).not.toMatch(/\x1b\[[0-9;]*m/);
    expect(text).toContain("▂▆▄ 雪�[2J�clip.mkv  ffv1");
    expect(text).toContain("0%  single pass");
    expect(text).toContain("✓ 1/1  雪�[2J�clip.mkv");
  });

  test("configured details keep size retries distinct from failures", async () => {
    configure("progressDetails = true");
    createInput();
    const { code, text } = await terminalEncode(["-i", "input.mkv", "-crf", "10", "-sl", "0.01", "small.webm"]);
    expect(code, text).toBe(0);
    const plain = Bun.stripANSI(text);
    expect(plain).toContain("▂▆▄ small.webm  VP9  ·  0.01 MiB limit");
    expect(text).toContain("\x1b[38;2;255;205;121m↻");
    expect(plain).toContain("retry at ");
    expect(plain).toContain("try 2");
    expect(plain.match(/✓/g)).toHaveLength(1);
    const failed = await terminalEncode(["-i", "missing.mkv", "never.webm"]);
    expect(failed.code).toBe(1);
    expect(failed.text).toContain("\x1b[91mEncoding 1 of 1:");
    expect(failed.text).not.toContain("✓");
  });

  test("narrow terminals fit wide filenames and show elapsed time while waiting for progress", async () => {
    createInput();
    const name = "雪".repeat(30) + ".webm";
    const { code, text } = await terminalEncode(["-i", "input.mkv", name], 40);
    expect(code, text).toBe(0);
    const plain = Bun.stripANSI(text);
    expect(plain).toMatch(/1\/1  雪+…  pass 1\/2  00:\d\d/);
    for (const line of plain.split(/[\r\n]/)) expect(Bun.stringWidth(line)).toBeLessThan(40);
  });

  test("shrinking a terminal clears the reflowed bar without erasing scrollback", async () => {
    expect(run("mkfifo", "input.fifo").status).toBe(0);
    let text = "";
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "long-output-filename.webm"],
      {
        ...sandbox(),
        env: { ...sandbox().env, TERM: "xterm", NO_COLOR: "1" },
        terminal: { cols: 80, data: (_, bytes) => { text += Buffer.from(bytes).toString(); } },
      },
    );
    try {
      await withQueue(main, async () => {
        const deadline = Date.now() + 5000;
        while (!text.includes("pass 1/2") && Date.now() < deadline) await Bun.sleep(10);
        expect(text).toContain("long-output-filename.webm  pass 1/2");
        main.terminal!.resize(24, 10);
        while (!text.includes("1/1  pass 1/2") && Date.now() < deadline) await Bun.sleep(10);
        // Return to column one before resize, then erase from there down.
        expect(text).toMatch(/pass 1\/2  \d\d:\d\d\r\r?\x1b\[J1\/1  pass 1\/2/);
        expect(text).not.toMatch(/\x1b\[[23]J/);
      });
    } finally {
      main.terminal!.close();
    }
  }, 15_000);

  test("history shows the completed output after the queue exits", () => {
    expect(pwebm("--history").stdout.trim()).toBe("No encoding history.");
    createInput();
    const result = pwebm("-i", "input.mkv", "-to", "1", "clip.webm");
    expect(result.status, result.stderr).toBe(0);
    const list = pwebm("--history");
    expect(list.status, list.stderr).toBe(0);
    expect(list.stdout).toMatch(/#1 +completed +clip\.webm +[\d.]+ KiB/);
    const detail = pwebm("--show", "1");
    expect(detail.status, detail.stderr).toBe(0);
    expect(detail.stdout).toContain(statSync(join(home, "clip.webm")).size + " bytes");
    expect(detail.stdout).toContain("Output range  0 – 1");
    expect(detail.stdout).toContain("Size limit  4 MiB");
    expect(detail.stdout).toContain("Attempts  1");
    expect(detail.stdout).toMatch(/Elapsed  \d+\.\d+ s/);
    expect(pwebm("-status").status).toBe(1);
  });

  test("history separates failed encodes from automatic size attempts", () => {
    createInput();
    const small = pwebm("-ss", "0", "-i", "input.mkv", "-crf", "10", "-sl", "0.01", "small.webm");
    expect(small.status, small.stderr).toBe(0);
    expect(pwebm("--show", "1").stdout).toContain("Input range  0 – end");
    expect(pwebm("--show", "1").stdout).toMatch(/Attempts  ([2-9]|10)\b/);
    expect(pwebm("-i", "missing.mkv", "never.webm").status).toBe(1);
    writeFileSync(join(home, "existing.webm"), "original");
    expect(pwebm("-i", "input.mkv", "-sl", "1e-8", "existing.webm").status).toBe(1);
    const list = pwebm("--history").stdout.trim().split("\n");
    expect(list).toHaveLength(3);
    expect(list[0]).toContain("#3  failed  existing.webm");
    expect(list[1]).toContain("#2  failed  never.webm");
    expect(list[2]).toContain("#1  completed  small.webm");
    expect(pwebm("--show", "2").stdout).toContain("Could not read input metadata");
    const detail = pwebm("--show", "3").stdout;
    expect(detail).toContain("Could not meet the size limit");
    expect(detail).not.toContain("8 bytes");
  });

  test.each(["--cancel", "-kill"])("history records active and waiting cancellations once with %s", async action => {
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-i", "later.mkv", "waiting.webm").status).toBe(0);
      if (action === "--cancel") {
        expect(pwebm("--cancel", "2").status).toBe(0);
        expect(pwebm("--cancel", "1").status).toBe(0);
      } else {
        expect(pwebm("-kill").status).toBe(0);
      }
      await main.exited;
      const lines = pwebm("--history").stdout.trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("cancelled  active.webm");
      expect(lines[1]).toContain("cancelled  waiting.webm");
      expect(pwebm("--show", "1").stdout).toContain("Attempts  0");
      expect(pwebm("--show", "2").stdout).toContain("Attempts  1");
    });
  }, 20_000);

  test("history respects per-request opt-outs and hides private arguments", async () => {
    const main = holdQueue();
    await withQueue(main, async () => {
      for (const flag of ["--no-history", "--no-log-file"]) {
        expect(pwebm(flag, "-i", "private.mkv", "private.webm").status).toBe(0);
      }
      expect(pwebm("-ss", "secret", "-i", "missing.mkv", "https://secret@invalid/out?key=secret").status).toBe(0);
      expect(pwebm("-i", "missing.mkv", join(home, "a\nb.webm")).status).toBe(0);
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(await main.exited).toBe(1);
    });
    const list = pwebm("--history").stdout;
    expect(list.trim().split("\n")).toHaveLength(3);
    expect(list).toContain("a�b.webm");
    expect(list).not.toContain(home);
    expect(list).not.toContain("private");
    const detail = pwebm("--show", "2");
    expect(detail.status).toBe(0);
    expect(list + detail.stdout).not.toMatch(/secret|https:|missing\.mkv/);
    expect(pwebm("-i", "missing.mkv", "file:///tmp/clip.webm?token=secret").status).toBe(1);
    expect(pwebm("--history").stdout).not.toContain("secret");
  }, 20_000);

  test("history explains output failures without exposing the destination directory", () => {
    createInput();
    expect(pwebm("-i", "input.mkv", "unavailable/clip.webm").status).toBe(1);
    const detail = pwebm("--show", "1").stdout;
    expect(detail).toContain("Could not prepare output");
    expect(detail).not.toContain("unavailable");
  });

  test("history omits the WebM limit for a failed single-pass probe", () => {
    expect(pwebm("-i", "missing.mkv", "output.mkv", "-ep", "-c:v", "ffv1").status).toBe(1);
    const detail = pwebm("--show", "1").stdout;
    expect(detail).toContain("failed  output.mkv");
    expect(detail).not.toContain("Size limit");
  });

  test("history shows the same result in the viewer's local time across midnight", async () => {
    expect(pwebm("-i", "missing.mkv", "clip.webm").status).toBe(1);
    // These zones have the same wall clock on consecutive calendar days.
    const west = run("env", "TZ=Pacific/Honolulu", process.execPath, cli, "--show", "1");
    const east = run("env", "TZ=Pacific/Kiritimati", process.execPath, cli, "--history");
    const finished = west.stdout.match(/^Finished  (.+)$/m)?.[1];
    expect(finished).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const nextDay = new Date(finished!.replace(" ", "T") + "Z");
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    expect(east.stdout.trim()).toEndWith(nextDay.toISOString().slice(0, 19).replace("T", " "));
    const list = await terminalEncode(["--history"], 90, { TZ: "Pacific/Honolulu" });
    expect(Bun.stripANSI(list.text).trim()).toEndWith(finished!.slice(0, 16));
  });

  test("terminal history keeps long names on one line and honors NO_COLOR", async () => {
    const name = "long-字幕-".repeat(10) + ".webm";
    expect(pwebm("-i", "missing.mkv", name).status).toBe(1);
    const list = await terminalEncode(["--history"], 48);
    expect(list.code).toBe(0);
    expect(list.text).toContain("\x1b[91m");
    expect(Bun.stringWidth(Bun.stripANSI(list.text).trim())).toBeLessThan(48);
    const plain = await terminalEncode(["--history"], 48, { NO_COLOR: "1" });
    expect(plain.text).toBe(Bun.stripANSI(list.text));
    expect(pwebm("--history").stdout).toContain(name);
  });

  test("history retention and clearing never reuse IDs or delete media", () => {
    configure("historyLimit = 1");
    createInput();
    expect(pwebm("-i", "input.mkv", "saved.webm").status).toBe(0);
    expect(pwebm("-i", "missing.mkv").status).toBe(1);
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(1);
    expect(pwebm("--show", "1").status).toBe(1);
    for (const args of [["--clear-history", "1"], ["--history", "1"], ["--show"], ["--show", "2e0"]]) {
      expect(pwebm(...args).status).toBe(1);
    }
    expect(pwebm("--show", "2").status).toBe(0);
    expect(pwebm("--clear-history").status).toBe(0);
    expect(pwebm("--history").stdout.trim()).toBe("No encoding history.");
    expectVideo("saved.webm", "vp9");
    configure("historyLimit = 0");
    expect(pwebm("-i", "missing.mkv").status).toBe(1);
    expect(pwebm("--history").stdout.trim()).toBe("No encoding history.");
    configure("");
    expect(pwebm("-i", "missing.mkv").status).toBe(1);
    expect(pwebm("--history").stdout).toContain("#3  failed");
  });

  test("unavailable history leaves the queue and encode exit codes intact", () => {
    configure("");
    mkdirSync(join(home, ".config", "pwebm", "history.sqlite"));
    createInput();
    const result = pwebm("-i", "input.mkv", "saved.webm");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("Could not save encoding history");
    expectVideo("saved.webm", "vp9");
    const list = pwebm("--history");
    expect(list.status).toBe(1);
    expect(list.stderr.trim()).toBe("Could not access encoding history.");
    expect(pwebm("--clear-history").status).toBe(1);
  });

  test("history stays off across a queue started without file logging", async () => {
    const main = holdQueue("--no-log-file");
    await withQueue(main, async () => {
      expect(pwebm("-i", "missing.mkv").status).toBe(0);
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(await main.exited).toBe(1);
      expect(pwebm("--history").stdout.trim()).toBe("No encoding history.");
    });
  }, 20_000);

  test("retry restores a failed clip from another directory and links the new result", () => {
    createInput();
    const first = pwebm("-ss", "0", "-i", "input.mkv", "-to", "0.5",
      "-vf", "crop=80:48:0:0", "-sl", "1e-8", "clip.webm", "-ep", "-map", "0:v:0");
    expect(first.status).toBe(1);
    expect(first.stderr).toContain("Could not meet");
    configure("encoder = 'ffv1'");
    const cwd = join(home, "elsewhere");
    mkdirSync(cwd);
    const retry = spawnSync(process.execPath, [cli, "--retry", "1", "--size-limit", "1"], {
      ...sandbox(), cwd, encoding: "utf8", timeout: 15_000,
    });
    expect(retry.status, retry.stderr).toBe(0);
    const video = run("ffprobe", "-v", "error", "-count_frames", "-show_entries",
      "stream=codec_name,width,height,nb_read_frames", "-of", "json", "clip.webm");
    expect(JSON.parse(video.stdout).streams).toEqual([
      { codec_name: "vp9", width: 80, height: 48, nb_read_frames: "6" },
    ]);
    expect(pwebm("--show", "1").stdout).toContain("failed  clip.webm");
    expect(pwebm("--show", "2").stdout).toContain("Retry of  #1");
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(2);
  }, 20_000);

  test("retry refuses missing or changed inputs and external subtitles", () => {
    createInput();
    writeFileSync(join(home, "captions.srt"), "original");
    expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", "--subs-file", "captions.srt", "original.mkv").status).toBe(0);
    writeFileSync(join(home, "captions.srt"), "changed subtitles");
    expect(pwebm("--retry", "1", "second.mkv").stderr).toContain("changed");
    rmSync(join(home, "input.mkv"));
    expect(pwebm("--retry", "1", "second.mkv").stderr).toContain("missing");
    expect(existsSync(join(home, "second.mkv"))).toBe(false);
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(1);
  });

  test("a queued retry rechecks the destination and preserves queue order", async () => {
    createInput();
    expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", "original.mkv").status).toBe(0);
    expect(pwebm("--retry", "1").stderr).toContain("already exists");
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "first.webm").status).toBe(0);
      expect(pwebm("--retry", "1", "taken.mkv").status).toBe(0);
      expect(pwebm("--retry", "1", "last.mkv").status).toBe(0);
      expect(pwebm("--queue").stdout).toContain("#4  waiting   last.mkv");
      writeFileSync(join(home, "taken.mkv"), "do not overwrite");
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(await main.exited).toBe(1);
      expect(readFileSync(join(home, "taken.mkv"), "utf8")).toBe("do not overwrite");
      expectVideo("last.mkv", "ffv1");
      expect(pwebm("--show", "4").stdout).toContain("already exists");
      expect(pwebm("--show", "5").stdout).toContain("Retry of  #1");
    });
  }, 20_000);

  function createFailedClip() {
    createInput();
    expect(pwebm("-i", "input.mkv", "-sl", "1e-8", "clip.webm").status).toBe(1);
  }

  test("retry detects a source replaced while waiting in the queue", async () => {
    createFailedClip();
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("--retry", "1", "-sl", "1").status).toBe(0);
      rmSync(join(home, "input.mkv"));
      createInput();
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(await main.exited).toBe(1);
      expect(pwebm("--show", "3").stdout).toContain("changed");
      expect(existsSync(join(home, "clip.webm"))).toBe(false);
    });
  }, 20_000);

  test("retry protects private settings and follows history retention", () => {
    createInput();
    expect(pwebm("--no-retry", "-i", "input.mkv", "private.webm").status).toBe(0);
    expect(pwebm("--retry", "1", "other.webm").stderr).toContain("no retry settings");
    configure("saveRetry = false");
    expect(pwebm("-i", "input.mkv", "disabled.webm").status).toBe(0);
    expect(pwebm("--retry", "2", "other.webm").status).toBe(1);
    configure("historyLimit = 1");
    expect(pwebm("-i", "input.mkv", "clip.webm", "-ep", "-metadata", "title=private").status).toBe(0);
    expect(pwebm("--show", "3").stdout).toContain("unavailable");
    expect(pwebm("--retry", "3", "other.webm").status).toBe(1);
    expect(pwebm("-i", "input.mkv", "ok.webm").status).toBe(0);
    expect(pwebm("--retry", "4", "second.webm").status).toBe(0);
    expect(pwebm("--retry", "4", "other.webm").status).toBe(1);
    expect(pwebm("--clear-history").status).toBe(0);
    expect(pwebm("--retry", "5", "other.webm").status).toBe(1);
    expect(existsSync(join(home, "other.webm"))).toBe(false);
  }, 20_000);

  test("retry keeps selected audio and a new filename without replacing earlier output", () => {
    createAudioInput();
    const first = pwebm("-i", "audio.mkv", "first.webm", "--extra-params",
      "-map", "0:v:0", "-map", "0:a:0", "-c:a", "libopus", "-b:a", "64k");
    expect(first.status, first.stderr).toBe(0);
    const original = readFileSync(join(home, "first.webm"));
    expect(pwebm("--retry", "1").stderr).toContain("already exists");
    const retry = pwebm("--retry", "1", "-crf", "32", "second.webm");
    expect(retry.status, retry.stderr).toBe(0);
    expect(probeStreams("second.webm").map((s: {codec_name: string}) => s.codec_name)).toEqual(["vp9", "opus"]);
    expect(readFileSync(join(home, "first.webm"))).toEqual(original);
    expect(pwebm("--show", "2").stdout).toContain("Retry of  #1");
  }, 20_000);

  test("retry fails safely when a running queue cannot accept retries", async () => {
    createFailedClip();
    // Previous versions close the connection on an unknown request type.
    let type = "";
    const server = createServer(socket => socket.once("data", data => {
      type = JSON.parse(data.toString()).type;
      socket.end();
    }));
    try {
      await new Promise<void>(resolve => server.listen(join(home, "pwebm.sock"), resolve));
      const child = Bun.spawn([process.execPath, cli, "--retry", "1", "-sl", "2"], {
        ...sandbox(), stderr: "pipe", timeout: 5000,
      });
      expect(await child.exited).toBe(1);
      expect(type).toBe("retry");
      expect(await child.stderr.text()).toContain("running");
      expect(existsSync(join(home, "clip.webm"))).toBe(false);
    } finally {
      server.close();
    }
  }, 10_000);

  test("retry accepts only explicit overrides and never replays streams or unknown IDs", () => {
    createFailedClip();
    for (const args of [[], ["0"], ["1e0"], ["99"], ["1", "-i", "other.mkv"],
      ["1", "-ep", "-y"], ["1", "-kill"], ["1", "pipe:1"], ["1", "a.webm", "b.webm"]]) {
      expect(pwebm("--retry", ...args).status).toBe(1);
    }
    expect(pwebm("-i", "input.mkv", "pipe:1").status).toBe(1);
    expect(pwebm("--retry", "2", "out.webm").stderr).toContain("no retry settings");
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(2);
  });

  test("retry opt-out on the first request leaves later queue submissions eligible", async () => {
    createInput();
    const main = holdQueue("--no-retry");
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "-sl", "1e-8", "clip.webm").status).toBe(0);
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(await main.exited).toBe(1);
      expect(pwebm("--show", "2").stdout).toContain("pwebm --retry 2");
    });
  }, 20_000);

  test("retry refuses multi-file destinations before starting FFmpeg", () => {
    createInput();
    expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", "original.mkv").status).toBe(0);
    const attempt = pwebm("--retry", "1", "segments.m3u8");
    expect(attempt.status).toBe(1);
    expect(attempt.stderr).toContain("single-file");
    expect(existsSync(join(home, "segments.m3u8"))).toBe(false);
  });

  test("retry remembers the source used when a waiting original starts", async () => {
    createInput();
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "-sl", "1e-8", "clip.webm").status).toBe(0);
      rmSync(join(home, "input.mkv"));
      createInput();
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(await main.exited).toBe(1);
    });
    const retry = pwebm("--retry", "2", "-sl", "1");
    expect(retry.status, retry.stderr).toBe(0);
    expectVideo("clip.webm", "vp9");
  }, 20_000);

  test("retry settings stay private if an existing history file is shared", () => {
    createInput();
    expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", "first.mkv").status).toBe(0);
    const db = join(home, ".config", "pwebm", "history.sqlite");
    chmodSync(db, 0o644);
    expect(pwebm("--retry", "1", "other.mkv").status).toBe(1);
    expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", "second.mkv").status).toBe(0);
    chmodSync(db, 0o600);
    expect(pwebm("--show", "2").stdout).toContain("Retry  unavailable");
    expect(pwebm("--retry", "2", "other.mkv").status).toBe(1);
  });

  function holdQueue(...flags: string[]) {
    expect(run("mkfifo", "input.fifo").status).toBe(0);
    return Bun.spawn(
      [process.execPath, cli, ...flags, "-i", "input.fifo", "-to", "1", "active.webm"],
      { ...sandbox(), stdout: "ignore", stderr: "pipe" },
    );
  }

  // Hold a regular, recoverable input before FFprobe reads it. The wrapper
  // exits on its own when a forced exit leaves it orphaned.
  function heldEncode(...args: string[]) {
    writeFileSync(join(home, "ffprobe"), `#!/bin/sh
if [ "$2" != -version ]; then
  parent=$PPID
  touch ready
  while [ ! -f release ]; do
    [ -d "$HOME" ] && kill -0 "$parent" 2>/dev/null || exit 1
    sleep 0.02
  done
fi
exec "$PROBE" "$@"
`, { mode: 0o700 });
    const { cwd, env } = sandbox();
    return Bun.spawn([process.execPath, cli, ...args], {
      cwd, env: { ...env, PATH: `${home}:${env.PATH}`, PROBE: Bun.which("ffprobe")! },
      stdout: "pipe", stderr: "pipe",
    });
  }

  test("recovery lists interrupted and waiting clips after a forced exit", async () => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "first.webm");
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "next.webm").status).toBe(0);
      main.kill("SIGKILL");
    });
    const result = pwebm("--recovery");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/interrupted +first.webm.*\n.*waiting +next.webm/);
    expect(pwebm("--history").stdout.trim()).toBe("No encoding history.");
    expect(existsSync(join(home, "first.webm"))).toBe(false);
  });

  test("recovery restarts once with the same generated WebM and MKV filenames", async () => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "--video-path", ".");
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", "--video-path", ".").status).toBe(0);
      expect(pwebm("--queue").stdout.match(/input.mkv/g)).toHaveLength(2);
      main.kill("SIGKILL");
    });
    const files = pwebm("--recovery").stdout.match(/\d+\.(webm|mkv)/g);
    expect(files).toHaveLength(2);
    const restore = pwebm("--restore-queue");
    expect(restore.status, restore.stderr).toBe(0);
    expectVideo(files![0], "vp9");
    expectVideo(files![1], "ffv1");
    expect(pwebm("--recovery").stdout.trim()).toBe("No unfinished requests.");
    expect(pwebm("--restore-queue").status).toBe(1);
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(2);
    expect(pwebm("--show", "1").stdout).not.toContain("Retry of");
  });

  test("recovery keeps priority and pause, skips cancelled clips and honors deliberate stops", async () => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "first.webm");
    await withQueue(main, async () => {
      for (const name of ["second", "cancel", "priority"]) {
        expect(pwebm("-i", "input.mkv", name + ".webm").status).toBe(0);
      }
      expect(pwebm("--pause-queue").status).toBe(0);
      expect(pwebm("--prioritize", "4").status).toBe(0);
      expect(pwebm("--cancel", "3").status).toBe(0);
      main.kill("SIGKILL");
    });
    const listing = pwebm("--recovery").stdout;
    expect(listing).toMatch(/paused.*\n.*first.webm.*\n.*priority.webm.*\n.*second.webm/);
    expect(listing).not.toContain("cancel.webm");

    const restored = heldEncode("--restore-queue");
    await withQueue(restored, async () => {
      await waitUntil(() => pwebm("--queue").stdout.includes("paused"));
      expect(pwebm("--restore-queue").status).toBe(1);
      expect(pwebm("--discard-recovery").status).toBe(1);
      expect(JSON.parse(pwebm("-status").stdout)).toEqual({ stage: "IDLE" });
      expect(pwebm("--resume-queue").status).toBe(0);
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(pwebm("-kill").status).toBe(0);
      await restored.exited;
    });
    expect(pwebm("--recovery").stdout.trim()).toBe("No unfinished requests.");
    expect(pwebm("--history").stdout.match(/cancelled/g)).toHaveLength(4);
  }, 20_000);

  async function waitUntil(check: () => boolean) {
    const deadline = Date.now() + 4000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for queue");
      await Bun.sleep(20);
    }
  }

  test("recovery restores safe clips, keeps blocked work until discard and never replaces media", async () => {
    createInput();
    writeFileSync(join(home, "sub.srt"), "old");
    const main = heldEncode("-i", "input.mkv", "taken.mkv", "-c:v", "ffv1");
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "--subs-file", "sub.srt", "changed.webm").status).toBe(0);
      expect(pwebm("-i", "input.mkv", "ok.webm").status).toBe(0);
      expect(pwebm("-i", "input.mkv", "ok.webm").status).toBe(0);
      main.kill("SIGKILL");
    });
    writeFileSync(join(home, "taken.mkv"), "leave alone");
    writeFileSync(join(home, "sub.srt"), "changed");
    const result = pwebm("--restore-queue");
    expect(result.stdout).toMatch(/taken.mkv.*already exists/);
    expect(result.stdout).toMatch(/changed.webm.*changed/);
    expect(result.stdout).toMatch(/ok.webm.*duplicate/i);
    expectVideo("ok.webm", "vp9");
    expect(readFileSync(join(home, "taken.mkv"), "utf8")).toBe("leave alone");
    rmSync(join(home, "taken.mkv"));
    expect(pwebm("--restore-queue").status).toBe(1);
    expect(existsSync(join(home, "taken.mkv"))).toBe(false);
    expect(pwebm("--recovery").stdout.match(/blocked/g)).toHaveLength(3);
    expect(pwebm("--discard-recovery").status).toBe(0);
    expect(pwebm("--recovery").stdout.trim()).toBe("No unfinished requests.");
    expectVideo("ok.webm", "vp9");
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(1);
  });

  test.each(["original", "restored"])("recovery protects %s MKV against late arrival", async kind => {
    createInput();
    const args = ["-i", "input.mkv", "-c:v", "ffv1", "late.mkv"];
    if (kind === "restored") {
      const main = heldEncode(...args);
      await withQueue(main, async () => {
        await waitUntil(() => existsSync(join(home, "ready")));
        main.kill("SIGKILL");
      });
      writeFileSync(join(home, "release"), "");
    }
    writeFileSync(join(home, "ffmpeg"), `#!/bin/sh
"$FFMPEG" "$@" || exit 1
if [ "$2" != -version ]; then printf original > late.mkv; fi
`, { mode: 0o700 });
    const { env, cwd } = sandbox();
    const cmd = kind === "restored" ? ["--restore-queue"] : args;
    const result = spawnSync(process.execPath, [cli, ...cmd], {
      cwd, env: { ...env, PATH: `${home}:${env.PATH}`, FFMPEG: Bun.which("ffmpeg")!, PROBE: Bun.which("ffprobe")! },
      encoding: "utf8", timeout: 15_000,
    });
    expect(result.status, result.stderr).toBe(1);
    expect(readFileSync(join(home, "late.mkv"), "utf8")).toBe("original");
    rmSync(join(home, "late.mkv"));
    expect(pwebm("--recovery").stdout).toMatch(/blocked +late.mkv/);
    expect(pwebm("--restore-queue").status).toBe(1);
    expect(readdirSync(home).filter(name => name.startsWith(".pwebm-"))).toEqual([]);
  });

  async function interruptPublishing(file: string) {
    writeFileSync(join(home, "ffmpeg"), `#!/bin/sh
"$FFMPEG" "$@" || exit 1
[ "$2" != -version ] || exit 0
parent=$PPID
touch encoded
while [ -d "$HOME" ] && kill -0 "$parent" 2>/dev/null; do sleep 0.02; done
`, { mode: 0o700 });
    const { env, cwd } = sandbox();
    const main = Bun.spawn([process.execPath, cli, "-i", "input.mkv", "-c:v", "ffv1", file], {
      cwd, env: { ...env, PATH: `${home}:${env.PATH}`, FFMPEG: Bun.which("ffmpeg")! },
      stdout: "pipe", stderr: "pipe",
    });
    await withQueue(main, async () => {
      await waitUntil(() => existsSync(join(home, "encoded")));
      main.kill("SIGKILL");
    });
  }

  test("recovery restarts an original MKV interrupted before publication", async () => {
    createInput();
    await interruptPublishing("clip.mkv");
    expect(existsSync(join(home, "clip.mkv"))).toBe(false);
    expect(pwebm("--restore-queue").status).toBe(0);
    expectVideo("clip.mkv", "ffv1");
  });

  test("recovery serializes restores across socket directories and refuses live discard", async () => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "one.webm");
    await withQueue(main, async () => {
      await waitUntil(() => existsSync(join(home, "ready")));
      main.kill("SIGKILL");
    });
    rmSync(join(home, "ready"));
    const first = heldEncode("--restore-queue");
    await withQueue(first, async () => {
      await waitUntil(() => existsSync(join(home, "ready")));
      const tmp = join(home, "other");
      mkdirSync(tmp);
      for (const action of ["--restore-queue", "--discard-recovery"]) {
        expect(run("env", "TMPDIR=" + tmp, process.execPath, cli, action).status).toBe(1);
      }
      writeFileSync(join(home, "release"), "");
      expect(await first.exited).toBe(0);
    });
    expectVideo("one.webm", "vp9");
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(1);
  }, 20_000);

  test("recovery respects each caller's privacy settings and excludes unsafe extra arguments", async () => {
    createInput();
    const main = heldEncode("--no-retry", "-i", "input.mkv", "first.webm");
    await withQueue(main, async () => {
      for (const flag of ["--no-log-file", "--no-history", "--no-retry"]) {
        expect(pwebm(flag, "-i", "input.mkv", "private.webm").status).toBe(0);
      }
      expect(pwebm("-i", "input.mkv", "unsafe.webm", "-ep", "-metadata", "title=private").status).toBe(0);
      for (const setting of ["saveQueue=false", "saveRetry=false", "historyLimit=0", "noLogFile=true"]) {
        configure(setting);
        expect(pwebm("-i", "input.mkv", "private.webm").status).toBe(0);
      }
      configure("");
      expect(pwebm("-i", "input.mkv", "public.webm").status).toBe(0);
      main.kill("SIGKILL");
    });
    expect(pwebm("--recovery").stdout.trim()).toMatch(/^waiting +public.webm$/);
    expect(statSync(join(home, ".config/pwebm/recovery.sqlite")).mode & 0o077).toBe(0);
  });

  test("recovery refuses a damaged or shared store but normal encodes continue", () => {
    createInput();
    configure("");
    const path = join(home, ".config/pwebm/recovery.sqlite");
    writeFileSync(path, "damaged", { mode: 0o600 });
    for (const mode of [0o600, 0o644]) {
      chmodSync(path, mode);
      const encoded = pwebm("-i", "input.mkv", "clip.webm");
      expect(encoded.status, encoded.stderr).toBe(0);
      expect(encoded.stderr).toContain("Could not save queue recovery");
      for (const action of ["--recovery", "--restore-queue", "--discard-recovery"]) {
        expect(pwebm(action).status).toBe(1);
      }
      expect(readFileSync(path, "utf8")).toBe("damaged");
    }
    expectVideo("clip.webm", "vp9");
  });

  test.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("recovery forgets a queue stopped with %s", async signal => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "first.webm");
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "other.webm").status).toBe(0);
      main.kill(signal);
      await main.exited;
    });
    expect(pwebm("--recovery").stdout.trim()).toBe("No unfinished requests.");
    expect(pwebm("--history").stdout.match(/cancelled/g)).toHaveLength(2);
  });

  test("recovery fails closed if the queue store loses its privacy during a run", async () => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "first.webm");
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "second.webm").status).toBe(0);
      const path = join(home, ".config/pwebm/recovery.sqlite");
      chmodSync(path, 0o644);
      try {
        expect(pwebm("--cancel", "2").status).toBe(1);
        expect(pwebm("-kill").status).toBe(1);
        expect(pwebm("--queue").stdout).toContain("second.webm");
        expect(pwebm("-i", "input.mkv", "third.webm").status).toBe(0);
      } finally {
        chmodSync(path, 0o600);
      }
      main.kill("SIGKILL");
    });
    const listing = pwebm("--recovery").stdout;
    expect(listing).toContain("first.webm");
    expect(listing).toContain("second.webm");
    expect(listing).not.toContain("third.webm");
  });

  test("recovery treats a different SQLite file as unavailable and never mutates it", () => {
    createInput();
    configure("saveQueue = false");
    expect(pwebm("-i", "input.mkv", "original.webm").status).toBe(0);
    const path = join(home, ".config/pwebm/recovery.sqlite");
    expect(existsSync(path)).toBe(false);
    const unrelated = readFileSync(join(home, ".config/pwebm/history.sqlite"));
    writeFileSync(path, unrelated, { mode: 0o600 });
    expect(pwebm("--discard-recovery").status).toBe(1);
    expect(readFileSync(path)).toEqual(unrelated);
  });

  test("recovery keeps ambiguous publication blocked after the destination is moved", async () => {
    createInput();
    writeFileSync(join(home, "existing.mkv"), "old");
    await interruptPublishing("existing.mkv");
    expectVideo("existing.mkv", "ffv1");
    rmSync(join(home, "existing.mkv"));
    expect(pwebm("--recovery").stdout).toMatch(/blocked +existing.mkv.*Publication interrupted/);
    expect(pwebm("--restore-queue").status).toBe(1);
    expect(existsSync(join(home, "existing.mkv"))).toBe(false);
  });

  test("recovery rechecks inputs when a paused retry resumes and leaves earlier history intact", async () => {
    createInput();
    expect(pwebm("-i", "input.mkv", "original.webm").status).toBe(0);
    const main = heldEncode("--retry", "1", "retry.webm");
    await withQueue(main, async () => {
      expect(pwebm("--pause-queue").status).toBe(0);
      main.kill("SIGKILL");
    });
    const restored = heldEncode("--restore-queue");
    await withQueue(restored, async () => {
      await waitUntil(() => pwebm("--queue").stdout.includes("paused"));
      writeFileSync(join(home, "input.mkv"), "changed");
      expect(pwebm("--resume-queue").status).toBe(0);
      expect(await restored.exited).toBe(1);
    });
    expect(pwebm("--recovery").stdout).toMatch(/blocked +retry.webm.*changed/);
    expect(existsSync(join(home, "retry.webm"))).toBe(false);
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(1);
  });

  test("recovery excludes independent queues in either direction, including private encodes", async () => {
    createInput();
    const tmp = join(home, "other");
    mkdirSync(tmp);
    const other = (...args: string[]) => run("env", "TMPDIR=" + tmp, process.execPath, cli, ...args);
    const main = heldEncode("-i", "input.mkv", "shared.webm");
    await withQueue(main, async () => {
      await waitUntil(() => existsSync(join(home, "ready")));
      main.kill("SIGKILL");
    });
    rmSync(join(home, "ready"));
    const privateQueue = heldEncode("--no-log-file", "-i", "input.mkv", "private.webm");
    await withQueue(privateQueue, async () => {
      await waitUntil(() => existsSync(join(home, "ready")));
      expect(other("--restore-queue").status).toBe(1);
      expect(other("--discard-recovery").status).toBe(1);
      expect(pwebm("--queue").stdout).toContain("private.webm");
    });

    rmSync(join(home, "ready"));
    const restore = heldEncode("--restore-queue");
    await withQueue(restore, async () => {
      await waitUntil(() => existsSync(join(home, "ready")));
      const encode = ["-i", "input.mkv", "shared.webm"];
      for (const args of [encode, ["--no-retry", ...encode], [...encode, "-ep", "-metadata", "title=private"]]) {
        const refused = other(...args);
        expect(refused.status, refused.stderr).toBe(1);
        expect(refused.stderr).toMatch(/queue/i);
        expect(existsSync(join(home, "shared.webm"))).toBe(false);
      }
      expect(run("env", "TMPDIR=" + tmp, "HOME=" + tmp, process.execPath, cli,
        "-i", "input.mkv", "independent.webm").status).toBe(0);
      expect(pwebm("--queue").stdout).toContain("shared.webm");
      writeFileSync(join(home, "release"), "");
      expect(await restore.exited).toBe(0);
    });
    expectVideo("shared.webm", "vp9");
    expect(pwebm("--history").stdout.trim().split("\n")).toHaveLength(1);
  }, 20_000);

  test("recovery treats destination lookup errors as failed requests and continues", async () => {
    createInput();
    const dir = join(home, "loop");
    mkdirSync(dir);
    const main = heldEncode("-i", "input.mkv", "first.webm");
    await withQueue(main, async () => {
      for (const file of ["loop/clip.mkv", "x".repeat(300) + ".mkv", "last.mkv"]) {
        expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", file).status).toBe(0);
      }
      rmSync(dir, { recursive: true });
      symlinkSync("loop", dir);
      writeFileSync(join(home, "release"), "");
      expect(await main.exited).toBe(1);
      expect(await main.stderr.text()).not.toMatch(/uncaught|unhandled/i);
    });
    expectVideo("last.mkv", "ffv1");
    expect(pwebm("--history").stdout.match(/failed/g)).toHaveLength(2);
    expect(pwebm("--recovery").stdout.trim()).toBe("No unfinished requests.");
  });

  test.each(["original", "restored", "direct"])("recovery retains an ambiguous %s publication on directory sync failure", async kind => {
    createInput();
    const file = kind === "direct" ? "existing.mkv" : "clip.webm";
    const args = ["-i", "input.mkv", file];
    if (kind === "direct") {
      writeFileSync(join(home, file), "old");
      args.push("-c:v", "ffv1");
    }
    if (kind === "restored") {
      const main = heldEncode(...args);
      await withQueue(main, async () => {
        await waitUntil(() => existsSync(join(home, "ready")));
        main.kill("SIGKILL");
      });
    }
    // Fail the real directory flush after a file flush and visible publication.
    writeFileSync(join(home, "fault.js"), `
import fs from "node:fs";
const sync = fs.fsyncSync;
let synced = false;
fs.fsyncSync = fd => {
  if (fs.fstatSync(fd).isDirectory() && synced && fs.existsSync("${file}")) {
    throw Object.assign(new Error("synthetic directory failure"), { code: "EIO" });
  }
  sync(fd);
  synced = true;
};
`);
    const result = run(process.execPath, "--preload", "./fault.js", cli,
      ...kind === "restored" ? ["--restore-queue"] : args);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("synthetic directory failure");
    expectVideo(file, kind === "direct" ? "ffv1" : "vp9");
    rmSync(join(home, file));
    expect(pwebm("--recovery").stdout).toMatch(/blocked .*sync/i);
    expect(pwebm("--restore-queue").status).toBe(1);
    expect(pwebm("--history").stdout.trim()).toBe("No encoding history.");
  });

  test("recovery ignores the old pause state of a blocked request after a second crash", async () => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "first.webm");
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "taken.webm").status).toBe(0);
      expect(pwebm("--pause-queue").status).toBe(0);
      main.kill("SIGKILL");
    });
    writeFileSync(join(home, "taken.webm"), "original");
    rmSync(join(home, "ready"), { force: true });
    const restore = heldEncode("--restore-queue");
    await withQueue(restore, async () => {
      await waitUntil(() => pwebm("--queue").stdout.includes("paused"));
      expect(pwebm("--resume-queue").status).toBe(0);
      await waitUntil(() => existsSync(join(home, "ready")));
      restore.kill("SIGKILL");
    });
    const listing = pwebm("--recovery").stdout;
    expect(listing).toContain("blocked  taken.webm");
    expect(listing).not.toContain("paused");
    expect(pwebm("--restore-queue").status).toBe(0);
    expectVideo("first.webm", "vp9");
  });

  test("recovery rejects submissions from clients already connected when the queue drains", async () => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "first.webm");
    await withQueue(main, async () => {
      const path = join(home, "pwebm.sock");
      const clients = ["enqueue", "retry"].map(() => createConnection(path));
      try {
        await Promise.all(clients.map(socket => new Promise<void>((resolve, reject) => {
          socket.once("connect", resolve).once("error", reject);
        })));
        writeFileSync(join(home, "release"), "");
        await waitUntil(() => !existsSync(path));
        for (const [index, socket] of clients.entries()) {
          const reply = new Promise<string>(resolve => {
            let text = "";
            socket.on("data", chunk => text += chunk);
            socket.on("close", () => resolve(text));
          });
          socket.write(JSON.stringify({
            type: index ? "retry" : "enqueue",
            data: {
              inputs: [{ file: "input.mkv" }], output: { file: "late.webm" },
              retry: index ? { id: 1, sources: ["1:2:3:4:5"] } : undefined,
            },
          }));
          expect(JSON.parse(await reply).success).toBe(false);
        }
      } finally {
        for (const socket of clients) socket.destroy();
      }
      expect(await main.exited).toBe(0);
    });
    expect(pwebm("--recovery").stdout.trim()).toBe("No unfinished requests.");
    expect(existsSync(join(home, "late.webm"))).toBe(false);
  });

  test.each(["empty", "hard link"])("recovery leaves an existing private %s file untouched", kind => {
    createInput();
    configure("");
    const path = join(home, ".config/pwebm/recovery.sqlite");
    const other = join(home, "unrelated");
    if (kind === "hard link") {
      expect(pwebm("-i", "input.mkv", "first.webm").status).toBe(0);
      linkSync(path, other);
    } else {
      writeFileSync(path, "", { mode: 0o600 });
    }
    const before = readFileSync(path);
    const result = pwebm("-i", "input.mkv", "clip.webm");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("Could not save queue recovery");
    expect(pwebm("--discard-recovery").status).toBe(1);
    expect(readFileSync(path)).toEqual(before);
    if (kind === "hard link") expect(readFileSync(other)).toEqual(before);
    expectVideo("clip.webm", "vp9");
  });

  test("recovery protects an originally absent MKV while waiting and preserves an existing target", async () => {
    createInput();
    writeFileSync(join(home, "existing.mkv"), "old");
    const main = heldEncode("-i", "input.mkv", "-c:v", "ffv1", "new.mkv");
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", "existing.mkv").status).toBe(0);
      writeFileSync(join(home, "new.mkv"), "new arrival");
      writeFileSync(join(home, "release"), "");
      expect(await main.exited).toBe(1);
    });
    expect(readFileSync(join(home, "new.mkv"), "utf8")).toBe("new arrival");
    expectVideo("existing.mkv", "ffv1");
  });

  test("recovery can restart an unpublished job if its old destination was removed", async () => {
    createInput();
    writeFileSync(join(home, "previous.mkv"), "old");
    const main = heldEncode("-i", "input.mkv", "-c:v", "ffv1", "previous.mkv");
    await withQueue(main, async () => {
      await waitUntil(() => existsSync(join(home, "ready")));
      main.kill("SIGKILL");
    });
    rmSync(join(home, "previous.mkv"));
    expect(pwebm("--restore-queue").status).toBe(0);
    expectVideo("previous.mkv", "ffv1");
    expect(pwebm("--recovery").stdout.trim()).toBe("No unfinished requests.");
  });

  test("recovery rechecks queued MKV symlinks and their targets before overwriting", async () => {
    createInput();
    const main = heldEncode("-i", "input.mkv", "first.webm");
    const enqueue = (file: string) => expect(pwebm("-i", "input.mkv", "-c:v", "ffv1", file).status).toBe(0);
    await withQueue(main, async () => {
      for (const name of ["dangling", "replaced", "relinked", "unchanged"]) {
        if (name !== "dangling") writeFileSync(join(home, name), "previous");
        symlinkSync(name, join(home, name + ".mkv"));
        enqueue(name + ".mkv");
      }
      writeFileSync(join(home, "dangling"), "late arrival");
      renameSync(join(home, "replaced"), join(home, "old"));
      writeFileSync(join(home, "replaced"), "replacement");
      renameSync(join(home, "relinked.mkv"), join(home, "old-link"));
      symlinkSync("relinked", join(home, "relinked.mkv"));
      enqueue("last.mkv");
      writeFileSync(join(home, "release"), "");
      expect(await main.exited).toBe(1);
    });
    expect(readFileSync(join(home, "dangling"), "utf8")).toBe("late arrival");
    expect(readFileSync(join(home, "replaced"), "utf8")).toBe("replacement");
    expect(readFileSync(join(home, "old"), "utf8")).toBe("previous");
    expect(readFileSync(join(home, "relinked"), "utf8")).toBe("previous");
    for (const name of ["dangling", "replaced", "relinked", "unchanged"]) {
      expect(readlinkSync(join(home, name + ".mkv"))).toBe(name);
    }
    expectVideo("unchanged.mkv", "ffv1");
    expectVideo("last.mkv", "ffv1");
    expect(pwebm("--recovery").stdout.match(/blocked/g)).toHaveLength(3);
  }, 15_000);

  test.each(["original", "restored", "retry"])("recovery detects unsupported hard links before encoding (%s)", async kind => {
    createInput();
    const args = ["-i", "input.mkv", "-c:v", "ffv1", "out.mkv"];
    if (kind === "restored") {
      const main = heldEncode(...args);
      await withQueue(main, async () => {
        await waitUntil(() => existsSync(join(home, "ready")));
        main.kill("SIGKILL");
      });
    } else if (kind === "retry") {
      expect(pwebm("-i", "input.mkv", "first.webm").status).toBe(0);
    }
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "ffmpeg"), `#!/bin/sh
if [ "$2" != -version ]; then touch encoding; fi
exec "$FFMPEG" "$@"
`, { mode: 0o700 });
    writeFileSync(join(home, "no-links.js"), `
import fs from "node:fs";
fs.linkSync = () => {
  throw Object.assign(new Error("unsupported operation"), { code: "EOPNOTSUPP" });
};
`);
    const noLinks = (...args: string[]) => run("env", "FFMPEG=" + Bun.which("ffmpeg"),
      "PATH=" + bin + ":" + process.env.PATH, process.execPath, "--preload", "./no-links.js", cli, ...args);
    const input = readFileSync(join(home, "input.mkv"));
    const result = kind === "restored" ? noLinks("--restore-queue")
      : kind === "retry" ? noLinks("--retry", "1", "out.mkv") : noLinks(...args);
    expect(result.status, result.stderr).toBe(1);
    expect(existsSync(join(home, "encoding"))).toBe(false);
    expect(result.stderr).toMatch(/hard links/i);
    expect(existsSync(join(home, "out.mkv"))).toBe(false);
    expect(readFileSync(join(home, "input.mkv"))).toEqual(input);
    expect(readdirSync(home).filter(name => name.startsWith(".pwebm-"))).toEqual([]);
    if (kind === "restored") expect(pwebm("--recovery").stdout).toMatch(/blocked +out.mkv.*hard links/i);
    if (kind === "original") {
      expect(noLinks("-i", "input.mkv", "ordinary.webm").status).toBe(0);
      expectVideo("ordinary.webm", "vp9");
      writeFileSync(join(home, "out.mkv"), "old");
      expect(noLinks(...args).status).toBe(0);
      expectVideo("out.mkv", "ffv1");
    }
  }, 15_000);

  test("one subscription follows live queue changes and closes with the main instance", async () => {
    const main = holdQueue();
    await withQueue(main, async () => {
      const socket = createConnection(join(home, "pwebm.sock"));
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      const next = async () => JSON.parse((await lines.next()).value);
      try {
        socket.write(JSON.stringify({ type: "subscribe" }));
        const first = { stage: "FIRST-PASS", current: 1, total: 1, tries: 1 };
        expect(await next()).toEqual(first);
        expect(pwebm("-i", "later.mkv", "later.webm").status).toBe(0);
        expect(await next()).toEqual({ ...first, total: 2 });
        expect(pwebm("--cancel", "2").status).toBe(0);
        expect(await next()).toEqual(first);
        expect(JSON.parse(pwebm("-status").stdout)).toEqual(first);
        expect(pwebm("--cancel", "1").status).toBe(0);
        expect(await next()).toEqual({ stage: "IDLE" });
        expect((await lines.next()).done).toBe(true);
        expect(await main.exited).toBe(0);
      } finally {
        socket.destroy();
      }
    });
  }, 20_000);

  test("queue lists stable IDs and safe names for active and waiting requests", async () => {
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-i", "one.mkv", "line\n\x1b[31m.webm").status).toBe(0);
      expect(pwebm("-i", "episode.mkv", "-ss", "12", "-to", "15").status).toBe(0);
      const list = pwebm("--queue");
      expect(list.status, list.stderr).toBe(0);
      expect(list.stdout.trim().split("\n")).toEqual([
        "#1  encoding  active.webm [0 – 1]",
        "#2  waiting   line��[31m.webm",
        "#3  waiting   episode.mkv [12 – 15]",
      ]);
    });
  }, 20_000);

  test("priority moves a waiting clip next without renumbering or interrupting the active job", async () => {
    const main = holdQueue();
    await withQueue(main, async () => {
      for (const clip of ["episode", "short", "last"]) {
        expect(pwebm("-i", "input.mkv", clip + ".webm").status).toBe(0);
      }
      expect(pwebm("--prioritize", "1").status).toBe(1);
      expect(pwebm("--prioritize", "3").status).toBe(0);
      expect(pwebm("--queue").stdout.match(/#\d+/g)).toEqual(["#1", "#3", "#2", "#4"]);
      expect(JSON.parse(pwebm("-status").stdout)).toMatchObject({ current: 1, total: 4 });
    });
  }, 20_000);

  test("cancel removes only the named waiting request and never reuses its ID", async () => {
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "later.webm").status).toBe(0);
      for (const args of [[], ["2.0"], ["2", "3"], ["0"], ["99"]]) {
        expect(pwebm("--cancel", ...args).status).toBe(1);
      }
      expect(pwebm("--cancel", "2").status).toBe(0);
      expect(pwebm("-i", "input.mkv", "new.webm").status).toBe(0);
      expect(pwebm("--cancel", "2").status).toBe(1);
      expect(pwebm("--queue").stdout.match(/#\d+/g)).toEqual(["#1", "#3"]);
      expect(JSON.parse(pwebm("-status").stdout)).toMatchObject({ current: 1, total: 2 });
    });
  }, 20_000);

  test("cancel stops only the active encode, cleans staging and lets the next WebM finish", async () => {
    createInput();
    writeFileSync(join(home, "active.webm"), "original");
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-i", "input.mkv", "next.webm").status).toBe(0);
      const cancel = pwebm("--cancel", "1");
      expect(cancel.status, cancel.stderr).toBe(0);
      expect(await main.exited).toBe(0);
      expectVideo("next.webm", "vp9");
      expect(readFileSync(join(home, "active.webm"), "utf8")).toBe("original");
      expect(passLogEntries()).toEqual([]);
      expect(readdirSync(home).filter(name => name.startsWith(".pwebm-"))).toEqual([]);
    });
  }, 20_000);

  test("pause finishes the active request, holds new work and resumes in the chosen order", async () => {
    createInput();
    expect(run("mkfifo", "input.fifo").status).toBe(0);
    const main = Bun.spawn(
      [process.execPath, cli, "-i", "input.fifo", "-to", "1", "-c:v", "ffv1", "first.mkv"],
      { ...sandbox(), stdout: "ignore", stderr: "pipe" },
    );
    await withQueue(main, async () => {
      expect(pwebm("--pause-queue").status).toBe(0);
      expect(pwebm("-i", "short.webm", "-c:v", "ffv1", "copy.mkv").status).toBe(0);
      expect(run("sh", "-c", "cat input.mkv > input.fifo").status).toBe(0);
      const deadline = Date.now() + 5000;
      while (pwebm("--queue").stdout.includes("encoding") && Date.now() < deadline) await Bun.sleep(20);
      expectVideo("first.mkv", "ffv1");
      expect(pwebm("--queue").stdout).toContain("Queue paused");
      expect(JSON.parse(pwebm("-status").stdout)).toEqual({ stage: "IDLE" });
      expect(pwebm("-i", "first.mkv", "short.webm").status).toBe(0);
      expect(pwebm("--prioritize", "3").status).toBe(0);
      expect(existsSync(join(home, "short.webm"))).toBe(false);
      expect(pwebm("--resume-queue").status).toBe(0);
      expect(await main.exited).toBe(0);
      expectVideo("copy.mkv", "ffv1");
    });
  }, 25_000);

  test.each(["cancel", "kill"])("%s closes a paused queue without starting the last request", async action => {
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-i", "missing.mkv", "never.webm").status).toBe(0);
      expect(pwebm("--pause-queue").status).toBe(0);
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(pwebm("--queue").stdout).toContain("#2  waiting");
      expect(pwebm(...(action === "kill" ? ["-kill"] : ["--cancel", "2"])).status).toBe(0);
      await Promise.race([main.exited, Bun.sleep(2000)]);
      expect(main.exitCode).toBe(0);
      expect(existsSync(join(home, "pwebm.sock"))).toBe(false);
    });
  }, 20_000);

  test("queue hides credentials and query strings in remote input names", async () => {
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-i", "https://user:private@example.test/clip.mkv?key=private").status).toBe(0);
      const list = pwebm("--queue");
      expect(list.stdout).toContain("clip.mkv");
      expect(list.stdout).not.toContain("private");
    });
  }, 20_000);

  test("cancel a blocked metadata probe and resume the next encode at position two", async () => {
    expect(run("mkfifo", "input.fifo").status).toBe(0);
    const main = Bun.spawn([process.execPath, cli, "-i", "input.fifo", "first.webm"], {
      ...sandbox(), stdout: "ignore", stderr: "pipe",
    });
    await withQueue(main, async () => {
      const queued = spawnSync(process.execPath, [cli, "-i", "input.fifo", "-to", "1", "second.webm"], {
        ...sandbox(), timeout: 3000,
      });
      if (queued.error) {
        // Release an older CLI blocked in synchronous FFprobe before failing.
        run("sh", "-c", "echo invalid > input.fifo");
        throw queued.error;
      }
      expect(queued.status).toBe(0);
      expect(pwebm("--pause-queue").status).toBe(0);
      expect(pwebm("--cancel", "1").status).toBe(0);
      expect(pwebm("--resume-queue").status).toBe(0);
      expect(JSON.parse(pwebm("-status").stdout)).toEqual({
        stage: "FIRST-PASS", current: 2, total: 2, tries: 1,
      });
      expect(pwebm("--cancel", "2").status).toBe(0);
      expect(await main.exited).toBe(0);
    });
  }, 20_000);

  test("queue keeps input and output seek ranges separate", async () => {
    const main = holdQueue();
    await withQueue(main, async () => {
      expect(pwebm("-ss", "60", "-i", "episode.mkv", "-to", "4").status).toBe(0);
      expect(pwebm("--queue").stdout).toContain("episode.mkv [input 60 – end] [output 0 – 4]");
    });
  }, 20_000);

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
        expect(readFileSync(terminal, "utf8")).toEndWith(
          `Encoding 1 of ${total}: Processing the first pass\n`,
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
  *" -pass 1 "*)
    while [ ! -f subscribed ]; do
      [ -d "$HOME" ] && kill -0 "$PPID" || exit 1
      sleep 0.02
    done
    ;;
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
    const display = () => readFileSync(terminal, "utf8");
    await withQueue(main, async () => {
      const socket = createConnection(join(home, "pwebm.sock"));
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      try {
        socket.write(JSON.stringify({ type: "subscribe" }));
        const stages = new Set<string>();
        for (;;) {
          const snapshot = JSON.parse((await lines.next()).value);
          if (snapshot.stage === "IDLE") continue;
          stages.add(snapshot.stage + " " + snapshot.tries);
          if (stages.size === 1) writeFileSync(join(home, "subscribed"), "");
          if (snapshot.tries === 2 && snapshot.percentage === 50) break;
        }
        expect([...stages]).toEqual(["FIRST-PASS 1", "SECOND-PASS 1", "FIRST-PASS 2", "SECOND-PASS 2"]);
        const deadline = Date.now() + 5_000;
        while (!display().endsWith("Encoding 1 of 1: 50% (try 2)\n")) {
          if (main.exitCode !== null || Date.now() >= deadline) {
            throw new Error(`Retry did not reach 50%: ${display()}`);
          }
          await Bun.sleep(10);
        }
        const queued = pwebm("-i", "missing.mkv", "missing.webm");
        expect(queued.status, queued.stderr).toBe(0);
        expect(display()).toEndWith("Encoding 1 of 2: 50% (try 2)\n");
        expect(JSON.parse(pwebm("-status").stdout)).toEqual({
          stage: "SECOND-PASS", tries: 2, percentage: 50, current: 1, total: 2,
        });
      } finally {
        socket.destroy();
        writeFileSync(join(home, "subscribed"), "");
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
      expect(passLogEntries()).toEqual([]);
    });
  }, 30_000);

  const subtitleTest = test.skipIf(!hasSubtitlesFilter());

  function encodeSubtitleClip(file: string, args: readonly string[], extra: readonly string[] = []) {
    const result = pwebm(...args, file, ...extra);
    expect(result.status, result.stderr).toBe(0);
    const probe = run(
      "ffprobe", "-v", "error", "-show_entries", "format=duration:frame=pts_time,duration_time",
      "-of", "json", file,
    );
    expect(probe.status, probe.stderr).toBe(0);
    const { frames, format } = JSON.parse(probe.stdout);
    const pixels = 320 * 180;
    const decoded = spawnSync("ffmpeg", [
      "-v", "error", "-i", file, "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "-",
    ], { ...sandbox(), maxBuffer: 8_000_000, timeout: 15_000 });
    expect(decoded.status, decoded.stderr.toString()).toBe(0);
    expect(decoded.stdout.length).toBe(frames.length * pixels);
    const visible = Array.from({ length: frames.length }, (_, frame) =>
      decoded.stdout.subarray(frame * pixels, (frame + 1) * pixels).some(value => value > 100)
    );
    const markers = Array.from({ length: frames.length }, (_, frame) =>
      decoded.stdout[frame * pixels] > 100
    );
    return { frames, format, visible, markers };
  }

  subtitleTest("burns source-timed cues across seeks", () => {
    const cues = [
      "1\n00:00:00,750 --> 00:00:01,250\nEXPIRED",
      "2\n00:00:02,000 --> 00:00:03,000\nACTIVE",
      "3\n00:00:04,000 --> 00:00:04,500\nLATER",
    ].join("\n\n") + "\n";
    writeFileSync(join(home, "cues.srt"), cues);
    // Distinguish the external file from the embedded stream.
    writeFileSync(join(home, "external.srt"), cues.replace("04,500", "05,000"));
    const input = run(
      "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
      "color=black:size=320x180:rate=12:duration=6", "-i", "cues.srt",
      "-c:v", "ffv1", "-c:s", "srt", "input.mkv",
    );
    expect(input.status, input.stderr).toBe(0);

    const cut = ["-ss", "00:00:02.500", "-to", "5.5", "-i", "input.mkv"];
    const plain = encodeSubtitleClip("plain.webm", [...cut, "-subs", "--no-subs"]);
    expect(plain.visible).toEqual(Array(36).fill(false));
    expect(Number(plain.format.duration)).toBeCloseTo(3, 3);
    // A cut between frames must preserve the plain encode’s timing, even on FFmpeg 7.1.
    const fractional = ["-ss", "2.268", "-i", "input.mkv", "-ss", "0.5", "-to", "3.5"];
    // The input time base is 1 ms. Rounding down here extends ACTIVE by one frame.
    const halfTick = ["-ss", "2.0035", "-i", "input.mkv", "-to", "3"];
    const reference = encodeSubtitleClip("fractional.webm", [...fractional, "--no-subs"]);
    const halfReference = encodeSubtitleClip("half.webm", [...halfTick, "--no-subs"]);

    for (const [name, subs, end] of [
      ["embedded", ["-subs"], 54],
      ["external", ["--subs-file", "external.srt"], 60],
    ] as const) {
      const offGrid = encodeSubtitleClip(`${name}-fractional.webm`, [...fractional, ...subs]);
      expect(offGrid.frames).toEqual(reference.frames);
      expect(offGrid.format).toEqual(reference.format);

      const full = encodeSubtitleClip(`${name}.webm`, ["-i", "input.mkv", ...subs]).visible;
      // Source frames at 12 fps, with the cut at frame 30 (2.5 seconds).
      expect(full).toEqual(Array.from({ length: 72 }, (_, i) =>
        (i >= 9 && i < 15) || (i >= 24 && i < 36) || (i >= 48 && i < end)
      ));
      const expected = full.slice(30, 66);
      const output = ["-i", "input.mkv", "-ss", "2.5", "-to", "5.5"];
      const both = ["-ss", "1", "-i", "input.mkv", "-ss", "1.5", "-to", "4.5"];
      expect(encodeSubtitleClip(`${name}-input.webm`, [...cut, ...subs])).toEqual({ ...plain, visible: expected });
      expect(encodeSubtitleClip(`${name}-output.webm`, [...output, ...subs])).toEqual({ ...plain, visible: expected });
      expect(encodeSubtitleClip(`${name}-both.webm`, [...both, ...subs])).toEqual({ ...plain, visible: expected });

      const half = encodeSubtitleClip(`${name}-half.webm`, [...halfTick, ...subs]);
      expect(half.frames).toEqual(halfReference.frames);
      expect(half.format).toEqual(halfReference.format);
      const outputHalf = encodeSubtitleClip(`${name}-half-output.webm`, [
        "-i", "input.mkv", "-ss", "2.0035", "-to", "5.0035", ...subs,
      ]);
      expect(half.visible).toEqual(outputHalf.visible);
      expect(half.visible).toEqual(full.slice(25, 25 + half.frames.length));
    }
  }, 30_000);

  subtitleTest("input seeking respects the last -copyts or -nocopyts option", () => {
    writeFileSync(join(home, "cues.srt"), [
      "1\n00:00:02,000 --> 00:00:03,000\nACTIVE",
      "2\n00:00:04,000 --> 00:00:04,500\nLATER",
    ].join("\n\n") + "\n");
    const input = run(
      "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
      "color=black:size=320x180:rate=12:duration=6", "-i", "cues.srt",
      "-c:v", "ffv1", "-c:s", "srt", "input.mkv",
    );
    expect(input.status, input.stderr).toBe(0);
    const cut = ["-ss", "2.5", "-i", "input.mkv"];
    const visible = Array.from({ length: 42 }, (_, i) => i < 6 || (i >= 18 && i < 24));
    for (const [name, flags] of [
      ["copy", ["-copyts"]],
      ["zero", ["-nocopyts", "-copyts", "-start_at_zero"]],
      ["reset", ["-copyts", "-nocopyts"]],
    ] as const) {
      const extra = ["--extra-params", ...flags];
      const plain = encodeSubtitleClip(`${name}-plain.webm`, [...cut, "--no-subs"], extra);
      for (const [source, subs] of [
        ["embedded", ["-subs"]],
        ["external", ["--subs-file", "cues.srt"]],
      ] as const) {
        const clip = encodeSubtitleClip(`${name}-${source}.webm`, [...cut, ...subs], extra);
        expect(clip).toEqual({ ...plain, visible });
      }
    }
  }, 30_000);

  subtitleTest("renders cues on the first and last frames after scaling and input seeking", () => {
    writeFileSync(join(home, "cues.srt"), [
      "1\n00:00:00,750 --> 00:00:01,050\nFIRST",
      "2\n00:00:01,900 --> 00:00:02,000\nLAST",
    ].join("\n\n") + "\n");
    const input = run(
      "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
      "color=black:size=640x360:rate=12:duration=2", "-i", "cues.srt",
      "-c:v", "mpeg4", "-video_track_timescale", "10000000", "-c:s", "mov_text", "input.mp4",
    );
    expect(input.status, input.stderr).toBe(0);
    const cut = ["-ss", "1", "-i", "input.mp4", "-vf", "scale=320:180"];
    const plain = encodeSubtitleClip("plain.webm", [...cut, "--no-subs"]);
    expect(plain.visible).toEqual(Array(12).fill(false));
    const visible = Array.from({ length: 12 }, (_, frame) => frame === 0 || frame === 11);
    for (const [name, subs] of [
      ["embedded", ["-subs"]],
      ["external", ["--subs-file", "cues.srt"]],
    ] as const) {
      expect(encodeSubtitleClip(`${name}.webm`, [...cut, ...subs])).toEqual({ ...plain, visible });
    }
  }, 30_000);

  for (const [file, rate, start, options] of [
    ["negative.mkv", "12", "2.0035", [
      "-c:v", "ffv1", "-avoid_negative_ts", "disabled", "-output_ts_offset", "-0.001",
    ]],
    ["rational.avi", "30000/1001", "2.05205", ["-c:v", "ffv1"]],
    ["shifted.mp4", "12", "2.092", [
      "-c:v", "mpeg4", "-video_track_timescale", "12288", "-movie_timescale", "12288",
      "-output_ts_offset", "0.001",
    ]],
  ] as const) {
    subtitleTest(`input seeking restores source cue boundaries for ${file}`, () => {
      writeFileSync(join(home, "cues.srt"), [
        "1\n00:00:02,000 --> 00:00:03,000\nACTIVE",
        "2\n00:00:04,000 --> 00:00:04,500\nLATER",
      ].join("\n\n") + "\n");
      const input = run(
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
        `color=black:size=320x180:rate=${rate}:duration=6`, ...options, file,
      );
      expect(input.status, input.stderr).toBe(0);
      const subs = ["--subs-file", "cues.srt"];
      const cut = ["-ss", start, "-i", file];
      const plain = encodeSubtitleClip("plain.webm", [...cut, "--no-subs"]);
      const output = encodeSubtitleClip("output.webm", ["-i", file, "-ss", start, ...subs]);
      const clip = encodeSubtitleClip("clip.webm", [...cut, ...subs]);
      expect(clip).toEqual({ ...plain, visible: output.visible });
      // An explicit stop bypasses the duration probe, but needs the same clock.
      const stopped = encodeSubtitleClip("stopped.webm", [...cut, "-to", "5", ...subs]);
      expect(stopped).toEqual(clip);
    }, 30_000);
  }

  for (const [file, scale, start, trim, first, last] of [
    ["stop.mkv", 0, "2", ["-to", "3.0001"], 24, 59],
    ["start.mkv", 0, "2", ["-ss", "0.5001", "-to", "3.5001"], 30, 65],
    ["10MHz.mp4", 10_000_000, "2.5", ["-to", "3.166667"], 30, 68],
    ["600kHz.mp4", 600_000, "2", ["-to", "3.083334"], 24, 60],
    ["fractional.avi", 0, "2", ["-to", "3"], 24, 59],
  ] as const) {
    subtitleTest(`burning subtitles preserves output trim timing for ${file}`, () => {
      writeFileSync(join(home, "cues.srt"), "1\n00:00:03,000 --> 00:00:04,000\nACTIVE\n");
      const avi = file.endsWith(".avi");
      const rate = avi ? "600001/50000" : "12";
      const codecs = scale
        ? ["-c:v", "mpeg4", "-video_track_timescale", String(scale), "-c:s", "mov_text"]
        : ["-c:v", "ffv1", "-c:s", "srt"];
      // Mark the first and last source frames of each cut in the top left.
      const input = run(
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
        `color=black:size=320x180:rate=${rate}:duration=6`, ...(avi ? [] : ["-i", "cues.srt"]),
        "-vf", `drawbox=w=32:h=32:color=white:t=fill:enable='eq(n,${first})+eq(n,${last})'`,
        ...codecs, file,
      );
      expect(input.status, input.stderr).toBe(0);
      const cut = ["-ss", start, "-i", file, ...trim];
      const plain = encodeSubtitleClip("plain.webm", [...cut, "--no-subs"]);
      expect(plain.frames).toHaveLength(last - first + 1);
      expect(plain.markers[0]).toBe(true);
      expect(plain.markers.at(-1)).toBe(true);
      for (const [source, subs] of [
        ["external", ["--subs-file", "cues.srt"]],
        ["embedded", ["-subs"]],
      ] as const) {
        if (avi && source === "embedded") continue;
        const clip = encodeSubtitleClip(`${source}.webm`, [...cut, ...subs]);
        expect(clip.frames).toHaveLength(plain.frames.length);
        expect(clip.frames).toEqual(plain.frames);
        expect(clip.format).toEqual(plain.format);
        expect(clip.markers).toEqual(plain.markers);
        expect(clip.visible[15]).toBe(true);
      }
    }, 30_000);
  }

  for (const [file, scale, start, stop, boundary] of [
    ["fine.mp4", 10_000_000, "2.5", "5.5", "000"],
    ["framesync.mp4", 500_000, "2.5", "5.5", "000"],
    ["half.mp4", 90_000, "2.00005", "5.00005", "000"],
    ["truncated.mkv", 0, "2.0034999", "5.0034999", "001"],
  ] as const) {
    subtitleTest(`subtitle timing matches the source clock for ${file}`, () => {
      writeFileSync(join(home, "cues.srt"), [
        `1\n00:00:02,000 --> 00:00:03,${boundary}\nACTIVE`,
        `2\n00:00:04,${boundary} --> 00:00:04,500\nLATER`,
      ].join("\n\n") + "\n");
      const codecs = scale
        ? ["-c:v", "mpeg4", "-video_track_timescale", String(scale), "-c:s", "mov_text"]
        : ["-c:v", "ffv1", "-c:s", "srt"];
      const input = run(
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
        "color=black:size=320x180:rate=12:duration=6", "-i", "cues.srt", ...codecs, file,
      );
      expect(input.status, input.stderr).toBe(0);
      const cut = ["-ss", start, "-i", file, "-to", "3"];
      const plain = encodeSubtitleClip("plain.webm", [...cut, "--no-subs"]);
      const output = encodeSubtitleClip("output.webm", [
        "-i", file, "-ss", start, "-to", stop, "--subs-file", "cues.srt",
      ]);
      for (const [name, subs] of [
        ["embedded", ["-subs"]],
        ["external", ["--subs-file", "cues.srt"]],
      ] as const) {
        const clip = encodeSubtitleClip(`${name}.webm`, [...cut, ...subs]);
        expect(clip).toEqual({ ...plain, visible: output.visible });
      }
    }, 30_000);
  }

  subtitleTest("queued --subs-file keeps cues aligned with output seeking", async () => {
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

  test("a tight WebM budget leaves room for the selected Opus audio on retry", () => {
    createAudioInput();
    const encoded = pwebm(
      "-i", "audio.mkv", "-crf", "10", "-sl", "0.05", "audio.webm",
      "-ep", "-c:a", "libopus", "-b:a", "128k", "-vbr", "off",
    );
    expect(encoded.status, encoded.stderr).toBe(0);
    const retries = encoded.stderr.match(/Retrying with bitrate [\d.]+K/g) ?? [];
    expect(retries.length).toBeGreaterThan(0);
    expect(retries.length).toBeLessThan(5);
    expectOpusOutput(0.05);
  }, 30_000);

  test("capped retries override a stream-specific video bitrate", () => {
    createAudioInput();
    const encoded = pwebm(
      "-i", "audio.mkv", "-crf", "10", "-sl", "0.05", "audio.webm",
      "-ep", "-c:a", "libopus", "-b:a", "128k", "-vbr", "off", "-b:v:0", "0",
    );
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).toContain("Retrying with bitrate");
    expectOpusOutput(0.05);
  }, 30_000);

  test("an unlabeled audio filter emits Opus even with -an and leaves no pass logs", () => {
    createAudioInput();
    const unrelated = join(home, "pwebm2pass-0.log");
    writeFileSync(unrelated, "unrelated log");
    for (const options of [[], ["-an"]]) {
      const encoded = pwebm(
        "-i", "audio.mkv", "-crf", "10", "-sl", "0.05", "audio.webm",
        "-ep", ...options, "-filter_complex", "[0:a]anull", "-b:a", "128k", "-vbr", "off",
      );
      expect(encoded.status, encoded.stderr).toBe(0);
      expect(encoded.stderr).toContain("Retrying with bitrate");
      expect(statSync(join(home, "audio.webm")).size).toBeLessThanOrEqual(0.05 * 1024 ** 2);
      expect(probeStreams("audio.webm")).toEqual([
        { codec_name: "opus", nb_read_frames: expect.stringMatching(/^10[01]$/) },
        { codec_name: "vp9", nb_read_frames: "24" },
      ]);
      expect(passLogEntries()).toEqual(["pwebm2pass-0.log"]);
      expect(readFileSync(unrelated, "utf8")).toBe("unrelated log");
    }
  }, 30_000);

  test("a later attempt can reveal more audio after an early stop", () => {
    createAudioInput();
    // Reproduce a progress kill at 1.2 seconds without racing the encoder.
    // The following attempts run normally with progress redirected.
    writeFileSync(join(home, "ffmpeg"), `#!/bin/sh
set -eu
case " $* " in
  *" -pass 2 "*)
    if [ ! -f attempted ]; then
      touch attempted
      for arg do
        case "$arg" in *.webm) destination=$arg ;; esac
      done
      "$REAL_FFMPEG" -v error -i audio.mkv -t 1.2 -c:v libvpx-vp9 -lossless 1 \\
        -c:a libopus -b:a 128k -vbr off "$destination"
      printf 'total_size=%s\\nout_time_us=1200000\\nprogress=continue\\n' "$(wc -c < "$destination")"
      exit 0
    fi
    ;;
esac
exec "$REAL_FFMPEG" "$@"
`, { mode: 0o700 });
    const { cwd, env } = sandbox();
    const encoded = spawnSync(process.execPath, [
      cli, "-i", "audio.mkv", "-sl", "0.045", "audio.webm",
      "-ep", "-c:a", "libopus", "-b:a", "128k", "-vbr", "off", "-progress", "/dev/null",
    ], {
      cwd, encoding: "utf8", timeout: 15_000,
      env: { ...env, PATH: `${home}:${env.PATH}`, REAL_FFMPEG: Bun.which("ffmpeg")! },
    });
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).toContain("Retrying with bitrate");
    expectOpusOutput(0.045);
  }, 30_000);

  // Each 320-byte Opus packet needs at least seven bytes of WebM framing,
  // including a two-byte EBML size. The 101 blocks alone need 33,027 bytes.
  for (const limit of ["0.02", String(32_400 / 1024 ** 2), String(33_000 / 1024 ** 2)]) {
    test(`insufficient space for muxed audio preserves the previous WebM at ${limit} MiB`, () => {
      createAudioInput();
      const destination = join(home, "audio.webm");
      writeFileSync(destination, "previous output");
      const encoded = pwebm(
        "-i", "audio.mkv", "-sl", limit, "audio.webm",
        "-ep", "-c:a", "libopus", "-b:a", "128k", "-vbr", "off",
      );
      expect(encoded.status).toBe(1);
      expect(encoded.stderr).toContain("after 1 attempt.");
      expect(encoded.stderr).toContain("Lower the audio bitrate");
      expect(encoded.stderr).not.toContain("Retrying with bitrate");
      expect(readFileSync(destination, "utf8")).toBe("previous output");
      expect(readdirSync(home).some(name => name.startsWith(".pwebm-"))).toBe(false);
    }, 30_000);
  }

  test("retries use the effective audio rate, including implicit Opus defaults", () => {
    createAudioInput();
    for (const options of [
      ["-b:a", "256k", "-b:a", "64k", "-vbr", "off"],
      [],
    ]) {
      const encoded = pwebm(
        "-i", "audio.mkv", "-crf", "10", "-sl", "0.035", "audio.webm",
        "-ep", "-c:a", "libopus", ...options,
      );
      expect(encoded.status, encoded.stderr).toBe(0);
      expect(encoded.stderr).toContain("Retrying with bitrate");
      expectOpusOutput(0.035);
    }
  }, 30_000);

  test("disabled or unmapped audio leaves the silent retry target unchanged", () => {
    createAudioInput();
    for (const options of [[], ["-an"], ["-map", "0:v"]]) {
      const encoded = pwebm(
        "-i", "audio.mkv", "-crf", "10", "-sl", "0.02", "silent.webm",
        ...(options.length ? ["-ep", "-c:a", "libopus", "-b:a", "128k", ...options] : []),
      );
      expect(encoded.status, encoded.stderr).toBe(0);
      expect(encoded.stderr).toContain("Retrying with bitrate 83.89K");
      expectVideo("silent.webm", "vp9", 24);
    }
  }, 30_000);

  test("a high nominal Opus rate still fits when VBR encodes silence", () => {
    createAudioInput();
    const encoded = pwebm(
      "-i", "audio.mkv", "-crf", "10", "-sl", "0.02", "audio.webm",
      "-ep", "-c:a", "libopus", "-b:a", "128k", "-af", "volume=0",
    );
    expect(encoded.status, encoded.stderr).toBe(0);
    expect(encoded.stderr).toContain("Retrying with bitrate");
    expectOpusOutput(0.02);
  }, 30_000);

  test("the retry reserves space for both mapped copies of an Opus track", () => {
    createAudioInput();
    const source = run(
      "ffmpeg", "-v", "error", "-i", "audio.mkv", "-c:v", "copy",
      "-c:a", "libopus", "-b:a", "64k", "-vbr", "off", "source.mkv",
    );
    expect(source.status, source.stderr).toBe(0);
    const encoded = pwebm(
      "-i", "source.mkv", "-crf", "10", "-sl", "0.05", "audio.webm",
      "-ep", "-map", "0:v", "-map", "0:a", "-map", "0:a", "-c:a", "copy",
    );
    expect(encoded.status, encoded.stderr).toBe(0);
    const first = encoded.stderr.match(/Retrying with bitrate ([\d.]+)K/);
    expect(Number(first?.[1])).toBeGreaterThan(75);
    expect(Number(first?.[1])).toBeLessThan(90);
    expectOpusOutput(0.05, 2);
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
      expect(passLogEntries()).toEqual([]);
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

  test("copied audio cannot jump progress past the middle of an ending clip", () => {
    createAudioInput();
    const result = pwebm("-i", "audio.mkv", "-ss", "1.5", "-c:v", "ffv1", "ending.mkv");
    expect(result.status, result.stderr).toBe(0);
    // Six frames, starting at output time zero. FFmpeg may report the
    // source clock for copied audio even after trimming the output.
    expect(result.stdout).toContain("Encoding 1 of 1: 50%");
    expect(probeStreams("ending.mkv")).toEqual([
      { codec_name: "ffv1", nb_read_frames: "6" },
      { codec_name: "pcm_s16le", nb_read_frames: expect.any(String) },
    ]);
  });

  test.each([
    ["-ss", "1.5", "ffv1"], ["-to", "0.5", "ffv1"], ["-ss", "1.5", "libvpx-vp9"],
  ])("live status measures only the selected range with %s %s and %s", async (flag, mark, encoder) => {
    createAudioInput();
    writeFileSync(join(home, "ffmpeg"), `#!/bin/sh
set -eu
[ "$2" != -version ] || exit 0
case " $* " in
  *" -pass 1 "*) exit 0 ;;
esac
wait_for_file() {
  while [ ! -f "$1" ]; do
    [ -d "$HOME" ] && kill -0 "$PPID" || exit 1
    sleep 0.02
  done
}
printf '%s\\n' "$@" > arguments
touch ready
wait_for_file start
printf 'total_size=N/A\\nout_time_'
sleep 0.1
printf 'us=250000\\nprogress=continue\\n'
wait_for_file advance
printf 'total_size=1024\\nout_time_us=1100000\\nprogress=continue\\n'
wait_for_file finish
`, { mode: 0o700 });
    const { cwd, env } = sandbox();
    const main = Bun.spawn([process.execPath, cli, "-i", "audio.mkv", flag, mark, "-c:v", encoder, "out.mkv"], {
      cwd, env: { ...env, PATH: `${home}:${env.PATH}` }, stdout: "pipe", stderr: "pipe",
    });
    await withQueue(main, async () => {
      const waitFor = async (check: () => boolean) => {
        const deadline = Date.now() + 3000;
        while (!check() && Date.now() < deadline) await Bun.sleep(20);
      };
      try {
        await waitFor(() => existsSync(join(home, "ready")));
        const snapshot = () => JSON.parse(pwebm("-status").stdout);
        const initial = snapshot();
        writeFileSync(join(home, "start"), "");
        await waitFor(() => snapshot().percentage > 0);
        expect(readFileSync(join(home, "arguments"), "utf8")).toContain(`-i\naudio.mkv\n${flag}\n${mark}\n`);
        expect(snapshot().percentage).toBe(50);
        expect(initial.percentage).toBe(0);
        writeFileSync(join(home, "advance"), "");
        await waitFor(() => snapshot().percentage !== 50);
        expect(snapshot().percentage).toBe(99);
      } finally {
        for (const file of ["start", "advance", "finish"]) writeFileSync(join(home, file), "");
        await main.exited;
      }
    });
  }, 15_000);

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
  if [ "$arg" = ffv1 ]; then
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
    expect(passLogEntries()).toEqual([]);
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
