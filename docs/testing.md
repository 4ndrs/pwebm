# Testing pwebm

On Linux or macOS, install Bun and put `ffmpeg` and `ffprobe` on PATH.
The status test uses the Unix `mkfifo` utility.
The FFmpeg build needs the test source filter, FFV1, MJPEG, libvpx,
libvpx-vp9, the sine filter, PCM s16le and libopus.
The subtitle timing tests run when the subtitles filter (libass) is available.
They also use the MPEG-4 video and mov_text encoders for MP4 fixtures.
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
a running copy of pwebm. The Unix suite skips Windows because it uses FIFOs
and TMPDIR alone cannot isolate a Windows named pipe.

## Zsh completion

Run `bun test tests/zsh.test.ts` with npm, tar and zsh installed. The tests
skip Windows and hosts without zsh. They pack the checkout, extract it under
a temporary home and use a symlink like a global installation. A clean
interactive zsh receives Tab through a pseudo-terminal. The test reads
the suggestions and edited line without submitting the command.

The option list must include every flag and alias in `pwebm --help`.
When adding an option, update [the completion](../completions/_pwebm)
and check whether it applies to a new encode, a retry or a standalone command.

## Queue recovery

Run `bun test tests/cli.test.ts -t recovery`. The tests use isolated FFprobe
and FFmpeg wrappers to hold local clips at known points. They kill only the
test process, start a fresh CLI and check the queue, history and media.
Coverage includes generated filenames, priority and pause, simultaneous
restore attempts, late IPC submissions, collisions, changed inputs, deliberate
stops, opt-outs and damaged or shared storage. The MKV cases check changed
symbolic links and targets. Isolated Bun preloads simulate missing hard-link
support before encoding and a directory sync failure after publication.
These checks do not simulate a physical power loss. The private fixture directory
also contains any staging files left by a forced exit.

For a manual check, use a temporary home, working directory and TMPDIR for
every command. Queue a short clip behind a long local encode, pause and
terminate just that test main instance with SIGKILL. Run `pwebm --recovery`
and check the interrupted and waiting names. Start `pwebm --restore-queue`,
verify the pause, resume from a second isolated shell and check both outputs.
Repeat inspection and verify there is no work left. Never point a test at a
personal queue.

## Encoding history

Run `bun test tests/cli.test.ts -t history`. These checks use fresh processes
and private homes to exercise results across queue exits, retries, cancellation,
privacy controls, retention and storage errors. The packaged CLI check also
reads back the mpv helper’s queued result after the main instance exits.

Run `bun test tests/cli.test.ts -t retry` for manual retries, including
cross-directory overrides, source changes, queue ordering, destination
collisions and opt-outs. The packaged CLI also retries a helper submission
to a new destination and verifies the video and linked history entry.

## mpv helper

Run `bun run build:helper` and `bun test tests/helper.test.ts` from the root.
CI rebuilds the script and checks for a clean diff. The binding tests run the
distributed script in a JavaScript VM with simulated mpv properties and timers.
They cover WebM and MKV arguments, marks, cropping, toggles, retries and queue
completion, including temporary feedback, timing and late replies.
The packaged CLI check loads the installed helper, submits its
arguments to a private queue and feeds both active and stopped queue responses back to it.

On macOS or Linux with JavaScript-enabled mpv, run
`PWEBM_TEST_MPV=1 bun tests/windows-packaged.ts` to test bridge discovery from
a copied helper. This starts headless players with isolated settings, checks
the no-queue case and verifies live progress without launching `-status`.
The CLI tests also cover persistent subscriptions through queue changes,
cancellation and a WebM retry.

For a real player check, use a temporary home, working directory and TMPDIR
on Linux or macOS. Put only PureMPV and the candidate `pwebm-helper.js` in
a private mpv configuration. Point the helper at the candidate CLI and create
its video directory. Never load a second helper or use your regular queue.

1. Open a synthetic clip with audio. Mark one second with Ctrl+E and select
   a crop with C. Press Ctrl+O and Ctrl+Shift+O.
2. Check both outputs with FFprobe. Verify dimensions, duration, VP9 in the
   WebM and H.264 with copied audio in the MKV. This requires libx264.
3. With a subtitled clip, toggle Ctrl+V and check the WebM. Toggle Ctrl+S
   during a longer encode and check that progress appears and disappears.
4. Queue another request. Toggle Ctrl+Shift+S to check the waiting count.
   Resize mpv, seek and change the volume. The panel should stay in the same
   corner without replacing normal messages. It should disappear at queue
   exit and stay hidden if you turned it off while a reply was pending.
