// The Ralph factory contracts: a factory thing per folder, and the read-only projection of what ralph wrote in that
// folder's `.ralph` (loop state, hats, event chain, gate, iteration summaries). Data only: every facet imports this file
// without pulling in server, worker or page code.
import {
	arr,
	bool,
	editor,
	int,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	participant,
	Server,
	Session,
	SessionId,
	str,
	viewer,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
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

/** How a run ended, or where it stands: `prepared` for a run recorded at `POST /x/mobrienv.ralph/run` before ralph
 * starts, `unknown` for a run with no terminal record and no live lock. */
export const RunStatus = oneOf("idle", "running", "completed", "cancelled", "failed", "unknown", "prepared");
export type RunStatus = "idle" | "running" | "completed" | "cancelled" | "failed" | "unknown" | "prepared";

/**
 * One run of a factory, as `run-history.ts` reads it from a folder's `.ralph/history.jsonl` (enriched from its
 * `events-*.jsonl`), or, when the worktree is gone, from the branch name alone. `worktree` is the folder the run ran
 * in (the repository itself for an in-place run); `current` marks the run the folder's `current-loop-id` names.
 */
export const FactoryRunRow = obj({
	/** The run's loop id, when its events file names it; left out for a run recovered from a branch name alone. */
	loopId: opt(str({ max: 120 })),
	worktree: FactoryFolder,
	branch: opt(str({ max: 120 })),
	/** The Pi Roam session the worktree's `ralph.yml` wired in, when one is readable. */
	session: opt(str({ max: 120 })),
	status: RunStatus,
	startedAt: int({ min: 0 }),
	endedAt: opt(int({ min: 0 })),
	durationMs: opt(int({ min: 0 })),
	iteration: opt(int({ min: 0 })),
	current: bool(),
	/** The worktree is gone: only the branch name survived, so the status is `unknown` by construction. */
	worktreeRemoved: bool(),
	/** The run's prompt, first line, cut to what the pane shows. */
	prompt: opt(str({ max: 400 })),
});
export type FactoryRunRow = {
	loopId?: string;
	worktree: string;
	branch?: string;
	session?: string;
	status: RunStatus;
	startedAt: number;
	endedAt?: number;
	durationMs?: number;
	iteration?: number;
	current: boolean;
	worktreeRemoved: boolean;
	prompt?: string;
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

/**
 * A folder's loop, read for a session's side view: the same projection the factory thing carries (`FactoryProjection`,
 * read by `readFactory` in `state.ts`), keyed by the session and the folder its conversation works in, so a session
 * shows its folder's loop without a factory thing made for that folder. The projection is read once while followed and
 * again at `refresh`; nothing here starts, stops or edits a loop. Served on the server, admitted to a person let in
 * on the session (and the server); the read itself is the server's own filesystem, as the factory thing's is.
 */
export const FactoryRead = ralphPlugin.remote("factory-read", {
	version: 1,
	params: { session: SessionId, folder: FactoryFolder },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		projection: whileFollowed(FactoryProjection),
		/** Every run recorded for the folder (and, for a repository, its `.worktrees/*`), newest first. */
		runs: whileFollowed(arr(FactoryRunRow, { max: 50 })),
	},
	methods: {
		/** Reads the folder's `.ralph` files again into the projection and the runs. */
		refresh: method(obj({})),
	},
});

/**
 * One iteration's start: the plugin's own entry kind, written as the conversation's new head (`head: "self"`), so the
 * model's context begins there — a context reset in the session's own transcript, drawn by this plugin's renderer as
 * "Iteration N (hat)". A `pi.reset` entry would do the same to the model, but the transcript draws every reset with its
 * own fixed words ("New context"), with the note only behind the marker; this kind is the plugin's to draw.
 */
export const RalphIteration = ralphPlugin.entry<{ iteration: number; hat?: string }>("iteration");

export type RalphIterationData = { readonly iteration: number; readonly hat?: string };

/**
 * The bridge's own remote on a session's worker: a context reset, so one ralph iteration starts from an empty model
 * context in the same session. The sessions plugin's `AgentConversation` reaches a conversation but exposes no reset
 * (`compact` only); Durable's `Conversation.reset()` writes the `pi.reset` head marker. This is that one call, for the
 * server alone, exactly as `SessionControl` is.
 */
export const RalphReset = ralphPlugin.remote("reset", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		/**
		 * Starts a new context in `conversation` (the session's main one when left out): one entry of this plugin's
		 * `iteration` kind, carrying `iteration` and the `hat` working it, as the conversation's new head. No summary;
		 * nothing before it in the model's context. `iteration` left out: the session's next, counted off the markers it
		 * already has.
		 */
		reset: method(
			obj({
				conversation: opt(ConversationKey),
				iteration: opt(int({ min: 1, max: 1_000_000 })),
				hat: opt(str({ min: 1, max: 120 })),
			}),
			nul(),
		),
	},
});
