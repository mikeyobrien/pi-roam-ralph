// The factory overlay in a page of a real browser on a real Pi: the loop's state, its hats, the event chain, the gate
// and the iteration summaries drawn from a folder's `.ralph` files, and the not-ready state for a folder nothing ran in.
// The page is a browser bundle (no node:fs), so the loop it draws is the fixture committed under `test/fixture-loop`.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { FactoryView, RalphFactoryKind } from "../contract.ts";

/** This repository's fixture folder: a finished software factory loop's `.ralph` files, read by the server. */
const FIXTURE = "/home/mobrienv/Projects/pi-roam-ralph/test/fixture-loop";

it("draws a finished factory loop: status, iteration, hats, chain, gate, summaries", async () => {
	const page = await componentPage({ as: "participant" });
	const factory = await page.make(RalphFactoryKind, { name: "Ralph factory", input: { folder: FIXTURE } });
	page.show(factory, FactoryView);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-ralph-status]")));
	assert.equal(document.querySelector("[data-ralph-status]")?.getAttribute("data-ralph-status-value"), "completed");
	assert.match(document.querySelector("[data-ralph-iteration]")?.textContent ?? "", /3 of 4/);
	assert.match(document.querySelector("[data-ralph-hats]")?.textContent ?? "", /verifier \(working now\)/);
	assert.match(document.querySelector("[data-ralph-chain]")?.textContent ?? "", /factory\.start ✓/);
	assert.match(document.querySelector("[data-ralph-chain]")?.textContent ?? "", /LOOP_COMPLETE ✓/);
	assert.equal(document.querySelector("[data-ralph-gate]")?.getAttribute("data-ralph-gate-value"), "passed");
	assert.match(document.querySelector("[data-ralph-summaries]")?.textContent ?? "", /#1 custom/);
	assert.match(document.querySelector("[data-ralph-blockers]")?.textContent ?? "", /No blockers/);
	assert.match(document.querySelector("[data-ralph-folder]")?.textContent ?? "", /fixture-loop/);
});

it("says nothing is there for a folder no loop ran in", async () => {
	const page = await componentPage({ as: "participant" });
	const factory = await page.make(RalphFactoryKind, {
		name: "Ralph factory",
		input: { folder: "/tmp/ralph-factory-page-fixture-not-there" },
	});
	page.show(factory, FactoryView);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-ralph-not-ready]")));
	assert.match(document.querySelector("[data-ralph-not-ready]")?.textContent ?? "", /no such folder/);
	assert.equal(document.querySelector("[data-ralph-status]"), null);
});
