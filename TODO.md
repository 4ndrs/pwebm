# Development ideas

[GitHub Issues](https://github.com/4ndrs/pwebm/issues) tracks planned work and bugs. These ideas are open for discussion.

## Queue and progress

- Refresh the live terminal count as soon as a request joins the queue. `-status` already reports the new total immediately.
- Consider a clearer name for `tries` while keeping existing JSON consumers compatible.
- Explore parallel encodes with independent pass logs, progress and cancellation.

## Encoding

- Select a subtitle file directly and support turning off a configured `subs = true` for one request.
- Handle inputs without a known duration during progress reporting and size-limited retries.
- Evaluate a bitrate safety margin to reduce repeated attempts near the size limit.
