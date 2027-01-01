// What the factory projection reads from a folder's `.ralph`: the loop's status, its hats and limits, the software
// factory's event chain, the gate, the iteration summaries and the blockers. Real files in a temporary folder, written
// as ralph writes them; nothing is written by the reader.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { emptyProjection, readFactory, readLimits } from "../state.ts";

let folder: string;

/** Writes a file under the fixture folder, making its directories. */
function put(relative: string, text: string): void {
	const file = path.join(folder, relative);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
}

beforeEach(() => {
	folder = fs.mkdtempSync(path.join(tmpdir(), "ralph-factory-state-"));
});

afterEach(() => {
	fs.rmSync(folder, { recursive: true, force: true });
});

it("says so when no loop ran in the folder", () => {
	const projection = readFactory(folder);
	assert.equal(projection.ready, false);
	assert.match(projection.error ?? "", /no \.ralph folder/);
	assert.equal(projection.status, "idle");
	assert.deepEqual(emptyProjection("/nope").chain.length, 7);
});

it("refuses a folder that is not a full path or not there", () => {
	assert.match(readFactory("relative/path").error ?? "", /full path/);
	assert.match(readFactory("/tmp/ralph-factory-not-here-9f3a").error ?? "", /no such folder/);
});

it("reads hats and limits from ralph.yml", () => {
	put(
		"ralph.yml",
		[
			"cli:",
			'  backend: "custom"',
			"event_loop:",
			"  max_iterations: 4",
			"  max_runtime_seconds: 600",
			"hats:",
			"  probe:",
			"    name: Empirical Probe",
			"  builder:",
			"    name: Builder",
			"core:",
			"  specs_dir: .ralph/specs/",
		].join("\n"),
	);
	const limits = readLimits(folder);
	assert.equal(limits.maxIterations, 4);
	assert.equal(limits.maxRuntimeSeconds, 600);
	assert.deepEqual(limits.hats, ["probe", "builder"]);
});

