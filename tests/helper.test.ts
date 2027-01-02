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
  expect(helper.messages).toEqual([]);
  expect(helper.feedback[0]).toMatch(/Burn subtitles[\s\S]*}On$/);
  expect(helper.feedback.at(-1)).toMatch(/Burn subtitles[\s\S]*}Off$/);
  expect(helper.area).toBeUndefined();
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
  helper.tick("", 1, "No current main instance running\n");
  helper.tick("", 1, "No current main instance running\n");
  expect(helper.overlays.at(-1)).toBe("");
  expect(helper.calls).toHaveLength(5);
  expect(helper.calls[0].args).toEqual(["pwebm", "-status"]);
  expect(helper.feedback[0]).toMatch(/Encoding status[\s\S]*}On$/);
  expect(helper.feedback.at(-1)).toMatch(/Encoding queue[\s\S]*}Ended$/);
  expect(helper.messages).toEqual([]);
});

test("slow status queries stay asynchronous and never overlap", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  helper.poll();
  helper.poll();
  expect(helper.calls).toHaveLength(1);
  helper.press("ctrl+v");
  expect(helper.feedback.at(-1)).toContain("Burn subtitles");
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
  expect(helper.feedback.at(-1)).toMatch(/Encoding status[\s\S]*}Off$/);
  expect(helper.overlays).toHaveLength(0);
  expect(helper.cancellations).toEqual([2, 3]);
});

test("unchanged status stays visible without redrawing or replacing normal OSD", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  const reply = '{"stage":"SECOND-PASS","current":1,"total":4,"tries":1,"percentage":68}';
  helper.tick(reply);
  helper.press("ctrl+v");
  helper.tick(reply);
  expect(helper.feedback.at(-1)).toContain("Burn subtitles");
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

test("details use the active request’s snapshot and restore current compact progress", () => {
  const helper = loadHelper(script, { showEncodingStatus: true, feedbackMotion: false });
  helper.tick('{"stage":"FIRST-PASS","current":2,"total":5,"tries":2}');
  helper.press("ctrl+shift+s");
  expect(helper.calls.at(-1)!.args[1]).toBe("--mpv-queue");
  helper.respond(JSON.stringify({ ...snapshot, progress: {
    stage: "SECOND-PASS", current: 1, total: 2, tries: 2, percentage: 67,
  }}));
  const detailed = helper.overlays.at(-1)!;
  for (const text of ["long.mkv", "Pass 2 of 2", "Attempt 2", "67%", "1 waiting", "NEXT",
    "Pause queue", "Encode next", "Cancel"]) expect(detailed).toContain(text);
  helper.tick('{"stage":"SINGLE-PASS","current":2,"total":2,"percentage":99}');
  expect(helper.overlays.at(-1)).toBe(detailed);
  helper.advance(1);
  helper.respond(JSON.stringify({ ...snapshot, session: crypto.randomUUID(), progress: {
    stage: "FIRST-PASS", current: 1, total: 2, tries: 1, percentage: 78,
  }}));
  expect(helper.overlays.at(-1)).not.toContain("%");
  helper.press("ctrl+shift+s");
  expect(helper.overlays.at(-1)).toContain("99%");
  expect(() => helper.press("DOWN")).toThrow();
});

test("detailed mode starts on live status and distinguishes zero from unknown", () => {
  const helper = loadHelper(script, { showEncodingStatus: true, statusDetails: true });
  helper.tick('{"stage":"SINGLE-PASS","current":1,"total":1,"percentage":0}');
  helper.respond(JSON.stringify({ ...snapshot, progress: {
    stage: "SINGLE-PASS", current: 1, total: 2, percentage: 0,
  }}));
  expect(helper.overlays.at(-1)).toContain("0%");
  helper.advance(1);
  helper.respond(JSON.stringify(snapshot));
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
  helper.advance(5);
  expect(helper.cancellations).toHaveLength(1);
  helper.respond('{"stage":"SINGLE-PASS","current":1,"total":1}');
  expect(helper.overlays.at(-1)).toBe("");
  expect(helper.feedback.at(-1)).toContain("Unavailable");
});

test("only the visible panel claims clicks and a drag preserves the grab point", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  const reply = '{"stage":"SINGLE-PASS","current":1,"total":1,"percentage":68}';
  expect(helper.area).toBeUndefined();
  helper.tick(reply);
  expect(helper.area).toEqual([990, 20, 1260, 102]);
  helper.move(1000, 50);
  helper.button("down");
  helper.move(530, 240);
  helper.button("up");
  helper.move(1100, 350);
  helper.tick(reply);
  expect(helper.overlays.at(-1)).toContain("pos(520,210)");
  expect(helper.area).toEqual([520, 210, 790, 292]);
  helper.press("ctrl+s");
  expect(helper.area).toBeUndefined();
  helper.press("ctrl+s");
  helper.tick(reply);
  expect(helper.area).toEqual([520, 210, 790, 292]);
  helper.tick("", 1, "No current main instance running\n");
  expect(helper.area).toBeUndefined();
});

