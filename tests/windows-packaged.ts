import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const windows = process.platform === "win32";
const root = mkdtempSync(join(windows ? tmpdir() : "/tmp", "pwebm checks "));
const cli = join(root, "node_modules", "pwebm", "pwebm");
const env = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  ComSpec: process.env.ComSpec,
  PATHEXT: process.env.PATHEXT,
  HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
  TMP: root, TEMP: root, TMPDIR: root,
  npm_config_cache: join(root, "cache"),
  npm_config_pack_destination: root,
  PWEBM_TEST_PIPE_ID: crypto.randomUUID(),
};

function run(cmd: string[], expected = 0, cwd = root) {
  const result = Bun.spawnSync(cmd, { env, cwd, timeout: 60_000 });
  const stderr = result.stderr.toString();
  assert.equal(result.exitCode, expected, `${cmd.join(" ")}\n${stderr}`);
  return { stdout: result.stdout.toString(), stderr };
}

const bun = [process.execPath, cli];
try {
  console.log("Bun", Bun.version);
  for (const tool of ["ffmpeg", "ffprobe"]) {
    console.log(run([tool, "-version"]).stdout.split("\n")[0]);
  }
  assert.match(run(["ffmpeg", "-hide_banner", "-encoders"]).stdout, /\blibvpx-vp9\b/);

  const npm = windows ? ["cmd.exe", "/d", "/c", "npm.cmd"] : ["npm"];
  const archive = run(
    [...npm, "pack", "--ignore-scripts", "--silent"],
    0, join(import.meta.dir, ".."),
  ).stdout.trim();
  assert.match(archive, /^pwebm-[\w.-]+\.tgz$/);
  writeFileSync(join(root, "package.json"), "{}");
  run([...npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", archive]);

  if (windows) {
    // -i without a value never contacts a queue, even in older packages.
    // Refuse to send requests if the installed CLI ignores the test ID.
    const preflight = Bun.spawnSync([...bun, "-i"], {
      cwd: root,
      env: { ...env, PWEBM_TEST_PIPE_ID: "invalid" },
      timeout: 10_000,
    });
    assert.equal(preflight.exitCode, 1);
    assert.match(preflight.stderr.toString(), /Invalid PWEBM_TEST_PIPE_ID/);
  }

  const invalid = run([...bun, "-i", "missing input.mkv", "bad.webm"], 1);
  assert.match(invalid.stderr, /Error reading the input metadata/);
  run([
    "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
    "testsrc2=size=160x90:rate=12", "-t", "1", "-c:v", "ffv1", "input clip.mkv",
  ]);
  await checkListener("first output.webm");
  await checkListener("restarted output.webm");
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(windows ? "Windows packaged CLI checks passed" : "Unix packaged CLI checks passed");

function verifyVideo(file: string) {
  const probe = run([
    "ffprobe", "-v", "error", "-count_frames", "-show_entries",
    "stream=codec_name,nb_read_frames", "-of", "json", file,
  ]);
  assert.deepEqual(JSON.parse(probe.stdout).streams, [
    { codec_name: "vp9", nb_read_frames: "12" },
  ]);
}

function expectNoInstance(statusEnv: typeof env) {
  const result = Bun.spawnSync([...bun, "-status"], {
    cwd: root, env: statusEnv, timeout: 10_000,
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.toString(), "");
  assert.match(result.stderr.toString(), /^No current main instance running\r?\n$/);
}

async function checkListener(output: string) {
  // With -to, pwebm needn't probe duration. Hold the first FFmpeg read
  // until the status client has observed the queue, then serve both passes.
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch() {
      requested.resolve();
      await release.promise;
      return new Response(Bun.file(join(root, "input clip.mkv")));
    },
  });
  const main = Bun.spawn([...bun, "-i", server.url.href, "-to", "1", output], {
    cwd: root, env, stdout: "ignore", stderr: "pipe", timeout: 45_000,
  });
  const errors = main.stderr.text();
  try {
    await Promise.race([
      requested.promise,
      main.exited.then(async () => {
        throw new Error("No FFmpeg request: " + await errors);
      }),
    ]);
    const active = run([...bun, "-status"]);
    assert.deepEqual(JSON.parse(active.stdout), {
      stage: "FIRST-PASS", current: 1, total: 1, tries: 1,
    });
    const isolated = {
      ...env,
      TMPDIR: windows ? root : mkdtempSync(join(root, "other-")),
      PWEBM_TEST_PIPE_ID: crypto.randomUUID(),
    };
    expectNoInstance(isolated);

    const queued = "queued " + output;
    run([...bun, "-i", "input clip.mkv", queued]);
    assert.deepEqual(JSON.parse(run([...bun, "-status"]).stdout), {
      stage: "FIRST-PASS", current: 1, total: 2, tries: 1,
    });
    release.resolve();
    assert.equal(await main.exited, 0, await errors);
    assert.equal(await errors, "");
    expectNoInstance(env);
    verifyVideo(output);
    verifyVideo(queued);
  } finally {
    release.resolve();
    server.stop(true);
    await main.exited;
  }
}
