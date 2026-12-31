# Working on pwebm

pwebm is a Bun CLI for size-limited WebM encoding. The executable imports
TypeScript directly. Only the optional mpv helper requires a build.
Treat [pwebm-helper](mpv/README.md) as a primary client of the CLI.

## Where to work

- Start at `pwebm` and `src/main.ts`. Flags live in `src/args.ts`, TOML loading
  in `src/config.ts`, and validation and defaults in `src/schema/`.
- `src/queue.ts` owns the work list. Later invocations send requests through
  `src/ipc/` to the main instance. Keep the status output machine-readable.
- `src/ffmpeg.ts` handles seeking, stream selection, passes and retries.
  Keep FFmpeg arguments as separate values. Input and output option order
  matters, and `--extra-params` consumes the rest of the command line.
- When changing arguments, seeking, cropping, subtitles, filenames, queue
  behavior or status JSON, check the mpv shortcuts and existing script options.
  Keep playback responsive during both short WebMs and long MKVs with audio.
  Edit `mpv/src/` and run `bun run build:helper` to update the checked-in
  `pwebm-helper.js`. Keep that file directly loadable by mpv.
- Keep CLI help and [README examples](README.md) aligned with user-visible
  changes. Do not mix dependency upgrades with unrelated behavior changes.

## Verify changes

Follow [the testing guide](docs/testing.md). From a clean checkout run
`bun install --frozen-lockfile --ignore-scripts`, `bun run tsc --noEmit` and
`bun test`. Use the Matt Pocock TDD workflow for behavior changes. Reproduce
a failure through the CLI first, then make the smallest fix and rerun the suite.
Keep fixtures synthetic and isolate home, working directory and temporary files.
Never send `-kill` or test requests to a user's queue. Use a private mpv
configuration for helper tests and leave installed scripts untouched.
Run `bun tests/windows-packaged.ts` for packaging or integration changes.

## Delivery

- Use one implementation issue per branch and PR. Sign Conventional Commits,
  include `Closes #N`, describe behavior and list checks, limitations and
  pending manual tests. Keep personal paths, media and credentials private.
- CI runs on main and owner PRs from this repository. Review external
  contributions manually. Keep fork workflow approval required for all
  external contributors. Keep GitHub’s default event protections. Use
  `pull_request` with both the owner and same-repository checks for PR jobs.
- After CI passes, apply `needs-testing`. Only the owner applies `tested` or
  `changes-requested`. Remove `tested` before pushing revisions. Verify the
  owner event, recorded SHA and current checks before an authorized merge.
- Keep `bun.lock` with dependency changes. Check the package contents before
  release. Tags and npm publication require explicit authorization. Use a
  signed `vX.Y.Z` tag matching the version in `package.json`.

## Agent skills

### Issue tracker

Use [GitHub Issues](docs/agents/issue-tracker.md) in `4ndrs/pwebm`.

### Triage labels

Use the [five default triage labels](docs/agents/triage-labels.md).

### Domain docs

pwebm has [one domain context](docs/agents/domain.md).
