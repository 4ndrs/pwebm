// load-script gives the .run client its own anonymous mpv IPC connection.
// Address messages by client ID so replies from an old monitor cannot win.
let bridgeId: string | undefined;
let discovery: unknown;
let bridgeTimeout: number | undefined;
let bridgeGeneration = 0;
let recheckOnEnd = false;

const stopBridge = () => {
  bridgeGeneration++;
  recheckOnEnd = false;
  clearTimeout(bridgeTimeout);
  if (discovery !== undefined) mp.abort_async_command(discovery);
  discovery = undefined;
  if (bridgeId) mp.commandv("script-message-to", "@" + bridgeId, "stop");
  bridgeId = undefined;
};

const fallbackToPolling = () => {
  stopBridge();
  statusCheckerId = setInterval(pollStatus, 500);
};

const startBridge = () => {
  const started = ++bridgeGeneration;
  bridgeTimeout = setTimeout(fallbackToPolling, 5000);
  discovery = mp.command_native_async({
    name: "subprocess",
    args: [options.executable, "--mpv-bridge"],
    capture_stdout: true,
    capture_stderr: true,
    playback_only: false,
  }, (ok, result) => {
    if (started !== bridgeGeneration) return;
    discovery = undefined;
    const process = result as { status: number; stdout: string } | undefined;
    const path = ok && process?.status === 0 && process.stdout.trim();
    if (!path || !/^\/[^\r\n]*\/pwebm-bridge\.run$/.test(path)) return fallbackToPolling();
    const client = mp.command_native(["load-script", path]) as { client_id: number } | undefined;
    if (!client?.client_id) return fallbackToPolling();
    bridgeId = String(client.client_id);
    mp.commandv("script-message-to", "@" + bridgeId, "subscribe", mp.get_script_name(), bridgeId);
  });
};

const receiveStatus = (id: unknown, event: unknown, line: unknown) => {
  if (!bridgeId || bridgeId !== id) return;
  if (event === "ended") {
    if (recheckOnEnd) {
      stopBridge();
      startBridge();
      return;
    }
    const monitored = !!lastStatus;
    unregisterStatusChecker(true);
    if (monitored) showFeedback("Encoding queue", "Ended");
    return;
  }
  if (event === "fallback") return fallbackToPolling();
  if (event === "snapshot" && typeof line === "string") {
    const next = parseStatus(line);
    if (next.stage !== "IDLE" && lastStatus && lastStatus.stage !== "IDLE" &&
        next.total > lastStatus.total) recheckOnEnd = false;
    lastStatus = next;
    drawStatus(lastStatus);
  } else if (event !== "alive") return;
  // A quiet queue can be paused or analyzing a first pass for a long time.
  clearTimeout(bridgeTimeout);
  bridgeTimeout = setTimeout(fallbackToPolling, 30000);
};
