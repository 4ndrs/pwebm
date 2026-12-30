import { MAX_WEBM_ATTEMPTS } from "./constants";

type WebmAttempt = {
  attempt: number;
  bitrate: number;
  duration: number | undefined;
  limitInBytes: number;
  outputBytes: number;
};

type WebmDecision =
  | { action: "accept" }
  | { action: "stop"; offsetPercentage: number }
  | { action: "retry"; offsetPercentage: number; nextBitrate: number };

export function decideWebmRetry({
  attempt,
  bitrate,
  duration,
  limitInBytes,
  outputBytes,
}: WebmAttempt): WebmDecision {
  if (outputBytes === 0 || limitInBytes === 0 || outputBytes <= limitInBytes) {
    return { action: "accept" };
  }

  const offsetPercentage = Number(
    (((outputBytes - limitInBytes) / limitInBytes) * 100).toFixed(3),
  );
  if (duration === undefined) return { action: "stop", offsetPercentage };

  const nextBitrate =
    attempt === 1
      ? Math.floor((limitInBytes / duration) * 8)
      : bitrate - Math.floor((Math.max(offsetPercentage, 0.02) / 100) * bitrate);

  if (
    attempt >= MAX_WEBM_ATTEMPTS ||
    !Number.isFinite(nextBitrate) ||
    nextBitrate <= 0 ||
    nextBitrate === bitrate
  ) {
    return { action: "stop", offsetPercentage };
  }

  return { action: "retry", offsetPercentage, nextBitrate };
}
