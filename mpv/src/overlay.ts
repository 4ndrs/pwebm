// mpv renders each newline as a separate ASS event. Colors are BGR.
const overlay = mp.create_osd_overlay("ass-events");
const accentColor = (rgb: string) => /^[0-9a-f]{6}$/i.test(rgb)
  ? rgb.slice(4) + rgb.slice(2, 4) + rgb.slice(0, 2)
  : "C3E961";
const white = "FAF7F1";
const muted = "D1BFB0";

const roundedBox = (w: number, h: number, radius: number, circular = false) => {
  const r = Math.min(radius, w / 2, h / 2);
  // Circular caps use the cubic approximation of a quarter circle.
  // Keep the queue's original corner profile and p1 coordinates.
  const d = circular ? r * 0.447715 : 0;
  const path = [
    "m", r, 0, "l", w - r, 0, "b", w - d, 0, w, d, w, r,
    "l", w, h - r, "b", w, h - d, w - d, h, w - r, h,
    "l", r, h, "b", d, h, 0, h - d, 0, h - r,
    "l", 0, r, "b", 0, d, d, 0, r, 0,
  ];
  if (!circular) return path.join(" ");
  // ASS p4 paths use eighths of a unit. Round ties to even as in the artwork.
  return path.map(n => {
    if (typeof n === "string") return n;
    const units = n * 8;
    return units % 2 === 0.5 ? Math.floor(units) : Math.round(units);
  }).join(" ");
};

// One ASS unit is one logical screen pixel unless the overlay would not fit.
let displayScale = 1;
const overlayCanvas = (size: mp.OSDSize | undefined, minWidth: number, minHeight: number, scale = 1) => {
  const width = size?.width || 1280;
  const height = size?.height || 720;
  const unitsPerPixel = Math.max(1 / (displayScale * scale), minWidth / width, minHeight / height);
  return {
    width: Math.round(width * unitsPerPixel),
    height: Math.round(height * unitsPerPixel),
  };
};

let panelBounds: { left: number; right: number; top: number; bottom: number } | undefined;

const drawStatus = (status: ParsedStatus) => {
  if (manager) return;
  const size = mp.get_osd_size();
  const width = 270;
  const active = status.stage !== "IDLE";
  const percent = "percentage" in status && status.percentage !== undefined
    ? Math.max(0, Math.min(100, Math.round(status.percentage))) : undefined;
  const details = options.statusDetails && active;
  const body = percent === undefined ? 68 : 82;
  const height = body + (details ? 28 : 0);

  const scale = Math.max(0.5, Math.min(2, options.statusScale));
  const { width: canvasWidth, height: canvasHeight } =
    overlayCanvas(size, width + margin * 2, height + margin * 2, scale);
  const { left, top } = panelPosition(size, canvasWidth, canvasHeight, width, height);
  const accent = accentColor(options.statusAccent);
  const opacity = Math.max(0, Math.min(100, options.statusOpacity));
  const alpha = ("0" + Math.round(255 * (1 - opacity / 100)).toString(16)).slice(-2);
  const lines: string[] = [];
  const at = (x: number, y: number, color: string) =>
    "{\\pos(" + (left + x) + "," + (top + y) + ")\\bord0\\shad0\\1c&H" + color + "&";
  const box = (x: number, y: number, w: number, h: number, r: number, color: string, alpha = "00") =>
    lines.push(at(x, y, color) + "\\an7\\alpha&H" + alpha + "&\\p1}" + roundedBox(w, h, r));
  const text = (x: number, y: number, label: string, font: number, color: string, right = false) =>
    lines.push(at(x, y, color) + "\\an" + (right ? 6 : 4) + "\\fnArial\\b1\\fs" + font + "}" + label);

  box(0, 0, width, height, 12, "211A14", alpha);
  // Three signal bars next to the wordmark.
  box(16, 16, 3, 7, 1, accent);
  box(21, 12, 3, 15, 1, accent);
  box(26, 14, 3, 11, 1, accent);
  text(37, 20, "PWEBM", 15, accent);
  if (active) text(width - 16, 20, status.current + " / " + status.total, 16, muted, true);

  const pass = {
    "IDLE": "Waiting for encoder",
    "FIRST-PASS": "Pass 1 of 2",
    "SECOND-PASS": "Pass 2 of 2",
    "SINGLE-PASS": "Single pass",
  }[status.stage];
  text(16, 47, pass, 20, white);
  if (!details && "tries" in status && status.tries > 1) text(129, 47, "Try " + status.tries, 16, "79CDFF");
  if (percent !== undefined) {
    text(width - 16, 46, percent + "%", 24, white, true);
    const track = width - 32;
    box(16, 63, track, 5, 2.5, "51463A");
    if (percent > 0) box(16, 63, Math.round(track * percent / 100), 5, 2.5, accent);
  }
  if (details) {
    text(16, body + 6, (status.total - status.current) + " queued", 16, muted);
    if ("tries" in status) {
      text(width - 16, body + 6, "Attempt " + status.tries, 16, status.tries > 1 ? "79CDFF" : muted, true);
    }
  }
  const data = lines.join("\n");
  if (overlay.data === data && overlay.res_x === canvasWidth && overlay.res_y === canvasHeight) return;
  overlay.res_x = canvasWidth;
  overlay.res_y = canvasHeight;
  overlay.data = data;
  overlay.update();
  // Normalized bounds also cover fixed panels and players without mouse areas.
  panelBounds = {
    left: left / canvasWidth, right: (left + width) / canvasWidth,
    top: top / canvasHeight, bottom: (top + height) / canvasHeight,
  };
  redrawFeedback?.();
};

const hideStatus = () => {
  disablePanelInput();
  if (!overlay.data) return;
  overlay.data = "";
  overlay.remove();
  panelBounds = undefined;
  redrawFeedback?.();
};
