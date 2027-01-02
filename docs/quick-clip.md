# How long does a short clip wait?

A short WebM submitted during a longer MKV encode waits for the MKV even
if it is first in line. This experiment measures the benefit and cost of
letting that WebM start immediately.

The [benchmark](../benchmarks/quick-clip.ts) runs the existing CLI in two ways.
In **serial** mode both commands use the same private queue. In **slot**
mode a second private queue runs the WebM while the MKV continues. This
simulates one extra slot for a single independent clip. It changes no
production defaults and adds no new CLI option.

## Reproduce

On macOS or Linux, install Bun, ps, FFmpeg and FFprobe with FFV1, libx264,
libvpx-vp9, libopus, testsrc2 and sine available. From a clean checkout run

```sh
bun install --frozen-lockfile --ignore-scripts
bun benchmarks/quick-clip.ts > quick-clip.csv
```

The benchmark uses a temporary home, working directory and sockets under
TMPDIR (or /tmp). Choose a short writable path with room for the test video
and eight pairs of exports. Close other heavy applications for a quieter
measurement. The slot trials run two real encoders at once.

Each round runs both modes, alternating which goes first over four rounds.
The source is 48 seconds of synthetic motion at 640×360 and 24 fps with a
48 kHz mono tone. The first request encodes the whole source with libx264
and copies the PCM audio. At the first reported percentage between 1 and
99, submit a four-second 320×180 VP9 clip with Opus audio, CPU-used 2 and
the default 4 MiB limit. Both requests read the same input and have
distinct outputs. After timing, FFprobe checks the codecs, exact video
frame counts and decoded audio duration within 50 ms. The WebM must fit.

## Read the CSV

- `clip_wait_s` measures submission to the short clip's completion message.
  This includes time spent waiting and both VP9 passes.
- `mkv_s` runs from the first launch to the MKV's completion message.
  `total_s` ends once both CLI processes exit.
- `cpu_s` adds user and system CPU time reported by Bun for the two CLI
  processes, including reaped children. Several cores can work at once, so
  CPU seconds can exceed elapsed seconds.
- `peak_rss_mib` is the highest combined resident memory observed for the
  CLI processes and their direct children, sampled every 250 ms with ps.
  Sampling can miss peaks and shared pages can be counted more than once.
  Fixture creation, output checks and ps are outside the CPU measurement.

## Example results

Each cell is the median of four runs with Bun 1.5.0 and pwebm v1.5.0.
The macOS run used FFmpeg 9.1 and the Linux run used FFmpeg 8.1.4.
Compare modes within each system. See [all 16 trials](quick-clip.csv).

| System | Mode | Clip wait (s) | MKV (s) | Total (s) | CPU (s) | Peak RSS (MiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| macOS | Serial | 5.48 | 5.33 | 6.19 | 31.16 | 247 |
| macOS | Slot | 1.36 | 5.80 | 5.81 | 32.48 | 413 |
| Linux | Serial | 7.46 | 6.68 | 8.07 | 41.95 | 221 |
| Linux | Slot | 1.74 | 6.92 | 6.93 | 43.74 | 431 |

The slot cut median clip wait by 75% on macOS and 77% on Linux.
The MKV took about 0.47 and 0.24 seconds longer respectively. Peak
resident memory increased by about 166 and 209 MiB. CPU time rose by
about 4% on both machines, with more work concentrated into less time.

## Limits

The short clip can finish much sooner even if the whole batch takes about
the same time. Compare clip wait, MKV time and memory together. The results
depend on the machine, codecs, resolution, source and background load.
This test does not measure mpv frame drops, thermal throttling over long
sessions, output quality or the cost of competing for the same destination.
Before deciding on a real slot, repeat with representative workloads and
check playback responsiveness on the target display. Keep the queue serial
by default and require an explicit choice to use any extra slot.