it("reads a finished factory loop: chain, gate, summaries, hats", () => {
	const events = [
		{ ts: "2027-01-01T06:29:05.000Z", iteration: 0, hat: "loop", topic: "task.start", payload: "do it" },
		{ ts: "2027-01-01T06:29:05.100Z", iteration: 0, hat: "probe", topic: "factory.start", payload: "" },
		{
			ts: "2027-01-01T06:29:05.200Z",
			iteration: 0,
			hat: "probe",
			topic: "upgrade.needed",
			payload: "missing AGENTS.md",
		},
		{
			ts: "2027-01-01T06:29:41.000Z",
			iteration: 1,
			hat: "upgrader",
			topic: "iteration.summary",
			payload: JSON.stringify({
				backend: "custom",
				duration_ms: 36886,
				input_tokens: 0,
				output_tokens: 0,
				cost_usd: 0,
			}),
		},
		{ ts: "2027-01-01T06:29:42.000Z", iteration: 1, hat: "upgrader", topic: "upgrade.passed", payload: "" },
		{ ts: "2027-01-01T06:29:50.000Z", iteration: 2, hat: "builder", topic: "verify.ready", payload: "" },
		{ ts: "2027-01-01T06:29:51.000Z", iteration: 2, hat: "verify_gate", topic: "checks.green", payload: "" },
		{ ts: "2027-01-01T06:30:08.000Z", iteration: 3, hat: "verifier", topic: "review.passed", payload: "ok" },
		{ ts: "2027-01-01T06:30:09.000Z", iteration: 3, hat: "verifier", topic: "LOOP_COMPLETE", payload: "done" },
		{
			ts: "2027-01-01T06:30:10.000Z",
			iteration: 3,
			hat: "loop",
			topic: "loop.terminate",
			payload: "## Reason\ncompleted\n",
		},
	]
		.map((line) => JSON.stringify(line))
		.join("\n");
	put(".ralph/current-loop-id", "primary-20270101-062905\n");
	put(".ralph/current-events", ".ralph/events-20270101-062905.jsonl\n");
	put(".ralph/events-20270101-062905.jsonl", `${events}\n`);
	// The lock the finished loop left: a process that is gone, and when the loop started.
	put(".ralph/loop.lock", JSON.stringify({ pid: 2_147_483_646, started: "2027-01-01T06:29:05.000Z" }));
	put(
		".ralph/history.jsonl",
		[
			JSON.stringify({ ts: "2027-01-01T06:29:05.000Z", type: { kind: "loop_started", prompt: "do it" } }),
			JSON.stringify({
				ts: "2027-01-01T06:30:10.000Z",
				type: { kind: "loop_completed", reason: "completion_promise" },
			}),
		].join("\n"),
	);
	put(
		".ralph/api/loop-state.json",
		JSON.stringify({ iteration: 3, last_hat: "verifier", total_cost_usd: 0, cumulative_tokens: 0 }),
	);
	put(
		"ralph.yml",
		["event_loop:", "  max_iterations: 4", "hats:", "  probe:", "  builder:", "  verifier:"].join("\n"),
	);
	const projection = readFactory(folder);
	assert.equal(projection.ready, true);
	assert.equal(projection.status, "completed");
	assert.equal(projection.loopId, "primary-20270101-062905");
	assert.equal(projection.iteration, 3);
	assert.equal(projection.maxIterations, 4);
	assert.equal(projection.lastHat, "verifier");
	assert.deepEqual(
		projection.hats.map((hat) => [hat.name, hat.active]),
		[
			["probe", false],
			["builder", false],
			["verifier", true],
		],
	);
	assert.deepEqual(
		projection.chain.filter((link) => link.seen).map((link) => link.topic),
		[
			"factory.start",
			"upgrade.needed",
			"upgrade.passed",
			"verify.ready",
			"checks.green",
			"review.passed",
			"LOOP_COMPLETE",
		],
	);
	assert.equal(projection.gate, "passed");
	assert.equal(projection.summaries.length, 1);
	assert.equal(projection.summaries[0]!.backend, "custom");
	assert.equal(projection.summaries[0]!.durationMs, 36886);
	assert.deepEqual(projection.blockers, []);
	assert.ok((projection.elapsedMs ?? 0) > 60_000, "the loop's span is read from its start and end");
});

it("shows a blocked gate and the blockers", () => {
	const lines = [
		{ ts: "2027-01-01T06:29:05.000Z", iteration: 0, hat: "probe", topic: "factory.start", payload: "" },
		{ ts: "2027-01-01T06:29:06.000Z", iteration: 0, hat: "probe", topic: "probe.failed", payload: "no tests" },
		{ ts: "2027-01-01T06:29:07.000Z", iteration: 1, hat: "builder", topic: "verify.blocked", payload: "tests fail" },
	]
		.map((line) => JSON.stringify(line))
		.join("\n");
	put(".ralph/current-loop-id", "primary-20270101-062905\n");
	put(".ralph/current-events", ".ralph/events-20270101-062905.jsonl\n");
	put(".ralph/events-20270101-062905.jsonl", `${lines}\n`);
	const projection = readFactory(folder);
	assert.equal(projection.gate, "blocked");
	assert.deepEqual(projection.blockers, ["probe.failed (iteration 0)", "verify.blocked (iteration 1)"]);
});

it("is running while the lock's process is alive", () => {
	put(".ralph/loop.lock", JSON.stringify({ pid: process.pid, started: new Date(Date.now() - 5000).toISOString() }));
	put(".ralph/current-loop-id", "primary-now\n");
	put(".ralph/current-events", ".ralph/events-now.jsonl\n");
	put(
		".ralph/events-now.jsonl",
		`${JSON.stringify({ ts: new Date().toISOString(), iteration: 1, hat: "builder", topic: "verify.ready" })}\n`,
	);
	const projection = readFactory(folder);
	assert.equal(projection.status, "running");
	assert.equal(projection.endedAt, undefined);
	assert.ok((projection.elapsedMs ?? 0) >= 0);
});
