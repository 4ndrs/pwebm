// Run from a checkout with Bun, FFmpeg and FFprobe. See docs/quick-clip.md.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

if (!["darwin", "linux"].includes(process.platform)) {
  throw new Error("This benchmark requires isolated Unix sockets");
}

const cli = join(import.meta.dir, "..", "pwebm");
const root = mkdtempSync(join(resolve(process.env.TMPDIR || "/tmp"), "pw-"));
const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root };

function run(...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { env, cwd: root, timeout: 60_000 });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return result.stdout.toString();
}

function verify(file: string, frames: number, video: string, audio: string) {
  const { streams } = JSON.parse(run("ffprobe", "-v", "error", "-count_frames",
    "-show_entries", "stream=codec_name,nb_read_frames", "-of", "json", file));
  assert.equal(streams.length, 2);
  assert.equal(streams[0].codec_name, video);
  assert.equal(Number(streams[0].nb_read_frames), frames);
  assert.equal(streams[1].codec_name, audio);
  const samples = run("ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
    "frame=nb_samples", "-of", "csv=p=0", file).trim().split("\n")
    .reduce((sum, line) => sum + Number(line), 0);
  assert.ok(Math.abs(samples / 48000 - frames / 24) < 0.05, "Unexpected audio duration");
}

// Sample the two CLI processes and their FFmpeg children together. Adding
// independent peak values would overstate the memory needed by a serial run.
function residentMiB(pids: number[]) {
  let kib = 0;
  for (const row of run("ps", "-axo", "pid=,ppid=,rss=").trim().split("\n")) {
    const [pid, parent, rss] = row.trim().split(/\s+/).map(Number);
    if (pids.includes(pid) || pids.includes(parent)) kib += rss;
  }
  return kib / 1024;
}

async function trial(mode: "serial" | "slot", round: number) {
  const cwd = join(root, round + mode);
  const slot = join(cwd, "slot");
  mkdirSync(slot, { recursive: true });
  assert.ok(Buffer.byteLength(join(slot, "pwebm.sock")) < 104, "Use a shorter TMPDIR");
  const launch = (tmp: string, ...args: string[]) =>
    Bun.spawn([process.execPath, cli, "-i", join(root, "scene.mkv"), ...args], {
      env: { ...env, HOME: tmp, TMPDIR: tmp }, cwd, stdout: "pipe", stderr: "inherit",
    });
  const start = performance.now();
  const long = launch(cwd, "-c:v", "libx264", "episode.mkv");
  const jobs = [long];
  let peakMiB = 0;
  let submitted = 0;
  let finished = 0;
  let ready = 0;
  const lines: string[] = [];
  const started = Promise.withResolvers<void>();
  const monitor = async (job: typeof long) => {
    const decoder = new TextDecoder();
    let pending = "";
    for await (const chunk of job.stdout) {
      const parts = (pending + decoder.decode(chunk, { stream: true })).split("\n");
      pending = parts.pop()!;
      for (const line of parts) {
        lines.push(line);
        // A nonzero percentage confirms FFmpeg is processing the MKV.
        if (/^Encoding 1 of 1: [1-9]\d?%$/.test(line)) started.resolve();
        if (/^Encoding \d+ of \d+: 100%$/.test(line)) {
          if (job === long && !finished) finished = performance.now();
          else ready = performance.now();
        }
      }
    }
    assert.equal(await job.exited, 0, lines.join("\n"));
  };
  const failed = Promise.withResolvers<never>();
  const sample = setInterval(() => {
    try {
      peakMiB = Math.max(peakMiB, residentMiB(jobs.map(job => job.pid)));
    } catch (error) {
      failed.reject(error);
    }
  }, 250);
  const timeout = setTimeout(() => failed.reject(new Error("Trial timed out")), 180_000);
  try {
    const longResult = monitor(long);
    await Promise.race([longResult, started.promise, failed.promise]);
    assert.ok(!finished && long.exitCode === null, "MKV finished before clip submission");
    submitted = performance.now();
    const clip = launch(mode === "serial" ? cwd : slot, "-to", "4", "-vf", "scale=320:180",
      "-cpu-used", "2", "clip.webm", "--extra-params", "-c:a", "libopus");
    jobs.push(clip);
    await Promise.race([Promise.all([longResult, monitor(clip)]), failed.promise]);
  } finally {
    clearInterval(sample);
    clearTimeout(timeout);
    for (const job of jobs) if (job.exitCode === null) job.kill("SIGTERM");
    await Promise.all(jobs.map(job => job.exited));
  }
  const elapsed = performance.now() - start;
  assert.ok(submitted && finished && ready && peakMiB, lines.join("\n"));
  if (mode === "serial") assert.ok(lines.includes("Encoding 2 of 2: 100%"));
  else assert.equal(lines.filter(line => line === "Encoding 1 of 1: 100%").length, 2);
  const cpu = jobs.reduce((sum, job) => sum + Number(job.resourceUsage()!.cpuTime.total), 0);
  verify(join(cwd, "episode.mkv"), 1152, "h264", "pcm_s16le");
  const webm = join(cwd, "clip.webm");
  verify(webm, 96, "vp9", "opus");
  assert.ok(statSync(webm).size <= 4 * 1024 ** 2);
  const seconds = (ms: number) => (ms / 1000).toFixed(3);
  console.log([round, mode, seconds(ready - submitted), seconds(finished - start),
    seconds(elapsed), seconds(cpu / 1000), peakMiB.toFixed(1)].join(","));
}

try {
  run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "48",
    "-c:v", "ffv1", "-c:a", "pcm_s16le", "scene.mkv");
  console.log("round,mode,clip_wait_s,mkv_s,total_s,cpu_s,peak_rss_mib");
  for (let round = 1; round <= 4; round++) {
    await trial(round % 2 ? "serial" : "slot", round);
    await trial(round % 2 ? "slot" : "serial", round);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
