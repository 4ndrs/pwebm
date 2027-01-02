import assert from "node:assert/strict";
import { accessSync, constants, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadHelper } from "./mpv";

const windows = process.platform === "win32";
const root = mkdtempSync(join(windows ? tmpdir() : "/tmp", "pwebm checks "));
const cli = join(root, "node_modules", "pwebm", "pwebm");
const helperScript = join(root, "node_modules", "pwebm", "pwebm-helper.js");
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

  assert.deepEqual(readFileSync(helperScript), readFileSync(join(import.meta.dir, "..", "pwebm-helper.js")));

  const bridge = run([...bun, "--mpv-bridge"]).stdout.trim();
  if (windows) assert.equal(bridge, "");
  else {
    assert.equal(bridge, join(realpathSync(root), "node_modules", "pwebm", "pwebm-bridge.run"));
    accessSync(bridge, constants.X_OK);
  }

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
  if (!windows && process.env.PWEBM_TEST_MPV === "1") checkPlayer(false);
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
  return { stdout: result.stdout.toString(), status: result.exitCode, stderr: result.stderr.toString() };
}

// Exercise a copied helper against the installed package in a path with spaces.
// No user scripts, GUI, live queue or existing IPC server are involved.
function checkPlayer(active: boolean) {
  const script = join(root, "pwebm-helper.js");
  const wrapper = join(root, "probe");
  writeFileSync(wrapper, '#!/bin/sh\necho "$1" >> calls\nexec "' + cli + '" "$@"\n', { mode: 0o700 });
  writeFileSync(join(root, "calls"), "");
  writeFileSync(script, readFileSync(helperScript, "utf8") + `
mp.register_script_message("pwebm-status", function (id, event, line) {
  receiveStatus(id, event, line);
  if (event === "snapshot" && overlay.data.indexOf("Pass 1 of 2") >= 0) mp.commandv("quit", 0);
  if (event === "ended") mp.commandv("quit", 3);
});
setTimeout(function () { mp.commandv("quit", 2); }, 8000);
`);
  run(["mpv", "--no-config", "--load-scripts=no", "--idle=yes", "--vo=null", "--ao=null",
    "--script=" + script, "--script-opts=pwebm-helper-showEncodingStatus=yes,pwebm-helper-executable=" + wrapper],
    active ? 0 : 3);
  assert.equal(readFileSync(join(root, "calls"), "utf8"), "--mpv-bridge\n");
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
  const main = Bun.spawn([...bun, "--progress-details", "-i", server.url.href, "-to", "1", output], {
    cwd: root, env, stdout: "pipe", stderr: "pipe", timeout: 45_000,
  });
  const progress = main.stdout.text();
  const errors = main.stderr.text();
  try {
    await Promise.race([
      requested.promise,
      main.exited.then(async () => {
        throw new Error("No FFmpeg request: " + await errors);
      }),
    ]);
    if (!windows && process.env.PWEBM_TEST_MPV === "1") checkPlayer(true);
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
    // Route the installed helper's shortcuts to this isolated CLI, never to PATH.
    const helper = loadHelper(
      helperScript,
      { params1: `"${queued}"`, showEncodingStatus: true },
      "input clip.mkv",
      {
        timestamps: { start: null, end: null },
        cropbox: { w: null, h: null, x: null, y: null },
      },
    );
    helper.press("ctrl+o");
    assert.deepEqual(helper.calls[0].args, ["pwebm", "-i", "input clip.mkv", queued]);
    run([...bun, ...helper.calls[0].args.slice(1)]);
    run([...bun, "--pause-queue"]);
    run([...bun, "-i", "input clip.mkv", "remove.webm"]);
    const list = run([...bun, "--queue"]).stdout.trim().split(/\r?\n/);
    assert.deepEqual(list, [
      "Queue paused", "#1  encoding  " + output + " [0 – 1]",
      "#2  waiting   " + queued, "#3  waiting   remove.webm",
    ]);
    run([...bun, "--cancel", "3"]);
    run([...bun, "--prioritize", "2"]);
    run([...bun, "--resume-queue"]);
    const status = run([...bun, "-status"]);
    helper.tick(status.stdout);
    assert.deepEqual(helper.calls[1].args, ["pwebm", "-status"]);
    assert.match(helper.overlays.at(-1)!, /1 \/ 2/);
    assert.match(helper.overlays.at(-1)!, /Pass 1 of 2/);
    assert.deepEqual(JSON.parse(status.stdout), {
      stage: "FIRST-PASS", current: 1, total: 2, tries: 1,
    });
    helper.press("ctrl+shift+s");
    const detail = helper.calls.at(-1)!.args;
    assert.deepEqual(detail, ["pwebm", "--mpv-queue"]);
    helper.respond(run([...bun, ...detail.slice(1)]).stdout);
    assert.match(helper.overlays.at(-1)!, /Pass 1 of 2/);
    assert.match(helper.overlays.at(-1)!, /1 waiting/);
    assert.match(helper.overlays.at(-1)!, /NEXT/);
    assert.doesNotMatch(helper.overlays.at(-1)!, /[0-9]+%/);
    helper.press("ESC");
    release.resolve();
    assert.equal(await main.exited, 0, await errors);
    assert.equal(await errors, "");
    const stopped = expectNoInstance(env);
    helper.tick(stopped.stdout, stopped.status, stopped.stderr);
    assert.equal(helper.overlays.at(-1), "");
    assert.match(helper.feedback.at(-1)!, /Encoding queue[\s\S]*}Ended$/);
    verifyVideo(output);
    verifyVideo(queued);
    const history = run([...bun, "--history"]).stdout.trim().split(/\r?\n/);
    assert.ok(history[0].includes("completed  " + queued + "  "));
    assert.ok(history[1].includes("completed  " + output + "  "));
    assert.ok(history[2].includes("cancelled  remove.webm"));
    assert.ok(history.at(-1)!.includes("failed  bad.webm"));
    const id = /^#(\d+)/.exec(history[0])![1];
    const retry = "retry " + queued;
    run([...bun, "--retry", id, "--size-limit", "1", retry]);
    verifyVideo(retry);
    assert.ok(run([...bun, "--show", String(Number(id) + 1)]).stdout.includes("Retry of  #" + id));
    const lines = await progress;
    assert.doesNotMatch(lines, /\x1b|━/);
    assert.match(lines, /Encoding 1 of 2: Processing the first pass\r?\n/);
    assert.match(lines, /Encoding 2 of 2: 100%\r?\n$/);
  } finally {
    release.resolve();
    server.stop(true);
    await main.exited;
  }
}
