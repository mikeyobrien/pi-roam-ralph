# Ralph Bridge

Ralph Orchestrator runs on Pi Roam's agent loop. Ralph stays the orchestrator — its loop, hats, events, presets and
scratchpad are untouched — and every iteration it runs is one turn of a Pi Roam session's agent: Pi Roam's model
choice (its routing and effort), its tools, its history.

## What it adds

- **One route** (`POST /x/mobrienv.ralph/turn`, `mobrienv.ralph`): takes a session id, one iteration's text and a
  timeout; places the text in that session as the server (the sessions plugin's `SessionControl.send`, authored by this
  plugin) and answers the agent's final text (`SessionControl.answer`), or 504 when the turn did not end with one
  inside its timeout. `public` (a local script carries no sign-in), loopback peers only, body at most 4 MiB, text at
  most 1,000,000 characters, timeout 1 s .. 1 h (10 minutes by default).
- **The wrapper** (`bin/ralph-pi-roam-turn`): ralph's `custom` backend. Reads the iteration's prompt on stdin, posts it
  to the route, prints the agent's text on stdout (exit 0), and a reason on stderr (exit 1) when the turn failed or
  timed out. A heartbeat line goes to stderr every 10 s while it waits, so a runner's inactivity timeout does not kill a
  turn that is still working.

## Use it

```yaml
# ralph.yml
cli:
  backend: "custom"
  command: "/home/mobrienv/Projects/pi-roam-ralph/bin/ralph-pi-roam-turn"
  prompt_mode: "stdin"
  args: ["--session", "<the Pi Roam session's id>"]
```

The session is explicit: ralph's `cli.args` names it (`--session <id>`), or `RALPH_PI_ROAM_SESSION` does in the
environment. `RALPH_PI_ROAM_URL` (default `http://127.0.0.1:8799`, the default Pi's port) and
`RALPH_PI_ROAM_TIMEOUT` (seconds, default 600) are the wrapper's other knobs.

```sh
ralph preflight -c ralph.yml
ralph run -c ralph.yml
```

## The factory overlay

A **Ralph factory** thing (`mobrienv.ralph.factory`, a folder's configuration) points at a loop's folder and draws what
ralph wrote there, read-only: the loop's status (running, completed, cancelled, failed, idle), its iteration and limits
(`max_iterations`, `max_runtime_seconds` from `ralph.yml`), the hats named there and which one is working, the software
factory's event chain (`factory.start` → `upgrade.needed`/`upgrade.passed` → `verify.ready` → `checks.green` →
`review.passed` → `LOOP_COMPLETE`), the gate (passed, blocked, pending), the last iteration summaries and any blockers.
The server reads `<folder>/.ralph`: `current-loop-id`, `current-events`, `events-<loop>.jsonl`, `loop.lock`,
`history.jsonl`, `api/loop-state.json`; `Read again` reads the folder once more. Nothing in the plugin writes to ralph's
state, starts or stops a loop.

The same overlay is a **session side view** (`mobrienv.ralph.factory`, a `SessionParts` side entry): open it from the
"+" menu beside a session's transcript and it shows the loop state of the folder the session's conversation works in
(`useConversationLocation`), read through the `FactoryRead` remote — no factory thing needs to be made for the folder.
A session with no folder, no `.ralph` or no current loop shows that in place. The read is the server's own filesystem,
as the thing's is: a conversation working on another machine is not read there yet.

Under the current-loop details, the side view lists **all runs**: every run in the folder's `.ralph/history.jsonl`
(newest first, with worktree, branch, session, status, start, duration and iteration), and, for a repository, the
runs of every `.worktrees/<runId>` beside the repository's own. A run whose worktree was removed is listed from its
branch alone, marked worktree-removed with status unknown — its `.ralph` went with the worktree, so nothing more is
recoverable. `.ralph/loops.json` is not used: it holds only loops running now. `Read again` re-reads the history
as well as the current loop.

Those runs are also kept in the plugin's own **durable run registry** (`registry.ts`): every `POST /x/mobrienv.ralph/run`
records its run as `prepared` before ralph starts, and every side-view read backfills what `.ralph` history shows into
it. The registry is the plugin's own store, so a run survives its worktree being removed, its session being archived,
and its `.ralph` history being deleted; a run that only the registry knows is shown with what was recorded, a
`prepared`/`running` one with a removed worktree as unknown. Writes go only to the registry — ralph's files are never
written by this plugin.

## Worktree per run (the coordinator)

Every factory run — the first included — gets a fresh git worktree and its own branch, so no run happens in the repo root
and ralph never makes a second worktree of its own:

```sh
# the coordinator prepares it (the route is loopback-only, like /turn)
curl -sS -X POST http://127.0.0.1:8799/x/mobrienv.ralph/run -H 'content-type: application/json' -d '{
  "repo": "/path/to/repo", "session": "<Pi Roam session id>", "prompt": "add days to durations.py"
}'
# → { ok: true, runId, branch: "ralph/<runId>", worktree: "<repo>/.worktrees/<runId>", ralphYml, command }
# then run the factory there:
ralph run -c <worktree>/ralph.yml     # cwd: <worktree>
```

What it writes: `<worktree>/ralph.yml` (the `factory:` sugar, `cli.backend: custom`, `cli.prompt_mode: stdin`,
`cli.args: ["--session", "<session>"]`) and `<worktree>/PROMPT.md`. The repo's own tracked files are never touched; an
existing `local.sh`, logs, run-state and uncommitted files are left as they are.

Refusals (409): a folder with a live `.ralph/loop.lock` (a ralph loop is running there), a folder under `.worktrees`
(nested worktrees), a worktree name already taken. `inPlace: true` is the explicit opt-out and runs in the repo itself
(its `ralph.yml` is written only when the repo has none).

**Merge/discard policy.** A run leaves its branch `ralph/<runId>` and its worktree in place. Nothing merges, pushes or
deletes automatically: decide with `ralph loops merge <runId>` (or `git merge ralph/<runId>`) to keep the work, or
`ralph loops discard <runId>` (or `git worktree remove <worktree>` and `git branch -D ralph/<runId>`) to drop it.
Pushing a per-run branch is never automatic.

## Limits

- `SessionControl.answer` carries no token counts or cost: ralph's custom backend is text output, so ralph's own
  iteration summary reports no tokens for these runs. The session's spend is Pi Roam's (`SessionSpend`), not this
  route's answer.
- One turn at a time per call: the route waits for the answer inside its timeout; a second turn is a second request.
- The route is reachable by any loopback process while the plugin is on: it takes no sign-in, so keep the Pi's server on
  `127.0.0.1` (its default) or put your own proxy in front of it.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```

`npm test` covers the route (its checks and its refusals), the factory kind, the `FactoryRead` remote, the run
history read (`run-history.ts`), the durable run registry (`registry.ts`: recorded runs, backfill, survival across
worktree/session/`.ralph` deletion) and the projection's read of ralph's files; `npm run test:page` draws the overlay
in a page of a real browser over the committed fixture loop (`test/fixture-loop`), and the session side view's
registration, empty states and runs list.
