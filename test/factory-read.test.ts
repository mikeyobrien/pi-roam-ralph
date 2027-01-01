// `FactoryRead` on the server: the session side view's read of a folder, through `host.root` as the server (the
// admission's own principal). A folder with no `.ralph` is not ready; writing a loop and refreshing reads it anew;
// a refresh moves the followed projection. Read-only: nothing here writes to ralph's files.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { ids, TEST_MODEL_PROVIDER, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { FactoryRead } from "../contract.ts";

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
let folder: string;

beforeEach(async () => {
	plugin = copyPlugin();
	t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	folder = fs.mkdtempSync(path.join(tmpdir(), "ralph-factory-read-"));
});

afterEach(async () => {
	try {
		await t?.close(context);
	} finally {
		if (plugin !== undefined) fs.rmSync(plugin, { recursive: true, force: true });
		if (folder !== undefined) fs.rmSync(folder, { recursive: true, force: true });
	}
});

/** The session id the read is for: only the admission sees it, and the server passes. */
const SESSION = ids.session("factory-read");

it("says not ready for a folder with no .ralph, and reads a loop after refresh", async () => {
	await t.host.root(async (root) => {
		const read = await root.get(FactoryRead, { session: SESSION, folder });
		const first = await until(
			read.projection,
			(projection) => projection !== undefined,
			within("the first read", context),
		);
		assert.equal(first.folder, folder);
		assert.equal(first.ready, false);
		assert.match(first.error ?? "", /no \.ralph folder/);
		// ralph writes a loop: a refresh reads the folder again.
		fs.mkdirSync(path.join(folder, ".ralph", "api"), { recursive: true });
		fs.writeFileSync(path.join(folder, ".ralph", "current-loop-id"), "primary-x\n");
		fs.writeFileSync(path.join(folder, ".ralph", "current-events"), ".ralph/events-x.jsonl\n");
		fs.writeFileSync(
			path.join(folder, ".ralph", "events-x.jsonl"),
			`${JSON.stringify({ ts: "2027-01-01T06:29:05.000Z", iteration: 1, hat: "builder", topic: "verify.ready" })}\n`,
		);
		await read.refresh({}, context);
		const after = await until(
			read.projection,
			(projection) => projection.ready,
			within("the refreshed read", context),
		);
		assert.equal(after.loopId, "primary-x");
		assert.equal(after.lastHat, "builder");
		assert.equal(after.chain.find((link) => link.topic === "verify.ready")?.seen, true);
	}, context);
});

it("carries the folder's runs, read again at refresh", async () => {
	const history = `${JSON.stringify({ ts: "2027-01-01T06:29:05.000Z", type: { kind: "loop_started", prompt: "First" } })}\n${JSON.stringify({ ts: "2027-01-01T06:30:10.000Z", type: { kind: "loop_completed", reason: "completion_promise" } })}\n`;
	fs.mkdirSync(path.join(folder, ".ralph"), { recursive: true });
	fs.writeFileSync(path.join(folder, ".ralph", "history.jsonl"), history);
	await t.host.root(async (root) => {
		const read = await root.get(FactoryRead, { session: SESSION, folder });
		const runs = await until(read.runs, (value) => value.length === 1, within("the runs", context));
		assert.equal(runs[0]?.status, "completed");
		assert.equal(runs[0]?.prompt, "First");
		assert.equal(runs[0]?.durationMs, 65_000);
		fs.appendFileSync(
			path.join(folder, ".ralph", "history.jsonl"),
			`${JSON.stringify({ ts: "2027-01-01T07:00:00.000Z", type: { kind: "loop_started", prompt: "Second" } })}\n`,
		);
		await read.refresh({}, context);
		const after = await until(read.runs, (value) => value.length === 2, within("the refreshed runs", context));
		assert.equal(after[0]?.prompt, "Second", "newest first");
	}, context);
});

it("says so for a folder that is not there", async () => {
	const missing = path.join(folder, "no-such-folder");
	await t.host.root(async (root) => {
		const read = await root.get(FactoryRead, { session: SESSION, folder: missing });
		const projection = await until(read.projection, (value) => value !== undefined, within("the read", context));
		assert.equal(projection.ready, false);
		assert.match(projection.error ?? "", /no such folder/);
	}, context);
});
