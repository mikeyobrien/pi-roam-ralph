// The plugin's own durable run registry: every run kicked off through `POST /x/mobrienv.ralph/run`, plus every run
// backfilled from a folder's `.ralph/history.jsonl` when a side view reads it. One Chord table in the Pi's own store,
// so a run survives its worktree being removed, its session being archived, and its `.ralph` history being deleted —
// the three things that take a run's other records with them. Writes go here and only here: ralph's files are never
// written by this plugin. A row is keyed by `id` (a worktree run's run id, or `<worktree>#<startedAt>` for a run
// backfilled from history); a `prepared` row is rewritten in place when its run's history is backfilled, so one run
// is one row.

import {
	arr,
	type FacetHost,
	int,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	query,
	str,
	type Tx,
} from "@earendil-works/pi-roam/v1";
import type { FactoryRunRow, RunStatus } from "./contract.ts";
import { RunStatus as RunStatusSchema } from "./contract.ts";
import { ralphPlugin } from "./plugin.ts";
import type { PreparedRun } from "./runs.ts";

/** One registry row's shape, as the store reads and writes it. */
export type RunRecord = {
	readonly id: string;
	readonly worktree: string;
	readonly branch?: string;
	readonly session?: string;
	readonly repo?: string;
	readonly prompt?: string;
	readonly status: RunStatus;
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly durationMs?: number;
	readonly iteration?: number;
	readonly updatedAt: number;
};

/** The registry table: one row per run, keyed by its id. */
// A table column takes only its type (and a default): bounds and patterns live in `RunRecordSchema`, at the
// registry's methods, where the wire checks them.
const RunsTable = ralphPlugin.table("runs", {
	version: 1,
	columns: {
		id: str(),
		worktree: str(),
		branch: opt(str()),
		session: opt(str()),
		repo: opt(str()),
		prompt: opt(str()),
		status: str(),
		startedAt: int(),
		endedAt: opt(int()),
		durationMs: opt(int()),
		iteration: opt(int()),
		updatedAt: int(),
	},
	key: ["id"],
});

/** One registry row, as `all` answers and `upsertMany` takes it. */
const RunRecordSchema = obj({
	id: str({ min: 1, max: 200 }),
	worktree: str({ min: 1, max: 4096, pattern: "^/[^\\u0000]*$" }),
	branch: opt(str({ max: 120 })),
	session: opt(str({ max: 120 })),
	repo: opt(str({ min: 1, max: 4096, pattern: "^/[^\\u0000]*$" })),
	prompt: opt(str({ max: 400 })),
	status: RunStatusSchema,
	startedAt: int({ min: 0 }),
	endedAt: opt(int({ min: 0 })),
	durationMs: opt(int({ min: 0 })),
	iteration: opt(int({ min: 0 })),
	updatedAt: int({ min: 0 }),
});

/** The registry's members (see the file's head). Server code of this plugin only. */
export const RunRegistry = ralphPlugin.local("run-registry", {
	version: 1,
	params: {},
	members: {
		/** Every recorded run, newest first. */
		all: method(obj({}), arr(RunRecordSchema)),
		/** Records `records`, each by id; a `prepared` row for the same worktree is rewritten in place. */
		upsertMany: method(obj({ records: arr(RunRecordSchema, { max: 50 }) })),
	},
});

/** Serves `RunRegistry` on `host`. */
export function serveRunRegistry(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(RunRegistry, (_params, self) => {
		const runs = self.table(RunsTable);
		/** The `prepared` row for `record`'s worktree, when one is still waiting for its history to be backfilled. */
		const preparedFor = async (tx: Tx, record: RunRecord): Promise<RunRecord | undefined> => {
			let best: RunRecord | undefined;
			for await (const row of tx.rows(runs, query(RunsTable))) {
				const candidate = {
					...(row as RunRecord),
					status: (row as { status: string }).status as RunRecord["status"],
				};
				if (candidate.worktree !== record.worktree || candidate.status !== "prepared") continue;
				if (Math.abs(candidate.startedAt - record.startedAt) > 3_600_000) continue;
				if (
					best === undefined ||
					Math.abs(candidate.startedAt - record.startedAt) < Math.abs(best.startedAt - record.startedAt)
				)
					best = candidate;
			}
			return best;
		};
		return {
			all: async (_args, ctx) =>
				self.tx(async (tx) => {
					const found: RunRecord[] = [];
					for await (const row of tx.rows(runs, query(RunsTable)))
						found.push({
							...(row as RunRecord),
							status: (row as { status: string }).status as RunRecord["status"],
						});
					return found.sort((a, b) => b.startedAt - a.startedAt);
				}, ctx),
			upsertMany: async ({ records }, ctx) =>
				self.tx(async (tx) => {
					for (const record of records) {
						const existing = await tx.get(runs, { id: record.id });
						if (existing !== undefined) {
							if (sameRun(existing as RunRecord, record)) continue;
							tx.update(runs, { id: record.id }, toPatch(record));
						} else {
							const prepared = await preparedFor(tx, record);
							if (prepared !== undefined) tx.update(runs, { id: prepared.id }, toPatch(record));
							else tx.put(runs, toColumns(record));
						}
					}
					return null;
				}, ctx),
		};
	});
}

