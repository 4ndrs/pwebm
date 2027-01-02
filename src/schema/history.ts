import { z } from "zod";

export const HistoryCommand = z.union([
  z.tuple([z.enum(["--history", "--clear-history"])]),
  z.tuple([z.literal("--show"), z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.int().positive())]),
]);

export type HistoryCommand = z.infer<typeof HistoryCommand>;
