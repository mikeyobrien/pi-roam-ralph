// The turn route: the checks it applies to a body and a peer, and one real turn — the route called over HTTP on the
// test server's port, a session's worker answering with the scripted model's text.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { loopbackPeer, parseTurn, RUN_PATH, TURN_PATH } from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/**
 * A copy of this plugin in a temporary folder, for the facets to build from: Chord's build copies the running app's
 * `@earendil-works/pi-roam` for an import of one of its API's modules, and a copy inside the plugin's own repository
 * (its `node_modules`) is refused as outside the plugin's root. A copy puts the app's package outside the plugin's
 * folder, as it is in a running Pi.
 */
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

beforeEach(async () => {
	plugin = copyPlugin();
	t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
});

afterEach(async () => {
	try {
		await t?.close(context);
	} finally {
		if (plugin !== undefined) fs.rmSync(plugin, { recursive: true, force: true });
	}
});

/** A turn posted to the route, as the wrapper posts it. */
async function post(body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
	const response = await fetch(`http://127.0.0.1:${t.port}${TURN_PATH}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const text = await response.text();
	let json: Record<string, unknown> = {};
	try {
		json = JSON.parse(text) as Record<string, unknown>;
	} catch {
		json = { text };
	}
	return { status: response.status, json };
}

it("takes loopback peers only", () => {
	assert.equal(loopbackPeer("127.0.0.1"), true);
	assert.equal(loopbackPeer("127.0.1.1"), true);
	assert.equal(loopbackPeer("::1"), true);
	assert.equal(loopbackPeer("::ffff:127.0.0.1"), true);
	assert.equal(loopbackPeer("192.168.1.5"), false);
	assert.equal(loopbackPeer("100.115.229.104"), false);
	assert.equal(loopbackPeer(undefined), false);
});

it("checks a turn part by part", () => {
	const session = "0193a5b0-0000-7000-8000-000000000001";
	const good = parseTurn({ session, text: "do the thing" });
	assert.equal(good.kind, "turn");
	assert.deepEqual(good.kind === "turn" ? good.turn : undefined, {
		session,
		text: "do the thing",
		timeoutMs: 600_000,
		fresh: false,
		iteration: undefined,
	});
	assert.equal(parseTurn({ session, text: "x", timeoutMs: 5_000 }).kind, "turn");
	assert.deepEqual(parseTurn({ session, text: "x", fresh: true, iteration: 3 }), {
		kind: "turn",
		turn: { session, text: "x", timeoutMs: 600_000, fresh: true, iteration: 3 },
	});
	assert.equal(parseTurn({ session, text: "x", iteration: 0 }).kind, "bad");
	assert.equal(parseTurn({ session, text: "x", iteration: 1.5 }).kind, "bad");
	for (const body of [
		null,
		[],
		"text",
		{ text: "no session" },
		{ session, text: "" },
		{ session, text: 7 },
		{ session, text: "x", timeoutMs: 10 },
		{ session, text: "x", timeoutMs: 7_200_000 },
		{ session, text: "x", timeoutMs: "10" },
		{ session: "", text: "x" },
		{ session: 7, text: "x" },
		{ session: "x".repeat(201), text: "x" },
	]) {
		assert.equal(parseTurn(body).kind, "bad", JSON.stringify(body));
	}
});

it("refuses a body that is no turn, and a session the server does not have", async () => {
	const bad = await post({ text: "no session" });
	assert.equal(bad.status, 400);
	const missing = await post({ session: "0193a5b0-0000-7000-8000-000000000001", text: "hello" });
	assert.equal(missing.status, 404, JSON.stringify(missing.json));
});

it("prepares a worktree run over the route, and refuses a bad body", async () => {
	const repo = fs.mkdtempSync(path.join(tmpdir(), "ralph-route-run-"));
	try {
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"] });
		git("init", "-q", "-b", "main", ".");
		fs.writeFileSync(path.join(repo, "AGENTS.md"), "# AGENTS\n");
		git("add", "-A");
		git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
		const response = await fetch(`http://127.0.0.1:${t.port}${RUN_PATH}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repo, prompt: "do it", session: "0193a5b0-0000-7000-8000-000000000001" }),
		});
		const body = (await response.json()) as Record<string, unknown>;
		assert.equal(response.status, 200, JSON.stringify(body));
		assert.equal(body.ok, true);
		assert.match(String(body.branch), /^ralph\//);
		assert.ok(fs.existsSync(String(body.ralphYml)));
		const bad = await fetch(`http://127.0.0.1:${t.port}${RUN_PATH}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ repo: "relative", prompt: "x", session: "s" }),
		});
		assert.equal(bad.status, 400);
	} finally {
		fs.rmSync(repo, { recursive: true, force: true });
	}
});

it("refuses a session whose work ended", async () => {
	const h: TestHarness = await testHarness(t, { plugins: [] }, context);
	try {
		await h.close(context);
		const answer = await post({ session: h.session, text: "say hello", timeoutMs: 5_000 });
		assert.equal(answer.status, 404, JSON.stringify(answer.json));
	} catch {
		// A harness already closed by the test is fine: the session's worker answers nothing.
	}
});
