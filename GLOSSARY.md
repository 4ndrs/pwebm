# pwebm glossary

- **Encoding request** — One job with one or more inputs, encoding options
  and a single output. A request can cover a segment of the input.
- **Main instance** — The process that owns the queue and handles requests
  from other invocations, including status and cancellation.
- **Queue** — The ordered set of encoding requests processed one at a time
  by the main instance.
- **History entry** — The saved outcome of one completed, failed or cancelled
  request, including all its attempts. Its ID stays valid across queue sessions
  until the entry is cleared or expires.
- **Size limit** — The target maximum WebM output size in MiB. Zero disables
  the limit. The limit applies to the whole output file.
- **Manual retry** — A new request based on a saved result, optionally with
  changed settings or a new destination. Its own result refers to the earlier ID.
- **Attempt** — One try at encoding a request. An oversized WebM can trigger
  another attempt at a lower target bitrate.
- **Pass** — One stage within an attempt. A two-pass WebM encode analyzes
  the input first and writes the video on the second pass.
- **Input seeking** — Selecting a time range for an individual input before
  its `-i` option. **Output seeking** selects a range after the inputs.
