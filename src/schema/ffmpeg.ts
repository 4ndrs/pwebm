import { z } from "zod";

export const ProgressSchema = z
  .object({
    progress: z.union([z.literal("continue"), z.literal("end")]),
    total_size: z.coerce.number().finite().optional().catch(undefined),
    out_time_us: z.coerce.number().finite(),
  })
  .transform((data) => ({
    outTime: data.out_time_us / 1_000_000, // seconds
    progress: data.progress,
    totalSize: data.total_size, // bytes
  }));

export type ProgressSchema = z.infer<typeof ProgressSchema>;
