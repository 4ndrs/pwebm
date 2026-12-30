# WebM retry margins

See the [audio-aware follow-up](#audio-aware-retries-51) for the comparison
with output audio budgeting.

## Original study (#42)

The original study recommended keeping the default and testing a 5% reserve
on a broader sample. The 5% reserve recovered both cases that 10% recovered
and saved 17 attempts across 24 requests. The larger reserve saved another
11 attempts, all on silent clips in aggregate, with a larger worst SSIM
drop (0.001663 versus
0.000786). Both reserves took 79 attempts with audio, down from 86.

| Reserve | Successes | Failures | Attempts | Elapsed (s) | Mean budget used | Mean SSIM |
|---|---:|---:|---:|---:|---:|---:|
| Current (0%) | 21 | 3 | 139 | 35.898 | 98.57% | 0.987641 |
| 5% | 23 | 1 | 122 | 31.022 | 98.08% | 0.987537 |
| 10% | 23 | 1 | 111 | 28.536 | 97.26% | 0.987392 |

Totals include failures. Means and SSIM drops use the 21 cases where all
three succeeded, with equal weight per case. At 44,000 bytes the silent
four-second 12 fps clip missed by 1.441% on the baseline first retry and
exhausted ten attempts. Both reserves fit on attempt two. At 50,000 bytes
the same clip fit on attempt two under every policy, so the reserves cost
quality without saving work. All policies exhausted ten attempts on the
four-second 6 fps clip with audio at 44,000 bytes.

These short, small clips share one synthetic pattern. A sine wave and a
single Opus rate cover little audio variation. SSIM does not establish
whether differences are visible. Check longer, higher-resolution material,
other audio rates and default CPU-used 0 before changing policy.

## Reproduce the comparison

On macOS or Linux, install Bun, Git and tar and put FFmpeg and FFprobe on PATH.
Use a full Git checkout or ensure that the baseline commit for the selected
study is available locally. A shallow clone may need `git fetch --unshallow`. The
[benchmark](../benchmarks/webm-margins.ts) needs testsrc2, sine, FFV1, PCM,
libvpx-vp9, libopus and the SSIM filter. Run from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
bun benchmarks/webm-margins.ts > margins.csv
```

The default run extracts the original CLI at `8f69d8e` with `git archive`.
For each reserve the script changes only the first retry target in a
private copy to
`floor(limit_bytes / duration_seconds × 8 × (1 − margin))` bits/s. It checks
that the baseline expression still matches. All three use the same file
limit, subsequent overage corrections and ten-attempt cap. The script runs
one CLI at a time with private HOME, TMPDIR, working directory and Unix
socket. It rotates policy order within matched cases and removes the
temporary files on exit.

## Settings and measurements

- pwebm at `8f69d8ec940c87524e62903a94e0aca628b87349`, macOS 27.3 arm64,
  Bun 1.5.0, FFmpeg and FFprobe 9.1, libvpx 1.17.0.
- Lossless 192×128 FFV1 testsrc2 at 12 fps for two or four seconds. The
  6 fps source repeats each frame twice for less frequent motion. Each
  source includes a 48 kHz mono sine wave, omitted by default or encoded
  as 16 kbit/s Opus. The same input file serves all policies and budgets.
- Two-pass VP9, good deadline, CPU-used 4, one encoder thread, row-mt on,
  initial CRF 24 and retry CRF 10. Limits of 9,000, 11,000 and 12,500 bytes
  per second span the first retry boundary and larger audio overages.
- Attempts include the initial encode. Wall time covers CLI startup through
  exit, excluding fixture generation and validation. The table uses one run per
  policy and case. A preliminary run at 9,000 and 12,500 bytes/s matched
  all 48 corresponding rows except elapsed time. Other FFmpeg jobs shared the machine, so timings are noisy.
  There is no timing threshold.
- Each success must fit by file size and decode with the expected VP9 frame
  count and stream selection. FFmpeg decodes any audio and compares video
  frames by index against the lossless source using SSIM All (higher is
  better). The CSV includes budget utilization and each rejected attempt's
  reported percentage over the limit, separated by pipes. An early stop can
  report the size at termination. A failed request must leave no output.

## Matched results

Each policy cell gives **attempts / seconds / final bytes / SSIM**.
Missing bytes and SSIM indicate failure. Δ is the baseline first retry's
size relative to the limit. A dash in that column means the initial encode
already fit.

| Source fps | Seconds | Audio | Limit (B) | Δ | Baseline | 5% reserve | 10% reserve |
|---:|---:|:---|---:|---:|---|---|---|
| 6 | 2 | no | 18000 | +7.339% | 8 / 2.256 / 17994 / 0.991935 | 9 / 2.344 / 17994 / 0.991935 | 5 / 1.078 / 17994 / 0.991935 |
| 6 | 2 | no | 22000 | -3.72% | 2 / 0.431 / 21182 / 0.995160 | 2 / 0.480 / 20966 / 0.994826 | 2 / 0.469 / 20392 / 0.994370 |
| 6 | 2 | no | 25000 | — | 1 / 0.279 / 23810 / 0.996341 | 1 / 0.277 / 23810 / 0.996341 | 1 / 0.247 / 23810 / 0.996341 |
| 6 | 2 | yes | 18000 | +35.45% | 7 / 1.553 / 17964 / 0.980724 | 5 / 1.007 / 17964 / 0.980724 | 4 / 0.868 / 17964 / 0.980724 |
| 6 | 2 | yes | 22000 | +19.282% | 8 / 1.603 / 21913 / 0.990611 | 8 / 1.636 / 21913 / 0.990611 | 7 / 1.358 / 21913 / 0.990611 |
| 6 | 2 | yes | 25000 | +12.008% | 9 / 2.551 / 24911 / 0.993863 | 9 / 1.856 / 24911 / 0.993863 | 8 / 1.600 / 24911 / 0.993863 |
| 6 | 4 | no | 36000 | +7.425% | 7 / 2.242 / 35729 / 0.991981 | 6 / 2.186 / 35729 / 0.991981 | 5 / 1.614 / 35729 / 0.991981 |
| 6 | 4 | no | 44000 | -0.38% | 2 / 0.644 / 43834 / 0.995388 | 2 / 0.634 / 42433 / 0.994948 | 2 / 0.696 / 41297 / 0.994522 |
| 6 | 4 | no | 50000 | — | 1 / 0.332 / 45414 / 0.995870 | 1 / 0.433 / 45414 / 0.995870 | 1 / 0.323 / 45414 / 0.995870 |
| 6 | 4 | yes | 36000 | +35.35% | 5 / 1.586 / 35839 / 0.982588 | 5 / 1.591 / 35839 / 0.982588 | 7 / 2.349 / 35792 / 0.983087 |
| 6 | 4 | yes | 44000 | +22.47% | 10 / 3.017 / — / — | 10 / 3.059 / — / — | 10 / 3.104 / — / — |
| 6 | 4 | yes | 50000 | +15.142% | 7 / 1.935 / 49964 / 0.994174 | 6 / 1.572 / 49964 / 0.994174 | 6 / 1.699 / 49964 / 0.994174 |
| 12 | 2 | no | 18000 | +9.544% | 6 / 1.018 / 17559 / 0.980702 | 7 / 1.161 / 17559 / 0.980702 | 6 / 1.047 / 17559 / 0.980702 |
| 12 | 2 | no | 22000 | +3.227% | 4 / 0.747 / 21894 / 0.988190 | 2 / 0.428 / 21854 / 0.988302 | 2 / 0.428 / 21143 / 0.987403 |
| 12 | 2 | no | 25000 | -1.44% | 2 / 0.443 / 24639 / 0.991068 | 2 / 0.465 / 23706 / 0.990282 | 2 / 0.653 / 23038 / 0.989408 |
| 12 | 2 | yes | 18000 | +37.656% | 4 / 0.840 / 17769 / 0.967531 | 4 / 0.789 / 17769 / 0.967531 | 4 / 0.948 / 17769 / 0.967531 |
| 12 | 2 | yes | 22000 | +26.227% | 5 / 0.889 / 21852 / 0.980092 | 5 / 0.926 / 21852 / 0.980092 | 5 / 0.933 / 21852 / 0.980092 |
| 12 | 2 | yes | 25000 | +18.796% | 7 / 1.297 / 24921 / 0.985524 | 7 / 1.277 / 24921 / 0.985524 | 6 / 1.151 / 24921 / 0.985524 |
| 12 | 4 | no | 36000 | +6.9% | 8 / 2.368 / 36000 / 0.982231 | 7 / 2.204 / 36000 / 0.982231 | 2 / 0.642 / 35390 / 0.982272 |
| 12 | 4 | no | 44000 | +1.441% | 10 / 2.984 / — / — | 2 / 0.632 / 43873 / 0.987753 | 2 / 0.640 / 41362 / 0.986730 |
| 12 | 4 | no | 50000 | -2.24% | 2 / 0.660 / 48879 / 0.990631 | 2 / 0.652 / 47746 / 0.989899 | 2 / 0.711 / 45615 / 0.988968 |
| 12 | 4 | yes | 36000 | +34.825% | 10 / 2.598 / — / — | 9 / 2.494 / 35554 / 0.970912 | 10 / 2.691 / 35554 / 0.970912 |
| 12 | 4 | yes | 44000 | +24.289% | 7 / 1.795 / 43748 / 0.980453 | 5 / 1.364 / 43748 / 0.980453 | 6 / 1.645 / 43748 / 0.980453 |
| 12 | 4 | yes | 50000 | +17.864% | 7 / 1.830 / 49901 / 0.985406 | 6 / 1.555 / 49901 / 0.985406 | 6 / 1.642 / 49901 / 0.985406 |

## Audio-aware retries (#51)

Run with the same prerequisites plus FFmpeg's subtitles filter (libass)
and a font for the captions. To keep the inputs, captions and successful
outputs, set `PWEBM_BENCH_OUTPUT` to a new directory outside the checkout.

```sh
bun benchmarks/webm-margins.ts --audio > audio.csv
```

This run compares the unmodified CLI at
`13cce6dbb15726ecb17643d4e14ffca40e11e1a3` (policy `0`), a private copy
with the same flat 5% reserve as above (`5`) and a snapshot of the working
tree (`checkout`). All use the checkout's installed dependencies. The
audio-aware version subtracts the audio packet bytes it can read from the
first oversized output before setting the video bitrate. Container overhead
and any unobserved audio must still fit. All policies check the actual file.

- **Regression** uses 160×90 testsrc2 at 12 fps for two seconds, CRF 10,
  default threading and the CLI test's 0.05 MiB cap (52,428 whole bytes).
- **Pattern** repeats the four-second 44,000-byte cases from the original
  study, including the 6 fps audio failure. These retain CPU-used 4 and
  Opus's default variable bitrate mode.
- **Quiet** and **pan** use [generated animation](../benchmarks/scenes.ts)
  at 640×360 and 12 fps for eight seconds. A square bounces over a fixed
  skyline or moves five times faster over scrolling buildings. The pan
  burns two SRT cues with `--subs-file`. SSIM uses the same captions
  rendered on the lossless reference before aligning frames by index.
- Regression and animation use the default CPU-used 0 and constant bitrate
  Opus when enabled. Other settings and validation follow the original
  study. Each row represents one matched input and limit.

### Matched audio study results

The measured runtime matches `a531c3370ad278747a124c7de7065e4a4ec50654`
on macOS 27.3 arm64 with Bun 1.5.0 and FFmpeg and FFprobe 9.0.2.
The two larger animation budgets were added during the study and run
separately. Other encodes shared the machine. Elapsed times in the CSV
are informational. Font choice and encoder versions can change the results.

Each cell gives **attempts / final bytes / SSIM**. A dash means no output.
Rates are in kbit/s. A zero rate means silent output.

| Scene | Opus | Limit (B) | Baseline | Flat 5% | Audio-aware |
|---|---:|---:|---|---|---|
| Regression | 0 | 52428 | 1 / 30256 / 0.999145 | 1 / 30256 / 0.999145 | 1 / 30256 / 0.999145 |
| Regression | 128 | 52428 | 10 / — / — | 10 / — / — | 2 / 48928 / 0.991982 |
| Pattern 6 fps | 0 | 44000 | 2 / 43829 / 0.995388 | 2 / 42428 / 0.994948 | 2 / 43829 / 0.995388 |
| Pattern 6 fps | 16 | 44000 | 10 / — / — | 10 / — / — | 10 / — / — |
| Pattern 12 fps | 0 | 44000 | 10 / — / — | 2 / 43868 / 0.987753 | 10 / — / — |
| Pattern 12 fps | 16 | 44000 | 7 / 43743 / 0.980453 | 5 / 43743 / 0.980453 | 6 / 43743 / 0.980453 |
| Quiet | 32 | 47000 | 10 / — / — | 10 / — / — | 10 / — / — |
| Quiet | 32 | 52000 | 4 / 51727 / 0.999501 | 8 / 51952 / 0.999332 | 2 / 49756 / 0.998008 |
| Pan | 64 | 87000 | 10 / — / — | 10 / — / — | 10 / — / — |
| Pan | 64 | 96500 | 10 / — / — | 10 / — / — | 2 / 90727 / 0.992172 |

| Policy | Successes | Attempts including failures | Elapsed (s) | Mean SSIM on four common successes |
|---|---:|---:|---:|---:|
| Baseline | 4/10 | 74 | 208.481 | 0.99362175 |
| Flat 5% | 5/10 | 68 | 199.252 | 0.99346950 |
| Audio-aware | 6/10 | 55 | 125.119 | 0.99324850 |

Audio budgeting recovered the 128 kbit/s regression and the 96,500-byte
pan in two attempts each. Silent results matched baseline, including the
12 fps failure that only the flat reserve recovered. All policies still
missed the tighter animation budgets and the original 6 fps audio case.

The mean gives equal weight to each common success. The entire SSIM loss
against baseline came from the 52,000-byte quiet scene. Sampled frames
showed more artifacts around the moving square and windows there. In the
96,500-byte pan, both captions were legible and absent between cues, with
some smearing around edges compared with the rendered reference. These
frame checks cannot establish playback quality throughout a clip.

Keep the silent policy unchanged and leave out an additional fixed reserve
for now. Audio budgeting already left about 6% unused in the successful
pan. The flat reserve alone missed both recovered cases. This small sample
uses only mono tones and synthetic images, and does not measure a combined
audio and overhead reserve. A separate comparison would be needed to pick
one, particularly for longer clips with variable-rate audio.