5. Drag the panel to the middle. Release near an edge and then near a corner
   to check the short snap. Resize the window and toggle details. The panel
   should stay visible and draggable. Hide it during a drag with Ctrl+S.
   Check that window dragging works outside the panel and in its former
   position while hidden. Show it again and verify it kept its placement.
   Check playback smoothness separately on real hardware.
6. Drag the panel to the top center. Tap Ctrl+V repeatedly while resizing.
   Check both overlays stay the same size in windowed and fullscreen playback.
   Shrink the window until they need to scale down, then enlarge it again.
   Check the drag area still matches the panel. The latest setting should
   settle clear of the panel, stay still, then
   slide up without crossing the panel. Drag the video through the message
   and check that the panel stays put. Repeat with `feedbackMotion=no` and
   check that messages appear and disappear without sliding.
7. Let a monitored queue finish and check for **Ended**. In the private
   configuration, try a missing executable and enable monitoring to check
   for **Unavailable**. Neither message should report encoding success.

## Windows packaged CLI

From the repository root on Windows, with Bun 1.5.0, Node.js and npm,
FFmpeg and FFprobe on PATH, run the following command in PowerShell.

```powershell
bun tests/windows-packaged.ts
```

The check needs npm registry access, loopback HTTP, testsrc2, FFV1 and
libvpx-vp9. CI verifies the SHA-256 of the FFmpeg 8.1.1 Essentials archive
before extracting it. The script packs the checkout with npm, installs the
tarball with lifecycle scripts disabled and runs its entry point with Bun.
It uses a disposable home, settings, cache, working directory and temporary
files under a path containing spaces. Each run sets a random
`PWEBM_TEST_PIPE_ID` for its children. Leave it unset for normal use.
The check rejects packages that ignore the test ID before sending requests.

A missing input must fail. A loopback server holds the first pass open
until another CLI invocation checks status and queues a local synthetic
clip. A different pipe must see no queue. Both outputs must contain 12
VP9 frames, the main instance must exit cleanly and status must fail
afterward. The check repeats on the same pipe to verify listener restart.
CI requires the Windows completion message. Running this script on macOS
or Linux exercises the same scenario with private Unix sockets only.
It does not cover Windows shell shims, cancellation or the full Unix suite.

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
- Use `--queue` in the private environment to check stable IDs. Move a
  waiting clip next, pause the queue and finish or cancel the active request.
  Check `-status` for `IDLE` between requests. Resume and confirm the next
  position and total. Also cancel a request blocked in FFprobe without
  `-to` and verify the next request can still run.
- A finite Matroska input without duration and an MJPEG stream without start
  time or duration should encode successfully. A private FFmpeg wrapper
  holds the first request after reporting progress so the test can verify
  that live status omits the percentage. An oversized request should preserve
  the destination and allow the next request to run.
- With a positive WebM limit, devices and pipes should fail before encoding,
  even with a known duration or an output stop time. A zero limit allows
  direct output. With unknown duration, capped `file:` output still requires
  a stop time. A plain local path works without one.
- Redirect FFmpeg progress with `-ep -progress /dev/null` for a known-duration
  clip and a local `file:` destination. A successful retry should produce a
  playable file within the limit. An impossible limit should preserve the
  previous file, remove temporary output and allow later requests to run.
- Normal shutdown should leave no socket or error output. On Bun 1.5.0,
  the socket test reproduces the spurious cleanup error in pwebm 1.0.0.
- A size-limited WebM should retry and stay within the requested byte budget
  when possible. An unreachable limit must fail within 10 attempts and clean
  up the socket and pass logs. A zero limit should bypass retries. Check that
  ordinary retries report a percentage and extreme overages show both sizes.
  A limit below one byte should read `less than 1 byte` in the warning.
- With two seconds of 160×90 video and 128 kbit/s CBR Opus, a 0.05 MiB
  limit should succeed in at most five attempts. The original policy exhausted
  ten on this fixture. Check decoded frames and final bytes for implicit and
  overridden rates, VBR silence and two mapped copies of an Opus track.
  Disabled and unmapped audio should keep the silent retry target. Verify
  that an unlabeled audio filter can still produce Opus with `-an` and that
  `-b:v:0 0` cannot override the calculated retry target. With audio first,
  check that retries leave no pass logs or temporary directories and preserve
  an unrelated `pwebm2pass-0.log` in the same temporary directory.
- Limits of 0.02 MiB, 32,400 bytes and 33,000 bytes should fail before
  retrying and preserve the previous output. Each of the 101 Opus packets
  contains 320 bytes and needs at least seven bytes of WebM framing,
  including a two-byte EBML size field. The audio blocks alone need
  33,027 bytes.
- A private FFmpeg wrapper reports an early stop with only
  1.2 seconds of audio. The next oversized encode includes the full track,
  and the following retry should account for those additional bytes.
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
