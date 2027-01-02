interface PureMPVData {
  cropbox: {
    w: number | null;
    h: number | null;
    x: number | null;
    y: number | null;
  };

  timestamps: {
    start: string | null;
    end: string | null;
  };
}

type Box = PureMPVData["cropbox"];

type SetBox = {
  [K in keyof Box]: NonNullable<Box[K]>;
};

const cropboxIsSet = (box: Box): box is SetBox =>
  typeof box.h === "number" && typeof box.w === "number";

const isPureMPVData = (value: unknown): value is PureMPVData =>
  value != null &&
  typeof value === "object" &&
  "cropbox" in value &&
  "timestamps" in value;

const fetchPureMPVData = (): PureMPVData => {
  const path = "user-data/PureMPV";
  const data = mp.get_property_native(path);

  if (!isPureMPVData(data)) {
    throw new Error("Unable to retrieve PureMPV data");
  }

  return data;
};

const getTimestampString = ({ start, end }: PureMPVData["timestamps"]) =>
  `${start ? "-ss " + start : ""}${
    end ? (start ? " " : "") + "-to " + end : ""
  }`;

const getCropboxString = (cropbox: PureMPVData["cropbox"]) =>
  cropboxIsSet(cropbox)
    ? `-vf crop=${cropbox.w}:${cropbox.h}:${cropbox.x}:${cropbox.y}`
    : "";