test("releasing near an edge settles just that axis and tracks window size", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  helper.tick('{"stage":"SINGLE-PASS","current":1,"total":1,"percentage":68}');
  helper.move(1000, 50);
  helper.button("down");
  helper.move(45, 350);
  helper.button("up");
  expect(helper.area).toEqual([35, 320, 305, 402]);
  helper.advance(0.04);
  expect(helper.area![0]).toBeGreaterThan(20);
  expect(helper.area![0]).toBeLessThan(35);
  helper.advance(0.2);
  expect(helper.area).toEqual([20, 320, 290, 402]);
  helper.resize(2560, 1440);
  expect(helper.area).toEqual([20, 681, 290, 763]);
  helper.displayScale(2);
  expect(helper.area).toEqual([40, 640, 580, 804]);
  helper.move(60, 700);
  helper.button("down");
  helper.move(1974, 1270);
  helper.button("up");
  helper.advance(0.2);
  expect(helper.area).toEqual([1980, 1236, 2520, 1400]);
  helper.press("ctrl+shift+s");
  helper.advance(.3);
  expect(helper.area).toEqual([1568, 918, 2520, 1400]);
  expect(helper.calls).toHaveLength(2);
});

test("hiding the panel during a snap or drag releases the mouse and stops redraws", () => {
  for (const release of [false, true]) {
    const helper = loadHelper(script, { showEncodingStatus: true });
    helper.tick('{"stage":"FIRST-PASS","current":1,"total":1,"tries":1}');
    helper.move(1000, 50);
    helper.button("down");
    helper.move(45, 350);
    if (release) helper.button("up");
    helper.press("ctrl+s");
    helper.move(500, 300);
    helper.advance(0.2);
    expect(helper.area).toBeUndefined();
    expect(helper.overlays.at(-1)).toBe("");
  }
});

test("mouse controls and magnetic edges can be disabled independently", () => {
  const reply = '{"stage":"SINGLE-PASS","current":1,"total":1,"percentage":68}';
  const fixed = loadHelper(script, { showEncodingStatus: true, statusDraggable: false });
  fixed.tick(reply);
  expect(fixed.area).toBeUndefined();
  expect(fixed.overlays).toHaveLength(1);
  const free = loadHelper(script, { showEncodingStatus: true, statusSnap: false });
  free.tick(reply);
  free.move(1000, 50);
  free.button("down");
  free.move(45, 350);
  free.button("up");
  free.advance(0.2);
  expect(free.area).toEqual([35, 320, 305, 402]);
});

test("dragging vertically in a narrow window preserves the configured side", () => {
  const helper = loadHelper(script, { showEncodingStatus: true, statusPosition: "top-left" });
  helper.resize(310, 720);
  helper.tick('{"stage":"FIRST-PASS","current":1,"total":1,"tries":1}');
  helper.move(50, 50);
  helper.button("down");
  helper.move(120, 300);
  helper.button("up");
  helper.resize(1280, 720);
  expect(helper.area).toEqual([20, 270, 290, 338]);
});

test("an absent queue at startup is quiet, a failed query is unavailable", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  helper.tick("", 1, "No current main instance running\n");
  expect(helper.feedback).toEqual([]);
  helper.press("ctrl+o");
  helper.tick('{"stage":"IDLE"}');
  helper.tick("", 1, "Couldn't get the status of the main instance\n");
  expect(helper.feedback.at(-1)).toContain("Unavailable");
  expect(helper.area).toBeUndefined();
  helper.press("ctrl+shift+s");
  helper.respond("", 1, "No current main instance running\n");
  expect(helper.overlays.at(-1)).toContain("No running queue");
});

test("a stale failure cannot replace a newer shortcut while monitoring resumes", () => {
  const helper = loadHelper(script, { showEncodingStatus: true });
  helper.tick('{"stage":"IDLE"}');
  helper.poll();
  helper.press("ctrl+o");
  helper.press("ctrl+v");
  helper.respond("", 1, "No current main instance running\n");
  expect(helper.feedback.at(-1)).toContain("Burn subtitles");
  helper.tick('{"stage":"SINGLE-PASS","current":1,"total":1}');
  expect(helper.overlays.at(-1)).toContain("Single pass");
});

function capsuleTop(helper: ReturnType<typeof loadHelper>) {
  // The second event paints the capsule over its soft shadow.
  return Number(helper.feedback.at(-1)?.split("\n")[1]?.match(/pos\([^,]+,([-.\d]+)\)/)?.[1]);
}

test("feedback moves in small steps even when sampled at movie frame rates", () => {
  for (const fps of [24, 30]) {
    const helper = loadHelper(script);
    helper.press("ctrl+v");
    // Only the part below the top edge of the video is visible.
    const bottom = () => Math.max(0, capsuleTop(helper) + 56);
    let previous = bottom();
    for (let frame = 1; frame <= 2 * fps; frame++) {
      helper.advance(1 / fps);
      const current = helper.feedback.at(-1) ? bottom() : 0;
      // Never skip more than a quarter of the trip in one video frame.
      expect(Math.abs(current - previous)).toBeLessThanOrEqual(21);
      previous = current;
    }
  }
});

