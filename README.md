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

`npm test` covers the route (its checks and its refusals), the factory kind and the projection's read of ralph's files;
`npm run test:page` draws the overlay in a page of a real browser over the committed fixture loop (`test/fixture-loop`).
