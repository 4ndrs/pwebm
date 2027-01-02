import { z } from "zod";

export const HistoryTime = z.string().regex(/^[\d:.+-]{1,32}(?:us|ms|s)?$/);
export const SourceStamps = z.array(z.string().regex(/^-?\d+(:-?\d+){4}$/)).min(1);

export const HistoryId = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.int().positive());

export const HistoryCommand = z.union([
  z.tuple([z.enum(["--history", "--clear-history"])]),
  z.tuple([z.literal("--show"), HistoryId]),
]);

export type HistoryCommand = z.infer<typeof HistoryCommand>;
