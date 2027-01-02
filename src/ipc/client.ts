import { lstatSync, unlinkSync } from "node:fs";
import { SOCKET_FILE } from "./constants";
import { ResponseSchema, type IPCSchema } from "../schema/ipc";
import type { StatusSchema } from "../schema/status";

function sendMessage(message: Extract<IPCSchema, { type: "queue" }>): Promise<string>;
function sendMessage(message: Extract<IPCSchema, { type: "status" }>): Promise<StatusSchema>;
function sendMessage(message: Extract<IPCSchema, { type: "enqueue" | "retry" | "kill" }>): Promise<void>;
async function sendMessage(message: IPCSchema): Promise<string | StatusSchema | void> {
  const chunks: Buffer[] = [];
  const closed = Promise.withResolvers<void>();
  try {
    const socket = await Bun.connect({
      unix: SOCKET_FILE,
      socket: {
        data(_, chunk) {
          chunks.push(Buffer.from(chunk));
        },
        close() {
          closed.resolve();
        },
      },
    });
    socket.write(JSON.stringify(message));
    // The server closes after one reply. A listing may span many reads.
    await closed.promise;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT"
        && (message.type === "status" || message.type === "kill")) {
      console.error("No current main instance running");
    }
    throw error;
  }

  if (!chunks.length) throw new Error("No response. Check the running pwebm version.");
  const reply = ResponseSchema.parse(JSON.parse(Buffer.concat(chunks).toString()));
  if (reply.type !== message.type) throw new Error("Unexpected queue response");
  if (reply.type === "queue") {
    if (!reply.success) throw new Error(reply.message);
    return reply.message;
  }
  if (!reply.success) throw new Error("Queue request failed");
  if (reply.type === "status") return reply.data;
}

// A forced exit can leave a Unix socket behind. Only remove the same
// owned socket we just found refusing connections, never a regular file.
export async function requireIdle(removeStale = false) {
  const unix = process.platform !== "win32";
  const before = unix && lstatSync(SOCKET_FILE, { throwIfNoEntry: false });
  try {
    const socket = await Bun.connect({ unix: SOCKET_FILE, socket: { data() {} } });
    socket.end();
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ENOENT" || (!unix && error.code === "ECONNREFUSED")) return;
      if (error.code === "ECONNREFUSED" && before && before.isSocket() &&
          before.uid === process.getuid?.()) {
        const after = lstatSync(SOCKET_FILE);
        if (after.dev === before.dev && after.ino === before.ino) {
          if (removeStale) unlinkSync(SOCKET_FILE);
          return;
        }
      }
    }
    throw error;
  }
  throw new Error("Queue is running.");
}

export const ipcClient = { sendMessage };
