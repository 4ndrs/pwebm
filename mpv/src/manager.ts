interface QueueRow {
  id: number;
  active: boolean;
  label: string;
  ranges: string[];
}

interface QueueView {
  progress: ParsedStatus;
  session: string;
  paused: boolean;
  requests: QueueRow[];
}

function readQueue(stdout: string): QueueView | undefined {
  try {
    const view: QueueView = JSON.parse(stdout);
    if (typeof view.session === "string" && view.session &&
        typeof view.paused === "boolean" && Array.isArray(view.requests) &&
        view.requests.every(row => row && typeof row.label === "string" &&
          typeof row.active === "boolean" && count(row.id) &&
          Array.isArray(row.ranges) && row.ranges.length <= 2 &&
          row.ranges.every(range => typeof range === "string"))) {
      const progress = parseStatus(JSON.stringify(view.progress));
      if (progress.stage === "IDLE" && view.progress?.stage !== "IDLE") return;
      view.progress = progress;
      return view;
    }
  } catch {
    // Older CLIs may print usage instead of JSON.
  }
}

const queueText = (text: string) => text.replace(/[{}\\\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ");

// mpv's ES5 engine indexes UTF-16 units. Budget a full em per glyph.
function shortName(label: string) {
  const glyphs = queueText(label).match(/[\ud800-\udbff][\udc00-\udfff]|./g) || [];
  return glyphs.length <= 18 ? glyphs.join("") :
    glyphs.slice(0, 12).join("") + "…" + glyphs.slice(-5).join("");
}

let manager: { close(): void; draw(): void; statusChanged(): void; monitorEnded(): void } | undefined;

function openManager() {
  const followsMonitor = !!lastStatus;
  let monitoringEnded = false;
  let view: QueueView | undefined;
  let notice = "Loading…";
  let timer: number | undefined;
  let pending: unknown;

  let selected: QueueRow | undefined;
  let busy = false;
  let confirming = false;
  let confirmAfter = 0;
  let firstSnapshot = true;

  function select(row: QueueRow) {
    selected = row;
    confirming = false;
    notice = "";
    draw();
  }

  function move(delta: number) {
    if (!view || busy || !view.requests.length) return;
    const rows = view.requests;
    const index = selected ? rows.indexOf(selected) + delta : 0;
    select(rows[Math.max(0, Math.min(rows.length - 1, index))]);
  }

  function send(...[action, row]: ["--cancel" | "--prioritize", QueueRow] | ["--pause-queue" | "--resume-queue"]) {
    if (!view || busy) return;
    confirming = false;
    busy = true;
    const command = JSON.stringify({ session: view.session, action, id: row?.id, active: row?.active });
    // Supersede a read immediately. A confirmed action owns its own timeout.
    if (pending !== undefined) mp.abort_async_command(pending);
    refresh(command);
    draw();
  }

  const keys: Record<string, () => void> = {
    ESC: close,
    UP: () => move(-1),
    DOWN: () => move(1),
    ENTER: () => {
      if (selected && confirming) send("--cancel", selected);
      else if (selected && !selected.active) send("--prioritize", selected);
    },
    x: () => {
      if (!selected || busy) return;
      confirming = !confirming;
      confirmAfter = mp.get_time() + 0.5;
      draw();
    },
    p: () => send(view?.paused ? "--resume-queue" : "--pause-queue"),
  };

  let bound = false;
  function bindActions(enable: boolean) {
    if (bound === enable) return;
    bound = enable;
    Object.keys(keys).forEach(key => {
      if (key === "ESC") return;
      if (enable) mp.add_forced_key_binding(key, "queue-" + key, keys[key]);
      else mp.remove_key_binding("queue-" + key);
    });
  }

  function draw() {
    const rows = view?.requests || [];
    const active = rows[0]?.active ? rows[0] : undefined;
    const waiting = active ? rows.slice(1) : rows;
    const index = selected ? waiting.indexOf(selected) : -1;
    const first = index > 0 ? Math.floor(index / 3) * 3 : 0;
    const visible = waiting.slice(first, first + 3);
    const progress = view?.progress || lastStatus || { stage: "IDLE" };
    const percent = percentage(progress);
    const ranges = selected?.ranges || [];
    const listTop = active || !view ? 148 : 94;
    const footer = listTop + visible.length * 39 + 18;
    const height = footer + (options.statusDraggable && setMouseArea ? 75 : 95) + ranges.length * 16;
    const { box, text, finish, accent, icon, target: hitBox } = panelCanvas(476, height);
    // A click can span a refresh. Its release must still refer to the same job.
    const identity = (row?: QueueRow) => [view?.session, row?.id, row?.active].join("/");
    const pick = (row: QueueRow, y: number, h: number) => {
      const hover = !busy && hitBox(identity(row), 15, y, 446, h, () => select(row));
      if (row === selected || hover) box(15, y, 446, h, 9, row === selected ? "393B22" : "372F26");
    };
    const danger = "9394FF";
    const pages = waiting.length > 3;
    const state = view?.paused ? "Queue paused" : waiting.length + " waiting";
    if (pages && frame) {
      const page = (x: number, next: number, arrow: string) => {
        const row = waiting[next];
        const hover = row && !busy && hitBox("page" + identity(row), x, 8, 28, 25, () => select(row));
        box(x, 8, 28, 25, 7, hover ? "504437" : "382F26");
        text(x + 9, 20, arrow, 21, row ? white : "867D75");
      };
      text(198, 20, (first + 1) + "–" + (first + visible.length), 13, muted, true);
      page(210, first - 3, "‹");
      page(246, first + 3, "›");
    }
    text(420, 20, view ? state : "QUEUE", 14, muted, true);
    if (active || !view) {
      if (active) pick(active, 42, 90);
      if (active) {
        text(25, 63, "#" + active.id, 13, muted);
        text(71, 63, shortName(active.label), 19, white, false, 304);
      } else text(25, 63, passName(progress), 18, white);
      if (percent !== undefined) {
        text(451, 63, percent + "%", 24, white, true);
        box(25, 83, 426, 6, 3, "51463A");
        if (percent) box(25, 83, Math.round(426 * percent / 100), 6, 3, accent);
      }
      const attempt = "tries" in progress ? "   ·   Attempt " + progress.tries : "";
      const summary = active ? passName(progress) : progress.stage === "IDLE" ? "" :
        (progress.total - progress.current) + " queued";
      text(25, 109, summary + attempt, 13, muted);
      if (active?.ranges.length) text(451, 109, queueText(active.ranges[0]), 13, muted, true, 222);
    } else text(19, 62, waiting.length ? "Waiting for resume" : "Queue complete", 16, accent);

    if (waiting.length) box(21, listTop - 8, 434, 1, 0, "473A30");
    visible.forEach((row, i) => {
      const y = listTop + i * 39;
      const color = selected === row ? accent : muted;
      pick(row, y, 39);
      text(25, y + 20, "#" + row.id, 13, color);
      text(65, y + 20, shortName(row.label), 15, white, false, row === waiting[0] ? 166 : 208);
      if (row === waiting[0]) {
        box(237, y + 10, 44, 19, 6, "49482C");
        text(244, y + 20, "NEXT", 11, accent);
      }
      if (row.ranges.length) text(451, y + 20, queueText(row.ranges[0]), 12, color, true, 164);
    });
    const target = selected ? "#" + selected.id + "  ·  " + shortName(selected.label) : "";
    const hint = view?.paused ? (active ? "Current encode can finish" : "Resume to start next") :
      "↑ ↓  Select   ·   Esc  Close";
    const prompt = confirming ? "Cancel " + target + "?   Enter to confirm" :
      notice || "Selected " + target;
    text(18, footer, busy ? "Updating…" : prompt, 13, confirming ? danger : muted, false, confirming || !view ? 440 : 276);
    if (!confirming && view) text(458, footer, hint, 12, muted, true);
    ranges.forEach((range, i) => text(18, footer + 16 * (i + 1), queueText(range), 13, accent, false, 440));
    if (!frame && view) text(18, height - 64, confirming ? "Enter  Confirm     X  Keep job     Esc  Close" :
      "↑ ↓  Select     Enter  Next     P  Pause / resume     X  Cancel     Esc  Close", 12, muted);
    const button = (x: number, w: number, label: string, fill: string, color: string,
      run?: (pressedAt: number) => void, path?: string) => {
      const hover = !busy && run && hitBox(label + identity(selected), x, height - 51, w, 36, run);
      box(x, height - 51, w, 36, 8, hover ? (fill === accent ? white : "504437") : fill);
      const fg = !busy && run ? color : "867D75";
      if (path) icon(x + 12, height - 39, fg, path);
      text(x + (path ? 34 : 13), height - 33, label, 14, fg);
    };
    if (confirming) {
      button(15, 115, "Keep job", "372B22", white, keys.x);
      button(260, 201, "Confirm cancellation", "302035", danger, pressedAt => {
        if (pressedAt >= confirmAfter) keys.ENTER();
      });
    } else if (view) {
      button(15, 136, view.paused ? "Resume" : "Pause queue", "372B22", white, keys.p,
        view.paused ? "m 0 0 l 11 6 0 12" : "m 0 0 l 3 0 3 12 0 12 m 7 0 l 10 0 10 12 7 12");
      button(159, 143, "Encode next", index > 0 ? accent : "453E31", ink, index > 0 ? keys.ENTER : undefined,
        "m 0 0 l 7 6 0 12 m 8 0 l 15 6 8 12");
      button(356, 105, "Cancel", "302035", danger, selected ? keys.x : undefined,
        "m 0 2 l 2 0 6 4 10 0 12 2 8 6 12 10 10 12 6 8 2 12 0 10 4 6");
    }
    finish();
  }

  function close() {
    manager = undefined;
    if (!busy) {
      clearTimeout(timer);
      if (pending !== undefined) mp.abort_async_command(pending);
    }
    bindActions(false);
    mp.remove_key_binding("queue-ESC");
    options.statusDetails = false;
    hideStatus();
    if (options.showEncodingStatus && lastStatus) {
      drawStatus(lastStatus);
      animatePanel(false);
    } else redrawFeedback?.();
  }

  function refresh(command?: string) {
    clearTimeout(timer);
    const args = [options.executable, "--mpv-queue"];
    if (command) args.push(command);
    const timeout = setTimeout(() => mp.abort_async_command(id), 5000);
    timer = timeout;
    const id = mp.command_native_async({
      name: "subprocess", args,
      playback_only: false, capture_stdout: true, capture_stderr: true,
    }, (ok, result) => {
      clearTimeout(timeout);
      if (manager?.close !== close || pending !== id) return;
      pending = undefined;
      busy = false;
      const previous = view;
      const reply = result as { status: number; stdout: string; stderr: string } | undefined;
      view = ok && reply?.status === 0 ? readQueue(reply.stdout) : undefined;
      const absent = /^No current main instance running\s*$/.test(reply?.stderr || "");
      if (absent && monitoringEnded) {
        close();
        return;
      }
      bindActions(!!view);
      notice = view ? (view.requests.length ? "" : "Queue empty")
        : command ? "Action unconfirmed · Check queue before retrying"
        : absent
          ? "No running queue" : "Queue unavailable · Check pwebm version";
      if (firstSnapshot) selected = view?.requests[0];
      else {
        const old = selected;
        selected = old && previous?.session === view?.session
          ? view?.requests.filter(row => row.id === old.id && row.active === old.active)[0]
          : undefined;
        if (view && !selected && view.requests.length) notice = "Queue changed · Select a request";
      }
      if (view) firstSnapshot = false;
      if (!selected) confirming = false;
      draw();
      timer = setTimeout(() => refresh(), 1000);
    });
    pending = id;
  }

  options.statusDetails = true;
  manager = {
    close, draw,
    statusChanged() {
      // Older CLIs can still supply read-only progress. Never mix it with live rows.
      if (!view) draw();
    },
    monitorEnded() {
      if (!followsMonitor) return;
      // A newer live session may already own the socket. Let its own read
      // determine when to close, without resending or aborting any action.
      monitoringEnded = true;
      if (!view) close();
    },
  };
  mp.add_forced_key_binding("ESC", "queue-ESC", close);
  draw();
  animatePanel(true);
  refresh();
}
