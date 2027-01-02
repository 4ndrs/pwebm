import { queue } from "./queue";
import type { PassProgress, StatusSchema } from "./schema/status";

let progress: PassProgress | undefined;

const listeners = new Set<() => void>();

function refresh() {
  for (const listener of listeners) listener();
}

function update(next?: PassProgress) {
  progress = next;
  refresh();
}

export const status = {
  refresh,
  subscribe(listener: () => void) {
    listeners.add(listener);
    listener();
    return () => listeners.delete(listener);
  },
  reset() {
    update();
  },
  getStatus(): StatusSchema {
    if (!progress) {
      return { stage: "IDLE" };
    }

    // Requests can arrive between FFmpeg progress updates.
    return {
      ...progress,
      total: queue.getTotalCount(),
      current: queue.getProcessedCount(),
    };
  },
  updateFirstPass(tries = 1) {
    update({ stage: "FIRST-PASS", tries });
  },
  updateSinglePass(percentage?: number) {
    update({ stage: "SINGLE-PASS", percentage });
  },
  updateSecondPass(percentage?: number, tries = 1) {
    update({ stage: "SECOND-PASS", tries, percentage });
  },
};
