// mpv starts this client via load-script. The inherited socket belongs to
// exactly one player. No public mpv server or additional socket file is needed.
import { createConnection, Socket } from "node:net";
import { createInterface } from "node:readline";
import { SOCKET_FILE } from "./ipc/constants";
import { StatusSchema } from "./schema/status";

const argument = /^--mpv-ipc-fd=(\d+)$/.exec(process.argv[2] ?? "");
if (!argument || Number(argument[1]) < 3) process.exit(1);
const player = new Socket({ fd: Number(argument[1]), readable: true, writable: true });
const startup = setTimeout(() => process.exit(1), 5000);
let queue: Socket | undefined;

function stop() {
  queue?.destroy();
  player.destroy();
  process.exit();
}

player.on("close", stop);
createInterface({ input: player }).on("error", stop).on("line", line => {
  const message = JSON.parse(line);
  if (message.event === "shutdown") return stop();
  if (message.event !== "client-message") return;
  const [action, target, id] = message.args;
  if (action === "stop") return stop();
  if (action !== "subscribe" || queue || !target || !id) return;
  clearTimeout(startup);
  subscribe(target, id);
});

function subscribe(target: string, id: string) {
  function send(event: string, data = "") {
    const command = ["script-message-to", target, "pwebm-status", id, event, data];
    player.write(JSON.stringify({ command }) + "\n");
  }

  let received = false;
  let finished = false;
  function finish(event: string) {
    if (finished) return;
    finished = true;
    queue?.destroy();
    send(event);
    player.end();
  }

  // A detached encode may still be starting when the helper asks to connect.
  function connect(attempt: number) {
    const socket = createConnection(SOCKET_FILE);
    queue = socket;
    const reader = createInterface({ input: socket });
    socket.on("connect", () => socket.write(JSON.stringify({ type: "subscribe" })));
    reader.on("error", error => {
      if ("code" in error && error.code === "ENOENT") {
        if (attempt < 5) setTimeout(() => connect(attempt + 1), 100);
        else finish("ended");
      } else finish("fallback");
    });
    socket.on("end", () => finish(received ? "ended" : "fallback"));
    reader.on("line", line => {
      try {
        const snapshot = StatusSchema.parse(JSON.parse(line));
        received = true;
        send("snapshot", JSON.stringify(snapshot));
      } catch {
        finish("fallback");
      }
    });
  }

  connect(0);
  setInterval(() => {
    if (received && !finished) send("alive");
  }, 10000).unref();
}
