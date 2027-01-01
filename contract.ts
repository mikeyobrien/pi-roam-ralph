// The Ralph factory contracts: a factory thing per folder, and the read-only projection of what ralph wrote in that
// folder's `.ralph` (loop state, hats, event chain, gate, iteration summaries). Data only: every facet imports this file
// without pulling in server, worker or page code.
import {
	arr,
	bool,
	editor,
	int,
	method,
	num,
	obj,
	oneOf,
	opt,
	participant,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { ralphPlugin } from "./plugin.ts";

/** A folder on this device: the loop's workspace, where ralph keeps `.ralph`. */
export const FactoryFolder = str({ min: 1, max: 4096, pattern: "^/[^\\u0000]*$" });

/** Whether the loop runs now, and how it ended when it does not. */
export const FactoryStatus = oneOf("idle", "running", "completed", "cancelled", "failed");
export type FactoryStatus = "idle" | "running" | "completed" | "cancelled" | "failed";

/** One hat the folder's `ralph.yml` names, and whether it is the one working now. */
export const HatRow = obj({ name: str({ min: 1, max: 120 }), active: bool() });
export type HatRow = { name: string; active: boolean };

/** One link of the software factory's chain, and when the loop published it (if it did). */
export const ChainRow = obj({ topic: str({ min: 1, max: 120 }), seen: bool(), at: opt(int({ min: 0 })) });
export type ChainRow = { topic: string; seen: boolean; at?: number };

/** What the gate said last: nothing yet, passed, or blocked. */
export const GateState = oneOf("pending", "passed", "blocked");
export type GateState = "pending" | "passed" | "blocked";

/** One iteration's summary, as the loop logged it. */
export const SummaryRow = obj({
	iteration: int({ min: 0 }),
	backend: str({ max: 60 }),
	durationMs: int({ min: 0 }),
	inputTokens: int({ min: 0 }),
	outputTokens: int({ min: 0 }),
	costUsd: num({ min: 0 }),
});
export type SummaryRow = {
	iteration: number;
	backend: string;
	durationMs: number;
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
};

/** One event of the loop's stream, as the projection carries it. */
export const EventRow = obj({
	at: opt(int({ min: 0 })),
	iteration: int({ min: 0 }),
	hat: str({ max: 120 }),
	topic: str({ max: 120 }),
});
export type EventRow = { at?: number; iteration: number; hat: string; topic: string };

/** What the server read from `<folder>/.ralph` (see `state.ts`). */
export const FactoryProjection = obj({
	folder: FactoryFolder,
	/** Whether the folder had a `.ralph` to read. */
	ready: bool(),
	/** Why nothing was read, when nothing was. */
	error: opt(str({ max: 1000 })),
	status: FactoryStatus,
	loopId: opt(str({ max: 120 })),
	iteration: int({ min: 0 }),
	maxIterations: opt(int({ min: 0 })),
	maxRuntimeSeconds: opt(int({ min: 0 })),
	startedAt: opt(int({ min: 0 })),
	endedAt: opt(int({ min: 0 })),
	elapsedMs: opt(int({ min: 0 })),
	lastHat: opt(str({ max: 120 })),
	hats: arr(HatRow, { max: 32 }),
	chain: arr(ChainRow, { max: 16 }),
	gate: GateState,
	summaries: arr(SummaryRow, { max: 20 }),
	events: arr(EventRow, { max: 30 }),
	blockers: arr(str({ max: 400 }), { max: 10 }),
	updatedAt: int({ min: 0 }),
});
export type FactoryProjection = {
	folder: string;
	ready: boolean;
	error?: string;
	status: FactoryStatus;
	loopId?: string;
	iteration: number;
	maxIterations?: number;
	maxRuntimeSeconds?: number;
	startedAt?: number;
	endedAt?: number;
	elapsedMs?: number;
	lastHat?: string;
	hats: HatRow[];
	chain: ChainRow[];
	gate: GateState;
	summaries: SummaryRow[];
	events: EventRow[];
	blockers: string[];
	updatedAt: number;
};

/** A factory's overlay view (`mobrienv.ralph.factory`). */
export const FactoryView = ralphPlugin.view("factory");

/**
 * One Ralph software factory: a folder on this device, and the read-only projection of the loop ralph ran there. Run
 * gives the folder and the projection; Watch reads the folder's `.ralph` files again. Nothing here starts, stops or
 * edits a loop: ralph owns its state, this only reads it.
 */
export const RalphFactoryKind = ralphPlugin.thing("factory", {
	version: 1,
	make: { atLeast: editor },
	input: obj({ folder: FactoryFolder }),
	state: { folder: FactoryFolder, projection: FactoryProjection },
	methods: {
		/** Reads the folder's `.ralph` files again into the projection. */
		refresh: method(),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["folder", "projection"],
			atLeast: viewer,
			for: "all",
		},
		watch: {
			label: messages.message("tickWatch"),
			gives: ["read", "refresh"],
			atLeast: participant,
			for: "all",
		},
	},
});

/** One Ralph factory thing's id. */
export type FactoryThingId = string;
