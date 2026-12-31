const capsule = mp.create_osd_overlay("ass-events");
const ink = "211A14";

type FeedbackTitle = "Burn subtitles" | "Encoding status" | "Encoding queue" | "Progress";
type FeedbackValue = "On" | "Off" | "Ended" | "Unavailable" | "Detailed" | "Compact";

let redrawFeedback: (() => void) | undefined;
let feedbackTimer: number | undefined;
const hiddenOffset = -94;
let feedbackOffset = hiddenOffset;

const showFeedback = (title: FeedbackTitle, value: FeedbackValue) => {
  const chip = { On: 54, Off: 54, Ended: 84, Unavailable: 138, Detailed: 108, Compact: 108 }[value];
  const width = { "Burn subtitles": 239, "Encoding status": 263, "Encoding queue": 263, Progress: 180 }[title] + chip;
  const color = value === "Off" ? muted : value === "Unavailable" ? "79CDFF" : accentColor(options.statusAccent);
  // Build the paths once. Only event positions change during the animation.
  const lines: { x: number; y: number; body: string }[] = [];
  const add = (x: number, y: number, fill: string, tags: string) =>
    lines.push({ x, y, body: "\\bord0\\shad0\\1c&H" + fill + "&" + tags });
  const box = (x: number, y: number, w: number, h: number, r: number, fill: string,
    alpha = "00", blur = 0) =>
    add(x, y, fill, "\\an7\\alpha&H" + alpha + "&\\blur" + blur + "\\p4}" +
      roundedBox(w, h, r, true));

  box(2, 5, width - 4, 56, 28, "150D06", "94", 10);
  box(0, 0, width, 56, 28, ink, "0C");
  // Icon coordinates are relative to the center of a 32-unit square.
  const k = 30 / 32;
  const mark = (x: number, y: number, w: number, h: number, r: number, fill = color) =>
    box(34 + x * k, 28 + y * k, w * k, h * k, r * k, fill);
  if (title === "Burn subtitles") {
    mark(-15, -11.5, 30, 23, 4);
    mark(-11, -2.5, 6, 2.7, 0.95, ink);
    mark(-3, -2.5, 14, 2.7, 0.95, ink);
    mark(-11, 3, 13, 2.7, 0.95, ink);
    mark(4, 3, 7, 2.7, 0.95, ink);
  } else if (value === "Ended") {
    for (const y of [-9, 0, 9]) {
      mark(-14, y - 1.6, 3.2, 3.2, 1.6);
      mark(-7, y - 1.6, y === 9 ? 13 : 21, 3.2, 1.6);
    }
  } else if (value === "Unavailable") {
    mark(-14, -14, 28, 28, 14);
    // Stem and round end caps.
    add(0, 0, ink, "\\an7\\alpha&H00&\\blur0\\p4}m 284 172 l 284 232 260 232 260 172");
    mark(-1.6, -8.6, 3.2, 3.2, 1.6, ink);
    mark(-1.6, -0.6, 3.2, 3.2, 1.6, ink);
    mark(-1.8, 4.7, 3.6, 3.6, 1.8, ink);
  } else {
    mark(-11, -6, 5, 12, 2);
    mark(-2, -13, 5, 26, 2);
    mark(7, -9, 5, 18, 2);
  }
  add(61, 28, white, "\\an4\\fnArial\\b1\\fs25\\fsp0}" + title);
  box(width - chip - 10, 10, chip, 36, 18, color);
  add(width - chip / 2 - 10, 28, ink, "\\an5\\fnArial\\b1\\fs21\\fsp0}" + value);

  // A new setting can arrive while the previous capsule is still moving.
  const from = feedbackOffset;
  const travel = 0.32;
  const rise = from < 0 ? travel : 0;
  const bounce = from < 0 ? Math.min(5, -from / 10) : from;
  const settle = 0.16;
  if (feedbackTimer !== undefined) clearTimeout(feedbackTimer);
  redrawFeedback = () => {
    const size = mp.get_osd_size();
    const aspect = size?.width && size.height ? size.width / size.height : 16 / 9;
    const height = Math.round(Math.max(720, (width + margin * 2) / aspect));
    const canvas = Math.round(height * aspect);
    const left = (canvas - width) / 2;
    let top = 28;
    let clip = "";
    // Reserve room for the shadow and overshoot. Clip the moving capsule
    // below the queue so it never travels through the panel.
    if (panelBounds && panelBounds.top * height < 104 &&
        panelBounds.right * canvas > left - 12 && panelBounds.left * canvas < left + width + 12) {
      const edge = Math.ceil(panelBounds.bottom * height);
      top = edge + margin;
      clip = "\\clip(0," + edge + "," + canvas + "," + height + ")";
    }
    top += feedbackOffset;
    const data = lines.map(line =>
      "{\\pos(" + (left + line.x) + "," + (top + line.y) + ")" + clip + line.body).join("\n");
    if (data === capsule.data && capsule.res_x === canvas && capsule.res_y === height) return;
    capsule.res_x = canvas;
    capsule.res_y = height;
    capsule.data = data;
    capsule.update();
  };

  const start = mp.get_time();
  const step = () => {
    const elapsed = mp.get_time() - start;
    if (elapsed >= 2) {
      feedbackTimer = undefined;
      redrawFeedback = undefined;
      capsule.data = "";
      feedbackOffset = hiddenOffset;
      // Clear all events, but keep the libass font cache for the next shortcut.
      capsule.update();
      return;
    }
    let offset = 0;
    let delay = 2 - elapsed;
    if (options.feedbackMotion) {
      // mpv normally presents overlays with video frames. Spread the travel
      // over several frames even at 24 fps, with a small spring at the end.
      if (elapsed < rise) {
        offset = from + (bounce - from) * Math.sin(elapsed / rise * Math.PI / 2);
        delay = 0.016;
      } else if (bounce && elapsed < rise + settle) {
        offset = bounce * (1 + Math.cos((elapsed - rise) / settle * Math.PI)) / 2;
        delay = 0.016;
      } else if (elapsed < 2 - travel) {
        delay = 2 - travel - elapsed;
      } else {
        offset = hiddenOffset * (1 - Math.sin((2 - elapsed) / travel * Math.PI / 2));
        delay = 0.016;
      }
    }
    feedbackOffset = Math.round(offset);
    redrawFeedback?.();
    feedbackTimer = setTimeout(step, Math.ceil(delay * 1000));
  };
  step();
};
