# pwebm-helper for mpv

Use [PureMPV](https://github.com/4ndrs/PureMPV#installation) to mark a range
and crop in mpv. The helper sends the selection to [pwebm](../README.md) for
encoding. You can close the player or select another clip while the queue runs.

## Installation

1. Install pwebm, FFmpeg and PureMPV. Use an mpv build with JavaScript support.
   Check that mpv can find `pwebm`, `bun`, `ffmpeg` and `ffprobe` on its PATH.
2. Run `pwebm --version`. Version 1.3.0 and later include
   [pwebm-helper.js](../pwebm-helper.js) in the package root. With Bun’s
   default global install on Linux and macOS, the file is at
   `~/.bun/install/global/node_modules/pwebm/pwebm-helper.js`.
3. For a new install, copy the file to mpv’s `scripts` directory and restart
   mpv. Run these commands from the directory containing the script.
   If you already have the helper, see the upgrade instructions below first.

   ```sh
   mkdir -p ~/.config/mpv/scripts
   cp -i pwebm-helper.js ~/.config/mpv/scripts/
   ```

**Upgrading from the [standalone repository](https://github.com/4ndrs/pwebm-helper)**

Keep `script-opts/pwebm-helper.conf` and the script name. Replace the old
copy, or repoint its symlink if you linked to a local build. Check the link
target before copying so you don’t overwrite a separate checkout. Load only
one copy of the helper. Installing the CLI leaves your mpv configuration alone.

The helper uses `-vf` for cropping and defaults to output seeking, matching the
[standalone version imported here](https://github.com/4ndrs/pwebm-helper/tree/e710fdc54c3a39307d9f05484e224cda9ee05486).
Older local builds may use `-lavfi` or default to input seeking.

## Shortcuts

Open a local video. Press **Ctrl+E** at the start and end of the clip.
Optionally use **C** at two corners to set a crop. These are PureMPV’s default
bindings. Check the marks and crop when you switch files.

| Shortcut | Action |
| --- | --- |
| Ctrl+O | Queue a WebM with your pwebm defaults. |
| Ctrl+Shift+O | Queue an H.264 MKV at CRF 18. pwebm copies other streams, including audio. |
| Ctrl+V | Toggle burning subtitles from the input into WebM. |
| Ctrl+S | Toggle on-screen queue progress. |

pwebm uses its [configured output directory](../README.md#usage). Create it
before encoding. The default is `~/Movies/pwebm` on macOS and `~/Videos/pwebm`
on Linux. If a clip is missing, check the [pwebm log](../README.md#logging).

## Options

Create `~/.config/mpv/script-opts/pwebm-helper.conf` to override the defaults.
For example, to include Opus audio in WebMs and set a 6 MiB limit, use

```ini
params1=--size-limit 6 --extra-params -c:a libopus -b:a 128k
```

| Option | Default | Effect |
| --- | --- | --- |
| `executable` | `pwebm` | Executable name or absolute path. |
| `params1` | Empty | Arguments for the first encoding shortcut. |
| `params2` | `-c:v libx264 -crf 18` | Arguments for the second encoding shortcut. |
| `keybinding1` | `ctrl+o` | First encoding shortcut. |
| `keybinding2` | `ctrl+shift+o` | Second encoding shortcut. |
| `burnSubs` | `no` | Add `-subs` to the request. Turning this off leaves the CLI’s subtitle settings in effect. |
| `burnSubsKeybinding` | `ctrl+v` | Toggle subtitle burning. |
| `inputSeeking` | `no` | Put marks before the input unless `burnSubs` is enabled. |
| `showEncodingStatus` | `no` | Poll `pwebm -status` every half second while monitoring the queue. |
| `showEncodingStatusKeybinding` | `ctrl+s` | Toggle monitoring. |

Double-quote individual arguments containing spaces. Put `--extra-params`
last because everything after it goes to FFmpeg. Progress polling can affect
playback on busy systems. The completion message means the queue stopped
responding to status requests. Check the log for individual encoding failures.

## Development

From the repository root, run

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:helper
bun test tests/helper.test.ts
```

The private Bun workspace uses TypeScript 5 to emit one ES5 script for mpv.
The CLI keeps its own compiler. Edit `mpv/src/` and commit the regenerated
root script. See the [testing guide](../docs/testing.md#mpv-helper) for
integration checks. The [MIT license](LICENSE) is included in the script.
