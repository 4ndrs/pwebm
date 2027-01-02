import { z } from "zod";
import { RetrySettings } from "./retry";

export const RecoveryCommand = z.enum(["--recovery", "--restore-queue", "--discard-recovery"]);
export type RecoveryCommand = z.infer<typeof RecoveryCommand>;

export const RecoverySettings = RetrySettings.extend({
  retryOf: z.int().positive().optional(),
  directory: z.string().regex(/^-?\d+:-?\d+$/),
});

export const RecoveryRow = z.object({
  id: z.int().positive(),
  phase: z.enum(["interrupted", "waiting"]),
  paused: z.union([z.literal(0), z.literal(1)]),
  settings: z.string(),
  blocked: z.string().min(1).nullable(),
});