test("feedback springs in, rests without redrawing, then slides up and stops", () => {
  const helper = loadHelper(script);
  helper.press("ctrl+v");
  expect(capsuleTop(helper)).toBeLessThan(0);
  helper.advance(0.32);
  expect(capsuleTop(helper)).toBeGreaterThan(28);
  helper.advance(0.18);
  expect(capsuleTop(helper)).toBe(28);
  const frames = helper.feedback.length;
  helper.advance(1);
  expect(helper.feedback).toHaveLength(frames);
  helper.advance(0.45);
  expect(capsuleTop(helper)).toBeLessThan(28);
  helper.advance(0.2);
  expect(helper.feedback.at(-1)).toBe("");
  expect(helper.pendingTimers).toBe(0);
});

test("motion-free feedback replaces the old message and resets its lifetime", () => {
  const helper = loadHelper(script, { feedbackMotion: false, statusAccent: "FF6600" });
  helper.press("ctrl+v");
  expect(helper.feedback[0]).toContain("0066FF");
  expect(capsuleTop(helper)).toBe(28);
  helper.advance(1.7);
  helper.press("ctrl+s");
  helper.advance(0.5);
  expect(helper.feedback).toHaveLength(2);
  expect(helper.feedback.at(-1)).toContain("Encoding status");
  helper.advance(1.6);
  expect(helper.feedback.at(-1)).toBe("");
  expect(helper.pendingTimers).toBe(0);
});

test("feedback avoids a dragged queue, returns above it and fits portrait playback", () => {
  const helper = loadHelper(script, { feedbackMotion: false, showEncodingStatus: true });
  helper.tick('{"stage":"FIRST-PASS","current":1,"total":1,"tries":1}');
  helper.press("ctrl+v");
  expect(capsuleTop(helper)).toBe(28);
  helper.move(1000, 40);
  helper.button("down");
  helper.move(510, 40);
  expect(helper.area).toEqual([500, 20, 770, 88]);
  expect(capsuleTop(helper)).toBeGreaterThan(88);
  helper.move(510, 360);
  helper.button("up");
  expect(capsuleTop(helper)).toBe(28);
  helper.resize(310, 720);
  expect(helper.feedback.at(-1)).toContain("pos(20,28)");
  helper.advance(2.1);
  const frames = helper.feedback.length;
  helper.resize(1280, 720);
  expect(helper.feedback).toHaveLength(frames);
});

test("feedback clears even a fixed, enlarged queue during entry and exit", () => {
  const helper = loadHelper(script, {
    showEncodingStatus: true, statusDraggable: false, statusScale: 2,
  });
  helper.resize(720, 720);
  helper.press("ctrl+v");
  helper.tick('{"stage":"FIRST-PASS","current":1,"total":1,"tries":1}');
  expect(helper.feedback.at(-1)).toContain("\\clip(");
  helper.advance(0.5);
  expect(capsuleTop(helper)).toBeGreaterThan(176);
  helper.advance(1.45);
  expect(helper.feedback.at(-1)).toContain("\\clip(");
  expect(helper.area).toBeUndefined();
});

test("repeated toggles replace visible feedback in place without an old exit", () => {
  const helper = loadHelper(script);
  helper.press("ctrl+v");
  helper.advance(1.7);
  helper.press("ctrl+v");
  expect(helper.feedback.at(-1)).toMatch(/Burn subtitles[\s\S]*}Off$/);
  expect(capsuleTop(helper)).toBe(28);
  helper.advance(0.5);
  expect(capsuleTop(helper)).toBe(28);
  expect(helper.pendingTimers).toBe(1);
  helper.advance(1.6);
  expect(helper.pendingTimers).toBe(0);
});

test("replacing feedback mid-flight continues from its visible position", () => {
  for (const time of [0.1, 1.9]) {
    const helper = loadHelper(script);
    helper.press("ctrl+v");
    helper.advance(time);
    const top = capsuleTop(helper);
    expect(top).toBeLessThan(28);
    helper.press("ctrl+v");
    expect(helper.feedback.at(-1)).toMatch(/Burn subtitles[\s\S]*}Off$/);
    expect(capsuleTop(helper)).toBe(top);
    helper.advance(0.5);
    expect(capsuleTop(helper)).toBe(28);
    helper.advance(1.6);
    expect(helper.pendingTimers).toBe(0);
  }
});

test("resizing preserves the on-screen sizes of feedback and the panel", () => {
  const helper = loadHelper(script, { feedbackMotion: false, showEncodingStatus: true });
  helper.tick('{"stage":"FIRST-PASS","current":1,"total":1,"tries":1}');
  helper.press("ctrl+v");
  for (const [width, height] of [[864, 486], [1920, 1080], [720, 1280]]) {
    helper.resize(width, height);
    expect(helper.feedbackSize).toEqual([width, height]);
    expect(helper.area).toEqual([width - 290, 20, width - 20, 88]);
  }
  helper.resize(1920, 1080);
  helper.displayScale(1.5);
  expect(helper.feedbackSize).toEqual([1280, 720]);
  expect(helper.area).toEqual([1485, 30, 1890, 132]);
  helper.displayScale();
  expect(helper.feedbackSize).toEqual([1920, 1080]);
  expect(helper.area).toEqual([1630, 20, 1900, 88]);
  expect(helper.calls).toHaveLength(1);
});

