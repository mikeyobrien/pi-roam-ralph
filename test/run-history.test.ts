// Run history for the factory side view: every run a folder's `.ralph/history.jsonl` records, enriched from its
// `events-*.jsonl`; a repository's `.worktrees/*` runs beside its own; and a removed worktree's branch, reported
// with its status unknown rather than a history it no longer has. Read-only: real files in a temporary folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { readAllRuns, readFolderRuns, readRepoRuns } from "../run-history.ts";

let root: string;

/** Writes a file under `base`, making its directories. */
function put(base: string, relative: string, text: string): void {
	const file = path.join(base, relative);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
}

/** One `history.jsonl` line, as ralph writes it. */
function historyLine(ts: string, type: Record<string, unknown>): string {
	return JSON.stringify({ ts, type });
}

beforeEach(() => {
	root = fs.mkdtempSync(path.join(tmpdir(), "ralph-run-history-"));
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

it("pairs starts with their ends, and enriches from events files", () => {
	const folder = path.join(root, "loop");
	put(
		folder,
		".ralph/history.jsonl",
		[
			historyLine("2027-01-01T06:29:05.000Z", { kind: "loop_started", prompt: "Build the thing\nsecond line" }),
			historyLine("2027-01-01T06:30:10.000Z", { kind: "loop_completed", reason: "completion_promise" }),
			historyLine("2027-01-01T07:00:00.000Z", { kind: "loop_started", prompt: "Fix the test" }),
			historyLine("2027-01-01T07:02:00.000Z", { kind: "loop_terminated", signal: "SIGTERM" }),
			historyLine("2027-01-01T08:00:00.000Z", { kind: "loop_started", prompt: "Still going" }),
		].join("\n"),
	);
	put(
		folder,
		".ralph/events-20270101-062905.jsonl",
		[
			JSON.stringify({
				ts: "2027-01-01T06:29:05.100Z",
				iteration: 0,
				hat: "loop",
				topic: "task.start",
				payload: "Build the thing",
			}),
			JSON.stringify({
				ts: "2027-01-01T06:30:08.000Z",
				iteration: 3,
				hat: "verifier",
				topic: "review.passed",
				payload: "",
			}),
		].join("\n"),
	);
	put(
		folder,
		".ralph/events-20270101-070000.jsonl",
		JSON.stringify({
			ts: "2027-01-01T07:00:00.100Z",
			iteration: 1,
			hat: "builder",
			topic: "task.start",
			payload: "Fix the test",
		}),
	);
	const runs = readFolderRuns(folder, Date.parse("2027-01-01T08:10:00.000Z"));
	assert.equal(runs.length, 3);
	assert.equal(runs[0]?.status, "completed");
	assert.equal(runs[0]?.iteration, 3, "the events file's furthest iteration");
	assert.equal(runs[0]?.durationMs, 65_000);
	assert.equal(runs[0]?.prompt, "Build the thing", "first line only");
	assert.equal(runs[1]?.status, "failed", "SIGTERM closes as failed");
	assert.equal(runs[2]?.status, "unknown", "open with no live lock is unknown, not running");
	assert.equal(runs[2]?.durationMs, undefined);
});

it("marks the current run from current-loop-id, while its lock lives", () => {
	const folder = path.join(root, "current");
	put(
		folder,
		".ralph/history.jsonl",
		[
			historyLine("2027-01-01T06:29:05.000Z", { kind: "loop_started", prompt: "Done" }),
			historyLine("2027-01-01T06:30:10.000Z", { kind: "loop_completed", reason: "completion_promise" }),
			historyLine("2027-01-01T09:00:00.000Z", { kind: "loop_started", prompt: "Now" }),
		].join("\n"),
	);
	put(folder, ".ralph/current-loop-id", "primary-20270101-090000\n");
	put(folder, ".ralph/loop.lock", JSON.stringify({ pid: process.pid, started: "2027-01-01T09:00:00.000Z" }));
	put(
		folder,
		".ralph/events-20270101-090000.jsonl",
		JSON.stringify({
			ts: "2027-01-01T09:00:00.100Z",
			iteration: 1,
			hat: "builder",
			topic: "task.start",
			payload: "Now",
		}),
	);
	const runs = readFolderRuns(folder, Date.parse("2027-01-01T09:05:00.000Z"));
	assert.equal(runs.at(-1)?.status, "running", "the lock's pid is alive (this test)");
	assert.equal(runs.at(-1)?.current, true);
	assert.equal(runs.at(-1)?.loopId, "primary-20270101-090000");
	assert.equal(runs.at(-1)?.durationMs, 300_000);
	assert.equal(runs[0]?.current, false);
});

it("says nothing for a folder with no history", () => {
	assert.deepEqual(readFolderRuns(path.join(root, "empty")), []);
	assert.deepEqual(readAllRuns(path.join(root, "empty")), []);
	assert.deepEqual(readAllRuns("relative/path"), []);
	put(
		path.join(root, "torn"),
		".ralph/history.jsonl",
		'{not json\n\n{"ts":"2027-01-01T06:29:05Z","type":{"kind":"loop_completed","reason":"x"}}\n',
	);
	assert.deepEqual(readFolderRuns(path.join(root, "torn")), [], "a terminal with no start opens no run");
});

it("reads a repository's own and its worktrees' runs, newest first", () => {
	const repo = path.join(root, "repo");
	put(
		repo,
		".ralph/history.jsonl",
		`${historyLine("2027-01-01T05:00:00.000Z", { kind: "loop_started", prompt: "In place" })}\n${historyLine("2027-01-01T05:05:00.000Z", { kind: "loop_completed", reason: "completion_promise" })}\n`,
	);
	const worktree = path.join(repo, ".worktrees", "ralph-20270101-060000");
	put(
		worktree,
		".ralph/history.jsonl",
		`${historyLine("2027-01-01T06:00:00.000Z", { kind: "loop_started", prompt: "Worktree run" })}\n${historyLine("2027-01-01T06:10:00.000Z", { kind: "loop_discarded", reason: "dropped" })}\n`,
	);
	put(worktree, "ralph.yml", 'cli:\n  args: ["--session", "session-two"]\n');
	const runs = readRepoRuns(repo, Date.parse("2027-01-01T07:00:00.000Z"));
	assert.equal(runs.length, 2);
	assert.equal(runs[0]?.worktree, worktree, "newest first");
	assert.equal(runs[0]?.status, "cancelled", "discarded closes as cancelled");
	assert.equal(runs[0]?.branch, "ralph/ralph-20270101-060000");
	assert.equal(runs[0]?.session, "session-two");
	assert.equal(runs[0]?.worktreeRemoved, false);
	assert.equal(runs[1]?.worktree, repo);
	assert.equal(runs[1]?.status, "completed");
	// A session in the worktree sees the repository's runs, not only its own.
	assert.deepEqual(
		readAllRuns(worktree).map((run) => run.worktree),
		[worktree, repo],
	);
});

it("reports a removed worktree from its branch alone, status unknown", () => {
	const repo = path.join(root, "git-repo");
	const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"] });
	fs.mkdirSync(repo, { recursive: true });
	git("init", "-q", "-b", "main", ".");
	fs.writeFileSync(path.join(repo, "AGENTS.md"), "# AGENTS\n");
	git("add", "-A");
	git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
	git("branch", "ralph/ralph-20270101-080000");
	put(
		path.join(repo, ".worktrees", "ralph-20270101-090000"),
		".ralph/history.jsonl",
		historyLine("2027-01-01T09:00:00.000Z", { kind: "loop_started", prompt: "Live" }),
	);
	const runs = readRepoRuns(repo, Date.parse("2027-01-01T10:00:00.000Z"));
	const removed = runs.find((run) => run.worktreeRemoved);
	assert.ok(removed, "the branch-only run is listed");
	assert.equal(removed?.branch, "ralph/ralph-20270101-080000");
	assert.equal(removed?.status, "unknown");
	assert.equal(removed?.startedAt, Date.UTC(2027, 0, 1, 8, 0, 0), "from the run id's timestamp");
	assert.equal(removed?.current, false);
	assert.equal(
		runs.some((run) => run.branch === "ralph/ralph-20270101-090000" && run.worktreeRemoved),
		false,
		"a live worktree is not reported removed",
	);
});
