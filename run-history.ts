// Run history for the factory side view: every run ralph recorded, read-only. The durable source is a folder's
// `.ralph/history.jsonl` — ralph's append-only event log, one entry per loop start and end, kept for as long as the
// folder lives. `.ralph/loops.json` is not a history: it holds only loops running now (deregistered on completion),
// and `api/loop-state.json` holds only the current loop. An `events-<stamp>.jsonl` enriches a run with its iteration
// count, when its first event falls inside the run's window.
//
// A worktree-per-run repository keeps one run per `.worktrees/<runId>` folder, each with its own `.ralph`; a session
// in a worktree (or in the repository itself) therefore sees the repository's runs. When a worktree is removed its
// `.ralph` goes with it: only the branch `ralph/<runId>` survives, so such a run is reported with `status: "unknown"`
// and `worktreeRemoved: true`, its start read from the run id's timestamp — nothing about it is guessed. Nothing here
// writes, creates or touches a file of ralph's.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { FactoryRunRow, RunStatus } from "./contract.ts";
import { WORKTREES_DIR } from "./runs.ts";

/** How many runs the side view carries: the newest ones, never an unbounded list. */
const RUNS_MAX = 50;

/** `file`'s text, or `undefined` when it is not there or cannot be read. */
function readText(file: string): string | undefined {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return undefined;
	}
}

/** A `YYYY-MM-DDTHH:MM:SS(.sss)Z` or offset timestamp as epoch milliseconds, or `undefined`. */
function epoch(text: unknown): number | undefined {
	if (typeof text !== "string") return undefined;
	const at = Date.parse(text);
	return Number.isFinite(at) ? at : undefined;
}