const encode = (params: string) => {
  const path = mp.get_property("path");

  if (typeof path !== "string") {
    throw new Error("Unable to retrieve the path");
  }

  const purempv = fetchPureMPVData();
  const timestamps = getTimestampString(purempv.timestamps);
  const cropbox = getCropboxString(purempv.cropbox);

  const splitRegex = /(?:[^\s"]+|"[^"]*")/g; // spaces in quotes won't be split

  let paramsArray: string[] = params.match(splitRegex) ?? [];

  paramsArray = paramsArray.map((param) => param.replace(/"/g, ""));

  const timestampsArray: string[] = timestamps.match(splitRegex) ?? [];
  const cropboxArray: string[] = cropbox.match(splitRegex) ?? [];

  const command = [options.executable];

  if (options.burnSubs) {
    command.push("-subs");
  }

  // Burned subtitles always use output seeking in the helper.
  if (options.inputSeeking && !options.burnSubs) {
    command.push(...timestampsArray);
    command.push("-i", path);
  } else {
    command.push("-i", path);
    command.push(...timestampsArray);
  }

  command.push(...cropboxArray);
  command.push(...paramsArray);

  print(`Executing: ${command.join(" ")}`);

  mp.command_native({
    name: "subprocess",
    args: command,
    detach: true,
  });

  if (options.showEncodingStatus) {
    registerStatusChecker();
  }
};

const toggleBurnSubs = () => {
  options.burnSubs = !options.burnSubs;

  showFeedback("Burn subtitles", options.burnSubs ? "On" : "Off");
};

let statusCheckerId: number | undefined;
let lastStatus: ParsedStatus | undefined;
let pending: unknown;

const resizeOverlays = () => {
  manager?.draw();
  if (lastStatus) drawStatus(lastStatus);
  // Even if the panel is already at its minimum canvas, feedback can resize.
  redrawFeedback?.();
};
mp.observe_property("osd-dimensions", "native", resizeOverlays);
mp.observe_property("display-hidpi-scale", "number", (_, scale) => {
  displayScale = scale && isFinite(scale) && scale > 0 ? scale : 1;
  resizeOverlays();
});

// An older status query can finish after a new encode or toggle.
let generation = 0;
const registerStatusChecker = () => {
  generation++;
  if (statusCheckerId !== undefined) return;
  if (discovery !== undefined || bridgeId) {
    // The detached request may start a fresh queue as this one shuts down.
    recheckOnEnd = true;
    return;
  }
  if (typeof mp.register_script_message === "function") startBridge();
  else fallbackToPolling();
};

const unregisterStatusChecker = () => {
  stopBridge();
  clearInterval(statusCheckerId);
  statusCheckerId = undefined;
  if (pending !== undefined) mp.abort_async_command(pending);
  hideStatus();
  lastStatus = undefined;
};

const pollStatus = () => {
  // mpv calls back even after an abort. Wait for that reply before polling again.
  if (pending !== undefined) return;
  const started = generation;
  const timeout = setTimeout(() => {
    if (statusCheckerId === undefined) return;
    if (started !== generation) {
      mp.abort_async_command(pending);
      return;
    }
    showFeedback("Encoding status", "Unavailable");
    unregisterStatusChecker();
  }, 5000);
  pending = mp.command_native_async(
    {
      name: "subprocess",
      args: [options.executable, "-status"],
      capture_stdout: true,
      capture_stderr: true,
      playback_only: false,
    },
    (ok, result) => {
      clearTimeout(timeout);
      pending = undefined;
      if (started !== generation || statusCheckerId === undefined) return;
      const process = result as { status: number; stdout: string; stderr: string } | undefined;
      if (!ok || process?.status !== 0) {
        // Exit 1 also covers IPC errors. Only the missing socket means the queue ended.
        const absent = ok && process?.status === 1 &&
          /^No current main instance running\s*$/.test(process.stderr);
        const monitored = !!lastStatus;
        unregisterStatusChecker();
        if (!absent) showFeedback("Encoding status", "Unavailable");
        else if (monitored) showFeedback("Encoding queue", "Ended");
        return;
      }
      lastStatus = parseStatus(process.stdout);
      drawStatus(lastStatus);
    },
  );
};

const options = {
  executable: "pwebm",
  params1: "",
  params2: "-c:v libx264 -crf 18",
  burnSubs: false,
  inputSeeking: false,
  showEncodingStatus: false,
  feedbackMotion: true,
  statusDetails: false,
  statusDraggable: true,
  statusSnap: true,
  statusPosition: "top-right",
  statusScale: 1,
  statusOpacity: 93,
  statusAccent: "61E9C3",

  // keybindings
  keybinding1: "ctrl+o",
  keybinding2: "ctrl+shift+o",
  burnSubsKeybinding: "ctrl+v",
  showEncodingStatusKeybinding: "ctrl+s",
  statusDetailsKeybinding: "ctrl+shift+s",
  queueKeybinding: "",
};

mp.options.read_options(options, "pwebm-helper");
mp.register_script_message?.("pwebm-status", receiveStatus);

if (options.showEncodingStatus) {
  // run the checker as soon as we open mpv
  // we want to show anything that is encoding when switching mpv windows
  registerStatusChecker();
}

mp.add_key_binding(
  options.burnSubsKeybinding,
  "burn-subtitles",
  toggleBurnSubs,
);

mp.add_key_binding(
  options.showEncodingStatusKeybinding,
  "show-encoding-status",
  () => {
    options.showEncodingStatus = !options.showEncodingStatus;

    if (options.showEncodingStatus) {
      registerStatusChecker();
    } else {
      unregisterStatusChecker();
    }
    showFeedback("Encoding status", options.showEncodingStatus ? "On" : "Off");
  },
);

mp.add_key_binding(undefined, "drag-status", panelButton, { complex: true });

mp.add_key_binding(options.statusDetailsKeybinding, "status-details", () => {
  options.statusDetails = !options.statusDetails;
  if (lastStatus) {
    drawStatus(lastStatus);
  } else {
    showFeedback("Progress", options.statusDetails ? "Detailed" : "Compact");
  }
});

mp.add_key_binding(options.keybinding1, "pwebm-encode1", () =>
  encode(options.params1),
);

mp.add_key_binding(options.keybinding2, "pwebm-encode2", () =>
  encode(options.params2),
);

mp.add_key_binding(options.queueKeybinding || undefined, "queue", () => {
  if (manager) manager.close();
  else openManager();
});
