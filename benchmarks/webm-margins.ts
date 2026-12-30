import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

if (process.platform === "win32") throw new Error("Requires private Unix sockets");
const root = join(import.meta.dir, "..");
const home = mkdtempSync("/tmp/pwebm-margin-");
const margins = [0, 5, 10];

function run(command: string, ...args: string[]) {
  const result = spawnSync(command, args, {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home },
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  const missedLimit = command === process.execPath && result.status === 1 &&
    /Could not meet .* MiB size limit after/.test(result.stderr);
  if (result.status !== 0 && !missedLimit) {
    throw new Error(`${command} exited ${result.status}: ${result.stderr}`);
  }
  return result;
}

// Keep pwebm's real two-pass commands, oversize checks and later retry decisions.
function candidate(margin: number) {
  if (!margin) return join(root, "pwebm");
  const dir = join(home, String(margin));
  for (const file of ["src", "package.json", "pwebm"]) {
    cpSync(join(root, file), join(dir, file), { recursive: true });
  }
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  const file = join(dir, "src/webm-retry.ts");
  const source = readFileSync(file, "utf8");
  const target = "Math.floor((limitInBytes / duration) * 8)";
  if (source.split(target).length !== 2) throw new Error("Review first retry formula");
  writeFileSync(file, source.replace(target,
    `Math.floor((limitInBytes / duration) * 8 * ${1 - margin / 100})`));
  return join(dir, "pwebm");
}

function quality(frames: number, audio: boolean) {
  const probe = run("ffprobe", "-v", "error", "-count_frames", "-show_entries",
    "stream=codec_name,nb_read_frames", "-of", "json", "out.webm");
  const { streams } = JSON.parse(probe.stdout);
  if (probe.stderr || streams.length !== (audio ? 2 : 1) ||
      streams[0].codec_name !== "vp9" || Number(streams[0].nb_read_frames) !== frames ||
      (audio && (streams[1].codec_name !== "opus" || !(streams[1].nb_read_frames > 0)))) {
    throw new Error(probe.stderr || probe.stdout);
  }
  const { stderr } = run("ffmpeg", "-hide_banner", "-xerror", "-filter_complex_threads", "1",
    "-i", "out.webm", "-i", "input.mkv", "-filter_complex",
    "[0:v]settb=1/12,setpts=N[v];[1:v]settb=1/12,setpts=N[r];[v][r]ssim[q]",
    "-map", "[q]", "-map", "0:a?", "-f", "null", "-");
  const score = stderr.match(/All:([\d.]+)/);
  if (!score) throw new Error(stderr);
  return score[1];
}

function measure(cli: string, margin: number, fps: number, seconds: number, audio: boolean, limit: number) {
  rmSync(join(home, "out.webm"), { force: true });
  const start = performance.now();
  const result = run(process.execPath, cli, "-i", "input.mkv",
    "-cpu-used", "4", "-sl", String(limit / 1024 ** 2), "out.webm",
    "--extra-params", "-threads", "1", ...(audio ? ["-c:a", "libopus", "-b:a", "16k"] : []));
  const elapsed = ((performance.now() - start) / 1000).toFixed(3);
  const log = result.stdout + result.stderr;
  const attempts = 1 + (log.match(/Retrying with bitrate/g) ?? []).length;
  const overages = Array.from(log.matchAll(/exceeds the limit by ([\d.]+)%/g), m => m[1]);
  const ok = result.status === 0;
  const path = join(home, "out.webm");
  if (existsSync(path) !== ok || overages.length !== attempts - Number(ok)) {
    throw new Error(log);
  }
  const bytes = ok ? statSync(path).size : 0;
  if (bytes > limit) throw new Error("Oversized output");
  console.log([fps, seconds, audio, limit, margin, attempts, elapsed,
    ok ? "ok" : "failed", ok ? bytes : "", ok ? (100 * bytes / limit).toFixed(2) : "",
    ok ? quality(seconds * 12, audio) : "", overages.join("|")].join(","));
}

try {
  console.error(process.platform, process.arch, Bun.version);
  for (const tool of ["ffmpeg", "ffprobe"]) {
    console.error(run(tool, "-version").stdout.split("\n")[0]);
  }
  const commands = margins.map(candidate);
  console.log("source_fps,seconds,audio,limit_bytes,margin_pct,attempts,seconds_elapsed,status,bytes,used_pct,ssim,overages_pct");
  let order = 0;
  for (const fps of [6, 12]) {
    for (const seconds of [2, 4]) {
      run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
        `testsrc2=s=192x128:r=${fps}:d=${seconds}`, "-f", "lavfi", "-i",
        `sine=r=48000:d=${seconds}`, "-vf", "fps=12", "-threads", "1",
        "-c:v", "ffv1", "-c:a", "pcm_s16le", "input.mkv");
      for (const audio of [false, true]) {
        for (const rate of [9000, 11000, 12500]) {
          const limit = rate * seconds;
          for (let i = 0; i < margins.length; i++) {
            const index = (order + Math.floor(order / margins.length) + i) % margins.length;
            measure(commands[index], margins[index], fps, seconds, audio, limit);
          }
          order++;
        }
      }
    }
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
