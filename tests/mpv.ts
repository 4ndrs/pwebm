import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Load the distributed script without starting mpv or touching the user's queue.
// The caller supplies the CLI result for each simulated status timer tick.
export function loadHelper(
  script: string,
  options = {},
  file = "A clip [01].mkv",
  selection: object = {
    cropbox: { w: 120, h: 60, x: 8, y: 6 },
    timestamps: { start: "0.5", end: "1.5" },
  },
) {
  const keys = new Map<string, () => void>();
  const calls: { name: string; args: string[]; detach?: boolean }[] = [];
  const messages: string[] = [];
  const overlays: string[] = [];
  let size = { width: 1280, height: 720 };
  type Pointer = { x: number; y: number };
  let mouse: Pointer = { x: 0, y: 0 };
  let follow: (() => void) | undefined;
  let area: number[] | undefined;
  let enabled = false;
  let drag: ((event: { event: "down" | "up" }) => void) | undefined;
  let resize: (() => void) | undefined;
  let frameTimer: (() => void) | undefined;
  let now = 0;
  let timeout: (() => void) | undefined;
  let timer: (() => void) | undefined;
  type Response = { status: number; stdout: string };
  const cancellations: unknown[] = [];
  let reply: ((ok: boolean, value?: Response) => void) | undefined;
  const mp = {
    get_time: () => now,
    get_osd_size: () => size,
    get_script_name: () => "pwebm_helper",
    input_set_section_mouse_area(_name: string, ...rect: number[]) { area = rect; },
    commandv(command: string, _section: string, arg?: string) {
      if (command === "enable-section") {
        assert(area, "never enable a full-window binding");
        assert(!arg?.includes("allow-vo-dragging"));
        enabled = true;
      }
      if (command === "disable-section") enabled = false;
      return true;
    },
    unobserve_property(callback: () => void) {
      if (callback === follow) follow = undefined;
    },
    observe_property(property: string, _type: string, callback: () => void) {
      if (property === "mouse-pos") {
        follow = callback;
        return;
      }
      assert.equal(property, "osd-dimensions");
      resize = callback;
    },
    create_osd_overlay(format: string) {
      assert.equal(format, "ass-events");
      return {
        data: "",
        update() { overlays.push(this.data); },
        remove() { overlays.push(""); },
      };
    },
    options: {
      read_options(defaults: object, name: string) {
        assert.equal(name, "pwebm-helper");
        Object.assign(defaults, options);
      },
    },
    add_key_binding(key: string | undefined, _name: string, press: () => void, flags?: { complex: boolean }) {
      if (key === undefined) {
        if (flags?.complex) drag = press;
        return;
      }
      keys.set(key, press);
    },
    get_property(name: string) {
      if (name === "path") return file;
      throw new Error(name);
    },
    get_property_native(name: string) {
      if (name === "mouse-pos") return mouse;
      assert.equal(name, "user-data/PureMPV");
      return selection;
    },
    command_native(command: typeof calls[number]) {
      // Copy the arguments out of the script’s VM context.
      calls.push({ ...command, args: [...command.args] });
      assert.equal(command.detach, true, "status must not block mpv");
    },
    abort_async_command(id: unknown) {
      cancellations.push(id);
    },
    command_native_async(command: typeof calls[number], callback: NonNullable<typeof reply>) {
      assert.equal(reply, undefined, "overlapping status requests");
      calls.push({ ...command, args: [...command.args] });
      reply = callback;
      return 1;
    },
    osd_message(message: string) {
      messages.push(message.replace(/\{[^}]*\}/g, ""));
    },
  };
  runInNewContext(readFileSync(script, "utf8"), {
    mp,
    print() {},
    setTimeout(callback: () => void, delay: number) {
      if (delay < 500) {
        assert.equal(frameTimer, undefined);
        frameTimer = callback;
        return 3;
      }
      assert.equal(timeout, undefined);
      timeout = callback;
      return 2;
    },
    clearTimeout(id: number) {
      if (id === 3) frameTimer = undefined;
      else timeout = undefined;
    },
    setInterval(callback: () => void) {
      assert.equal(timer, undefined);
      timer = callback;
      return 1;
    },
    clearInterval() {
      timer = undefined;
    },
  });
  return {
    calls, messages, overlays, cancellations,
    get area() { return enabled ? area : undefined; },
    move(x: number, y: number) {
      mouse = { x, y };
      follow?.();
    },
    button(event: "down" | "up") { drag?.({ event }); },
    resize(width: number, height: number) {
      size = { width, height };
      resize?.();
    },
    press(key: string) {
      const press = keys.get(key);
      assert(press, `Missing mpv binding: ${key}`);
      press();
    },
    advance(seconds: number) {
      now += seconds;
      const frame = frameTimer;
      frameTimer = undefined;
      frame?.();
    },
    timeout() { timeout?.(); },
    poll() { timer?.(); },
    respond(stdout: string, status = 0) {
      const callback = reply;
      reply = undefined;
      callback?.(true, { stdout, status });
    },
    tick(stdout: string, status = 0) {
      timer?.();
      this.respond(stdout, status);
    },
  };
}
