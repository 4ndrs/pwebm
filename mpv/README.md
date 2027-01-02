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

Only install `pwebm-helper.js` in mpv. Leave `pwebm-bridge.run` inside the
pwebm package. On macOS and Linux the helper asks your configured executable
for the bridge path automatically. No extra script, IPC server setting or
background service is required. If you linked the helper to the package,
restart mpv after upgrading. If you copied it, update that copy too.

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
| Ctrl+S | Show or hide queue progress. Hiding it leaves the encodes running. |
| Ctrl+Shift+S | Switch between compact and detailed progress. |

pwebm uses its [configured output directory](../README.md#usage). Create it
before encoding. The default is `~/Movies/pwebm` on macOS and `~/Videos/pwebm`
on Linux. If a clip is missing, check the [pwebm log](../README.md#logging).

## Manage the live queue

Press **Ctrl+Shift+S** or click the top-right button on the progress panel.
The active clip stays at the top. Its pass, attempt and percentage come
from the same snapshot as its name. The first pass and jobs with unknown
progress omit the percentage. The list refreshes about once a second
while expanded. **NEXT** marks the first waiting clip.

| Action | Mouse | Keyboard |
| --- | --- | --- |
| Select | Click the active clip or a waiting row. Use the header arrows for more pages. | **Up** or **Down** |
| Prioritize | Select a waiting clip and click **Encode next**. | **Enter** |
| Pause or resume dispatch | **Pause queue** or **Resume** | **P** |
| Cancel the selected job | **Cancel**, check the ID and range, then **Confirm cancellation**. | **X**, then **Enter** |
| Abandon confirmation | **Keep job** | **X** again |
| Collapse | Top-right button | **Esc** or **Ctrl+Shift+S** |

Pausing dispatch lets the current encode finish. Playback continues.
Cancelling a direct output such as an MKV can leave an incomplete file.
Long filenames are shortened. The footer shows the selected ID and clip
ranges. If the queue restarts or the selected job starts encoding,
select again before acting. Closing after confirmation leaves the action
running.

**Ctrl+S** hides either view and stops monitoring. Collapsing with **Esc**
returns to compact progress if monitoring is enabled. Otherwise it closes
the panel. Queue action keys are active only with a live list open.
For another shortcut, set `queueKeybinding=ctrl+g` in
`script-opts/pwebm-helper.conf` and restart mpv.

An older CLI or queue may only support read-only progress. If controls
are unavailable, update the CLI and helper and let any older queue finish.

## Queue overlay

The draggable panel requires the helper bundled with pwebm 1.4.0 or later.
If you copied the script into mpv, replace it after upgrading pwebm and
restart mpv. If you linked to the bundled script, just restart mpv.

Press **Ctrl+S** during an encode to show the current clip and pass.
The progress bar appears when the encoder reports a percentage.
With the helper bundled in pwebm 1.5.0 or later, **Ctrl+S** and
**Ctrl+V** show the new setting in a capsule at the top of the window.
It drops into place, pauses and slides up after about two seconds.
Pressing another toggle replaces the message immediately and continues
the motion from its current position. During playback mpv usually draws
the capsule at the video frame rate.
The capsule avoids the panel and leaves mouse input,
volume, seek and subtitle messages alone. Set `feedbackMotion=no` for a
stationary message with the same duration.

Press **Ctrl+Shift+S** to see how many clips are waiting and the attempt
number for two-pass jobs. The compact view also shows retries.

### Move the panel

Drag anywhere on the compact panel except the expand button, including
the pass label or progress bar. In the expanded view, drag the header.
Release the left mouse button near an edge or corner
to snap it into place, or drop it in the middle to leave it there.
Dragging the video outside the panel still works as usual.

![Dragging the progress panel to the lower left and back to the upper right](../docs/media/mpv-drag.webp)

The panel keeps its relative position when you resize the window or hide
and show progress. Restarting mpv restores the configured corner. On builds
without mouse area support, the panel stays in that corner and the keyboard controls still work.

### Display settings

The panel and capsule keep their on-screen size as you resize mpv or
switch to fullscreen. They follow the display scaling reported by mpv
and shrink if they would otherwise be clipped. Use `statusScale` to
adjust the panel independently.

To start with the detailed view in the upper left, add these lines to
`script-opts/pwebm-helper.conf` and restart mpv.

```ini
showEncodingStatus=yes
statusDetails=yes
statusPosition=top-left
```

The helper checks at startup, when monitoring is enabled and after either
encode shortcut. On macOS and Linux, mpv starts one Bun bridge for the
monitor. It receives the current snapshot and subsequent changes over a
persistent connection, including requests queued by another player.
Hiding the panel, closing mpv or finishing the queue stops the bridge.
The encoding queue runs independently.

On Windows, with older installations or if the bridge is unavailable, the
helper falls back to one asynchronous `pwebm -status` at a time, at most
twice per second. Both modes redraw only when the panel changes.

**Encoding queue · Ended** means the
previously monitored queue is gone. **Encoding status · Unavailable** means
the status check failed or timed out. Neither message confirms that the
outputs succeeded. Check the [log](../README.md#logging) for failures.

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
| `showEncodingStatus` | `no` | Monitor the queue at startup and after submitting clips. |
| `showEncodingStatusKeybinding` | `ctrl+s` | Toggle monitoring. |
| `feedbackMotion` | `yes` | Animate temporary messages and panel expansion or collapse. Set to `no` for instant changes. |
| `statusDetails` | `no` | Start in detailed mode when monitoring. |
| `queueKeybinding` | Unbound | Open or close live queue controls, e.g. `ctrl+g`. |
| `statusDetailsKeybinding` | `ctrl+shift+s` | Expand or collapse the live queue. |
| `statusPosition` | `top-right` | Start in `top-left`, `top-right`, `bottom-left` or `bottom-right`. |
| `statusDraggable` | `yes` | Set to `no` to disable dragging and clickable controls, leaving mouse input to mpv. |
| `statusSnap` | `yes` | Set to `no` for free placement without snapping to edges. |
| `statusScale` | `1` | Scale the panel from 0.5 to 2, limited by available space. |
| `statusOpacity` | `93` | Background opacity from 0 to 100 percent. |
| `statusAccent` | `61E9C3` | Six RGB hex digits for the logo, progress bar and active feedback. |

Double-quote individual arguments containing spaces. Put `--extra-params`
last because everything after it goes to FFmpeg.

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
