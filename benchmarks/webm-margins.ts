import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { captions, skyline } from "./scenes";

if (process.platform === "win32") throw new Error("Requires private Unix sockets");
const root = join(import.meta.dir, "..");
const home = mkdtempSync("/tmp/pwebm-margin-");
const audioStudy = process.argv.includes("--audio");
const save = process.env.PWEBM_BENCH_OUTPUT;
const baseline = audioStudy
  ? "13cce6dbb15726ecb17643d4e14ffca40e11e1a3"
  : "8f69d8ec940c87524e62903a94e0aca628b87349";
type Policy = 0 | 5 | 10 | "checkout";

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
function candidate(policy: Policy) {
  const dir = join(home, String(policy));
  mkdirSync(dir);
  if (policy === "checkout") {
    for (const file of ["src", "package.json", "pwebm"]) {
      cpSync(join(root, file), join(dir, file), { recursive: true });
    }
  } else {
    run("tar", "-xf", "base.tar", "-C", dir);
  }
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  if (policy === "checkout" || policy === 0) return join(dir, "pwebm");
  const file = join(dir, "src/webm-retry.ts");
  const source = readFileSync(file, "utf8");
  const target = "Math.floor((limitInBytes / duration) * 8)";
  if (source.split(target).length !== 2) throw new Error("Review first retry formula");
  writeFileSync(file, source.replace(target,
    `Math.floor((limitInBytes / duration) * 8 * ${1 - policy / 100})`));
  return join(dir, "pwebm");
}

function quality(frames: number, audio: boolean, burn: boolean) {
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
    `[0:v]settb=1/12,setpts=N[v];[1:v]${burn ? "subtitles=captions.srt," : ""}settb=1/12,setpts=N[r];[v][r]ssim[q]`,
    "-map", "[q]", "-map", "0:a?", "-f", "null", "-");
  const score = stderr.match(/All:([\d.]+)/);
  if (!score) throw new Error(stderr);
  return score[1];
}

type Fixture = {
  scene: "pattern" | "quiet" | "pan" | "regression";
  fps: number;
  seconds: number;
  kbps: number;
  limit: number;
};

function measure(cli: string, policy: Policy, fixture: Fixture) {
  const { scene, fps, seconds, kbps, limit } = fixture;
  const audio = kbps > 0;
  const burn = scene === "pan";
  const regression = scene === "regression";
  const extra = [
    ...(regression ? [] : ["-threads", "1"]),
    ...(audio ? ["-c:a", "libopus", "-b:a", `${kbps}k`] : []),
    ...(audio && scene !== "pattern" ? ["-vbr", "off"] : []),
  ];
  rmSync(join(home, "out.webm"), { force: true });
  const start = performance.now();
  const result = run(process.execPath, cli, "-i", "input.mkv",
    ...(scene === "pattern" ? ["-cpu-used", "4"] : []),
    ...(regression ? ["-crf", "10"] : []),
    ...(burn ? ["--subs-file", "captions.srt"] : []),
    "-sl", String(limit / 1024 ** 2), "out.webm",
    ...(extra.length ? ["--extra-params", ...extra] : []));
  const elapsed = ((performance.now() - start) / 1000).toFixed(3);
  const log = result.stdout + result.stderr;
  const attempts = 1 + (log.match(/Retrying with bitrate/g) ?? []).length;
  const overages = Array.from(log.matchAll(/exceeds the limit by ([\d.]+)%/g), m => m[1]);
  const ok = result.status === 0;
  const path = join(home, "out.webm");
  if (existsSync(path) !== ok || attempts > 10 || overages.length !== attempts - Number(ok)) {
    throw new Error(log);
  }
  const bytes = ok ? statSync(path).size : 0;
  if (bytes > limit) throw new Error("Oversized output");
  if (save && ok) {
    cpSync(path, join(save, `${scene}-${fps}-${limit}-${kbps}-${policy}.webm`));
  }
  console.log([...(audioStudy ? [scene, fps, seconds, kbps] : [fps, seconds, audio]),
    limit, policy, attempts, elapsed,
    ok ? "ok" : "failed", ok ? bytes : "", ok ? (100 * bytes / limit).toFixed(2) : "",
    ok ? quality(seconds * 12, audio, burn) : "", overages.join("|")].join(","));
}

function* cases(): Generator<Fixture> {
  if (audioStudy) {
    for (const kbps of [0, 128]) {
      yield { scene: "regression", fps: 12, seconds: 2, kbps, limit: 0.05 * 1024 ** 2 };
    }
    for (const fps of [6, 12]) {
      for (const kbps of [0, 16]) {
        yield { scene: "pattern", fps, seconds: 4, kbps, limit: 44000 };
      }
    }
    for (const limit of [47000, 52000]) {
      yield { scene: "quiet", fps: 12, seconds: 8, kbps: 32, limit };
    }
    for (const limit of [87000, 96500]) {
      yield { scene: "pan", fps: 12, seconds: 8, kbps: 64, limit };
    }
    return;
  }
  for (const fps of [6, 12]) {
    for (const seconds of [2, 4]) {
      for (const kbps of [0, 16]) {
        for (const rate of [9000, 11000, 12500]) {
          yield { scene: "pattern", fps, seconds, kbps, limit: rate * seconds };
        }
      }
    }
  }
}

function generate({ scene, fps, seconds }: Fixture) {
  const size = scene === "regression" ? "160x90" : "192x128";
  const source = scene === "quiet" || scene === "pan" ? skyline(scene === "pan")
    : `testsrc2=s=${size}:r=${fps}:d=${seconds}`;
  run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", source, "-f", "lavfi", "-i",
    `sine=r=48000:d=${seconds}`, "-vf", "fps=12", "-threads", "1",
    "-c:v", "ffv1", "-c:a", "pcm_s16le", "input.mkv");
  if (save) cpSync(join(home, "input.mkv"), join(save, `${scene}-${fps}-${seconds}.mkv`));
}

try {
  console.error(process.platform, process.arch, Bun.version);
  for (const tool of ["ffmpeg", "ffprobe"]) {
    console.error(run(tool, "-version").stdout.split("\n")[0]);
  }
  if (save) mkdirSync(save, { mode: 0o700 });
  if (audioStudy) {
    writeFileSync(join(home, "captions.srt"), captions);
    if (save) writeFileSync(join(save, "captions.srt"), captions);
  }
  run("git", "-C", root, "archive", "-o", join(home, "base.tar"), baseline,
    "src", "package.json", "pwebm");
  const policies: Policy[] = [0, 5, audioStudy ? "checkout" : 10];
  const commands = policies.map(candidate);
  const fields = audioStudy ? "scene,source_fps,seconds,opus_kbps,limit_bytes,policy"
    : "source_fps,seconds,audio,limit_bytes,margin_pct";
  console.log(fields + ",attempts,seconds_elapsed,status,bytes,used_pct,ssim,overages_pct");
  let order = 0;
  let previous = "";
  for (const fixture of cases()) {
    const key = `${fixture.scene}-${fixture.fps}-${fixture.seconds}`;
    if (key !== previous) generate(fixture);
    previous = key;
    for (let i = 0; i < policies.length; i++) {
      const index = (order + Math.floor(order / policies.length) + i) % policies.length;
      measure(commands[index], policies[index], fixture);
    }
    order++;
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
