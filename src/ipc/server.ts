import { queue } from "../queue";
import { status } from "../status";
import { logger } from "../logger";
import { unlinkSync } from "fs";
import { assertNever } from "../utils";
import { SOCKET_FILE } from "./constants";
import { IPCSchema, ResponseSchema } from "../schema/ipc";

import os from "os";

import type { Socket, UnixSocketListener } from "bun";

let listener: UnixSocketListener<undefined> | undefined;

const subscriptions = new Map<Socket, () => void>();

function unsubscribe(socket: Socket) {
  subscriptions.get(socket)?.();
  subscriptions.delete(socket);
}

const startListener = () => {
  if (listener) {
    logger.warn("Listener already started");
    return;
  }

  logger.info("Listening for connections on " + SOCKET_FILE);

  listener = Bun.listen({
    unix: SOCKET_FILE,
    socket: {
      close: unsubscribe,
      data: async (socket, rawData) => {
        if (subscriptions.has(socket)) {
          unsubscribe(socket);
          socket.end();
          return;
        }
        const parsedData = IPCSchema.safeParse(JSON.parse(rawData.toString()));

        if (!parsedData.success) {
          logger.warn("Invalid data received through the socket. Ignoring...");

          socket.end();

          return;
        }

        const { type, data } = parsedData.data;

        switch (type) {
          case "subscribe": {
            const stop = status.subscribe(() => {
              // One JSON snapshot per line. A slow reader must never stall FFmpeg.
              const line = JSON.stringify(status.getStatus()) + "\n";
              if (socket.write(line) !== line.length) socket.end();
            });
            subscriptions.set(socket, stop);
            break;
          }
          case "live-queue":
            socket.end(JSON.stringify(data && !await queue.applyLiveAction(data)
              ? { type: "live-queue", success: false }
              : { type: "live-queue", success: true, data: queue.liveQueue() }));
            break;
          case "queue":
            socket.end(JSON.stringify({
              type: "queue",
              ...await queue.control(data),
            } satisfies ResponseSchema));
            break;
          case "kill":
            logger.info("Received kill signal, aborting the queue");

            await queue.abortProcessing();

            socket.end(
              JSON.stringify({
                type: "kill",
                success: true,
              } satisfies ResponseSchema),
            );

            break;
          case "retry":
          case "enqueue":
            logger.info(
              "Received new encoding parameters, adding to the queue",
            );

            queue.push(data);

            socket.end(
              JSON.stringify({
                type,
                success: true,
              } satisfies ResponseSchema),
            );
            break;
          case "status":
            socket.end(
              JSON.stringify({
                type: "status",
                success: true,
                data: status.getStatus(),
              } satisfies ResponseSchema),
            );
            break;
          default:
            assertNever(type);
        }
      },
    },
  });
};

const stopListener = () => {
  if (!listener) {
    return;
  }

  for (const socket of subscriptions.keys()) {
    unsubscribe(socket);
    socket.end();
  }
  listener.stop();
  listener = undefined;

  // cleanup socket file if not on windows
  if (os.platform() !== "win32") {
    try {
      logger.info("Deleting the socket file: " + SOCKET_FILE);

      unlinkSync(SOCKET_FILE);
    } catch (error) {
      // The listener may already have removed its socket when it stopped.
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return;
      }

      logger.error("Error deleting socket file: " + SOCKET_FILE);

      logger.error(
        error instanceof Error ? error.message : JSON.stringify(error, null, 2),
      );
    }
  }
};

export const ipcServer = {
  stop: stopListener,
  start: startListener,
};
