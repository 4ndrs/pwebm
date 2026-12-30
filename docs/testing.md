# Testing pwebm

On Linux or macOS, install Bun and put `ffmpeg` and `ffprobe` on PATH.
The status test uses the Unix `mkfifo` utility.
The FFmpeg build needs the test source filter, FFV1, libvpx and libvpx-vp9.
CI uses Bun 1.5.0. Run these commands from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run tsc --noEmit
bun test
```

For a focused run, use `bun test tests/cli.test.ts -t "socket"`.
The [CLI tests](../tests/cli.test.ts) start a fresh process for each invocation.
They use a short private directory for HOME, TMPDIR and the working directory.
That keeps configuration, logs, sockets, pass files and output separate from
a running copy of pwebm. The suite skips Windows because TMPDIR cannot
isolate the shared named pipe there.

## What to check

- Invalid CLI arguments, malformed TOML and invalid config values should fail
  with diagnostics that identify the problem. Avoid pinning a dependency's
  full error text.
- A one-second generated clip should produce 12 frames of VP9 by default.
  FFprobe checks the output codec and frame count. A configured VP8 encoder
  should take effect, and a CLI override should win while keeping the
  configured output directory.
- With FFmpeg waiting for input on a private FIFO, enqueue another request.
  `-status` should immediately report request 1 of 2 in the same first pass
  and attempt. `-kill` should stop the queue with the second request pending.
  An output stop time should also work with a generated filename.
- Normal shutdown should leave no socket or error output. On Bun 1.5.0,
  the socket test reproduces the spurious cleanup error in pwebm 1.0.0.
- A size-limited WebM should retry and stay within the requested byte budget
  when possible. An unreachable limit must fail within 10 attempts and clean
  up the socket and pass log. A zero limit should bypass retries. Check that
  ordinary retries report a percentage and extreme overages show both sizes.
  A limit below one byte should read `less than 1 byte` in the warning.
- Failed or cancelled local WebM requests should leave the destination
  unchanged and remove temporary output. Verify that a successful retry
  replaces the previous file and that an input cannot replace itself.
- While the main instance waits on a FIFO, enqueue two requests from another
  directory. The last request reads the preceding WebM and writes to a relative
  video path. FFprobe verifies all three outputs in their expected directories.
- Queue a missing input, a bad filter and an unreachable size limit between
  two valid requests. Both valid outputs should play, the failures should be
  identified by position, and the main instance should exit with code 1.

## Before changing dependencies

Record the current Bun and FFmpeg versions and run the checks above. Change
one dependency at a time where possible. Review the manifest and lockfile
diff, then repeat the same checks. Add a failing example for any regression
before adapting application code. Keep type upgrades separate when practical.

Run `npm pack --dry-run` to inspect the published file list. For packaging
changes, install a local tarball in a disposable project and check the CLI
version and a synthetic encode. Consumers can resolve newer versions within
the dependency ranges than the repository lockfile selects.

## Remaining checks

Record the exact commit, platform and results in the PR. For queue changes,
check that `-status` reports progress as the queue advances between requests.
The suite covers processing order and output locations. Check subtitle
timing, extra stream mapping and Windows named pipes when
relevant. Use isolated sessions and synthetic inputs.
