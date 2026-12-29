import { z } from "zod";

const Idle = z.object({
  stage: z.literal("IDLE"),
});

const SinglePass = z.object({
  stage: z.literal("SINGLE-PASS"),
  percentage: z.number().optional(),
});

const FirstPass = z.object({
  stage: z.literal("FIRST-PASS"),
  tries: z.number(),
});

const SecondPass = z.object({
  stage: z.literal("SECOND-PASS"),
  tries: z.number(),
  percentage: z.number().optional(),
});

export type PassProgress =
  | z.infer<typeof SinglePass>
  | z.infer<typeof FirstPass>
  | z.infer<typeof SecondPass>;

const position = {
  total: z.number(),
  current: z.number(),
};

export type StatusSchema = z.infer<typeof StatusSchema>;
export const StatusSchema = z.union([
  Idle,
  SinglePass.extend(position),
  FirstPass.extend(position),
  SecondPass.extend(position),
]);
