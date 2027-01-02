import path from "node:path";
import type { ArgsSchema } from "./schema/args";

export function videoEncoder(args: ArgsSchema) {
  const extra = args.extraParams ?? [];
  const override = extra.lastIndexOf("-c:v");
  return override === -1 ? args.encoder : extra[override + 1];
}

export function isWebm(encoder: string | undefined) {
  return !!encoder?.includes("libvpx");
}

export function seekRange(seek?: ArgsSchema["output"]) {
  if (!seek?.startTime && !seek?.stopTime) return "";
  return `${seek.startTime ?? "0"} – ${seek.stopTime ?? "end"}`;
}

const generateRandomFilename = () =>
  Date.now() +
  Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, "0");

export function outputFile(args: ArgsSchema) {
  return args.output?.file || path.join(
    args.videoPath,
    generateRandomFilename() + (isWebm(videoEncoder(args)) ? ".webm" : ".mkv"),
  );
}
