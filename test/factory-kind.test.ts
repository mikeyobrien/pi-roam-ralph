// The factory kind on the server: making one reads the folder's `.ralph` into the projection, and `refresh` reads it
// again. A Viewer reads the folder and the projection and cannot refresh; a Participant can.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { RalphFactoryKind } from "../contract.ts";
import { ralphPlugin } from "../plugin.ts";
import factoryServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof RalphFactoryKind>;
let folder: string;

beforeEach(async () => {
	folder = fs.mkdtempSync(path.join(tmpdir(), "ralph-factory-kind-"));
	k = await kindServer({ name: ralphPlugin.name, root: ROOT, server: factoryServer }, RalphFactoryKind, context);
});

afterEach(async () => {
	await k.close();
	fs.rmSync(folder, { recursive: true, force: true });
});

it("makes a factory for a folder and reads its .ralph", async () => {
	const ann = await k.person("Ann");
	const factory = await k.thingIn(k.pi, "Ralph factory", { folder });
	await k.role(k.pi, factory, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, factory, async (ref, ctx) => {
		await until(ref.projection!, (projection) => projection.folder === folder, within("the projection", ctx));
		const before = await until(ref.projection!, (projection) => projection.ready === false, within("not ready", ctx));
		assert.match(before.error ?? "", /no \.ralph folder/);
		// ralph writes a loop: the next read sees it.
		fs.mkdirSync(path.join(folder, ".ralph", "api"), { recursive: true });
		fs.writeFileSync(path.join(folder, ".ralph", "current-loop-id"), "primary-x\n");
		fs.writeFileSync(path.join(folder, ".ralph", "current-events"), ".ralph/events-x.jsonl\n");
		fs.writeFileSync(
			path.join(folder, ".ralph", "events-x.jsonl"),
			`${JSON.stringify({ ts: "2027-01-01T06:29:05.000Z", iteration: 1, hat: "builder", topic: "verify.ready" })}\n`,
		);
		await ref.refresh!(ctx);
		const after = await until(ref.projection!, (projection) => projection.ready, within("ready", ctx));
		assert.equal(after.loopId, "primary-x");
		assert.equal(after.lastHat, "builder");
		assert.equal(after.chain.find((link) => link.topic === "verify.ready")?.seen, true);
	});
});

it("lets a Viewer read, not refresh", async () => {
	const ann = await k.person("Ann");
	const factory = await k.thingIn(k.pi, "Ralph factory", { folder });
	await k.role(k.pi, factory, { kind: "person", person: ann.person }, "viewer");
	await k.holding(ann, k.pi, factory, async (ref, ctx) => {
		assert.equal(ref.refresh, undefined);
		await until(ref.folder!, (value) => value === folder, within("the folder", ctx));
	});
});