/** `record`'s columns without its key: an update's patch may not name the key column. */
function toPatch(record: RunRecord): Omit<RunRecord, "id"> {
	const { id: _id, ...rest } = toColumns(record);
	return rest;
}

/** The columns of `record`, as the table stores them (optionals left out when absent). */
function toColumns(record: RunRecord): RunRecord {
	return {
		id: record.id,
		worktree: record.worktree,
		...(record.branch === undefined ? {} : { branch: record.branch }),
		...(record.session === undefined ? {} : { session: record.session }),
		...(record.repo === undefined ? {} : { repo: record.repo }),
		...(record.prompt === undefined ? {} : { prompt: record.prompt }),
		status: record.status,
		startedAt: record.startedAt,
		...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
		...(record.durationMs === undefined ? {} : { durationMs: record.durationMs }),
		...(record.iteration === undefined ? {} : { iteration: record.iteration }),
		updatedAt: record.updatedAt,
	};
}

/** Whether two rows say the same run, so an upsert writes nothing. */
function sameRun(a: RunRecord, b: RunRecord): boolean {
	const fields = [
		"worktree",
		"branch",
		"session",
		"repo",
		"prompt",
		"status",
		"startedAt",
		"endedAt",
		"durationMs",
		"iteration",
	] as const;
	return fields.every((field) => a[field] === b[field]);
}

/** A `prepared` run, as `POST /x/mobrienv.ralph/run` records it before ralph starts. */
export function recordFromPrepared(prepared: PreparedRun, prompt: string, now = Date.now()): RunRecord {
	return {
		id: prepared.inPlace ? `${prepared.worktree}#${now}` : prepared.runId,
		worktree: prepared.worktree,
		branch: prepared.inPlace ? undefined : prepared.branch,
		repo: repoOf(prepared.worktree),
		status: "prepared",
		startedAt: now,
		updatedAt: now,
		prompt: prompt
			.split("\n")
			.find((line) => line.trim() !== "")
			?.slice(0, 400),
	};
}

/** A discovered run as a registry record, for backfill: keyed by its worktree and its start. */
export function recordFromDiscovered(run: FactoryRunRow, repo: string, now = Date.now()): RunRecord {
	return {
		id: `${run.worktree}#${run.startedAt}`,
		worktree: run.worktree,
		...(run.branch === undefined ? {} : { branch: run.branch }),
		...(run.session === undefined ? {} : { session: run.session }),
		repo,
		status: run.status,
		startedAt: run.startedAt,
		...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
		...(run.durationMs === undefined ? {} : { durationMs: run.durationMs }),
		...(run.iteration === undefined ? {} : { iteration: run.iteration }),
		updatedAt: now,
		...(run.prompt === undefined ? {} : { prompt: run.prompt }),
	};
}

/** The repository a `folder` belongs to: its parent above `.worktrees`, else the folder itself. */
export function repoOf(folder: string): string {
	const parts = folder.split("/");
	const at = parts.lastIndexOf(".worktrees");
	return at >= 1 ? parts.slice(0, at).join("/") || "/" : folder;
}

/** Whether a registry row is in `folder`'s scope: its own runs, and its repository's worktrees'. */
export function inScope(row: RunRecord, folder: string): boolean {
	const repo = repoOf(folder);
	return row.worktree === repo || row.worktree.startsWith(`${repo}/.worktrees/`);
}

/** Whether `row` is well-formed enough to show: a full worktree path and a finite start. */
export function wellFormed(row: RunRecord): boolean {
	return (
		typeof row?.worktree === "string" &&
		row.worktree.startsWith("/") &&
		typeof row.startedAt === "number" &&
		Number.isFinite(row.startedAt) &&
		typeof row.status === "string"
	);
}

/**
 * The runs to show for `folder`: what `.ralph` history discovered (freshest), completed by what the registry
 * recorded for runs whose `.ralph` is gone. A registry row is shown only when its worktree still exists or its
 * status says otherwise; a removed worktree is marked as such. Newest first, at most 50.
 */
export function mergeRuns(
	registryRows: readonly RunRecord[],
	discovered: readonly FactoryRunRow[],
	options: { readonly worktreeExists: (worktree: string) => boolean },
): FactoryRunRow[] {
	const rows: FactoryRunRow[] = [...discovered];
	for (const row of registryRows) {
		if (!wellFormed(row)) continue;
		if (
			discovered.some((run) => run.worktree === row.worktree && Math.abs(run.startedAt - row.startedAt) <= 3_600_000)
		)
			continue;
		const removed = !options.worktreeExists(row.worktree);
		rows.push({
			worktree: row.worktree,
			...(row.branch === undefined ? {} : { branch: row.branch }),
			...(row.session === undefined ? {} : { session: row.session }),
			// A removed worktree took the evidence with it: a run that was only prepared or running reads unknown.
			status: removed && (row.status === "prepared" || row.status === "running") ? "unknown" : row.status,
			startedAt: row.startedAt,
			...(row.endedAt === undefined ? {} : { endedAt: row.endedAt }),
			...(row.durationMs === undefined ? {} : { durationMs: row.durationMs }),
			...(row.iteration === undefined ? {} : { iteration: row.iteration }),
			current: false,
			worktreeRemoved: removed,
			...(row.prompt === undefined ? {} : { prompt: row.prompt }),
		});
	}
	return rows.sort((a, b) => b.startedAt - a.startedAt).slice(0, 50);
}