test("a short window still fits the capsule on the free side of the panel", () => {
  for (const statusPosition of ["top-right", "bottom-right"]) {
    const helper = loadHelper(script, {
      showEncodingStatus: true, feedbackMotion: false, statusDetails: true, statusPosition,
    });
    helper.resize(320, 130);
    helper.tick('{"stage":"SECOND-PASS","current":1,"total":1,"tries":1,"percentage":68}');
    helper.press("ctrl+v");
    const [, panelTop, , panelBottom] = helper.area!;
    const scale = 130 / helper.feedbackSize![1];
    const top = capsuleTop(helper) * scale;
    const bottom = top + 56 * scale;
    expect(panelTop).toBeGreaterThanOrEqual(0);
    expect(panelBottom).toBeLessThanOrEqual(130);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeLessThanOrEqual(130);
    expect(top >= panelBottom || bottom <= panelTop).toBe(true);
    helper.resize(1280, 720);
    expect(helper.feedbackSize).toEqual([1280, 720]);
    expect(helper.area![2] - helper.area![0]).toBe(476);
  }
});

test("the helper discovers the installed bridge, subscribes once and ignores messages after hiding", () => {
  const helper = loadHelper(script, { executable: "/my tools/pwebm", showEncodingStatus: true }, undefined, undefined, true);
  expect(helper.calls[0].args).toEqual(["/my tools/pwebm", "--mpv-bridge"]);
  helper.respond("/my tools/pwebm-bridge.run\n");
  expect(helper.ipc).toEqual([
    ["load-script", "/my tools/pwebm-bridge.run"],
    ["script-message-to", "@1", "subscribe", "pwebm_helper", "1"],
  ]);
  const line = '{"stage":"SINGLE-PASS","current":1,"total":1,"percentage":36}';
  helper.message("pwebm-status", "1", "snapshot", line);
  expect(helper.overlays.at(-1)).toContain("36%");
  helper.poll();
  helper.press("ctrl+shift+o");
  expect(helper.calls).toHaveLength(2);
  helper.press("ctrl+s");
  expect(helper.ipc.at(-1)).toEqual(["script-message-to", "@1", "stop"]);
  helper.message("pwebm-status", "1", "snapshot", line);
  expect(helper.overlays.at(-1)).toBe("");
});

test("older CLIs and bridges that fail to start fall back to asynchronous status", () => {
  for (const path of ["", "/tmp/pwebm-bridge.run"]) {
    const helper = loadHelper(script, { showEncodingStatus: true }, undefined, undefined, true);
    helper.respond(path, path ? 0 : 1);
    helper.advance(6);
    helper.tick('{"stage":"FIRST-PASS","tries":1,"current":1,"total":1}');
    expect(helper.calls[1].args).toEqual(["pwebm", "-status"]);
    expect(helper.overlays.at(-1)).toContain("Pass 1 of 2");
  }
});

test("an old queue ending just after a shortcut cannot hide the next encode", () => {
  const helper = loadHelper(script, { showEncodingStatus: true }, undefined, undefined, true);
  helper.respond("/tmp/pwebm-bridge.run");
  helper.message("pwebm-status", "1", "snapshot", '{"stage":"FIRST-PASS","tries":1,"current":1,"total":1}');
  helper.press("ctrl+o");
  helper.message("pwebm-status", "1", "ended");
  expect(helper.calls.at(-1)?.args).toEqual(["pwebm", "--mpv-bridge"]);
  helper.respond("/tmp/pwebm-bridge.run");
  helper.message("pwebm-status", "4", "snapshot", '{"stage":"SINGLE-PASS","current":1,"total":1,"percentage":6}');
  helper.message("pwebm-status", "1", "ended");
  expect(helper.overlays.at(-1)).toContain("6%");
  helper.message("pwebm-status", "4", "ended");
  expect(helper.overlays.at(-1)).toBe("");
  expect(helper.feedback.at(-1)).toContain("Ended");
});

const snapshot = {
  progress: { stage: "FIRST-PASS", current: 1, total: 2, tries: 1 },
  session: "239c0224-fc03-4847-bd91-f867c9fd0c8b", paused: false,
  requests: [
    { id: 1, active: true, label: "long.mkv", ranges: [] },
    { id: 2, active: false, label: "short.webm", ranges: [] },
  ],
};

test("queue panel is opt-in and stops fetching when closed", () => {
  expect(() => loadHelper(script).press("ctrl+g")).toThrow();
  const helper = loadHelper(script, { queueKeybinding: "ctrl+g" });
  helper.press("ctrl+g");
  expect(helper.calls[0].args).toEqual(["pwebm", "--mpv-queue"]);
  helper.respond(JSON.stringify(snapshot));
  expect(helper.overlays.at(-1)).toMatch(/long.mkv[\s\S]*short.webm/);
  helper.advance(2);
  helper.press("ESC");
  helper.respond(JSON.stringify(snapshot));
  helper.advance(10);
  expect(helper.calls).toHaveLength(2);
  expect(helper.overlays.at(-1)).toBe("");
  expect(() => helper.press("ESC")).toThrow();
});

