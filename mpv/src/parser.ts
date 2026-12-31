type ParsedStatus =
  | {
      stage: "IDLE";
    }
  | {
      stage: "SINGLE-PASS";
      total: number;
      current: number;
      percentage?: number | undefined;
    }
  | {
      stage: "FIRST-PASS";
      total: number;
      current: number;
      tries: number;
    }
  | {
      stage: "SECOND-PASS";
      total: number;
      current: number;
      tries: number;
      percentage?: number | undefined;
    };

// The CLI can be overridden. Only interpolate validated numbers into ASS.
const count = (value: unknown) =>
  typeof value === "number" && isFinite(value) && value >= 1 && Math.floor(value) === value;

const parseStatus = (status: string): ParsedStatus => {
  try {
    const { stage, current, total, tries, percentage } = JSON.parse(status);
    if (!count(current) || !count(total) || current > total) return { stage: "IDLE" };
    const progress = typeof percentage === "number" && isFinite(percentage)
      ? percentage : undefined;

    if (stage === "SINGLE-PASS") return { stage, current, total, percentage: progress };
    if (count(tries)) {
      if (stage === "FIRST-PASS") return { stage, current, total, tries };
      if (stage === "SECOND-PASS") return { stage, current, total, tries, percentage: progress };
    }
  } catch {
    // A partial response must not break the next update.
  }
  return { stage: "IDLE" };
};
