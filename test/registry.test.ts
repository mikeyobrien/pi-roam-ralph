// The durable run registry's pure parts: a `prepared` row is rewritten in place when its run is backfilled,
// discovered history wins over the registry, a removed worktree reads unknown, and malformed rows are dropped.
// The store itself is covered in `registry-store.test.ts`.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { FactoryRunRow } from "../contract.ts";
import {
	inScope,
	mergeRuns,
	type RunRecord,
	recordFromDiscovered,
	recordFromPrepared,
	repoOf,
	wellFormed,
} from "../registry.ts";
import type { PreparedRun } from "../runs.ts";

const NOW = Date.parse("2027-01-01T10:00:00.000Z");

function record(partial: Partial<RunRecord> & Pick<RunRecord, "id" | "worktree" | "status" | "startedAt">): RunRecord {
	return { updatedAt: NOW, ...partial };
}

function discovered(
	partial: Partial<FactoryRunRow> & Pick<FactoryRunRow, "worktree" | "status" | "startedAt">,
): FactoryRunRow {
	return { current: false, worktreeRemoved: false, ...partial };
}

it("records a prepared run with its run id, branch, session and prompt", () => {
	const prepared: PreparedRun = {
		ok: true,
		runId: "ralph-20270101-060000",
		branch: "ralph/ralph-20270101-060000",
		worktree: "/repo/.worktrees/ralph-20270101-060000",
		ralphYml: "/repo/.worktrees/ralph-20270101-060000/ralph.yml",
		inPlace: false,
	};
	const row = recordFromPrepared(prepared, "Do the thing\nmore detail", NOW);
	assert.equal(row.id, "ralph-20270101-060000");
	assert.equal(row.branch, "ralph/ralph-20270101-060000");
	assert.equal(row.repo, "/repo");
	assert.equal(row.status, "prepared");
	assert.equal(row.startedAt, NOW);
	assert.equal(row.prompt, "Do the thing");
});

it("keys an in-place prepared run by its worktree and time, with no branch", () => {
	const prepared: PreparedRun = {
		ok: true,
		runId: "in-place",
		branch: "in-place",
		worktree: "/repo",
		ralphYml: "/repo/ralph.yml",
		inPlace: true,
	};
	const row = recordFromPrepared(prepared, "In place", NOW);
	assert.equal(row.id, `/repo#${NOW}`);
	assert.equal(row.branch, undefined);
	assert.equal(row.repo, "/repo");
});

it("keeps one row when discovered history supersedes a prepared row", () => {
	const preparedRow = record({
		id: "ralph-20270101-060000",
		worktree: "/repo/.worktrees/ralph-20270101-060000",
		branch: "ralph/ralph-20270101-060000",
		session: "session-one",
		status: "prepared",
		startedAt: Date.parse("2027-01-01T06:00:00.000Z"),
	});
	const found = discovered({
		worktree: "/repo/.worktrees/ralph-20270101-060000",
		branch: "ralph/ralph-20270101-060000",
		status: "completed",
		startedAt: Date.parse("2027-01-01T06:00:20.000Z"),
		endedAt: Date.parse("2027-01-01T06:10:00.000Z"),
		iteration: 2,
	});
	const merged = mergeRuns([preparedRow], [found], { worktreeExists: () => true });
	assert.equal(merged.length, 1, "no duplicate for one run");
	assert.equal(merged[0]?.status, "completed");
	assert.equal(merged[0]?.iteration, 2);
});

it("shows a registry run whose .ralph is gone, newest first", () => {
	const rows = [
		record({ id: "old", worktree: "/repo", status: "completed", startedAt: Date.parse("2027-01-01T05:00:00.000Z") }),
		record({
			id: "new",
			worktree: "/repo/.worktrees/ralph-20270101-090000",
			status: "completed",
			startedAt: Date.parse("2027-01-01T09:00:00.000Z"),
		}),
	];
	const merged = mergeRuns(rows, [], { worktreeExists: () => true });
	assert.deepEqual(
		merged.map((run) => run.startedAt),
		[Date.parse("2027-01-01T09:00:00.000Z"), Date.parse("2027-01-01T05:00:00.000Z")],
	);
});

it("marks a removed worktree's running run unknown, and keeps a finished one", () => {
	const rows = [
		record({ id: "was-running", worktree: "/repo/.worktrees/gone", status: "running", startedAt: 1 }),
		record({ id: "was-done", worktree: "/repo/.worktrees/gone-older", status: "completed", startedAt: 2 }),
	];
	const merged = mergeRuns(rows, [], { worktreeExists: () => false });
	assert.equal(merged[0]?.status, "completed");
	assert.equal(merged[0]?.worktreeRemoved, true);
	assert.equal(merged[1]?.status, "unknown", "running with no worktree is unknown, not still running");
	assert.equal(merged[1]?.worktreeRemoved, true);
});

it("drops malformed rows", () => {
	const bad = [
		{ id: "bad-worktree", worktree: "relative", status: "completed", startedAt: 1 } as RunRecord,
		{ id: "bad-time", worktree: "/repo", status: "completed", startedAt: Number.NaN } as RunRecord,
		{ id: "bad-status", worktree: "/repo", status: 7 } as unknown as RunRecord,
		record({ id: "good", worktree: "/repo", status: "completed", startedAt: 3 }),
	];
	assert.equal(wellFormed(bad[0]!), false);
	assert.equal(wellFormed(bad[1]!), false);
	assert.equal(wellFormed(bad[2]!), false);
	const merged = mergeRuns(bad, [], { worktreeExists: () => true });
	assert.deepEqual(
		merged.map((run) => run.startedAt),
		[3],
	);
});

it("scopes rows to a folder's repository, and keys backfill by worktree and start", () => {
	assert.equal(repoOf("/repo/.worktrees/ralph-1"), "/repo");
	assert.equal(repoOf("/repo"), "/repo");
	assert.equal(
		inScope(
			record({ id: "w", worktree: "/repo/.worktrees/ralph-1", status: "completed", startedAt: 1 }),
			"/repo/.worktrees/ralph-1",
		),
		true,
	);
	assert.equal(inScope(record({ id: "o", worktree: "/other", status: "completed", startedAt: 1 }), "/repo"), false);
	const run = discovered({ worktree: "/repo", status: "completed", startedAt: 42 });
	const backfilled = recordFromDiscovered(run, "/repo", NOW);
	assert.equal(backfilled.id, "/repo#42");
	assert.equal(backfilled.status, "completed");
});
