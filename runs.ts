// The worktree-per-run coordinator: every ralph factory run gets a fresh git worktree, its own branch, and a ralph.yml
// whose custom backend points at one Pi Roam session. Nothing here runs ralph, merges, pushes or edits the repository's
// own tracked files: it makes the worktree and the config, and the caller runs `ralph run -c <worktree>/ralph.yml` in it.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/** Where the runs' worktrees live, inside the repository. */
export const WORKTREES_DIR = ".worktrees";

/** The wrapper ralph's custom backend runs. */
export const WRAPPER = "/home/mobrienv/Projects/pi-roam-ralph/bin/ralph-pi-roam-turn";

/** What the coordinator is asked to prepare. */
export type PrepareRun = {
	/** The repository's folder (a full path). */
	readonly repo: string;
	/** The prompt the factory run works from (written to PROMPT.md in the worktree). */
	readonly prompt: string;
	/** The Pi Roam session the bridge sends this run's turns to. */
	readonly session: string;
	/** A name for the run's branch and folder; one is made from the time when left out. */
	readonly runId?: string;
	/** Run in the repository itself instead of a worktree: the explicit opt-out. */
	readonly inPlace?: boolean;
};

/** A run, prepared: where it runs, on which branch, and the config to run it with. */
export type PreparedRun = {
	readonly ok: true;
	readonly runId: string;
	readonly branch: string;
	readonly worktree: string;
	readonly ralphYml: string;
	readonly inPlace: boolean;
};

/** Why nothing was prepared. */
export type RefusedRun = { readonly ok: false; readonly error: string };

/** Whether a process with `pid` is alive on this machine. */
function alive(pid: unknown): boolean {
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Why `repo` may not be started in: a live loop there, or a worktree inside a worktree. */
export function checkStartable(repo: string): string | undefined {
	if (!repo.startsWith("/")) return "the repo is a full path";
	let isFolder = false;
	try {
		isFolder = fs.statSync(repo).isDirectory();
	} catch {
		isFolder = false;
	}
	if (!isFolder) return "no such folder on this device";
	if (repo.split(path.sep).includes(WORKTREES_DIR)) {
		return `${repo} is inside ${WORKTREES_DIR}: a run's folder is never another run's worktree`;
	}
	const lock = path.join(repo, ".ralph", "loop.lock");
	try {
		const held = JSON.parse(fs.readFileSync(lock, "utf8")) as { pid?: unknown };
		if (alive(held.pid)) return `a ralph loop is running in ${repo} (loop.lock pid ${String(held.pid)})`;
	} catch {
		// No lock, or one that is not JSON: nothing is running here.
	}
	return undefined;
}

/** The ralph.yml a worktree run gets: the software factory, through the Pi Roam bridge, with its session. */
export function ralphYmlFor(session: string): string {
	return [
		"# Ralph software factory through the Pi Roam bridge: one iteration is one Pi Roam session turn.",
		"factory:",
		"  invariants: false",
		"  parallel_verify: false",
		"  planning: inline",
		"  max_workers: 2",
		"",
		"cli:",
		'  backend: "custom"',
		`  command: "${WRAPPER}"`,
		'  prompt_mode: "stdin"',
		`  args: ["--session", "${session}"]`,
		"",
		"core:",
		"  guardrails:",
		'    - "Fix root causes; never weaken tests, add skips/suppressions, hardcode secrets, or leave stray files."',
		"",
	].join("\n");
}

/** A run id for the time now: `ralph-YYYYMMDD-HHMMSS`, with a suffix when that name is taken. */
export function newRunId(repo: string, now = new Date()): string {
	const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
	const base = `ralph-${stamp}`;
	for (let n = 0; n < 100; n += 1) {
		const id = n === 0 ? base : `${base}-${n}`;
		if (!fs.existsSync(path.join(repo, WORKTREES_DIR, id))) return id;
	}
	return `${base}-${Date.now()}`;
}

/**
 * Prepares one run: a fresh worktree on a fresh branch, its ralph.yml wired to `session`, and PROMPT.md. Refused for a
 * folder with a live ralph loop, a folder inside `.worktrees`, a worktree name already taken, or a git that refuses.
 */
export function prepareRun(input: PrepareRun): PreparedRun | RefusedRun {
	const { repo, prompt, session } = input;
	const refusal = checkStartable(repo);
	if (refusal !== undefined) return { ok: false, error: refusal };
	if (typeof session !== "string" || session.length < 1) return { ok: false, error: "no session: the run needs one" };
	if (typeof prompt !== "string" || prompt.trim() === "") return { ok: false, error: "no prompt: the run needs one" };
	if (input.inPlace === true) {
		// The explicit opt-out: the repository itself, its own ralph.yml replaced only if it has none.
		const yml = path.join(repo, "ralph.yml");
		if (!fs.existsSync(yml)) fs.writeFileSync(yml, ralphYmlFor(session));
		return { ok: true, runId: "in-place", branch: "in-place", worktree: repo, ralphYml: yml, inPlace: true };
	}
	const runId = input.runId ?? newRunId(repo);
	const branch = `ralph/${runId}`;
	const worktree = path.join(repo, WORKTREES_DIR, runId);
	if (fs.existsSync(worktree)) return { ok: false, error: `${worktree} is already there` };
	try {
		execFileSync("git", ["-C", repo, "worktree", "add", "-b", branch, worktree, "HEAD"], {
			stdio: ["ignore", "pipe", "pipe"],
		});
	} catch (error) {
		const said = error instanceof Error ? error.message : String(error);
		return { ok: false, error: `git worktree add refused: ${said.slice(0, 400)}` };
	}
	const ralphYml = path.join(worktree, "ralph.yml");
	fs.writeFileSync(ralphYml, ralphYmlFor(session));
	fs.writeFileSync(path.join(worktree, "PROMPT.md"), prompt.endsWith("\n") ? prompt : `${prompt}\n`);
	return { ok: true, runId, branch, worktree, ralphYml, inPlace: false };
}
