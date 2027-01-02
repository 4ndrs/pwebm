import { z } from "zod";
import { ArgsSchema } from "./args";
import { StatusSchema } from "./status";

const KillRequest = z.object({
  type: z.literal("kill"),
  data: z.undefined().optional(),
});

const SubscribeRequest = z.object({ type: z.literal("subscribe"), data: z.undefined().optional() });

const StatusRequest = z.object({
  type: z.literal("status"),
  data: z.undefined().optional(),
});

const EnqueueRequest = z.object({
  type: z.enum(["enqueue", "retry"]),
  data: ArgsSchema,
}).refine(({ type, data }) => (type === "retry") === !!data.retry);

const SimpleResponse = z.object({
  type: z.enum(["enqueue", "retry", "kill"]),
  success: z.boolean(),
});

const StatusOKResponse = z.object({
  type: z.literal("status"),
  data: StatusSchema,
  success: z.literal(true),
});

const StatusFAILResponse = z.object({
  type: z.literal("status"),
  data: z.undefined().optional(),
  success: z.literal(false),
});

const StatusResponse = z.union([StatusOKResponse, StatusFAILResponse]);

export const QueueAction = z.enum(["--queue", "--pause-queue", "--resume-queue"]);
export const RequestAction = z.enum(["--prioritize", "--cancel"]);
export const QueueCommand = z.union([
  z.object({ action: QueueAction }),
  z.object({ action: RequestAction, id: z.number().int().positive() }),
]);
export type QueueCommand = z.infer<typeof QueueCommand>;

const QueueRequest = z.object({ type: z.literal("queue"), data: QueueCommand });
const QueueResponse = z.object({
  type: z.literal("queue"),
  success: z.boolean(),
  message: z.string(),
});

export const IPCSchema = z.union([SubscribeRequest, QueueRequest, KillRequest, StatusRequest, EnqueueRequest]);
export const ResponseSchema = z.union([QueueResponse, SimpleResponse, StatusResponse]);

export type IPCSchema = z.infer<typeof IPCSchema>;
export type ResponseSchema = z.infer<typeof ResponseSchema>;
