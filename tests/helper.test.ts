import { expect, test } from "bun:test";
import { join } from "node:path";
import type { StatusSchema } from "../src/schema/status";
import { loadHelper } from "./mpv";

const script = join(import.meta.dir, "..", "pwebm-helper.js");

test("mpv sends marks and crop as separate pwebm arguments for both shortcuts", () => {
  const helper = loadHelper(script);
  helper.press("ctrl+o");
  helper.press("ctrl+shift+o");
  const args = [
    "pwebm", "-i", "A clip [01].mkv", "-ss", "0.5", "-to", "1.5", "-vf", "crop=120:60:8:6",
  ];
  expect(helper.calls).toEqual([
    { name: "subprocess", detach: true, args },
    { name: "subprocess", detach: true, args: [...args, "-c:v", "libx264", "-crf", "18"] },
  ]);
});

test("subtitle toggle switches input seeking to output seeking and back", () => {
  const helper = loadHelper(script, {
    executable: "/my tools/pwebm",
    inputSeeking: true,
    keybinding1: "alt+o",
    params1: '--subs-file "a file.srt" -ep -c:a libopus',
  });
  helper.press("alt+o");
  helper.press("ctrl+v");
  helper.press("alt+o");
  helper.press("ctrl+v");
  helper.press("alt+o");
  const input = ["-i", "A clip [01].mkv"];
  const marks = ["-ss", "0.5", "-to", "1.5"];
  const rest = ["-vf", "crop=120:60:8:6", "--subs-file", "a file.srt", "-ep", "-c:a", "libopus"];
  expect(helper.calls[0].args).toEqual(["/my tools/pwebm", ...marks, ...input, ...rest]);
  expect(helper.calls[1].args).toEqual(["/my tools/pwebm", "-subs", ...input, ...marks, ...rest]);
  expect(helper.calls[2].args).toEqual(helper.calls[0].args);
  expect(helper.messages).toEqual(["Burn subtitles: yes", "Burn subtitles: no"]);
});

test("status is opt-in and reports passes, retries and completion", () => {
  const helper = loadHelper(script);
  helper.tick("");
  expect(helper.calls).toHaveLength(0);
  helper.press("ctrl+s");
  const snapshots: StatusSchema[] = [
    { stage: "IDLE" },
    { stage: "FIRST-PASS", current: 1, total: 2, tries: 1 },
    { stage: "SECOND-PASS", current: 1, total: 2, tries: 2, percentage: 50 },
    { stage: "SINGLE-PASS", current: 2, total: 2 },
  ];
  for (const snapshot of snapshots) helper.tick(JSON.stringify(snapshot));
  helper.tick("", 1);
  helper.tick("", 1);
  expect(helper.calls).toHaveLength(5);
  expect(helper.calls[0].args).toEqual(["pwebm", "-status"]);
  expect(helper.messages).toEqual([
    "Show encoding status: yes",
    "Encoder is idling",
    "Encoding 1 of 2: Processing the first pass",
    "Encoding 1 of 2: 50% (try 2)",
    "Encoding 2 of 2: Processing the single pass",
    "All encodings finished!",
  ]);
});
