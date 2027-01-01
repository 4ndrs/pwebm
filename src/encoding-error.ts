// A failure of one encoding request that leaves the queue usable.
export class EncodingError extends Error {
  // History may persist this summary. Keep paths, arguments and tool output out of it.
  constructor(message: string, readonly summary: string) {
    super(message);
  }
}
