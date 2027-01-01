// The worktree-per-run coordinator: a fresh worktree and branch per run, its ralph.yml wired to its session, refusals for
// a live loop and for a path under .worktrees, and the factory thing the worktree folder maps to.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { checkStartable, newRunId, prepareRun, ralphYmlFor, WORKTREES_DIR } from "../runs.ts";

let repo: string;

/** A git repository with one commit and an AGENTS.md, as a factory run needs. */
function makeRepo(): string {
	const dir = fs.mkdtempSync(path.join(tmpdir(), "ralph-runs-"));
	const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "pipe"] });
	git("init", "-q", "-b", "main", ".");
	fs.writeFileSync(path.join(dir, "AGENTS.md"), "# AGENTS\n");
	git("add", "-A");
	git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
	return dir;
}

beforeEach(() => {
	repo = makeRepo();
});

afterEach(() => {
	fs.rmSync(repo, { recursive: true, force: true });
});

it("gives every run, the first included, a fresh worktree, branch and session wiring", () => {
	const first = prepareRun({ repo, prompt: "do the thing", session: "session-one" });
	assert.equal(first.ok, true);
	if (!first.ok) return;
	assert.equal(first.worktree, path.join(repo, WORKTREES_DIR, first.runId));
	assert.equal(first.branch, `ralph/${first.runId}`);
	assert.ok(fs.existsSync(path.join(first.worktree, "PROMPT.md")), "the prompt is written");
	assert.match(
		fs.readFileSync(path.join(first.worktree, "ralph.yml"), "utf8"),
		/args: \["--session", "session-one"\]/,
	);
	assert.match(fs.readFileSync(path.join(first.worktree, "ralph.yml"), "utf8"), /factory:/);
	assert.ok(fs.existsSync(path.join(first.worktree, "AGENTS.md")), "the repo's tracked files come with the worktree");
	// The repository itself is untouched: no ralph.yml, no prompt, no lock.
	assert.equal(fs.existsSync(path.join(repo, "ralph.yml")), false);
	assert.equal(fs.existsSync(path.join(repo, "PROMPT.md")), false);

	// A second run gets its own worktree and branch, and its own session.
	const second = prepareRun({ repo, prompt: "another thing", session: "session-two" });
	assert.equal(second.ok, true);
	if (!second.ok) return;
	assert.notEqual(second.runId, first.runId);
	assert.notEqual(second.worktree, first.worktree);
	assert.match(fs.readFileSync(path.join(second.worktree, "ralph.yml"), "utf8"), /session-two/);
	// No nested worktrees: neither worktree has a .worktrees folder of its own.
	assert.equal(fs.existsSync(path.join(first.worktree, WORKTREES_DIR)), false);
	assert.equal(fs.existsSync(path.join(second.worktree, WORKTREES_DIR)), false);
});

it("refuses a folder with a live ralph loop and creates nothing", () => {
	fs.mkdirSync(path.join(repo, ".ralph"), { recursive: true });
	fs.writeFileSync(
		path.join(repo, ".ralph", "loop.lock"),
		JSON.stringify({ pid: process.pid, started: new Date().toISOString() }),
	);
	assert.match(checkStartable(repo) ?? "", /a ralph loop is running/);
	const refused = prepareRun({ repo, prompt: "x", session: "s" });
	assert.equal(refused.ok, false);
	if (!refused.ok) assert.match(refused.error, /a ralph loop is running/);
	assert.equal(fs.existsSync(path.join(repo, WORKTREES_DIR)), false);
});

it("refuses a folder inside .worktrees", () => {
	const first = prepareRun({ repo, prompt: "x", session: "s" });
	assert.equal(first.ok, true);
	if (!first.ok) return;
	assert.match(checkStartable(first.worktree) ?? "", /inside \.worktrees/);
	const refused = prepareRun({ repo: first.worktree, prompt: "y", session: "s2" });
	assert.equal(refused.ok, false);
	if (!refused.ok) assert.match(refused.error, /inside \.worktrees/);
});

it("takes the explicit in-place opt-out", () => {
	const prepared = prepareRun({ repo, prompt: "x", session: "s", inPlace: true });
	assert.equal(prepared.ok, true);
	if (!prepared.ok) return;
	assert.equal(prepared.worktree, repo);
	assert.equal(prepared.branch, "in-place");
	assert.match(fs.readFileSync(path.join(repo, "ralph.yml"), "utf8"), /--session/);
});

it("names a run for the time and never reuses a taken name", () => {
	const now = new Date("2027-01-02T03:04:05.000Z");
	const id = newRunId(repo, now);
	assert.equal(id, "ralph-20270102-030405");
	fs.mkdirSync(path.join(repo, WORKTREES_DIR, id), { recursive: true });
	assert.notEqual(newRunId(repo, now), id);
});

it("wires the bridge into the factory config", () => {
	const yml = ralphYmlFor("0193a5b0-0000-7000-8000-000000000001");
	assert.match(yml, /backend: "custom"/);
	assert.match(yml, /prompt_mode: "stdin"/);
	assert.match(yml, /--session", "0193a5b0-0000-7000-8000-000000000001"/);
	assert.match(yml, /factory:/);
});
