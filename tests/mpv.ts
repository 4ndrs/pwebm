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
  bridge = false,
) {
  const keys = new Map<string, () => void>();
  const calls: { name: string; args: string[]; detach?: boolean }[] = [];
  const messages: string[] = [];
  const overlays: string[] = [];
  const feedback: string[] = [];
  let size = { width: 1280, height: 720 };
  type Pointer = { x: number; y: number };
  let mouse: Pointer = { x: 0, y: 0 };
  let follow: (() => void) | undefined;
  let area: number[] | undefined;
  let enabled = false;
  let drag: ((event: { event: "down" | "up" }) => void) | undefined;
  let resize: (() => void) | undefined;
  let scale: ((name: string, value: number | undefined) => void) | undefined;
  let feedbackSize: number[] | undefined;
  let overlaySize: number[] | undefined;
  const timers = new Map<number, { due: number; callback: () => void }>();
  let nextTimer = 1;
  let now = 0;
  let timer: (() => void) | undefined;
  type Response = { status: number; stdout: string; stderr: string };
  const cancellations: unknown[] = [];
  type Reply = (ok: boolean, value?: Response) => void;
  let nextCommand = 1;
  const replies = new Map<number, { channel: string; callback: Reply }>();
  const ipc: string[][] = [];
  const handlers = new Map<string, (...args: string[]) => void>();
  const forced = new Map<string, string>();
  const mp = {
    add_forced_key_binding(key: string, name: string, press: () => void) {
      forced.set(name, key);
      keys.set(key, press);
    },
    remove_key_binding(name: string) {
      keys.delete(forced.get(name)!);
      forced.delete(name);
    },
    register_script_message: bridge ? (key: string, handler: (...args: string[]) => void) => handlers.set(key, handler) : undefined,
    get_time: () => now,
    get_osd_size: () => size,
    get_script_name: () => "pwebm_helper",
    input_set_section_mouse_area(_name: string, ...rect: number[]) { area = rect; },
    commandv(command: string, _section: string, arg?: string) {
      if (command === "script-message-to") ipc.push(Array.from(arguments));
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
      if (property === "display-hidpi-scale") {
        scale = callback;
        return;
      }
      if (property === "mouse-pos") {
        follow = callback;
        return;
      }
      assert.equal(property, "osd-dimensions");
      resize = callback;
    },
    create_osd_overlay(format: string) {
      assert.equal(format, "ass-events");
      let history: string[] | undefined;
      return {
        data: "", res_x: 0, res_y: 0,
        update() {
          history ??= this.data.includes("PWEBM") ? overlays : feedback;
          if (history === feedback) feedbackSize = [this.res_x, this.res_y];
          else overlaySize = [this.res_x, this.res_y];
          history.push(this.data);
        },
        remove() { history?.push(""); },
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
      if (Array.isArray(command)) {
        ipc.push([...command]);
        return { client_id: ipc.length };
      }
      // Copy the arguments out of the script’s VM context.
      calls.push({ ...command, args: [...command.args] });
      assert.equal(command.detach, true, "status must not block mpv");
    },
    abort_async_command(id: unknown) {
      cancellations.push(id);
    },
    command_native_async(command: typeof calls[number], callback: Reply) {
      const channel = command.args[1] === "--mpv-queue" && command.args[2] ? "action" : command.args[1];
      if (channel !== "action") {
        for (const [id, request] of replies) {
          if (!cancellations.includes(id)) assert.notEqual(request.channel, channel, "overlapping polls");
        }
      }
      calls.push({ ...command, args: [...command.args] });
      const id = nextCommand++;
      replies.set(id, { channel, callback });
      return id;
    },
    osd_message(message: string) {
      messages.push(message.replace(/\{[^}]*\}/g, ""));
    },
  };
  runInNewContext(readFileSync(script, "utf8"), {
    mp,
    print() {},
    setTimeout(callback: () => void, delay: number) {
      const id = ++nextTimer;
      timers.set(id, { due: now + delay / 1000, callback });
      return id;
    },
    clearTimeout(id: number) { timers.delete(id); },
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
    calls, messages, overlays, feedback, cancellations, ipc,
    message(name: string, ...args: string[]) { handlers.get(name)?.(...args); },
    get pendingTimers() { return timers.size; },
    get area() { return enabled ? area : undefined; },
    get feedbackSize() { return feedbackSize; },
    get overlaySize() { return overlaySize; },
    displayScale(value?: number) { scale?.("display-hidpi-scale", value); },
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
      for (const [id, timer] of [...timers]) {
        if (timer.due <= now && timers.delete(id)) timer.callback();
      }
    },
    poll() { timer?.(); },
    respond(stdout: string, status = 0, stderr = "", id = replies.keys().next().value) {
      if (id === undefined) return;
      const request = replies.get(id);
      replies.delete(id);
      request?.callback(true, { stdout, status, stderr });
    },
    tick(stdout: string, status = 0, stderr = "") {
      timer?.();
      this.respond(stdout, status, stderr);
    },
  };
}