test("queue navigation targets a waiting ID and dispatch controls leave playback alone", () => {
  const helper = loadHelper(script, { queueKeybinding: "ctrl+g" });
  helper.press("ctrl+g");
  helper.respond(JSON.stringify(snapshot));
  helper.press("ENTER");
  expect(helper.calls).toHaveLength(1);
  helper.press("DOWN");
  helper.press("ENTER");
  expect(JSON.parse(helper.calls.at(-1)!.args[2])).toEqual({
    session: snapshot.session, action: "--prioritize", id: 2, active: false,
  });
  helper.respond(JSON.stringify(snapshot));
  helper.press("p");
  expect(JSON.parse(helper.calls.at(-1)!.args[2]).action).toBe("--pause-queue");
  helper.respond(JSON.stringify({ ...snapshot, paused: true }));
  expect(helper.overlays.at(-1)).toContain("finish");
  helper.press("p");
  expect(JSON.parse(helper.calls.at(-1)!.args[2]).action).toBe("--resume-queue");
});

test("cancel confirmation survives reorder but expires on restart or transition to active", () => {
  for (const change of [{ ...snapshot, session: crypto.randomUUID() }, {
    ...snapshot, requests: [{ ...snapshot.requests[1], active: true }],
  }]) {
    const helper = loadHelper(script, { queueKeybinding: "ctrl+g" });
    helper.press("ctrl+g");
    helper.respond(JSON.stringify(snapshot));
    helper.press("DOWN");
    helper.press("x");
    expect(helper.overlays.at(-1)).toContain("Cancel #2");
    expect(helper.calls).toHaveLength(1);
    helper.advance(2);
    helper.respond(JSON.stringify(change));
    helper.press("ENTER");
    expect(helper.calls).toHaveLength(2);
    helper.press("DOWN");
    helper.press("x");
    helper.advance(2);
    helper.respond(JSON.stringify({ ...change, requests: [...change.requests].reverse() }));
    helper.press("ENTER");
    const row = change.requests[0];
    expect(JSON.parse(helper.calls.at(-1)!.args[2])).toEqual({
      session: change.session, action: "--cancel", id: row.id, active: row.active,
    });
  }
});

test("an unavailable queue clears confirmation without selecting a replacement", () => {
  const helper = loadHelper(script, { queueKeybinding: "ctrl+g" });
  helper.press("ctrl+g");
  helper.respond(JSON.stringify(snapshot));
  helper.press("x");
  helper.advance(2);
  helper.respond("Usage: pwebm", 1, "Unrecognized argument: --mpv-queue");
  expect(helper.overlays.at(-1)).toContain("unavailable");
  helper.advance(2);
  helper.respond(JSON.stringify({ ...snapshot, paused: true, requests: [snapshot.requests[1]] }));
  helper.press("ENTER");
  expect(helper.calls).toHaveLength(3);
});

test.each([true, false])("confirmed cancellation survives close with pending poll %s", polling => {
  const helper = loadHelper(script, { queueKeybinding: "ctrl+g" });
  helper.press("ctrl+g");
  helper.respond(JSON.stringify(snapshot));
  if (polling) helper.advance(1);
  helper.press("x");
  helper.press("ENTER");
  helper.press("ESC");
  expect(helper.calls.filter(call => call.args[2])).toHaveLength(1);
  expect(helper.cancellations).toEqual(polling ? [2] : []);
  helper.press("ctrl+g");
  const loading = helper.overlays.length;
  if (polling) helper.respond(JSON.stringify(snapshot), 0, "", 2);
  helper.respond(JSON.stringify(snapshot), 0, "", polling ? 3 : 2);
  expect(helper.overlays).toHaveLength(loading);
  helper.press("ESC");
  helper.advance(10);
  expect(helper.calls).toHaveLength(polling ? 4 : 3);
  expect(helper.overlays.at(-1)).toBe("");
});

test("selected filename and full range distinguish similar clips through confirmation", () => {
  const helper = loadHelper(script, { queueKeybinding: "ctrl+g" });
  helper.press("ctrl+g");
  const starts = ["00:01:02.268", "00:01:05.001"];
  const requests = snapshot.requests.map((row, i) => ({
    ...row, label: "episode.mkv", ranges: [starts[i] + " – 00:01:10.310"],
  }));
  helper.respond(JSON.stringify({ ...snapshot, requests }));
  expect(helper.overlays.at(-1)).toContain(requests[0].ranges[0]);
  helper.press("DOWN");
  helper.press("x");
  expect(helper.overlays.at(-1)).toContain("episode.mkv");
  expect(helper.overlays.at(-1)).toContain(requests[1].ranges[0]);
});

test("queue rows bound wide text, preserve emoji and neutralize ASS tags", () => {
  const helper = loadHelper(script, { queueKeybinding: "ctrl+g" });
  helper.press("ctrl+g");
  const labels = ["123456789🎥" + "a".repeat(40), "{\\i1}\\N" + "映".repeat(27)];
  helper.respond(JSON.stringify({ ...snapshot, requests: snapshot.requests.map((row, i) => ({
    ...row, label: labels[i],
  })) }));
  const panel = helper.overlays.at(-1)!;
  expect(panel).toContain("123456789🎥");
  expect(panel).not.toContain("映".repeat(20));
  expect(panel).not.toContain("{\\i1}");
  expect(panel).not.toContain("\\N");
});

