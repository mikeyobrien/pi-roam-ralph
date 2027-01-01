// The durable run registry in a real Pi store: a `prepared` run is recorded, rewritten in place when its history
// is backfilled, and still shown after its worktree, its session and its `.ralph` history are gone. The registry
// is the plugin's own store; ralph's files are only ever read.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { ids, TEST_MODEL_PROVIDER, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { FactoryRead } from "../contract.ts";
import { RunRegistry, recordFromPrepared } from "../registry.ts";
import type { PreparedRun } from "../runs.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** A copy of this plugin in a temporary folder, for the facets to build from (see `server.test.ts`). */
function copyPlugin(): string {
	const into = fs.mkdtempSync(path.join(tmpdir(), "pi-roam-ralph-"));
	for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === ".git") continue;
		fs.cpSync(path.join(ROOT, entry.name), path.join(into, entry.name), { recursive: true });
	}
	return into;
}

let t: TestServer;
let plugin: string;
let repo = "";

const SESSION = ids.session("registry-store");

beforeEach(async () => {
	plugin = copyPlugin();
	t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	repo = fs.mkdtempSync(path.join(tmpdir(), "ralph-registry-"));
});

afterEach(async () => {
	try {
		await t?.close(context);
	} finally {
		if (plugin !== undefined) fs.rmSync(plugin, { recursive: true, force: true });
		if (repo !== undefined) fs.rmSync(repo, { recursive: true, force: true });
	}
});

/** The worktree a prepared run gets, in the test's repository. */
function worktree(): string {
	return path.join(repo, ".worktrees", "ralph-20270101-060000");
}

function prepared(): PreparedRun {
	return {
		ok: true,
		runId: "ralph-20270101-060000",
		branch: "ralph/ralph-20270101-060000",
		worktree: worktree(),
		ralphYml: path.join(worktree(), "ralph.yml"),
		inPlace: false,
	};
}

it("records a prepared run, and rewrites it in place when its history is backfilled", async () => {
	const preparedAt = Date.parse("2027-01-01T06:00:00.000Z");
	await t.host.root(async (root) => {
		const registry = await root.get(RunRegistry, {});
		await registry.upsertMany({ records: [recordFromPrepared(prepared(), "Do the thing", preparedAt)] }, context);
		let all = await registry.all({}, context);
		assert.equal(all.length, 1);
		assert.equal(all[0]?.status, "prepared");
		// ralph runs in the worktree: its history is written, and a FactoryRead read backfills it.
		fs.mkdirSync(path.join(worktree(), ".ralph"), { recursive: true });
		fs.writeFileSync(
			path.join(worktree(), ".ralph", "history.jsonl"),
			`${JSON.stringify({ ts: "2027-01-01T06:00:20.000Z", type: { kind: "loop_started", prompt: "Do the thing" } })}\n${JSON.stringify({ ts: "2027-01-01T06:10:00.000Z", type: { kind: "loop_completed", reason: "completion_promise" } })}\n`,
		);
		const read = await root.get(FactoryRead, { session: SESSION, folder: worktree() });
		await until(
			read.runs,
			(runs) => runs.some((run) => run.status === "completed"),
			within("the backfilled run", context),
		);
		all = await registry.all({}, context);
		assert.equal(all.length, 1, "one row for one run");
		assert.equal(all[0]?.status, "completed", "the prepared row became the run's row");
		assert.equal(all[0]?.endedAt, Date.parse("2027-01-01T06:10:00.000Z"));
	}, context);
});

it("still shows a run after its worktree and .ralph history are deleted", async () => {
	const preparedAt = Date.parse("2027-01-01T06:00:00.000Z");
	await t.host.root(async (root) => {
		const registry = await root.get(RunRegistry, {});
		await registry.upsertMany({ records: [recordFromPrepared(prepared(), "Do the thing", preparedAt)] }, context);
		fs.mkdirSync(worktree(), { recursive: true });
		const read = await root.get(FactoryRead, { session: SESSION, folder: worktree() });
		await until(
			read.runs,
			(runs) => runs.some((run) => run.status === "prepared"),
			within("the prepared run", context),
		);
		// The worktree (and its .ralph) goes: nothing of ralph's is left to read.
		fs.rmSync(worktree(), { recursive: true, force: true });
		await read.refresh({}, context);
		const runs = await until(
			read.runs,
			(value) => value.some((run) => run.status === "unknown"),
			within("the remembered run", context),
		);
		assert.equal(runs[0]?.status, "unknown", "a prepared run with no worktree is unknown, not invented");
		assert.equal(runs[0]?.worktreeRemoved, true);
		assert.equal(runs[0]?.worktree, worktree());
		assert.equal(runs[0]?.branch, "ralph/ralph-20270101-060000");
		assert.equal(runs[0]?.prompt, "Do the thing");
	}, context);
});

it("keeps a run whose session is archived: the session id is only a field", async () => {
	await t.host.root(async (root) => {
		const registry = await root.get(RunRegistry, {});
		await registry.upsertMany(
			{
				records: [
					{
						...recordFromPrepared(prepared(), "Do the thing", Date.parse("2027-01-01T06:00:00.000Z")),
						session: "archived-session-01",
					},
				],
			},
			context,
		);
		const all = await registry.all({}, context);
		assert.equal(all.length, 1);
		assert.equal(all[0]?.session, "archived-session-01");
		// Nothing in the registry asks whether the session still exists.
	}, context);
});
