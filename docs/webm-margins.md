# WebM retry margins (#42)

**Keep the current default for now and test a 5% reserve on a broader
sample.** It recovered both cases that 10% recovered and saved 17 attempts
across 24 requests. The larger reserve saved another 11 attempts, all on
silent clips in aggregate, with a larger worst SSIM drop (0.001663 versus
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

On macOS or Linux, install Bun and put FFmpeg and FFprobe on PATH. The
[benchmark](../benchmarks/webm-margins.ts) needs testsrc2, sine, FFV1, PCM,
libvpx-vp9, libopus and the SSIM filter. Run from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
bun benchmarks/webm-margins.ts > margins.csv
```

The baseline runs the checkout's CLI. For each candidate the script copies
the CLI into a private directory and changes only the first retry target to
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