test("queue takes foreground, keeps monitoring and restores only enabled progress", () => {
  const helper = loadHelper(script, { queueKeybinding: "ctrl+g", showEncodingStatus: true, feedbackMotion: false });
  const progress = (current: number) => JSON.stringify({ stage: "SINGLE-PASS", current, total: 7 });
  helper.resize(640, 360);
  helper.tick(progress(1));
  expect(helper.area).toBeDefined();
  helper.poll();
  helper.press("ctrl+g");
  expect(helper.area).toBeDefined();
  const requests = Array.from({ length: 7 }, (_, i) => ({ ...snapshot.requests[1], id: i + 1 }));
  helper.respond(JSON.stringify({ ...snapshot, requests }), 0, "", 3);
  helper.respond(progress(2), 0, "", 2);
  helper.press("ctrl+v");
  helper.resize(600, 340);
  expect(helper.overlays.at(-1)).toContain("7 waiting");
  expect(helper.area).toBeDefined();
  expect(helper.feedback.at(-1)).toContain("Burn subtitles");
  expect(helper.feedback.at(-1)).toContain("\\clip(");
  helper.press("ESC");
  expect(helper.overlays.at(-1)).toContain("2 / 7");
  expect(helper.area).toBeDefined();
  helper.press("ctrl+g");
  helper.poll();
  helper.press("ctrl+s");
  expect(helper.cancellations).toEqual([4, 5]);
  helper.respond(progress(3), 0, "", 5);
  helper.respond(JSON.stringify(snapshot), 0, "", 4);
  expect(() => helper.press("ESC")).toThrow();
  expect(helper.area).toBeUndefined();
  expect(helper.overlays.at(-1)).toBe("");
});

test("pointer expands, selects, prioritizes, pauses and safely confirms cancellation", () => {
  const h = loadHelper(script, { showEncodingStatus: true, feedbackMotion: false });
  h.tick('{"stage":"FIRST-PASS","current":1,"total":3,"tries":1}');
  function click(x: number, y: number) {
    h.move(h.area![0] + x, y < 0 ? h.area![3] + y : h.area![1] + y);
    h.button("down"); h.button("up");
  }
  click(240, 20);
  expect(h.calls.at(-1)!.args[1]).toBe("--mpv-queue");
  const third = { id: 3, active: false, label: "green.webm", ranges: [] };
  const three = { ...snapshot, requests: [...snapshot.requests, third] };
  h.respond(JSON.stringify(three));
  click(116, 203);
  expect(h.overlays.at(-1)).toContain("Selected #3");
  const selected = h.overlays.at(-1);
  h.move(h.area![0] + 230, h.area![3] - 33);
  expect(h.overlays.at(-1)).not.toBe(selected);
  click(230, -33);
  expect(JSON.parse(h.calls.at(-1)!.args[2])).toMatchObject({ action: "--prioritize", id: 3 });
  h.respond(JSON.stringify(three));
  click(70, -33);
  expect(JSON.parse(h.calls.at(-1)!.args[2]).action).toBe("--pause-queue");
  h.respond(JSON.stringify({ ...three, paused: true }));
  click(401, -33); click(401, -33);
  expect(h.calls).toHaveLength(4);
  expect(h.overlays.at(-1)).toContain("Cancel #3");
  click(65, -33);
  expect(h.overlays.at(-1)).not.toContain("Cancel #3");
  click(401, -33);
  h.advance(.6);
  click(395, -33);
  expect(JSON.parse(h.calls.at(-1)!.args[2])).toMatchObject({ action: "--cancel", id: 3 });
  click(445, 20);
  expect(h.area![2] - h.area![0]).toBe(270);
});

test("panel springs settle without extra reads and hiding stops motion", () => {
  const h = loadHelper(script, { showEncodingStatus: true });
  h.tick('{"stage":"IDLE"}');
  h.press("ctrl+shift+s");
  h.respond(JSON.stringify(snapshot));
  const width = () => h.area![2] - h.area![0];
  expect(width()).toBeLessThan(476);
  h.advance(.35);
  expect(width()).toBe(476);
  expect(h.calls).toHaveLength(2);
  h.press("ESC");
  expect(width()).toBeGreaterThan(270);
  h.press("ctrl+s");
  const frames = h.overlays.length;
  h.advance(3);
  expect(h.overlays).toHaveLength(frames);
  expect(h.pendingTimers).toBe(0);
});

test("detailed header drags, stale buttons cannot target a restarted queue", () => {
  const h = loadHelper(script, { feedbackMotion: false });
  h.press("ctrl+shift+s");
  h.respond(JSON.stringify(snapshot));
  const [left, top] = h.area!;
  h.move(left + 65, top + 20); h.button("down"); h.move(165, 120); h.button("up");
  expect(h.area!.slice(0, 2)).toEqual([100, 100]);
  h.move(165, h.area![3] - 33); h.button("down");
  h.advance(1);
  h.respond(JSON.stringify({ ...snapshot, session: crypto.randomUUID() }));
  h.button("up");
  expect(h.calls).toHaveLength(2);
  h.press("ESC");
  expect(h.area).toBeUndefined();
});

