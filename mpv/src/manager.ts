interface QueueRow {
  id: number;
  active: boolean;
  label: string;
  ranges: string[];
}

interface QueueView {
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
          row.ranges.every(range => typeof range === "string"))) return view;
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

let manager: { close(): void; draw(): void } | undefined;

function openManager() {
  const panel = mp.create_osd_overlay("ass-events");
  let view: QueueView | undefined;
  let notice = "Loading…";
  let timer: number | undefined;
  let pending: unknown;

  let selected: QueueRow | undefined;
  let busy = false;
  let confirming = false;
  let firstSnapshot = true;

  function move(delta: number) {
    if (!view || busy) return;
    confirming = false;
    notice = "";
    const rows = view.requests;
    const index = selected ? rows.indexOf(selected) + delta : 0;
    selected = rows[Math.max(0, Math.min(rows.length - 1, index))];
    draw();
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
      draw();
    },
    p: () => send(view?.paused ? "--resume-queue" : "--pause-queue"),
  };

  function draw() {
    const rows = view?.requests || [];
    const width = 490;
    const ranges = selected?.ranges || [];
    const height = 114 + ranges.length * 19 + 30 * Math.min(7, rows.length);
    const canvas = overlayCanvas(mp.get_osd_size(), width + 40, height + 126,
      Math.max(0.5, Math.min(2, options.statusScale)));
    panel.res_x = canvas.width;
    panel.res_y = canvas.height;
    const left = Math.round((canvas.width - width) / 2);
    // Keep room for the feedback capsule even with seven rows on a small player.
    const top = Math.max(106, Math.round((canvas.height - height) / 2));
    panelBounds = {
      left: left / canvas.width, right: (left + width) / canvas.width,
      top: top / canvas.height, bottom: (top + height) / canvas.height,
    };
    redrawFeedback?.();
    const accent = accentColor(options.statusAccent);
    const lines: string[] = [];
    const at = (x: number, y: number, color: string) =>
      "{\\pos(" + (left + x) + "," + (top + y) + ")\\bord0\\shad0\\1c&H" + color + "&";
    const text = (x: number, y: number, label: string, color = white, size = 16) =>
      lines.push(at(x, y, color) + "\\an4\\q2\\fnArial\\b1\\fs" + size + "}" + label);
    lines.push(at(0, 0, "211A14") + "\\an7\\p1}" + roundedBox(width, height, 14));
    text(18, 22, "PWEBM   /   QUEUE", accent);
    if (rows.length > 7) text(208, 22, (selected ? rows.indexOf(selected) + 1 : "–") + " / " + rows.length, muted, 14);
    text(320, 22, view ? (view.paused ? "Dispatch paused" : "Dispatch running") : "", muted);
    const first = Math.max(0, selected ? rows.indexOf(selected) - 6 : 0);
    rows.slice(first, first + 7).forEach((row, i) => {
      const y = 55 + i * 30;
      if (selected === row) lines.push(at(9, y - 14, "463A2C") + "\\an7\\p1}" + roundedBox(width - 18, 28, 8));
      text(18, y, "#" + row.id, accent);
      text(78, y, row.active ? "Encoding" : "Waiting", muted, 14);
      text(160, y, shortName(row.label));
    });
    ranges.forEach((range, i) => {
      text(18, height - 49 - 19 * (ranges.length - i), queueText(range), white, 14);
    });
    const prompt = confirming && selected
      ? "Cancel #" + selected.id + "?   Enter to confirm   ·   X to keep"
      : notice || "Pausing lets the current encode finish";
    text(18, height - 46, busy ? "Updating…" : prompt, accent, 15);
    text(18, height - 20, confirming ? "Esc  Close without cancelling"
      : "↑ ↓  Select   Enter  Prioritize   P  Pause / resume   X  Cancel   Esc  Close", muted, 14);
    panel.data = lines.join("\n");
    panel.update();
  }

  function close() {
    manager = undefined;
    if (!busy) {
      clearTimeout(timer);
      if (pending !== undefined) mp.abort_async_command(pending);
    }
    Object.keys(keys).forEach(key => mp.remove_key_binding("queue-" + key));
    panel.remove();
    panelBounds = undefined;
    if (options.showEncodingStatus && lastStatus) drawStatus(lastStatus);
    else redrawFeedback?.();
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
      notice = view ? (view.requests.length ? "" : "Queue empty")
        : command ? "Action unconfirmed · Check queue before retrying"
        : /^No current main instance running\s*$/.test(reply?.stderr || "")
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

  hideStatus();
  manager = { close, draw };
  Object.keys(keys).forEach(key => mp.add_forced_key_binding(key, "queue-" + key, keys[key]));
  draw();
  refresh();
}
