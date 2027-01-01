# pi-roam-ralph

Pi Roam plugin `mobrienv.ralph` ("Ralph Bridge"): the bridge between Ralph Orchestrator and Pi Roam's agent loop.

## Layout

- `plugin.ts` — the plugin's name maker (`mobrienv.ralph`).
- `server.ts` — the server facet: the route `POST /x/mobrienv.ralph/turn`, its body check (`parseTurn`) and the
  loopback check (`loopbackPeer`).
- `bin/ralph-pi-roam-turn` — ralph's custom backend wrapper (python3, stdlib only).
- `test/` — `server.test.ts`: the checks, and the route called over HTTP against a real session worker.

## Commands

```sh
npm install --ignore-scripts
npm run format
npm run check     # tsc, biome, pi-roam plugin check
npm test
```

## Rules

- The route is a trust boundary: a session id, one text and a timeout, each checked against its schema; never a shell
  string, a path or a command. Loopback peers only; `public: true` because a local script carries no sign-in.
- The text is placed through `SessionControl.send` as the server, authored by this plugin
  (`{ kind: "plugin", plugin: "mobrienv.ralph", name: "ralph" }`); the answer is the newest final answer newer than the
  ones there were before the input, read while the conversation is idle.
- Ralph stays the orchestrator: nothing of its loop, hats, events or presets lives here. The wrapper only turns one
  ralph iteration into one Pi Roam agent turn.
- Changing `server.ts` needs `pi-roam apply` (a folder source is watched; edits are pending until applied).

- `contract.ts` (the factory kind, its projection and the `FactoryRead` remote for the side view), `state.ts` (the read
  of `<folder>/.ralph`, read-only), `web.tsx` (the thing's view and the side entry's registration), `factory-body.tsx`
  (the overlay drawing, shared), `factory-pane.tsx` (the session side view, on `useConversationLocation`),
  `contract.web.ts` (its `SessionParts` token) and `factory-route.ts` (its address piece), `messages.ts` (its words, en
  and de), `test/state.test.ts` (the read), `test/factory-kind.test.ts` (the kind), `test/factory-read.test.ts` (the
  remote) and `test/factory-view.test.tsx` / `test/factory-pane.test.tsx` (the pages).

- `runs.ts` (the worktree-per-run coordinator: `checkStartable`, `prepareRun`, `ralphYmlFor`, `newRunId`),
  `test/runs.test.ts`.
- `run-history.ts` (the side view's run list: `readFolderRuns` over `.ralph/history.jsonl`, `readRepoRuns` over a
  repository and its `.worktrees/*`, `readAllRuns` picking the scope; branch-only runs for removed worktrees),
  `test/run-history.test.ts`. `FactoryRead` carries it as its `runs` state, read on the same `refresh` as the
  projection; the thing view does not show it.
- `registry.ts` (the durable run registry: a Chord table + `RunRegistry` local store; `POST /x/mobrienv.ralph/run`
  records a run `prepared`, `FactoryRead` backfills discovered runs and merges the registry's rows in; `mergeRuns`,
  `recordFromPrepared`, `recordFromDiscovered` are pure), `test/registry.test.ts` and `test/registry-store.test.ts`.

## Pitfalls

- `pi-roam plugin check` needs Node 26.15.1 or newer; this machine's `/usr/bin/node` is older, so put Pi Roam's own node
  on PATH for `npm run check`:
  `/home/mobrienv/.local/share/pi/install/node/node-v26.15.1-esbuild-0.28.2-linux-arm64-atomic-8af50749802af8f85daf9e88/bin`.
- Chord's build refuses an import of `@earendil-works/pi-roam/v1/sessions` when the app's `pi-roam` lies inside the
  plugin's own `node_modules` (a test's app), so the tests copy the plugin to a temp folder without `node_modules`.
- The page tests need `node_modules` **outside** the plugin's folder: keep `node_modules` a symlink to a folder of
  its own (here `~/.cache/pi-roam-ralph/node_modules`), or Chord's build refuses `@earendil-works/pi-roam/v1/sessions`
  as inside the plugin's root. A test file is bundled for the browser, so it may not import `node:fs`: the page test
  draws the committed fixture (`test/fixture-loop`) instead of making one.
- `testHarness` is worker-side: the session's worker it links in-process is not the worker the server's
  `Session({session})` route reaches (the test server starts its own worker process, which answers an empty
  conversation). So the suite covers the peer check, the body check and the two refusals; the turn itself is proven
  against a running Pi (a session thing, a model, a bounded `ralph run`).
- A remote with no ticks exposes its methods on `held.plain`, not `held.can` (the factory thing's `watch` tick is
  what puts `refresh` on `can`). `FactoryRead` is tickless: its admission is the session's `SessionAccess` answer,
  checked in `admitFactoryRead`.
- Run history comes from `.ralph/history.jsonl` alone: `loops.json` is active-only (deregistered on completion) and
  `api/loop-state.json` is current-loop only. A removed worktree leaves only its branch `ralph/<runId>`; report it
  `unknown`/`worktreeRemoved`, never a recovered history. The durable registry is the only write this plugin makes
  besides preparing a run; a table column takes only its type, bounds live in the method schema. `tx.update` may not
  name the key column: patch with `toPatch`, never `toColumns`.