test("waiting pages work in both directions while the active job stays pinned", () => {
  const h = loadHelper(script, { feedbackMotion: false });
  h.press("ctrl+shift+s");
  const requests = Array.from({ length: 8 }, (_, i) => ({
    ...snapshot.requests[1], id: i + 2, label: "waiting-" + i,
  }));
  h.respond(JSON.stringify({ ...snapshot, requests: [snapshot.requests[0], ...requests] }));
  const page = (x: number) => {
    h.move(h.area![0] + x, h.area![1] + 20);
    h.button("down"); h.button("up");
    expect(h.overlays.at(-1)).toContain("long.mkv");
  };
  page(260);
  expect(h.overlays.at(-1)).toContain("waiting-5");
  page(260);
  expect(h.overlays.at(-1)).toContain("waiting-7");
  page(225);
  page(225);
  expect(h.overlays.at(-1)).toContain("waiting-0");
  expect(h.calls).toHaveLength(1);
});

test("fixed details advertise keyboard controls and release bindings on hide", () => {
  const h = loadHelper(script, { statusDraggable: false, statusDetailsKeybinding: "alt+d" });
  h.press("alt+d");
  h.respond(JSON.stringify(snapshot));
  expect(h.area).toBeUndefined();
  for (const hint of ["↑", "↓", "Enter", "P ", "X ", "Esc"]) expect(h.overlays.at(-1)).toContain(hint);
  h.press("ctrl+s");
  expect(() => h.press("DOWN")).toThrow();
  h.advance(5);
  expect(h.calls).toHaveLength(1);
});

test("an ended monitored queue releases details and never reopens on a late callback", () => {
  const h = loadHelper(script, { showEncodingStatus: true, statusDetails: true, feedbackMotion: false });
  h.tick('{"stage":"FIRST-PASS","current":1,"total":2,"tries":1}');
  h.respond(JSON.stringify(snapshot));
  h.advance(1);
  h.poll();
  h.respond("", 1, "No current main instance running\n", 4);
  h.respond("", 1, "No current main instance running\n", 3);
  h.advance(3);
  expect(h.area).toBeUndefined();
  expect(() => h.press("DOWN")).toThrow();
  expect(h.calls).toHaveLength(4);
  expect(h.pendingTimers).toBe(0);
});

test("older CLI keeps read-only progress without claiming queue actions", () => {
  const h = loadHelper(script, { showEncodingStatus: true, statusDetails: true, feedbackMotion: false });
  h.tick('{"stage":"FIRST-PASS","current":1,"total":3,"tries":2}');
  h.respond("", 1, "Unrecognized argument: --mpv-queue");
  expect(h.overlays.at(-1)).toContain("2 queued");
  expect(h.overlays.at(-1)).toContain("Attempt 2");
  expect(() => h.press("p")).toThrow();
  h.tick('{"stage":"SECOND-PASS","current":1,"total":3,"tries":2,"percentage":36}');
  expect(h.overlays.at(-1)).toContain("36%");
  h.press("ESC");
  expect(h.overlays.at(-1)).toContain("36%");
});

test("the NEXT badge has a separate column from wide filenames and clip times", () => {
  const h = loadHelper(script, { feedbackMotion: false });
  h.press("ctrl+shift+s");
  const row = { ...snapshot.requests[1], label: "夜景映像長時間試験記録東京京都横浜千葉大阪編最終版.webm",
    ranges: ["00:01:02.268 – 00:01:10.310"] };
  h.respond(JSON.stringify({ ...snapshot, requests: [snapshot.requests[0], row] }));
  const lines = h.overlays.at(-1)!.split("\n");
  const name = lines.find(line => line.includes("夜景"))!;
  expect(name).toContain("\\clip(");
  expect(lines.find(line => line.endsWith("NEXT"))).toBeDefined();
  h.press("DOWN");
  h.press("x");
  expect(h.overlays.at(-1)).toContain(row.ranges[0]);
});

test("expansion still moves on constrained canvases and settles within bounds", () => {
  for (const [width, height] of [[640, 360], [360, 480]]) {
    const h = loadHelper(script);
    h.resize(width, height);
    h.press("ctrl+shift+s");
    h.respond(JSON.stringify({ ...snapshot, requests: [
      ...snapshot.requests, { ...snapshot.requests[1], id: 3 }, { ...snapshot.requests[1], id: 4 },
    ] }));
    const opening = h.area![2] - h.area![0];
    h.advance(.35);
    expect(h.area![2] - h.area![0]).toBeGreaterThan(opening);
    expect(h.area![2]).toBeLessThan(width);
    expect(h.area![3]).toBeLessThan(height);
    expect(h.calls).toHaveLength(1);
  }
});

