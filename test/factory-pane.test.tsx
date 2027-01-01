// The session side view in a page of a real browser on a real Pi: the Factory pane is a side entry of
// `SessionParts` (offered in a session area's "+" menu, beside the transcript), a session with no agent thing
// answers gracefully instead of holding a read, and the shared projection body draws a finished loop and the
// not-ready state. The pane's folder comes from the session's conversation location, and its read from
// `FactoryRead` (`test/factory-read.test.ts` covers the read; `test/factory-view.test.tsx` the thing's view).
import assert from "node:assert/strict";
import { it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import type { FactoryProjection, FactoryRunRow } from "../contract.ts";
import { FactoryProjectionBody } from "../factory-body.tsx";
import { FactoryPane, FactoryRuns } from "../factory-pane.tsx";

/** A session that has no agent thing: its conversation location is unavailable, not a folder. */
const NO_AGENT_SESSION = "0193a5b0-0000-7000-8000-0000000000f2" as SessionId;
/** The conversation a bound view names: only the location read sees it. */
const BOUND_CONVERSATION = "main" as ConversationKey;

/** The pane's address piece with no conversation of its own: the bound one. */
const NO_CONVERSATION_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };

/** The side entries a page holds, as a text a case can look for. */
function PartsProbe() {
	const parts = useRegistry(SessionParts);
	return <div data-ralph-parts>{parts === undefined ? "" : parts.map((part) => part.part).join(",")}</div>;
}

it("registers the Factory pane as a side entry of SessionParts", async () => {
	const page = await componentPage({ as: "participant" });
	page.render(<PartsProbe />);
	await page.loaded();
	await waitFor(() =>
		assert.match(document.querySelector("[data-ralph-parts]")?.textContent ?? "", /mobrienv\.ralph\.factory/),
	);
});

it("says so gracefully for a session with no folder to read", async () => {
	const page = await componentPage({ as: "participant" });
	page.render(
		<FactoryPane conversation={BOUND_CONVERSATION} route={NO_CONVERSATION_ROUTE} session={NO_AGENT_SESSION} />,
	);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-ralph-side-not-available]")));
	assert.match(
		document.querySelector("[data-ralph-side-not-available]")?.textContent ?? "",
		/No access to this session/,
	);
	assert.equal(document.querySelector("[data-ralph-status]"), null);
});

const FINISHED: FactoryProjection = {
	folder: "/home/mobrienv/Projects/pi-roam-ralph/test/fixture-loop",
	ready: true,
	status: "completed",
	loopId: "primary-20270101-062905",
	iteration: 3,
	maxIterations: 4,
	maxRuntimeSeconds: 600,
	hats: [
		{ name: "probe", active: false },
		{ name: "builder", active: false },
		{ name: "verifier", active: true },
	],
	chain: [
		{ topic: "factory.start", seen: true, at: 1 },
		{ topic: "upgrade.needed", seen: true, at: 2 },
		{ topic: "upgrade.passed", seen: true, at: 3 },
		{ topic: "verify.ready", seen: true, at: 4 },
		{ topic: "checks.green", seen: true, at: 5 },
		{ topic: "review.passed", seen: true, at: 6 },
		{ topic: "LOOP_COMPLETE", seen: true, at: 7 },
	],
	gate: "passed",
	summaries: [{ iteration: 1, backend: "custom", durationMs: 36886, inputTokens: 0, outputTokens: 0, costUsd: 0 }],
	events: [{ at: 7, iteration: 3, hat: "verifier", topic: "LOOP_COMPLETE" }],
	blockers: [],
	updatedAt: 8,
};

