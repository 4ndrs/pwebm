import { queue } from "./queue";
import type { PassProgress, StatusSchema } from "./schema/status";

let progress: PassProgress | undefined;

export const status = {
  reset() {
    progress = undefined;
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
    progress = { stage: "FIRST-PASS", tries };
  },
  updateSinglePass(percentage?: number) {
    progress = { stage: "SINGLE-PASS", percentage };
  },
  updateSecondPass(percentage?: number, tries = 1) {
    progress = { stage: "SECOND-PASS", tries, percentage };
  },
};
