import { MAX_WEBM_ATTEMPTS } from "./constants";

type AudioSample = { bytes: number; packets: number };

type WebmAttempt = {
  attempt: number;
  bitrate: number;
  duration: number | undefined;
  limitInBytes: number;
  outputBytes: number;
  audio: AudioSample | undefined;
};

type WebmDecision =
  | { action: "accept" }
  | { action: "stop"; offsetPercentage: number; audioTooLarge?: boolean }
  | { action: "retry"; offsetPercentage: number; nextBitrate: number };

export function decideWebmRetry({
  attempt,
  bitrate,
  duration,
  limitInBytes,
  outputBytes,
  audio,
}: WebmAttempt): WebmDecision {
  if (outputBytes === 0 || limitInBytes === 0 || outputBytes <= limitInBytes) {
    return { action: "accept" };
  }

  const offsetPercentage = Number(
    (((outputBytes - limitInBytes) / limitInBytes) * 100).toFixed(3),
  );
  if (duration === undefined) return { action: "stop", offsetPercentage };

  const remaining = limitInBytes - (audio?.bytes ?? 0);
  // FFmpeg writes one WebM block per audio packet. At minimum each has
  // a one-byte ID, size, track and flags, plus a two-byte timestamp.
  // Use that lower bound only to rule out an impossible video bitrate.
  if (audio && (remaining - 6 * audio.packets) * 8 < duration) {
    return { action: "stop", offsetPercentage, audioTooLarge: true };
  }

  const videoBudget = Math.floor((remaining / duration) * 8);
  const nextBitrate =
    attempt === 1
      ? videoBudget
      : Math.min(
          videoBudget,
          bitrate - Math.floor((Math.max(offsetPercentage, 0.02) / 100) * bitrate),
        );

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

// Count muxed audio, after FFmpeg has resolved stream maps and overrides.
// A packet cap or an interrupted encode can only give us a lower bound.
export function probeWebmAudio(file: string): AudioSample | undefined {
  try {
    const probe = Bun.spawnSync([
      "ffprobe", "-v", "error", "-f", "matroska", "-select_streams", "a",
      "-read_intervals", "%+#8192", "-show_entries", "packet=size",
      "-of", "default=nw=1", file,
    ], { timeout: 2000, maxBuffer: 256 * 1024 });
    if (!probe.success) return;

    let bytes = 0;
    let packets = 0;
    for (const match of probe.stdout.toString().matchAll(/^size=(\d+)$/gm)) {
      bytes += Number(match[1]);
      packets++;
    }
    return packets ? { bytes, packets } : undefined;
  } catch {
    // A missing or unreadable sample leaves the original retry policy in place.
    return;
  }
}
