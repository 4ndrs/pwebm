type Point = { x: number; y: number };

// This mpv JavaScript API isn't in @types/mpv-script. Never fall back to
// a window-wide button binding if the player doesn't support mouse areas.
const setMouseArea = (mp as typeof mp & {
  input_set_section_mouse_area?: (
    section: string, x0: number, y0: number, x1: number, y1: number,
  ) => void;
}).input_set_section_mouse_area;

const section = mp.get_script_name() + "_panel";
const margin = 20;
let frame: {
  left: number; top: number; travelX: number; travelY: number;
  scaleX: number; scaleY: number;
} | undefined;
let placement: Point | undefined;
let grab: Point | undefined;

const pointer = () => {
  const pos = mp.get_property_native("mouse-pos") as Point | undefined;
  if (!frame || !pos || !isFinite(pos.x) || !isFinite(pos.y)) return;
  return { x: pos.x / frame.scaleX, y: pos.y / frame.scaleY };
};

const followPointer = () => {
  const pos = pointer();
  if (!pos || !grab || !frame || !placement || !lastStatus) return;
  // Store fractions of the available space, so placement survives resizing.
  const fraction = (distance: number, travel: number, fallback: number) =>
    travel ? Math.max(0, Math.min(1, distance / travel)) : fallback;
  placement = {
    x: fraction(pos.x - grab.x - margin, frame.travelX, placement.x),
    y: fraction(pos.y - grab.y - margin, frame.travelY, placement.y),
  };
  drawStatus(lastStatus);
};

const stopDragging = () => {
  if (grab) mp.unobserve_property(followPointer);
  grab = undefined;
};

let snapTimer: number | undefined;
const cancelSnap = () => {
  if (snapTimer !== undefined) clearTimeout(snapTimer);
  snapTimer = undefined;
};

const snapToEdges = () => {
  if (!options.statusSnap || !frame || !placement) return;
  const edge = (fraction: number, travel: number) => {
    const nearest = Math.round(fraction);
    return travel && Math.abs(nearest - fraction) * travel <= 24 ? nearest : fraction;
  };
  const from = placement;
  const x = edge(from.x, frame.travelX);
  const y = edge(from.y, frame.travelY);
  if (x === from.x && y === from.y) return;

  // A critically damped spring settles in about 160 ms without overshooting.
  const start = mp.get_time();
  const step = () => {
    snapTimer = undefined;
    if (!lastStatus || !frame) return;
    const t = (mp.get_time() - start) * 40;
    const remaining = t < 6.4 ? (1 + t) * Math.exp(-t) : 0;
    placement = { x: x + (from.x - x) * remaining, y: y + (from.y - y) * remaining };
    drawStatus(lastStatus);
    if (remaining && frame) snapTimer = setTimeout(step, 16);
  };
  snapTimer = setTimeout(step, 16);
};

const panelButton = (event: mp.UserInputCommand & { canceled?: boolean }) => {
  if (event.canceled) {
    stopDragging();
    return;
  }
  if (event.event === "down") {
    const pos = pointer();
    if (!pos || !frame || grab) return;
    cancelSnap();
    grab = { x: pos.x - frame.left, y: pos.y - frame.top };
    mp.observe_property("mouse-pos", "native", followPointer);
  } else if (event.event === "up" && grab) {
    followPointer();
    stopDragging();
    snapToEdges();
  }
};

const disablePanelInput = () => {
  cancelSnap();
  stopDragging();
  if (frame) mp.commandv("disable-section", section);
  frame = undefined;
};

const panelPosition = (
  size: mp.OSDSize | undefined, canvasWidth: number, canvasHeight: number,
  width: number, height: number,
) => {
  const travelX = Math.max(0, canvasWidth - width - 2 * margin);
  const travelY = Math.max(0, canvasHeight - height - 2 * margin);
  placement ??= {
    x: /^(top|bottom)-left$/.test(options.statusPosition) ? 0 : 1,
    y: /^bottom-(left|right)$/.test(options.statusPosition) ? 1 : 0,
  };
  const left = margin + Math.round(placement.x * travelX);
  const top = margin + Math.round(placement.y * travelY);
  if (!size?.width || !size.height || !setMouseArea || !options.statusDraggable) {
    disablePanelInput();
    return { left, top };
  }

  const scaleX = size.width / canvasWidth;
  const scaleY = size.height / canvasHeight;
  if (!frame || frame.left !== left || frame.top !== top ||
      frame.scaleX !== scaleX || frame.scaleY !== scaleY ||
      frame.travelX !== travelX || frame.travelY !== travelY) {
    const enable = !frame;
    if (enable) {
      mp.commandv("define-section", section,
        "MBTN_LEFT script-binding " + mp.get_script_name() + "/drag-status\nMBTN_LEFT_DBL ignore", "force");
    }
    // Set the hit box before enabling. mpv handles window dragging everywhere else.
    setMouseArea(section, Math.round(left * scaleX), Math.round(top * scaleY),
      Math.round((left + width) * scaleX), Math.round((top + height) * scaleY));
    frame = { left, top, travelX, travelY, scaleX, scaleY };
    if (enable) mp.commandv("enable-section", section);
  }
  return { left, top };
};