for (const bridge of [true, false]) {
  test.each(["late snapshot", "unsupported CLI", "absent queue"])(
    (bridge ? "bridge" : "poll") + " end releases details before the first live snapshot (%s)", order => {
      const h = loadHelper(script, { showEncodingStatus: true, statusDetails: true }, undefined, undefined, bridge);
      const status = JSON.stringify(snapshot.progress);
      if (bridge) {
        h.respond("/tmp/pwebm-bridge.run");
        h.message("pwebm-status", "1", "snapshot", status);
      } else h.tick(status);
      expect(h.area).toBeDefined();
      if (order !== "late snapshot") {
        h.respond("", 1, order === "unsupported CLI" ? "Unrecognized argument: --mpv-queue" :
          "No current main instance running\n");
      }
      if (bridge) h.message("pwebm-status", "1", "ended");
      else {
        h.poll();
        h.respond("", 1, "No current main instance running\n", 3);
      }
      expect(h.area).toBeUndefined();
      expect(() => h.press("ESC")).toThrow();
      if (order === "late snapshot") h.respond(JSON.stringify(snapshot), 0, "", 2);
      h.advance(5);
      expect(h.overlays.at(-1)).toBe("");
      expect(h.pendingTimers).toBe(0);
      expect(h.calls).toHaveLength(bridge ? 2 : 3);
    },
  );
}

test("a stale monitor ending cannot close a newer live session", () => {
  const h = loadHelper(script, { showEncodingStatus: true, statusDetails: true });
  h.tick(JSON.stringify(snapshot.progress));
  h.respond(JSON.stringify(snapshot));
  h.poll();
  h.advance(1);
  h.respond(JSON.stringify({ ...snapshot, session: crypto.randomUUID() }), 0, "", 4);
  h.respond("", 1, "No current main instance running\n", 3);
  h.press("DOWN");
  expect(h.overlays.at(-1)).toContain("Selected #1");
  h.press("ESC");
  expect(h.area).toBeUndefined();
});

test("independently opened details survive an empty startup status check", () => {
  const h = loadHelper(script, { showEncodingStatus: true });
  h.poll();
  h.press("ctrl+shift+s");
  h.respond("", 1, "No current main instance running\n", 1);
  h.respond(JSON.stringify(snapshot), 0, "", 2);
  expect(h.overlays.at(-1)).toContain("long.mkv");
});

test("a legacy queue without synchronized progress stays read-only and follows the monitor", () => {
  const h = loadHelper(script, { showEncodingStatus: true, statusDetails: true });
  const status = { stage: "SINGLE-PASS", current: 1, total: 2, percentage: 93 };
  h.tick(JSON.stringify(status));
  const legacy = { session: snapshot.session, paused: false, requests: snapshot.requests };
  h.respond(JSON.stringify(legacy));
  expect(h.overlays.at(-1)).toContain("93%");
  expect(h.overlays.at(-1)).not.toContain("long.mkv");
  expect(h.overlays.at(-1)).not.toContain("Cancel");
  expect(() => h.press("x")).toThrow();
  h.tick(JSON.stringify({ ...status, percentage: 98 }));
  expect(h.overlays.at(-1)).toContain("98%");
  h.tick("", 1, "No current main instance running\n");
  expect(h.area).toBeUndefined();
});

test("confirmation requires a fresh press after the delay even across refresh and rearming", () => {
  const h = loadHelper(script, { feedbackMotion: false });
  h.press("ctrl+shift+s");
  h.respond(JSON.stringify(snapshot));
  h.move(h.area![0] + 401, h.area![3] - 33);
  h.button("down"); h.button("up");
  h.advance(.35);
  h.button("down");
  h.advance(.16);
  h.button("up");
  expect(h.calls).toHaveLength(1);
  h.press("x"); h.press("x");
  h.advance(.35);
  h.button("down");
  h.advance(.16);
  h.respond(JSON.stringify(snapshot));
  h.button("up");
  expect(h.calls).toHaveLength(2);
  h.button("down");
  h.press("x"); h.press("x");
  h.advance(.6);
  h.button("up");
  expect(h.calls).toHaveLength(2);
  h.button("down"); h.button("up");
  expect(h.calls).toHaveLength(3);
  expect(JSON.parse(h.calls[2].args[2])).toMatchObject({ action: "--cancel", id: 1 });
});

test.each([47, 65])("compact body drags at y=%i while only the expanded header drags", y => {
  const h = loadHelper(script, { showEncodingStatus: true, feedbackMotion: false });
  h.tick('{"stage":"SINGLE-PASS","current":1,"total":2,"percentage":68}');
  h.move(h.area![0] + 35, h.area![1] + y);
  h.button("down"); h.move(335, 100 + y); h.button("up");
  expect(h.area!.slice(0, 2)).toEqual([300, 100]);
  h.press("ctrl+shift+s");
  h.respond(JSON.stringify(snapshot));
  const area = h.area!;
  h.move(area[0] + 35, area[1] + y);
  h.button("down"); h.move(500, 300); h.button("up");
  expect(h.area).toEqual(area);
});

test("monitor shutdown neither aborts nor retries a confirmed action", () => {
  const h = loadHelper(script, { showEncodingStatus: true, statusDetails: true });
  h.tick(JSON.stringify(snapshot.progress));
  h.respond(JSON.stringify(snapshot));
  h.press("x"); h.press("ENTER");
  h.poll();
  h.respond("", 1, "No current main instance running\n", 4);
  expect(h.cancellations).not.toContain(3);
  h.respond("", 1, "No current main instance running\n", 3);
  h.advance(6);
  expect(h.calls.filter(call => call.args[2])).toHaveLength(1);
  expect(h.area).toBeUndefined();
  expect(h.pendingTimers).toBe(0);
});
