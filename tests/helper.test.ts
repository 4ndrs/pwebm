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
  expect(helper.overlays[0]).toContain("Waiting");
  expect(helper.overlays[1]).toContain("Pass 1");
  expect(helper.overlays[2]).toContain("50%");
  expect(helper.overlays[2]).toContain("Try 2");
  expect(helper.overlays[3]).toContain("Single pass");
  expect(helper.overlays[3]).not.toContain("%");
  helper.tick("", 1);
  helper.tick("", 1);
  expect(helper.overlays.at(-1)).toBe("");
  expect(helper.calls).toHaveLength(5);
  expect(helper.calls[0].args).toEqual(["pwebm", "-status"]);
  expect(helper.messages).toEqual([
    "Show encoding status: yes",
    "Encoding queue ended",
  ]);
});

test("slow status queries stay asynchronous and never overlap", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  helper.poll();
  helper.poll();
  expect(helper.calls).toHaveLength(1);
  helper.press("ctrl+v");
  expect(helper.messages).toEqual(["Burn subtitles: yes"]);
  helper.respond('{"stage":"IDLE"}');
  helper.poll();
  expect(helper.calls).toHaveLength(2);
});

test("late replies cannot stop a new encode or restore a hidden display", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  helper.poll();
  helper.press("ctrl+o");
  helper.respond("", 1);
  helper.poll();
  expect(helper.calls).toHaveLength(3);
  helper.press("ctrl+s");
  helper.press("ctrl+s");
  helper.respond("", 1);
  helper.poll();
  expect(helper.calls).toHaveLength(4);
  helper.press("ctrl+s");
  helper.respond('{"stage":"FIRST-PASS","current":1,"total":1,"tries":1}');
  expect(helper.messages.at(-1)).toBe("Show encoding status: no");
  expect(helper.overlays).toHaveLength(0);
  expect(helper.cancellations).toEqual([1, 1]);
});

test("unchanged status stays visible without redrawing or replacing normal OSD", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  const reply = '{"stage":"SECOND-PASS","current":1,"total":4,"tries":1,"percentage":68}';
  helper.tick(reply);
  helper.press("ctrl+v");
  helper.tick(reply);
  expect(helper.messages).toEqual(["Burn subtitles: yes"]);
  expect(helper.overlays).toHaveLength(1);
  expect(helper.overlays[0]).toContain("1 / 4");
  expect(helper.overlays[0]).toContain("68%");
  helper.resize(720, 1280);
  expect(helper.overlays).toHaveLength(2);
  helper.press("ctrl+s");
  expect(helper.overlays.at(-1)).toBe("");
  helper.tick(reply);
  expect(helper.calls).toHaveLength(2);
});

test("details show how many requests are waiting without polling again", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  helper.tick('{"stage":"FIRST-PASS","current":2,"total":5,"tries":2}');
  helper.press("ctrl+shift+s");
  const detailed = helper.overlays.at(-1)!;
  expect(detailed).toContain("3 queued");
  expect(detailed).toContain("Attempt 2");
  expect(detailed).not.toContain("%");
  helper.press("ctrl+shift+s");
  expect(helper.overlays.at(-1)).toBe(helper.overlays[0]);
  expect(helper.calls).toHaveLength(1);
});

test("detailed mode works on startup and distinguishes zero from unknown", () => {
  const helper = loadHelper(script, { showEncodingStatus: true, statusDetails: true });
  helper.tick('{"stage":"SINGLE-PASS","current":1,"total":1,"percentage":0}');
  expect(helper.overlays.at(-1)).toContain("0%");
  expect(helper.overlays.at(-1)).toContain("0 queued");
  helper.tick('{"stage":"SINGLE-PASS","current":1,"total":1}');
  expect(helper.overlays.at(-1)).not.toContain("%");
});

test("the overlay honors placement and styling options without accepting ASS input", () => {
  const helper = loadHelper(script, {
    showEncodingStatus: true, statusPosition: "bottom-left", statusScale: 1.5,
    statusOpacity: 100, statusAccent: "FF6600",
  });
  helper.tick('{"stage":"SINGLE-PASS","current":1,"total":1,"percentage":102}');
  const overlay = helper.overlays[0];
  expect(overlay).toContain("100%");
  expect(overlay).toContain("0066FF");
  expect(overlay).toContain("pos(20,378)");
  expect(overlay).toContain("alpha&H00&");
  helper.tick('{"stage":"SINGLE-PASS","current":"{bad}","total":1}');
  expect(helper.overlays.at(-1)).not.toContain("{bad}");
});

test("an unresponsive status command is cancelled and cannot leave stale progress", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  helper.tick('{"stage":"FIRST-PASS","current":1,"total":1,"tries":1}');
  helper.poll();
  helper.timeout();
  expect(helper.cancellations).toHaveLength(1);
  helper.respond('{"stage":"SINGLE-PASS","current":1,"total":1}');
  expect(helper.overlays.at(-1)).toBe("");
  expect(helper.messages.at(-1)).toBe("Encoding status unavailable");
});