/** Whether a process with `pid` is alive on this machine (a loop's lock names the ralph process that holds it). */
function alive(pid: unknown): boolean {
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** The loop's lock in `folder`: its pid, and whether that process is alive. */
function lockOf(folder: string): { alive: boolean } {
	try {
		const lock = JSON.parse(readText(path.join(folder, ".ralph", "loop.lock")) ?? "") as { pid?: unknown };
		return { alive: alive(lock.pid) };
	} catch {
		return { alive: false };
	}
}

/** The folder's current loop id (`current-loop-id`), or `undefined` when none is recorded. */
function currentLoopId(folder: string): string | undefined {
	const id = readText(path.join(folder, ".ralph", "current-loop-id"))?.trim();
	return id === undefined || id === "" ? undefined : id;
}

/** The session a `ralph.yml` wires in (`args: ["--session", "<id>"]`), or `undefined` when it names none. */
function sessionOf(folder: string): string | undefined {
	const text = readText(path.join(folder, "ralph.yml")) ?? "";
	const named = /--session["']?\s*,\s*["']([^"']+)["']/.exec(text) ?? /--session\s+(\S+)/.exec(text);
	const session = named?.[1];
	return session === undefined || session.length === 0 || session.length > 120 ? undefined : session;
}

/** The first line of `prompt`, cut to what the pane shows. */
function firstLine(prompt: unknown): string | undefined {
	if (typeof prompt !== "string") return undefined;
	const line = prompt.split("\n").find((each) => each.trim() !== "");
	return line === undefined ? undefined : line.slice(0, 400);
}

/** One event line of a run's `events-*.jsonl`. */
type RawEvent = {
	readonly ts?: string;
	readonly iteration?: number;
	readonly topic?: string;
	readonly payload?: string;
};

/** What one `events-*.jsonl` says about its run: its first event, its last, its furthest iteration, its loop id. */
type EventsSummary = {
	readonly stem: string;
	readonly firstAt?: number;
	readonly lastAt?: number;
	readonly iteration?: number;
};

function eventsSummaries(folder: string): EventsSummary[] {
	const dir = path.join(folder, ".ralph");
	let names: string[];
	try {
		names = fs.readdirSync(dir);
	} catch {
		return [];
	}
	const summaries: EventsSummary[] = [];
	for (const name of names) {
		if (!name.startsWith("events-") || !name.endsWith(".jsonl")) continue;
		const text = readText(path.join(dir, name));
		if (text === undefined) continue;
		let firstAt: number | undefined;
		let lastAt: number | undefined;
		let iteration: number | undefined;
		for (const line of text.split("\n")) {
			if (line.trim() === "") continue;
			try {
				const event = JSON.parse(line) as RawEvent;
				const at = epoch(event.ts);
				if (at !== undefined) {
					firstAt ??= at;
					lastAt = at;
				}
				if (typeof event.iteration === "number") iteration = Math.max(iteration ?? 0, event.iteration);
			} catch {
				// A torn line (a loop writing while it is read) is skipped.
			}
		}
		summaries.push({ stem: name.slice("events-".length, -".jsonl".length), firstAt, lastAt, iteration });
	}
	return summaries.sort((a, b) => (a.firstAt ?? 0) - (b.firstAt ?? 0));
}

/** One run being paired from `history.jsonl`. */
type OpenRun = {
	startedAt: number;
	prompt?: string;
	endedAt?: number;
	status?: RunStatus;
};

/**
 * The runs recorded in one folder's `.ralph/history.jsonl`, oldest first: a `loop_started` opens a run, a
 * `loop_completed`, `loop_terminated` or `loop_discarded` closes it. A run still open at the file's end is `running`
 * while the folder's lock pid lives, `unknown` otherwise (it ended without a terminal record: a crash, or a run
 * cleaned by hand). Enriched from the `events-*.jsonl` whose first event falls in the run's window.
 */
export function readFolderRuns(folder: string, now = Date.now()): FactoryRunRow[] {
	const history = readText(path.join(folder, ".ralph", "history.jsonl"));
	if (history === undefined) return [];
	const summaries = eventsSummaries(folder);
	const currentId = currentLoopId(folder);
	const lockAlive = lockOf(folder).alive;
	const session = sessionOf(folder);
	const runs: FactoryRunRow[] = [];
	let open: OpenRun | undefined;
	const close = (status: RunStatus, endedAt: number) => {
		if (open === undefined) return;
		runs.push(toRow(folder, open, status, endedAt, summaries, currentId, session));
		open = undefined;
	};
	for (const line of history.split("\n")) {
		if (line.trim() === "") continue;
		let entry: { ts?: string; type?: { kind?: string; reason?: string; signal?: string; prompt?: string } };
		try {
			entry = JSON.parse(line) as typeof entry;
		} catch {
			continue; // A torn history line is skipped.
		}
		const at = epoch(entry.ts);
		const kind = entry.type?.kind;
		if (at === undefined || kind === undefined) continue;
		if (kind === "loop_started") {
			close("unknown", at); // A start over an open run: the earlier run ended without a terminal record.
			open = { startedAt: at, prompt: firstLine(entry.type?.prompt) };
		} else if (kind === "loop_completed") {
			close("completed", at);
		} else if (kind === "loop_terminated") {
			close(/cancel/i.test(entry.type?.signal ?? "") ? "cancelled" : "failed", at);
		} else if (kind === "loop_discarded") {
			close("cancelled", at);
		} else if (kind === "loop_resumed" && open === undefined) {
			open = { startedAt: at };
		}
	}
	if (open !== undefined) {
		const status: RunStatus = lockAlive ? "running" : "unknown";
		runs.push(toRow(folder, open, status, undefined, summaries, currentId, session, now));
	}
	return runs;
}

/** One open run as a row: its window, its events file's iteration, and whether it is the current loop. */
function toRow(
	folder: string,
	open: OpenRun,
	status: RunStatus,
	endedAt: number | undefined,
	summaries: readonly EventsSummary[],
	currentId: string | undefined,
	session: string | undefined,
	now = Date.now(),
): FactoryRunRow {
	const windowEnd = endedAt ?? now;
	const match = summaries.find(
		(summary) =>
			summary.firstAt !== undefined &&
			summary.firstAt >= open.startedAt - 10_000 &&
			summary.firstAt <= windowEnd + 10_000,
	);
	const isCurrent = currentId !== undefined && match !== undefined && currentId.includes(match.stem);
	return {
		worktree: folder,
		status,
		startedAt: open.startedAt,
		...(endedAt === undefined ? {} : { endedAt }),
		...(endedAt === undefined
			? status === "running"
				? { durationMs: Math.max(0, now - open.startedAt) }
				: {}
			: { durationMs: Math.max(0, endedAt - open.startedAt) }),
		...(match?.iteration === undefined ? {} : { iteration: match.iteration }),
		current: isCurrent,
		worktreeRemoved: false,
		// The loop id is only ever read from `current-loop-id`, which names the current loop alone.
		...(isCurrent ? { loopId: currentId } : {}),
		...(session === undefined ? {} : { session }),
		...(open.prompt === undefined ? {} : { prompt: open.prompt }),
	};
}

/** A `ralph-YYYYMMDD-HHMMSS` run id's timestamp, or `undefined` when it names no time. */
function runIdTime(runId: string): number | undefined {
	const found = /^ralph-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(runId);
	if (found === null) return undefined;
	return Date.UTC(
		Number(found[1]),
		Number(found[2]) - 1,
		Number(found[3]),
		Number(found[4]),
		Number(found[5]),
		Number(found[6]),
	);
}

/**
 * The runs of a deleted worktree: its branch `ralph/<runId>` is the only thing left, so the run is reported with
 * `status: "unknown"`, `worktreeRemoved: true`, and the start read from the run id's timestamp. `git` refusing or
 * absent answers nothing: the worktrees that live are already listed from the filesystem.
 */
function branchOnlyRuns(repo: string, liveWorktrees: ReadonlySet<string>): FactoryRunRow[] {
	let branches: string[];
	try {
		const out = execFileSync("git", ["-C", repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/ralph/"], {
			encoding: "utf8",
			timeout: 2_000,
			stdio: ["ignore", "pipe", "ignore"],
		});
		branches = out
			.split("\n")
			.map((each) => each.trim())
			.filter((each) => each !== "");
	} catch {
		return [];
	}
	const runs: FactoryRunRow[] = [];
	for (const branch of branches) {
		const runId = branch.slice("ralph/".length);
		if (liveWorktrees.has(runId)) continue;
		const startedAt = runIdTime(runId);
		if (startedAt === undefined) continue;
		runs.push({
			worktree: path.join(repo, WORKTREES_DIR, runId),
			branch,
			status: "unknown",
			startedAt,
			current: false,
			worktreeRemoved: true,
		});
	}
	return runs;
}

/**
 * Every run of a repository: its own (in-place) runs, every live `.worktrees/<runId>`'s runs, and the runs whose
 * worktrees were removed (branch names only). Newest first.
 */
export function readRepoRuns(repo: string, now = Date.now()): FactoryRunRow[] {
	const runs: FactoryRunRow[] = [...readFolderRuns(repo, now)];
	const live = new Set<string>();
	let names: string[];
	try {
		names = fs
			.readdirSync(path.join(repo, WORKTREES_DIR), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
	} catch {
		names = [];
	}
	for (const name of names) {
		live.add(name);
		const worktree = path.join(repo, WORKTREES_DIR, name);
		for (const run of readFolderRuns(worktree, now)) {
			runs.push({ ...run, branch: `ralph/${name}` });
		}
	}
	runs.push(...branchOnlyRuns(repo, live));
	return runs.sort((a, b) => b.startedAt - a.startedAt).slice(0, RUNS_MAX);
}

/**
 * The runs a session in `folder` should see: a repository's runs when `folder` is a repository with `.worktrees`
 * (or a worktree inside one), else the folder's own runs. Newest first.
 */
export function readAllRuns(folder: string, now = Date.now()): FactoryRunRow[] {
	if (!folder.startsWith("/")) return [];
	const parts = folder.split(path.sep);
	const at = parts.lastIndexOf(WORKTREES_DIR);
	if (at >= 1) {
		const repo = parts.slice(0, at).join(path.sep) || "/";
		return readRepoRuns(repo, now);
	}
	let isWorktrees = false;
	try {
		isWorktrees = fs.statSync(path.join(folder, WORKTREES_DIR)).isDirectory();
	} catch {
		isWorktrees = false;
	}
	if (isWorktrees) return readRepoRuns(folder, now);
	return readFolderRuns(folder, now)
		.sort((a, b) => b.startedAt - a.startedAt)
		.slice(0, RUNS_MAX);
}
