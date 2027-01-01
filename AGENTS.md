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
