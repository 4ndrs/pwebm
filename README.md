# pwebm

Encode size-limited WebM clips with FFmpeg. pwebm queues requests so you can select the next clip while the current one encodes.

## Installation

Install [Bun](https://bun.sh/). It runs pwebm’s [TypeScript source](./src/main.ts) directly, so you don’t need to build the CLI.

Make sure `ffmpeg` and `ffprobe` are on your `PATH`. The default VP9 encoder requires an FFmpeg build with `libvpx-vp9`.

Install the published package from npm and encode a clip in the current directory.

```bash
bun install -g pwebm
pwebm -i input.mkv clip.webm
```

### Install from GitHub

To try unreleased changes, install the latest commit on `main`.

```bash
bun install -g git+https://github.com/4ndrs/pwebm.git
```

To get new commits later, update the Git installation.

```bash
bun update -g pwebm
```

### Zsh completion

After `bun install -g pwebm` or `npm install -g pwebm`, put the following
in `~/.zshrc` after setting up your `PATH`. Zsh follows the executable's
symlink to find the completion bundled with the active installation.

```zsh
if (( $+commands[pwebm] )); then
  fpath=("${commands[pwebm]:A:h}/completions" $fpath)
fi
autoload -Uz compinit
compinit
```

If your shell framework already runs `compinit`, put the `if` block before
the framework loads and skip the last two lines. Open a new shell and press
Tab after `pwebm --` to browse commands or after `pwebm -deadline ` to
choose `good` or `best`. Completion runs locally without invoking pwebm.
For IDs, check `pwebm --queue` or `pwebm --history`. After `-ep` or
`--extra-params`, the remaining arguments belong to FFmpeg.

## From mpv

Starting with 1.3.0, pwebm includes an optional mpv helper. Install
[PureMPV](https://github.com/4ndrs/PureMPV#installation) and
[set up the helper](mpv/README.md#installation) in a JavaScript-enabled mpv.
It uses the same pwebm executable and queue as the terminal.

Press **Ctrl+E** at the start and end of the clip. To crop, press **C** at
two opposite corners. Press **Ctrl+O** to queue a WebM or **Ctrl+Shift+O**
for an MKV. You can keep watching while pwebm encodes.

![Selecting a crop in PureMPV and queuing a WebM with Ctrl+O](docs/media/mpv-crop.webp)

With pwebm 1.4.0 or later, press **Ctrl+S** during an encode to show the
[draggable progress panel](mpv/README.md#queue-overlay).
Starting with 1.5.0, a capsule briefly shows the new setting when you
toggle progress or press **Ctrl+V** to toggle subtitle burning.

If you already use the [standalone helper](https://github.com/4ndrs/pwebm-helper),
keep your configuration and [replace the existing script](mpv/README.md#installation).
Load only one copy.

## Usage

[Usage Preview](https://github.com/user-attachments/assets/1800f80c-db37-4fd4-9652-3e68aeb645d5)

Put `-ss` and `-to` before `-i` to seek within that input, or after the last input to seek in the output. You can specify multiple inputs and one output file.

If you omit the output file, pwebm generates a name from the Unix timestamp in milliseconds and three random digits, such as `1741140729397902.webm`. The destination directory must already exist. Choose a new output name to keep a previous encode.

| Argument | What it does |
| --- | --- |
| `-h`, `--help` | Show help and exit. |
| `-v`, `--version` | Show the version and exit. |
| `-kill` | Stop the active encode and discard pending requests. |
| `--mpv-bridge` | Print the bundled bridge path for the [mpv helper](mpv/README.md#installation), or nothing when unavailable. |
| `-status` | Print the [queue status](#queue-status) as JSON and exit. |
| `--recovery` | [Inspect unfinished requests](#recover-an-interrupted-queue) after an unexpected exit. |
| `--restore-queue` | Restart the eligible requests in order. |
| `--discard-recovery` | Forget all unfinished requests, keeping media and history. |
| `--history` | List [encoding history](#encoding-history), newest first. |
| `--show ID` | Inspect a saved result by history ID. |
| `--retry ID` | [Queue a saved request again](#retry-an-encode), optionally changing settings or the output name. |
| `--no-retry` | Keep the result without saving retry or recovery settings. |
| `--clear-history` | Clear results and retry settings. Media files are unaffected. |
| `--no-history` | Skip history and recovery for this request. |
| `--queue` | [List active and waiting requests](#manage-the-queue) and their IDs. |
| `--cancel ID` | Stop one active request or remove one waiting request. |
| `--prioritize ID` | Move a waiting request to the front of the line. |
| `--pause-queue` | Let the current request finish and hold waiting requests. |
| `--resume-queue` | Continue processing a paused queue. |
| `-i` | Specify an input file. |
| `-ss` | Set the start time. |
| `-to` | Set the stop time. |
| `-c:v` | Choose the video encoder. Defaults to `libvpx-vp9`. |
| `-crf` | Set the constant rate factor. Defaults to `24`. |
| `-vf` | Pass video filters to FFmpeg. |
| `-deadline` | Choose `good` (default) or `best` for libvpx. |
| `-cpu-used` | Set the libvpx speed from `0` (default) to `5`. Higher values favor speed over quality. |
| `-subs` | Burn subtitles from the first input into a WebM. |
| `--subs-file <path>` | Burn subtitles from an external file into a WebM. |
| `--no-subs` | Disable automatic subtitle burning for this request. |
| `-sl`, `--size-limit` | Set the [WebM size limit](#webm-size-limits) in MiB. Defaults to `4`. Use `0` to disable it. |
| `--video-path` | Set the directory for generated filenames. Defaults to `~/Movies/pwebm/` on macOS and `~/Videos/pwebm/` elsewhere. An explicit output path takes precedence. |
| `--progress-details` | Show the codec and encoding settings above [terminal progress](#terminal-progress). |
| `--no-log-file` | Skip [file logging](#logging) for this process. Exclude this request from history and recovery. |
| `-ep`, `--extra-params` | Pass all remaining arguments directly to FFmpeg. Put this option last. Extra arguments can override defaults. |

### Codecs and subtitles

Use `-c:v libvpx` for VP8 or `-c:v libvpx-vp9` for VP9. Both produce WebM with a size limit. Other encoders use a single pass and default to MKV with the other streams copied. The WebM size limit does not apply to those encodes.

If you set `subs = true` in your configuration, use `--no-subs` to skip subtitles for one request. The last of `-subs`, `--subs-file` and `--no-subs` wins. Later requests still use the configured default.

Both `-subs` and `--subs-file` require FFmpeg with the `subtitles` filter (libass).

For a single input, use the original video's timestamps in external subtitle files. Whether you put `-ss` before or after `-i`, a cue already active at the cut appears immediately and later cues keep their original timing relative to the cut. If you use both, the output seek starts from the input seek point. For example, `-ss 2 -i input.mkv -ss 1` starts at source time 3 seconds.

If you pass `-copyts` through `--extra-params`, FFmpeg preserves source timestamps and pwebm skips its input seek adjustment. A later `-nocopyts` restores the default behavior.

For exact cue boundaries, pwebm uses the source time base and start time from FFprobe. With an output `-to`, pwebm only makes this extra check for regular local files. When timing metadata is unavailable, input seeking can shift a cue boundary by a frame.

With multiple inputs, use output seeking for subtitles. pwebm only compensates for input seeking with a single input. Custom filters that change timestamps, such as `setpts`, can shift cues because `-vf` runs before subtitle rendering.

Relative subtitle paths start in the directory where you submitted the request, even when queued. If the file is unreadable, that request fails and the queue continues.

### WebM size limits

The `--size-limit` option sets the maximum WebM size in MiB. Use `0` to disable the limit. If the first encode is too large and the duration is known, pwebm retries with a target bitrate and logs each retry.

The initial encode honors video bitrate options in `--extra-params`. On a capped retry, pwebm puts its calculated `-b:v` last on both passes, so it takes precedence over options such as `-b:v:0`. Audio options and stream selection stay unchanged.

The first retry reserves space for the audio packets FFprobe finds in the oversized WebM. This accounts for the tracks FFmpeg actually wrote, including copied tracks, variable-rate audio and audio from unlabeled filter outputs. For example, 4 MiB over 60 seconds allows about 559 kbit/s total. Audio averaging 128 kbit/s leaves about 431 kbit/s for video before container overhead. Silent clips keep the full video budget.

If FFmpeg stops early or the probe reaches its packet cap, pwebm reserves only the audio bytes it observed. After an early stop, pwebm checks the next oversized attempt for additional audio and lowers the video target if needed. If a probe fails, retries continue without a new audio estimate. These estimates can require more retries. Each retry keeps your audio settings and checks the whole output against the limit.

If the observed audio packets and their minimum WebM block headers leave no usable video bitrate, pwebm stops and suggests lowering the audio bitrate or raising the limit.

When the duration is unknown, pwebm reports the active pass without a progress percentage. If the first encode exceeds the limit, the request fails because pwebm cannot calculate a retry bitrate. Set an output stop time after the inputs (for example, `pwebm -i input.mkv -to 10 clip.webm`) to give pwebm a duration for retries.

Warnings show how far the output exceeds the limit as a percentage. At 1,000% over the limit or more, pwebm shows the observed size and the limit in readable units, such as `Output reached 12.7 KiB, exceeding a limit of 524.3 B (CRF 24)`.

pwebm allows up to 10 attempts per request, including the initial encode. It stops earlier if the next bitrate would be invalid or unchanged. If the WebM still exceeds the limit, the request fails. Try a higher limit or a shorter clip.

For regular local WebM files, pwebm writes each attempt in a temporary directory next to the destination. It checks the completed file against the limit even if FFmpeg progress is redirected. A successful encode replaces the destination. A failed or cancelled encode leaves an existing file intact. This requires write access to the directory and space for both files. A forced process kill or power loss can leave a hidden `.pwebm-*` directory.

With a positive limit and a known duration, a local `file:` destination gets the same protection. For example, `pwebm -i input.mkv -sl 2 file:clip.webm` checks the completed file against 2 MiB. If the duration is unknown, use a plain path such as `clip.webm` or supply an output stop time after the inputs with `-to`.

Pipes, devices and other FFmpeg protocols require direct output. pwebm rejects them before encoding when a WebM limit is enabled, even with `-to`. Use `--size-limit 0` for direct output. Unlimited `file:` destinations also write directly. For single-pass encodes, pwebm stages retries, restored jobs and new outputs saved for recovery. Other single-pass encodes write directly, including ordinary requests to overwrite existing files. Direct writes cannot be rolled back on failure.

### Examples

```bash
# Save a silent WebM with a generated name in the default directory
pwebm -i input.mkv

# Seek within the input and write to a specific file
pwebm -ss 00:00:02.268 -to 00:00:10.310 -i input.mkv segment.webm

# Burn embedded subtitles while seeking in the input
pwebm -ss 00:00:02.268 -to 00:00:10.310 -i input.mkv -subs subtitled.webm

# Burn an external subtitle file using the original video's timestamps
pwebm -i input.mkv -ss 1 -to 4 --subs-file "English captions.srt" clip.webm

# Skip configured subtitles for this clip
pwebm -i input.mkv --no-subs plain.webm

# Include Opus audio within a 6 MiB budget
pwebm -i input.mkv --size-limit 6 audio.webm --extra-params -c:a libopus -b:a 128k

# Encode H.264 video in MKV and copy the other streams
pwebm -i input.mkv -c:v libx264 output.mkv
```

## Terminal progress

Starting with 1.5.0, the main terminal shows the request number and queue total, output filename, pass and elapsed time. The bar measures the current pass. If the percentage is unknown, the pass name stays visible. Narrow terminals omit some fields.

Use `--progress-details` to add a settings line for a request, or set `progressDetails = true` in the configuration file.

```sh
pwebm --progress-details -i input.mkv --size-limit 6 clip.webm
pwebm --progress-details -i input.mkv -c:v libx264 clip.mkv
```

An amber ↻ marks a size retry. A ✓ appears only after success, with the final size for regular files and elapsed time when space permits. Failures appear in red and the queue continues. Results stay in scrollback.

Set `NO_COLOR` to disable color. Redirected output and `TERM=dumb` use plain text lines. For scripts, use `-status` to read JSON.

## Manage the queue

The first instance processes requests one at a time in submission order by default. Later invocations exit successfully as soon as the queue accepts their requests. Each request resolves relative paths, including `--video-path`, from the directory where you submitted it.

Run `pwebm --queue` in another terminal. For example, two episodes and a short clip might look like this.

```text
#1  encoding  episode-01.mkv
#2  waiting   episode-02.mkv
#3  waiting   clip.webm [12 – 20]
```

Use `pwebm --prioritize 3` to encode the clip as soon as the current episode finishes. The other waiting requests keep their relative order. For generated outputs the list shows the first input name. IDs stay with each request until it leaves the queue and restart at 1 in a new main instance. Check the list again before acting on an old ID.

- `pwebm --pause-queue` lets the active request finish all passes and retries. New requests can still join. Run `pwebm --resume-queue` to continue. An empty queue exits even when paused.
- `pwebm --cancel 2` removes just that request. Cancelling an active encode stops FFmpeg. Staged outputs preserve an existing destination. Direct outputs, including ordinary MKVs written over existing files, can be left incomplete. Use `pwebm -kill` to stop the whole queue.
- Controls apply immediately to the running instance. Check dependencies before cancelling or reordering. If one request reads another’s output, keep the producer first.

## Recover an interrupted queue

After a crash, forced exit or power loss, wait until the live queue has stopped.
Run `pwebm --recovery` to see which clips were interrupted, waiting or blocked.
Nothing restarts automatically. Starting an unrelated encode leaves unfinished
requests saved.

- Run `pwebm --restore-queue` to restart eligible clips from the beginning,
  using the same output names and queue order, including priority changes.
  A paused queue stays paused. Run `pwebm --resume-queue` in another terminal.
- Run `pwebm --discard-recovery` to forget **all** unfinished work.
  This leaves media, history and diagnostic logs alone.
- `--cancel` removes the selected job from recovery. `-kill`, Ctrl+C, SIGTERM and
  SIGHUP deliberately stop the live queue and forget its jobs.

pwebm rechecks inputs, external subtitles and destinations. **Restored jobs
never overwrite files.** They publish through a hard link on the destination
filesystem. Missing or changed inputs, changed output directories, existing
files and duplicate destinations can block individual requests. Restore skips
blocked jobs and keeps the reason available until you discard recovery. It exits
with an error if nothing can restart. Submit a replacement manually if needed.

For saved jobs, pwebm syncs a completed staged file before publishing it,
then syncs the destination directory where supported. For direct writes to
existing regular files it syncs the file and directory after encoding.
Windows skips directory sync. Power-loss protection depends on the platform,
filesystem and storage hardware.

A crash or sync failure during publication can leave a completed file without
a history entry. Check the destination before resubmitting. pwebm treats
uncertain publication as blocked even if the output has since moved. A forced
exit can leave temporary `.pwebm-*` directories or two-pass logs. Recovery
never reuses or removes them.

### Recovery storage and privacy

Recovery is on by default for eligible CLI and mpv requests. It uses the
[same settings and local-file restrictions as manual retry](#retry-an-encode).
Inputs and the output directory must already exist when you submit the job.
Streams, arbitrary filters and unsupported extra arguments are excluded.
Eligible new single-pass outputs are staged beside their destinations so a
crash leaves the intended name available. These jobs, manual retries and
restored jobs require hard links. Before encoding, pwebm tests hard links in
a private staging directory. If the check fails, choose another destination
on a filesystem that supports hard links. The queue continues with later
jobs. A restored request stays blocked for inspection.

pwebm still checks for a collision when publishing. For an ordinary saved
single-pass job that would overwrite an existing file, pwebm rechecks that
file before starting FFmpeg. If the destination is a symbolic link, both the
link and its target must exist and remain unchanged while the request waits.

pwebm saves absolute paths, file metadata, encoding settings and queue state in
`~/.config/pwebm/recovery.sqlite`. This file is unencrypted. On Unix it must be
a regular file owned by you with no access for other users. pwebm rejects
multiple hard links to the database. Only one main instance can own the
recovery store, even with separate temporary directories or privacy opt-outs.
If initial storage fails for other reasons, ordinary encoding continues
with a warning. If a later change cannot be saved safely,
pwebm can refuse a queue command or stop before publishing. Check the store
and its permissions before trying again.

Set `saveQueue = false` to stop saving new requests. `--no-retry`,
`saveRetry = false`, `--no-history`, `historyLimit = 0` and `--no-log-file`
also disable recovery wherever they disable retry storage. Starting a queue
with `--no-log-file` disables recovery for the whole queue. Existing recovery
records survive configuration changes and `--clear-history`. Use
`--discard-recovery` to delete them.

## Queue status

Run `pwebm -status` from another terminal to print one JSON snapshot to stdout. This example shows the first of two requests on its first attempt.

```json
{
  "stage": "FIRST-PASS",
  "tries": 1,
  "total": 2,
  "current": 1
}
```

During encoding, `current` is the position in execution order starting at 1. Use the ID from `--queue` for controls. `total` counts started requests (including completed, failed or cancelled encodes) plus waiting requests. It updates immediately when requests join or a waiting request is removed. While paused between requests, `-status` returns `IDLE`.

| `stage` | Fields besides `stage` |
| --- | --- |
| `IDLE` | None. The instance has no pass progress to report yet. |
| `SINGLE-PASS` | `current`, `total`, optional `percentage` |
| `FIRST-PASS` | `current`, `total`, `tries` |
| `SECOND-PASS` | `current`, `total`, `tries`, optional `percentage` |

For `FIRST-PASS` and `SECOND-PASS`, read `tries` as the current attempt number. Both passes share that number. Each retry increases it by one, and the next WebM request starts at 1 again.

For example, halfway through the second pass of the first retry, the same request could report this snapshot.

```json
{
  "stage": "SECOND-PASS",
  "tries": 2,
  "percentage": 50,
  "total": 2,
  "current": 1
}
```

`percentage` describes the current pass. Single-pass and second-pass progress start at 0 when
the duration is known and reach 100 only after FFmpeg succeeds. With only
an end mark, progress runs from the beginning to that mark. With only a start
mark, pwebm subtracts it from the duration reported by FFprobe. Without a
known end, live status omits the percentage.

For single-pass clips starting partway through a file with output seeking,
FFmpeg 6 and later supply the output video's own timestamps. Older versions
and custom `-progress` or `-stats_mux_pre` options use the general progress
report, which can run ahead when audio is copied.

If no main instance is running, `pwebm -status` exits with code 1 and prints no JSON. Scripts should check the exit code before parsing stdout.

If a probe, FFmpeg pass or size check fails, the main instance reports the request number and continues with the next request. It exits with code 1 after the queue drains if any request failed. Use `pwebm -kill` to stop the whole queue.

## Encoding history

Run `pwebm --history` after a batch finishes or while another clip encodes.
Results include clips submitted from mpv. For example, after a failed encode
and a successful one, plain output looks like this

```text
#42  completed  opening.webm  3.92 MiB  12.51 s  2027-01-01 10:02:14
#41  failed  ending.webm  8.30 s  2027-01-01 10:02:01
```

In a terminal, the list fits the available width. Narrow windows shorten names and hide some columns. Run `pwebm --show 41` for the failure reason, input and output ranges when
specified, requested WebM limit and number of attempts. Elapsed time excludes
waiting. A two-pass encode counts as one attempt. Automatic size retries share
the same entry. Sizes are measured only for completed regular files.
A cancelled request may have zero attempts. Abrupt crashes can leave no result.

History IDs persist across sessions. Use the separate IDs from `--queue` to
control live requests. `pwebm --clear-history` deletes all saved entries,
leaving files, logs and live requests alone. Requests that finish later can
still add new entries.

pwebm keeps the newest 100 results in `~/.config/pwebm/history.sqlite`.
Set `historyLimit` in the [configuration file](#configuration-file) before
starting the queue. Values from 1 to 10000 trim history on the next recorded
result. Zero stops recording and keeps existing entries.

History shows completion times in your current local time zone. The summary includes local output filenames. URLs and names containing `?` or `#` appear as `stream`. It omits
directories, input names, raw arguments and FFmpeg diagnostics. Use
`--no-history` for one request. The separate [diagnostic log](#logging)
can still contain those details. `--no-log-file` skips history for the
submitting request and, when used to start the main instance, for its entire
queue. If saving fails, pwebm warns and continues encoding.

## Retry an encode

If a clip missed its size target, run `pwebm --show 41` with its history ID.
When retry settings are available, you can submit the same clip with a larger
budget. For example, these are three ways to retry entry 41.

```sh
pwebm --retry 41
pwebm --retry 41 --size-limit 6
pwebm --retry 41 -crf 30 another.webm
```

Each command adds a new request to the end of the queue. Its history entry
links back to the earlier result. Automatic size adjustments still count as
attempts within one request. You can override `--size-limit` (`-sl`), `-crf`,
`-cpu-used` and `-deadline`. The original paths work from another directory.
A new output filename is relative to where you run the retry.

**Retries never replace an existing file.** Supply another name if the original
output exists. Retries stage the output beside its destination and require a
filesystem that supports hard links. Choose a single-file output with a
`.webm`, `.mkv`, `.mp4`, `.mov` or `.avi` extension. Use a drive-qualified
local path or a relative path on Windows. pwebm checks the source files and external
subtitles when you submit and when encoding starts. A missing file or a change
to its identity, size or timestamps can prevent a retry.

**Privacy.** By default, eligible requests from the CLI and mpv save absolute
local paths, file metadata and validated encoding settings in a separate table
in the same local history database. This includes seek ranges, numeric crop,
subtitles, encoder settings and supported stream maps and audio options.
pwebm never runs a command copied from a log. The database is unencrypted.
On Unix, saving and reading retry settings requires a regular history file
owned by the current user with no group or other permissions.
Use `--no-retry` for a single request or `saveRetry = false` in the config
before starting the queue to keep only summaries. Disabling history also skips
retry storage. Existing settings expire with their history entries or when
you run `--clear-history`. Diagnostic logs are separate.

Older entries, missing sources, streams, protocol URLs, paths containing `?`
or `#`, arbitrary filters and unsupported `--extra-params` can leave only a
summary. In that case, submit a new encode manually. For example, a numeric
`-map 0:a:0` and `-c:a libopus -b:a 128k` are supported. Free-form metadata
and filter graphs are excluded.

## Logging

By default, pwebm appends diagnostic messages and FFmpeg arguments to `~/.config/pwebm/pwebm.log`. You can follow the log with `tail -f`. Arrange log rotation separately if needed.

Use `--no-log-file` to skip file logging for one invocation and disable history and recovery for that request. Terminal progress and errors stay visible.

```bash
pwebm --no-log-file -i input.mkv clip.webm
```

The main instance controls logging for the encodes it runs. For a later invocation, the flag suppresses the submitting process’s log and the request’s history and recovery entries. The main instance can still log the encode. To disable file logging across invocations, set `noLogFile = true` in the configuration file before starting the queue.

## Configuration file

Set defaults in `~/.config/pwebm/config.toml`. Command-line options override the corresponding defaults.

| Key | CLI option |
| --- | --- |
| `encoder` | `-c:v` |
| `crf` | `-crf` |
| `deadline` | `-deadline` |
| `cpuUsed` | `-cpu-used` |
| `subs` | `-subs`, `--no-subs` |
| `sizeLimit` | `--size-limit` |
| `videoPath` | `--video-path` |
| `progressDetails` | `--progress-details` |
| `saveQueue` | Save eligible unfinished requests for explicit recovery. Default `true`. |
| `saveRetry` | `--no-retry` disables saving for this request. Default `true`. |
| `historyLimit` | Configuration only. Default 100. |
| `noLogFile` | `--no-log-file` |

### Example configuration

```toml
crf = 28
subs = true
sizeLimit = 3
videoPath = "~/Videos/PureWebM"
```

## Historical Background & Purpose

In 2022, I wrote a script for the mpv media player called [PureMPV](https://github.com/4ndrs/PureMPV) that would help extracting the currently watched video's information, like the timestamps at certain points, and the cropping coordinates, which would then later be used for encoding videos with ffmpeg with specific parameters.

Up to that point, I mostly spent the time encoding short webm files to keep and share on some imageboards, as well as encoding some mkv files with streams and attachments copied, so I wanted to integrate this functionality in some way with PureMPV. I didn't like the idea of having PureMPV to do the encoding itself, I wanted a separate process to handle this independently, so I could stop or start another mpv window without affecting the encoding process. I wrote down some of the initial requirements at the time, which were the following:

- Encoding webm files with size limits (first crf mode, then bitrate mode on retries)
- Having a queue for handling multiple encodings
- Log file tracking everything that is happening (I'm a sucker for these)
- Generated file names with unix timestamps

The encoding with first crf mode, and then bitrate (when failing) was my way of encoding webms, and I wanted to automate this very same process. Having a queue was essential to keep selecting multiple segments to encode without waiting for the previous one to end, this meant I could keep using mpv and then later check at the end the resulting webms. I also loved the idea of having a log file that I could track with `tail -f`. Personally, I have been using tail/multitail on my Linux boxes to track logs for the longest time, so this was hugely inspired by this. When uploading files on some imageboards, the file name generated on the server uses the unix timestamp, so I wanted to keep the same format. I use the same naming format for my screenshots as well.

Following these requirements, I wrote an early version of the script in Python named [PureWebM](https://github.com/4ndrs/PureWebM), which was a simple script that would encode size limited webm files, and would retry encoding with a lower bitrate if the limit was reached. It would also handle multiple encoding requests in a queue, and log everything that was happening in a file.

The script worked fine for me for 2 years, but maintenance and installation on new machines became a painful experience with Python. The codebase was hard to look at (it was written in my early days with python), and I strongly wanted to improve it using a more modern approach, so I decided to rewrite it from scratch in TypeScript, and this is the result.

This new version is a lot more organized, and was written with cross-platform compatibility in mind, like using named pipes on Windows instead of unix sockets, and properly handling paths with `path.join()` instead of using hard coded paths. Unfortunately at the time of writing I haven't been able to test it on Windows yet, but the foundation is there for anyone who wants to try it out.

The script was mainly written to use with [PureMPV](https://github.com/4ndrs/PureMPV) and [pwebm-helper](mpv/README.md), but it can be used independently as well, if you are comfortable with the command line.
