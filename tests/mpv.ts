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
  let timer: (() => void) | undefined;
  let result: { status: number; stdout: string };
  const mp = {
    options: {
      read_options(defaults: object, name: string) {
        assert.equal(name, "pwebm-helper");
        Object.assign(defaults, options);
      },
    },
    add_key_binding(key: string, _name: string, press: () => void) {
      keys.set(key, press);
    },
    get_property(name: string) {
      if (name === "path") return file;
      if (name.startsWith("osd-ass-cc/")) return "";
      throw new Error(name);
    },
    get_property_native(name: string) {
      assert.equal(name, "user-data/PureMPV");
      return selection;
    },
    command_native(command: typeof calls[number]) {
      // Copy the arguments out of the script’s VM context.
      calls.push({ ...command, args: [...command.args] });
      return result;
    },
    osd_message(message: string) {
      messages.push(message.replace(/\{[^}]*\}/g, ""));
    },
  };
  runInNewContext(readFileSync(script, "utf8"), {
    mp,
    print() {},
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
    calls, messages,
    press(key: string) {
      const press = keys.get(key);
      assert(press, `Missing mpv binding: ${key}`);
      press();
    },
    tick(stdout: string, status = 0) {
      result = { stdout, status };
      timer?.();
    },
  };
}
