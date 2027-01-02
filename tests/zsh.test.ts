import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

describe.skipIf(process.platform === "win32" || !Bun.which("zsh"))("packaged zsh completion", () => {
  const repo = join(import.meta.dir, "..");
  let home: string;

  function run(cmd: string[], cwd = home) {
    const result = Bun.spawnSync(cmd, {
      cwd, timeout: 10_000,
      env: {
        PATH: home + ":" + process.env.PATH, HOME: home, TMPDIR: home,
        TERM: "dumb", LC_ALL: "C", npm_config_cache: join(home, "cache"),
      },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString();
  }

  beforeAll(() => {
    home = mkdtempSync("/tmp/pwebm zsh ");
    const archive = run(["npm", "pack", "--silent", "--ignore-scripts", "--pack-destination", home], repo).trim();
    run(["tar", "-xzf", archive]);
    symlinkSync("package/pwebm", join(home, "pwebm"));
    // Trap any attempt to run the CLI through its Bun shebang during completion.
    writeFileSync(join(home, "bun"), '#!/bin/sh\ntouch "$HOME/invoked"\nexit 1\n', { mode: 0o700 });
  }, 15_000);
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  function tab(line: string) {
    const output = run(["zsh", "-df", join(import.meta.dir, "tab.zsh"), "pwebm " + line]);
    expect(output).toContain("BUFFER=pwebm ");
    expect(existsSync(join(home, "invoked"))).toBe(false);
    return output;
  }

  test("completes a partial option without running pwebm", () => {
    const result = tab("--pro");
    expect(result).toContain("BUFFER=pwebm --progress-details");
    expect(result).toContain("Show codec and settings");
    expect(tab("-dea")).toContain("good or best");
    expect(tab("--ca")).toContain("one request by ID");
  });

  test("lists every help option and distinguishes pausing from cancellation", () => {
    const help = run([process.execPath, join(repo, "pwebm"), "--help"]);
    const matches = tab("-");
    const options = [...matches.matchAll(/^(-[\w:-]+(?: +-+[\w:-]+)*) +-- .+/gm)]
      .flatMap(([, flags]) => flags.split(/ +/));
    const documented = [...help.matchAll(/^  (-[\w:-]+(?:, -[\w:-]+)*)/gm)]
      .flatMap(([, flags]) => flags.split(", "));
    expect(options.sort()).toEqual(documented.sort());
    expect(matches).toMatch(/--pause-queue .*finish/i);
    expect(matches).toMatch(/--cancel .*one request/i);
  });

  test("offers only valid deadline and speed choices", () => {
    expect(tab("-deadline ")).toMatch(/best\s+good/);
    expect(tab("-i in.mkv -deadline good -deadline ")).toMatch(/best\s+good/);
    expect(tab("-cpu-used ")).toMatch(/0\s+1\s+2\s+3\s+4\s+5/);
  });

  test("quotes paths for repeated inputs, subtitles and the output, and filters directories", () => {
    for (const file of ["Second clip.mkv", "English subs.srt", "Final clip.webm", "Video.mkv"]) {
      writeFileSync(join(home, file), "");
    }
    mkdirSync(join(home, "Video files"));
    expect(tab('-ss 1 -i first.mkv -ss 2 -i "Sec'))
      .toContain('BUFFER=pwebm -ss 1 -i first.mkv -ss 2 -i "Second clip.mkv"');
    expect(tab("--subs-file first.srt --no-subs --subs-file Eng"))
      .toContain("BUFFER=pwebm --subs-file first.srt --no-subs --subs-file English\\ subs.srt");
    expect(tab("-i in.mkv Fin")).toContain("BUFFER=pwebm -i in.mkv Final\\ clip.webm");
    expect(tab("-i in.mkv out.webm Fin")).not.toContain("Final");
    expect(tab("--retry 2 Vid")).toContain("BUFFER=pwebm --retry 2 Video\\ files/");
    const retry = tab("--retry 2 Fin");
    expect(retry).not.toContain("Final");
    expect(retry).toContain("new filename");
    expect(tab("--video-path Vid")).toContain("BUFFER=pwebm --video-path Video\\ files/");
    expect(tab("--video-path Fin")).not.toContain("Final");
  });

  test("explains times, size, encoder and the two kinds of IDs without a queue", () => {
    expect(tab("-ss ")).toContain("HH:MM:SS");
    expect(tab("-i in.mkv -to ")).toContain("HH:MM:SS");
    expect(tab("-sl ")).toContain("MiB");
    expect(tab("-c:v ")).toContain("libvpx-vp9");
    expect(tab("--prioritize ")).toContain("--queue");
    expect(tab("--cancel ")).toContain("--queue");
    expect(tab("--show ")).toContain("--history");
    expect(tab("--retry ")).toContain("--history");
  });

  test("stops offering pwebm options when FFmpeg takes over", () => {
    for (const flag of ["-ep", "--extra-params"]) {
      expect(tab(`-i in.mkv out.webm ${flag} --pro`)).not.toContain("--progress-details");
      expect(tab(`-i in.mkv ${flag} -map 0:v --pro`)).not.toContain("--progress-details");
    }
  });

  test("keeps standalone commands, encodes and retry overrides separate", () => {
    expect(tab("--queue --pro")).not.toContain("--progress-details");
    expect(tab("--cancel 2 --pro")).not.toContain("--progress-details");
    expect(tab("-i in.mkv --pa")).not.toContain("--pause-queue");
    const retry = tab("--retry 2 -");
    expect(retry).toContain("--size-limit");
    expect(retry).toContain("-crf");
    expect(retry).not.toContain("--subs-file");
    expect(retry).not.toContain("--queue");
    expect(tab("--retry 2 -deadline b")).toContain("BUFFER=pwebm --retry 2 -deadline best");
  });
});
