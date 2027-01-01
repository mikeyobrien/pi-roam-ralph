// What ralph wrote in a loop's folder, read into the factory's projection. Read-only: nothing here writes, creates or
// touches a file of ralph's; every read is a plain file read under `<folder>/.ralph`, and anything missing or unreadable
// becomes a field saying so.

import * as fs from "node:fs";
import * as path from "node:path";
import type { ChainRow, EventRow, FactoryProjection, FactoryStatus, HatRow, SummaryRow } from "./contract.ts";

/** The chain the software factory publishes, in order. A topic seen in the loop's stream is marked seen. */
export const FACTORY_CHAIN: readonly string[] = [
	"factory.start",
	"upgrade.needed",
	"upgrade.passed",
	"verify.ready",
	"checks.green",
	"review.passed",
	"LOOP_COMPLETE",
];

/** Topics that say something blocked or stopped the loop. */
const BLOCKER_TOPIC = /\.(blocked|failed|rejected|cancelled|timeout|exhausted)$|^loop\.cancel$/;

/** How many events and summaries the projection carries: enough for the view, never a transcript. */
const EVENTS_MAX = 30;
const SUMMARIES_MAX = 20;

/** An empty projection for a folder nothing was read from. */
export function emptyProjection(folder: string, error?: string, now = Date.now()): FactoryProjection {
	return {
		folder,
		ready: false,
		...(error === undefined ? {} : { error }),
		status: "idle",
		iteration: 0,
		hats: [],
		chain: FACTORY_CHAIN.map((topic) => ({ topic, seen: false })),
		gate: "pending",
		summaries: [],
		events: [],
		blockers: [],
		updatedAt: now,
	};
}

/** `file`'s text, or `undefined` when it is not there or cannot be read. */
function readText(file: string): string | undefined {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return undefined;
	}
}