it("draws a finished loop through the shared projection body", async () => {
	const page = await componentPage({ as: "participant" });
	page.render(<FactoryProjectionBody folder={FINISHED.folder} projection={FINISHED} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-ralph-status]")));
	assert.equal(document.querySelector("[data-ralph-status]")?.getAttribute("data-ralph-status-value"), "completed");
	assert.match(document.querySelector("[data-ralph-iteration]")?.textContent ?? "", /3 of 4/);
	assert.match(document.querySelector("[data-ralph-hats]")?.textContent ?? "", /verifier \(working now\)/);
	assert.match(document.querySelector("[data-ralph-chain]")?.textContent ?? "", /LOOP_COMPLETE ✓/);
	assert.equal(document.querySelector("[data-ralph-gate]")?.getAttribute("data-ralph-gate-value"), "passed");
	assert.match(document.querySelector("[data-ralph-summaries]")?.textContent ?? "", /#1 custom/);
});

const RUNS: FactoryRunRow[] = [
	{
		worktree: "/repo/.worktrees/ralph-20270101-090000",
		branch: "ralph/ralph-20270101-090000",
		session: "session-two",
		status: "running",
		startedAt: Date.parse("2027-01-01T09:00:00.000Z"),
		durationMs: 300_000,
		iteration: 1,
		current: true,
		worktreeRemoved: false,
		prompt: "Worktree run",
	},
	{
		worktree: "/repo/.worktrees/ralph-20270101-080000",
		branch: "ralph/ralph-20270101-080000",
		status: "unknown",
		startedAt: Date.parse("2027-01-01T08:00:00.000Z"),
		current: false,
		worktreeRemoved: true,
	},
	{
		worktree: "/repo",
		status: "completed",
		startedAt: Date.parse("2027-01-01T05:00:00.000Z"),
		endedAt: Date.parse("2027-01-01T05:05:00.000Z"),
		durationMs: 300_000,
		iteration: 2,
		current: false,
		worktreeRemoved: false,
		prompt: "In place",
	},
];

it("lists every run, marking the current one and a removed worktree", async () => {
	const page = await componentPage({ as: "participant" });
	page.render(<FactoryRuns runs={RUNS} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-ralph-runs]")));
	const rows = [...document.querySelectorAll("[data-ralph-run]")];
	assert.equal(rows.length, 3, "all runs, not only the current loop");
	assert.equal(rows[0]?.getAttribute("data-ralph-run-current"), "true");
	assert.equal(rows[0]?.getAttribute("data-ralph-run-status"), "running");
	assert.match(rows[0]?.textContent ?? "", /current/);
	assert.match(rows[0]?.textContent ?? "", /ralph\/ralph-20270101-090000/);
	assert.match(rows[0]?.textContent ?? "", /session-two/);
	assert.equal(rows[1]?.getAttribute("data-ralph-run-status"), "unknown");
	assert.match(rows[1]?.textContent ?? "", /worktree removed/);
	assert.equal(rows[2]?.getAttribute("data-ralph-run-status"), "completed");
	assert.match(rows[2]?.textContent ?? "", /In place/);
});

it("says when no runs are recorded", async () => {
	const page = await componentPage({ as: "participant" });
	page.render(<FactoryRuns runs={[]} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-ralph-runs-none]")));
	assert.match(document.querySelector("[data-ralph-runs-none]")?.textContent ?? "", /No runs recorded/);
	assert.equal(document.querySelector("[data-ralph-run]"), null);
});

it("says nothing is there through the shared projection body", async () => {
	const page = await componentPage({ as: "participant" });
	page.render(
		<FactoryProjectionBody
			folder="/tmp/ralph-factory-pane-fixture-not-there"
			projection={{
				folder: "/tmp/ralph-factory-pane-fixture-not-there",
				ready: false,
				error: "no such folder on this device",
				status: "idle",
				iteration: 0,
				hats: [],
				chain: [],
				gate: "pending",
				summaries: [],
				events: [],
				blockers: [],
				updatedAt: 0,
			}}
		/>,
	);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-ralph-not-ready]")));
	assert.match(document.querySelector("[data-ralph-not-ready]")?.textContent ?? "", /no such folder/);
	assert.equal(document.querySelector("[data-ralph-status]"), null);
});