/** `file`'s JSON, or `undefined` when it is not there or is no JSON. */
function readJson(file: string): unknown {
	const text = readText(file);
	if (text === undefined) return undefined;
	try {
		return JSON.parse(text) as unknown;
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

/** The hats and limits `ralph.yml` names, read by their lines (no YAML parser: the few keys the view shows). */
export function readLimits(folder: string): {
	readonly maxIterations?: number;
	readonly maxRuntimeSeconds?: number;
	readonly hats: readonly string[];
} {
	const text = readText(path.join(folder, "ralph.yml")) ?? "";
	const number = (key: string): number | undefined => {
		const found = new RegExp(`^\\s*${key}:\\s*(\\d+)\\s*$`, "m").exec(text);
		if (found === null) return undefined;
		const value = Number(found[1]);
		return Number.isSafeInteger(value) && value > 0 ? value : undefined;
	};
	const hats: string[] = [];
	const lines = text.split("\n");
	const at = lines.findIndex((line) => /^hats:\s*$/.test(line));
	if (at !== -1) {
		for (const line of lines.slice(at + 1)) {
			if (/^\S/.test(line)) break;
			const named = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
			if (named !== null) hats.push(named[1]!);
		}
	}
	const maxIterations = number("max_iterations");
	const maxRuntimeSeconds = number("max_runtime_seconds");
	return {
		...(maxIterations === undefined ? {} : { maxIterations }),
		...(maxRuntimeSeconds === undefined ? {} : { maxRuntimeSeconds }),
		hats,
	};
}

/** One event line of ralph's stream, as the projection carries it. */
type RawEvent = {
	readonly ts?: string;
	readonly iteration?: number;
	readonly hat?: string;
	readonly topic?: string;
	readonly payload?: string;
};

/** The loop's events, oldest first, from the file ralph names in `.ralph/current-events`. */
function readEvents(folder: string): { readonly loopId?: string; readonly events: readonly RawEvent[] } {
	const dir = path.join(folder, ".ralph");
	const loopId = readText(path.join(dir, "current-loop-id"))?.trim();
	const named = readText(path.join(dir, "current-events"))?.trim();
	const file = named === undefined ? undefined : path.join(folder, named);
	const text = file === undefined ? undefined : readText(file);
	if (text === undefined) return loopId === undefined ? { events: [] } : { loopId, events: [] };
	const events: RawEvent[] = [];
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		try {
			events.push(JSON.parse(line) as RawEvent);
		} catch {
			// A torn line (a loop writing while it is read) is skipped: the view shows what is whole.
		}
	}
	return loopId === undefined ? { events } : { loopId, events };
}

/** The iteration summaries the loop logged, oldest first. */
function summariesOf(events: readonly RawEvent[]): SummaryRow[] {
	const rows: SummaryRow[] = [];
	for (const event of events) {
		if (event.topic !== "iteration.summary" || typeof event.payload !== "string") continue;
		try {
			const parsed = JSON.parse(event.payload) as Record<string, unknown>;
			rows.push({
				iteration: typeof event.iteration === "number" ? event.iteration : 0,
				backend: typeof parsed.backend === "string" ? parsed.backend : "unknown",
				durationMs: typeof parsed.duration_ms === "number" ? Math.max(0, Math.round(parsed.duration_ms)) : 0,
				inputTokens: typeof parsed.input_tokens === "number" ? Math.max(0, Math.round(parsed.input_tokens)) : 0,
				outputTokens: typeof parsed.output_tokens === "number" ? Math.max(0, Math.round(parsed.output_tokens)) : 0,
				costUsd: typeof parsed.cost_usd === "number" ? Math.max(0, parsed.cost_usd) : 0,
			});
		} catch {
			// A summary that is no JSON is left out rather than guessed at.
		}
	}
	return rows.slice(-SUMMARIES_MAX);
}

/** The loop's status from its lock, its history and the reason it terminated with. */
function statusOf(
	folder: string,
	events: readonly RawEvent[],
): { status: FactoryStatus; startedAt?: number; endedAt?: number } {
	const lock = readJson(path.join(folder, ".ralph", "loop.lock")) as { pid?: unknown; started?: unknown } | undefined;
	const startedAt = epoch(lock?.started);
	if (lock !== undefined && alive(lock.pid))
		return { status: "running", ...(startedAt === undefined ? {} : { startedAt }) };
	let endedAt: number | undefined;
	for (const event of events) {
		if (event.topic === "loop.terminate") endedAt = epoch(event.ts) ?? endedAt;
	}
	const history = readText(path.join(folder, ".ralph", "history.jsonl"));
	let reason: string | undefined;
	if (history !== undefined) {
		for (const line of history.split("\n")) {
			if (line.trim() === "") continue;
			try {
				const entry = JSON.parse(line) as { ts?: string; type?: { kind?: string; reason?: string } };
				if (entry.type?.kind === "loop_completed") {
					reason = entry.type.reason;
					endedAt = epoch(entry.ts) ?? endedAt;
				}
			} catch {
				// A torn history line is skipped.
			}
		}
	}
	const terminated = events.findLast((event) => event.topic === "loop.terminate")?.payload;
	const said = typeof terminated === "string" ? /## Reason\s*\n\s*(\w+)/.exec(terminated)?.[1] : undefined;
	const why = (said ?? reason ?? "").toLowerCase();
	let status: FactoryStatus = "idle";
	if (why === "completed" || why === "completion_promise") status = "completed";
	else if (why === "cancelled" || why === "canceled") status = "cancelled";
	else if (why !== "") status = "failed";
	else if (endedAt !== undefined) status = "failed";
	return {
		status,
		...(startedAt === undefined ? {} : { startedAt }),
		...(endedAt === undefined ? {} : { endedAt }),
	};
}

/**
 * The projection of `folder`: what ralph wrote under `<folder>/.ralph`, read-only. `ready` is false when the folder has
 * no `.ralph` at all (nothing ran there yet), and `error` says why the folder could not be read.
 */
export function readFactory(folder: string, now = Date.now()): FactoryProjection {
	if (!folder.startsWith("/")) return emptyProjection(folder, "the folder is a full path", now);
	let isFolder = false;
	try {
		isFolder = fs.statSync(folder).isDirectory();
	} catch {
		isFolder = false;
	}
	if (!isFolder) return emptyProjection(folder, "no such folder on this device", now);
	const dir = path.join(folder, ".ralph");
	if (!fs.existsSync(dir)) return emptyProjection(folder, "no .ralph folder: no ralph loop ran here yet", now);
	const { loopId, events } = readEvents(folder);
	const limits = readLimits(folder);
	const state = readJson(path.join(dir, "api", "loop-state.json")) as
		| { iteration?: unknown; last_hat?: unknown }
		| undefined;
	const { status, startedAt, endedAt } = statusOf(folder, events);
	const lastIteration = events.reduce((newest, event) => Math.max(newest, event.iteration ?? 0), 0);
	const iteration = typeof state?.iteration === "number" ? Math.max(0, Math.round(state.iteration)) : lastIteration;
	const seenTopics = new Set(
		events.map((event) => event.topic).filter((topic): topic is string => typeof topic === "string"),
	);
	const chain: ChainRow[] = FACTORY_CHAIN.map((topic) => {
		const hit = events.findLast((event) => event.topic === topic);
		const at = epoch(hit?.ts);
		return { topic, seen: hit !== undefined, ...(at === undefined ? {} : { at }) };
	});
	const blockedAt = events.findLastIndex(
		(event) => typeof event.topic === "string" && BLOCKER_TOPIC.test(event.topic),
	);
	const passedAt = events.findLastIndex((event) => event.topic === "review.passed" || event.topic === "LOOP_COMPLETE");
	const gate: FactoryProjection["gate"] = blockedAt > passedAt ? "blocked" : passedAt !== -1 ? "passed" : "pending";
	const lastHat =
		typeof state?.last_hat === "string"
			? state.last_hat
			: (events.findLast((event) => typeof event.hat === "string" && event.hat !== "loop")?.hat ?? undefined);
	const hats: HatRow[] = limits.hats.map((name) => ({ name, active: name === lastHat }));
	const blockers: string[] = [];
	for (const event of events) {
		if (typeof event.topic !== "string" || !BLOCKER_TOPIC.test(event.topic)) continue;
		blockers.push(`${event.topic} (iteration ${event.iteration ?? 0})`);
	}
	const elapsedMs =
		startedAt === undefined ? undefined : Math.max(0, (status === "running" ? now : (endedAt ?? now)) - startedAt);
	const projection: FactoryProjection = {
		folder,
		ready: true,
		status,
		...(loopId === undefined || loopId === "" ? {} : { loopId }),
		iteration,
		...(limits.maxIterations === undefined ? {} : { maxIterations: limits.maxIterations }),
		...(limits.maxRuntimeSeconds === undefined ? {} : { maxRuntimeSeconds: limits.maxRuntimeSeconds }),
		...(startedAt === undefined ? {} : { startedAt }),
		...(endedAt === undefined ? {} : { endedAt }),
		...(elapsedMs === undefined ? {} : { elapsedMs }),
		...(lastHat === undefined ? {} : { lastHat }),
		hats,
		chain,
		gate,
		summaries: summariesOf(events),
		events: events.slice(-EVENTS_MAX).map(
			(event): EventRow => ({
				...(epoch(event.ts) === undefined ? {} : { at: epoch(event.ts)! }),
				iteration: event.iteration ?? 0,
				hat: typeof event.hat === "string" ? event.hat : "loop",
				topic: typeof event.topic === "string" ? event.topic : "unknown",
			}),
		),
		blockers: blockers.slice(-10),
		updatedAt: now,
	};
	void seenTopics;
	return projection;
}
