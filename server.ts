// The Ralph bridge on the server: one HTTP route that runs ONE Pi Roam agent turn in a session and answers that turn's
// final text. Ralph Orchestrator stays the orchestrator (its hats, events, presets and loop are untouched): its
// `custom` backend is `bin/ralph-pi-roam-turn`, which posts each iteration's prompt here, so one ralph iteration is one
// turn of Pi Roam's own agent loop — its model choice, its tools, its session history.
//
// The route is `public` (a local script carries no sign-in) and takes loopback peers only: the Pi's server listens on
// 127.0.0.1 unless told otherwise, and any other peer is refused 403. Its input is a session id, the iteration's text
// and a timeout, each checked against its schema — never a shell string, a path or a command. The text is placed as
// the server through the sessions plugin's `SessionControl` (target §6, "Inputs from server code": the one way server
// code starts a session's work), authored by this plugin, and the answer is the newest final answer of the conversation
// it went to.

import * as fs from "node:fs";
import {
	type Admit,
	allow,
	type Ctx,
	checkValue,
	constant,
	contribute,
	defineFacet,
	deny,
	type FacetHost,
	type Host,
	type PiRoamPrincipal,
	type Reference,
	SessionId,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	Http,
	type HttpRequest,
	type HttpResponse,
	ServerRuntime,
	SessionAccess,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	FactoryFolder as FactoryFolderSchema,
	FactoryProjection as FactoryProjectionSchema,
	FactoryRead,
	RalphFactoryKind,
	RalphReset,
} from "./contract.ts";
import { ralphPlugin } from "./plugin.ts";
import {
	inScope,
	mergeRuns,
	RunRegistry,
	recordFromDiscovered,
	recordFromPrepared,
	repoOf,
	serveRunRegistry,
} from "./registry.ts";
import { readAllRuns } from "./run-history.ts";
import { prepareRun } from "./runs.ts";
import { emptyProjection, readFactory } from "./state.ts";

/** The route's path: `/x/mobrienv.ralph/turn`. */
export const TURN_PATH = ralphPlugin.route("turn");

/** The route's path: `/x/mobrienv.ralph/report`, the loop's word to the session that started it. */
export const REPORT_PATH = ralphPlugin.route("report");

/** The coordinator's route: `/x/mobrienv.ralph/run`, which prepares one worktree-per-run. */
export const RUN_PATH = ralphPlugin.route("run");

/** The author every input this route places carries: this plugin's name, and `ralph` as the sender. */
export const TURN_AUTHOR = { kind: "plugin", plugin: ralphPlugin.name, name: "ralph" } as const;

/** The name the wrapper's sender block shows. */
export const TURN_AUTHOR_NAME = "ralph";

/** The body's byte ceiling: a ralph iteration's prompt with its scratchpad and hat context, in one JSON body. */
export const BODY_MAX_BYTES = 4 * 1024 * 1024;

/** The text's character ceiling: the sessions' `SAID_MAX`, which one input may carry. */
export const TEXT_MAX_CHARS = 1_000_000;

/** A session id's length ceiling: an id the sessions plugin would have made is far shorter. */
export const SESSION_MAX_CHARS = 200;

/** How long a turn waits by default, in milliseconds (10 minutes), and the longest a caller may ask for. */
export const TIMEOUT_DEFAULT_MS = 600_000;
export const TIMEOUT_MAX_MS = 3_600_000;

/** How often the wait looks at the conversation, and how far back it reads its entries (the sessions' `ANSWER_ENTRIES_MAX`). */
const POLL_MS = 500;
const ANSWER_ENTRIES = 100;

/** One turn's arguments, as the route checked them. */
export type Turn = {
	readonly session: SessionId;
	readonly text: string;
	readonly timeoutMs: number;
	/** Whether the iteration starts from an empty model context: a `pi.reset` before its text, in the same session. */
	readonly fresh: boolean;
	/** The loop's iteration number, when the caller knows it: the reset's note reads `iteration N`. */
	readonly iteration?: number;
};

/** What a turn answers: the agent's final text, or why there was none. */
export type TurnAnswer =
	| { readonly ok: true; readonly text: string; readonly at: number }
	| { readonly ok: false; readonly error: "timeout" | "refused" | "noSession"; readonly detail?: string };

/** Whether `address` is a loopback peer's (IPv4, IPv6, or an IPv4-mapped IPv6 one). */
export function loopbackPeer(address: string | undefined): boolean {
	if (address === undefined) return false;
	const plain = address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
	if (plain === "::1" || plain === "localhost") return true;
	return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(plain);
}

/** `body` as a turn's arguments, or why it is none: the route's trust boundary, checked part by part. */
export function parseTurn(
	body: unknown,
): { readonly kind: "turn"; readonly turn: Turn } | { readonly kind: "bad"; readonly why: string } {
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return { kind: "bad", why: "ralph: the body is one JSON object" };
	}
	const { session, text, timeoutMs, fresh, iteration } = body as Record<string, unknown>;
	if (typeof session !== "string" || session.length < 1 || session.length > SESSION_MAX_CHARS) {
		return { kind: "bad", why: `ralph: session is a string of 1..${SESSION_MAX_CHARS} characters` };
	}
	const badSession = checkValue(SessionId, session);
	if (badSession !== undefined) return { kind: "bad", why: `ralph: session: ${badSession}` };
	if (typeof text !== "string" || text.length < 1) return { kind: "bad", why: "ralph: text is a non-empty string" };
	if (text.length > TEXT_MAX_CHARS) {
		return { kind: "bad", why: `ralph: text is ${text.length} characters; at most ${TEXT_MAX_CHARS}` };
	}
	let waited = TIMEOUT_DEFAULT_MS;
	if (timeoutMs !== undefined) {
		if (
			typeof timeoutMs !== "number" ||
			!Number.isSafeInteger(timeoutMs) ||
			timeoutMs < 1_000 ||
			timeoutMs > TIMEOUT_MAX_MS
		) {
			return { kind: "bad", why: `ralph: timeoutMs is 1000..${TIMEOUT_MAX_MS}` };
		}
		waited = timeoutMs;
	}
	let counted: number | undefined;
	if (iteration !== undefined) {
		if (typeof iteration !== "number" || !Number.isSafeInteger(iteration) || iteration < 1 || iteration > 1_000_000) {
			return { kind: "bad", why: "ralph: iteration is 1..1000000" };
		}
		counted = iteration;
	}
	return {
		kind: "turn",
		turn: { session: session as SessionId, text, timeoutMs: waited, fresh: fresh === true, iteration: counted },
	};
}

/** The wait between two looks at the conversation. */
function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The hat a ralph iteration works under, from the prompt ralph wrote: its `## ACTIVE HAT` section names it on the next
 * `###` line ("### Delta Invariant Author Instructions"). `undefined` for a prompt that names none (a core-only loop).
 */
export function hatOf(text: string): string | undefined {
	const at = text.indexOf("## ACTIVE HAT");
	if (at < 0) return undefined;
	const named = /^###\s+(.+)$/m.exec(text.slice(at + "## ACTIVE HAT".length));
	if (named === null) return undefined;
	const hat = named[1]
		.replace(/\s+Instructions$/, "")
		.replace(/^Ralph$/, "")
		.trim();
	return hat.length === 0 || hat.length > 120 ? undefined : hat;
}

/** The server's host, as the route's work runs: it acts as the server, which alone `SessionControl` admits. */
export type ServerHost = Pick<Host<PiRoamPrincipal>, "root">;

/**
 * Answers `request`: one agent turn in the session the body names, and its final text. 400 for a body that is no
 * turn, 403 for a peer that is no loopback, 404 for a session the server does not have, 504 when the turn did not end
 * with a final answer inside its timeout, 200 with the text otherwise.
 */
async function turn(server: ServerHost, request: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
	if (!loopbackPeer(request.remoteAddress)) {
		return { kind: "error", status: 403, message: "ralph: loopback peers only" };
	}
	const parsed = parseTurn(await request.json(BODY_MAX_BYTES));
	if (parsed.kind === "bad") return { kind: "error", status: 400, message: parsed.why };
	const { session } = parsed.turn;
	let answer: TurnAnswer;
	try {
		// One root scope for the whole turn: the reference to the session's control is released when the scope settles.
		answer = await server.root(async (root): Promise<TurnAnswer> => {
			let control: Reference<typeof SessionControl>;
			let reset: Reference<typeof RalphReset> | undefined;
			try {
				control = await root.get(SessionControl, { session });
			} catch (error) {
				return { ok: false, error: "noSession", detail: error instanceof Error ? error.message : String(error) };
			}
			if (parsed.turn.fresh) {
				try {
					reset = await root.get(RalphReset, { session });
				} catch (error) {
					return { ok: false, error: "refused", detail: error instanceof Error ? error.message : String(error) };
				}
			}
			return oneTurn(control, parsed.turn, root, reset);
		}, ctx);
	} catch (error) {
		return {
			kind: "json",
			status: 500,
			value: { ok: false, error: "failed", detail: error instanceof Error ? error.message : String(error) },
		};
	}
	if (answer.ok) return { kind: "json", value: { ok: true, text: answer.text, at: answer.at } };
	if (answer.error === "noSession") return { kind: "error", status: 404, message: `ralph: no session ${session}` };
	return { kind: "json", status: answer.error === "timeout" ? 504 : 409, value: answer };
}

/**
 * The loop's word to the session that started it: an input placed there as this plugin, asking for the report summary.
 * 400 for a body that is no report, 403 for a peer that is no loopback, 404 for a session the server does not have, 200
 * once the input is placed. No answer is awaited: the launcher's own turn writes the report.
 */
async function report(server: ServerHost, request: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
	if (!loopbackPeer(request.remoteAddress)) {
		return { kind: "error", status: 403, message: "ralph: loopback peers only" };
	}
	const body = await request.json(BODY_MAX_BYTES);
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return { kind: "error", status: 400, message: "ralph: the body is one JSON object" };
	}
	const { session, text } = body as Record<string, unknown>;
	if (typeof session !== "string" || session.length < 1 || session.length > SESSION_MAX_CHARS) {
		return {
			kind: "error",
			status: 400,
			message: `ralph: session is a string of 1..${SESSION_MAX_CHARS} characters`,
		};
	}
	if (typeof text !== "string" || text.length < 1 || text.length > TEXT_MAX_CHARS) {
		return { kind: "error", status: 400, message: "ralph: text is a non-empty string" };
	}
	try {
		await server.root(async (root) => {
			const control = await root.get(SessionControl, { session: session as SessionId });
			await control.send(
				{
					text,
					author: TURN_AUTHOR,
					requestId: `ralph-report:${uuidv7()}`,
					whenBusy: "followUp",
				},
				ctx,
			);
		}, ctx);
	} catch {
		return { kind: "error", status: 404, message: `ralph: no session ${session}` };
	}
	return { kind: "json", value: { ok: true } };
}

/**
 * Places `turn`'s text in its session and waits for the agent's final answer: the newest answer of the conversation
 * newer than the ones there were before the input, read while the conversation is idle. `fresh` clears the model's
 * context first (one `pi.reset` entry), so this iteration reads as a new one in the same session's transcript.
 */
async function oneTurn(
	control: Reference<typeof SessionControl>,
	turn: Turn,
	ctx: Ctx<PiRoamPrincipal>,
	reset: Reference<typeof RalphReset> | undefined,
): Promise<TurnAnswer> {
	// The first read is the probe: a session the server does not have (or one whose work ended) has no answer to give.
	let before: Awaited<ReturnType<typeof control.answer>>;
	try {
		before = await control.answer({ entries: ANSWER_ENTRIES }, ctx);
	} catch (error) {
		return { ok: false, error: "noSession", detail: error instanceof Error ? error.message : String(error) };
	}
	const baseline = before.answers.reduce((newest, answer) => Math.max(newest, answer.at), 0);
	if (turn.fresh && reset !== undefined) {
		// Before the input, and in the same conversation: the reset is the iteration's new head, the text its first input.
		try {
			const hat = hatOf(turn.text);
			await reset.reset(
				{
					...(turn.iteration === undefined ? {} : { iteration: turn.iteration }),
					...(hat === undefined ? {} : { hat }),
				},
				ctx,
			);
		} catch (error) {
			return { ok: false, error: "noSession", detail: error instanceof Error ? error.message : String(error) };
		}
	}
	await control.send(
		{
			text: turn.text,
			author: TURN_AUTHOR,
			// Per turn: a retry of one turn is placed once, and never passes for another's.
			requestId: `ralph:${uuidv7()}`,
			whenBusy: "followUp",
		},
		ctx,
	);
	const deadline = Date.now() + turn.timeoutMs;
	while (Date.now() < deadline) {
		if (ctx.abortSignal?.aborted === true) return { ok: false, error: "refused", detail: "the caller left" };
		const now = await control.answer({ entries: ANSWER_ENTRIES }, ctx);
		const fresh = now.answers.filter((answer) => answer.at > baseline);
		const newest = fresh.at(-1);
		if (now.state === "idle" && newest !== undefined) return { ok: true, text: newest.text, at: newest.at };
		await sleep(POLL_MS);
	}
	return { ok: false, error: "timeout", detail: `no final answer in ${turn.timeoutMs} ms` };
}

/** The folder a factory thing points at. */
const FolderValue = ralphPlugin.thingValue(RalphFactoryKind, "folder", {
	version: 1,
	schema: FactoryFolderSchema,
	empty: "/",
});

/** What ralph wrote under that folder's `.ralph`, read-only. */
const ProjectionValue = ralphPlugin.thingValue(RalphFactoryKind, "projection", {
	version: 1,
	schema: FactoryProjectionSchema,
	empty: emptyProjection("/"),
});

/** Serves `FactoryRead` on `host`: a session's folder, read once while followed and again at `refresh`. */
export function serveFactoryRead(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		FactoryRead,
		({ folder }, _principal, _admitted, self) => {
			// A read asked again: `refresh` moves the counter, so the followed projection is read anew.
			const asked = self.writable(0);
			const registry = self.get(RunRegistry, {});
			return {
				projection: self.follow(asked, async (_asked, _observer, _ctx) => ({
					value: readFactory(folder),
					detach: () => {},
				})),
				// The run history rides the same read: `.ralph` history discovered now, completed by the plugin's
				// durable registry for runs whose `.ralph` is gone; discovered runs are backfilled into the registry
				// (the plugin's own store only) so they survive the folder's history being deleted.
				runs: self.follow(asked, async (_asked, _observer, ctx) => {
					const discovered = readAllRuns(folder);
					const recorded = await registry.all({}, ctx).catch(() => []);
					const value = mergeRuns(
						recorded.filter((row) => inScope(row, folder)),
						discovered,
						{ worktreeExists: (worktree) => fs.existsSync(worktree) },
					);
					try {
						await registry.upsertMany(
							{ records: discovered.map((run) => recordFromDiscovered(run, repoOf(folder))) },
							ctx,
						);
					} catch {
						// A failed backfill keeps the read: the registry grows on the next one.
					}
					return { value, detach: () => {} };
				}),
				refresh: async () => {
					asked.set(asked.value + 1);
					return null;
				},
			};
		},
		{ admit: admitFactoryRead },
	);
}

/** Whether `admitFactoryRead` lets `principal` in: the server, and a person let in on the session. */
const FACTORY_READ_IN = allow({});
const FACTORY_READ_OUT = deny("ralph: no access to this session");

/** `FactoryRead`'s admission: the session's own people (its `SessionAccess` answer, live), and the server. */
const admitFactoryRead: Admit<typeof FactoryRead, PiRoamPrincipal> = ({ session }, principal, self) => {
	switch (principal.kind) {
		case "server":
			return constant(FACTORY_READ_IN);
		case "worker":
			return constant(FACTORY_READ_OUT);
		case "person": {
			const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
			return self.derive([answer], ([given]) => (given === null ? FACTORY_READ_OUT : FACTORY_READ_IN));
		}
	}
};

/**
 * Answers `request`: prepares one run — a fresh worktree on a fresh branch, its ralph.yml wired to the session the body
 * names, and PROMPT.md — or refuses with why (400 for a body that is no request, 403 for a peer that is no loopback, 409
 * for a folder that cannot take a run: a live loop, a path under `.worktrees`, a name already taken).
 */
async function run(request: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
	if (!loopbackPeer(request.remoteAddress)) {
		return { kind: "error", status: 403, message: "ralph: loopback peers only" };
	}
	const body = await request.json(BODY_MAX_BYTES);
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return { kind: "error", status: 400, message: "ralph: the body is one JSON object" };
	}
	const { repo, prompt, session, runId, inPlace } = body as Record<string, unknown>;
	if (typeof repo !== "string" || !repo.startsWith("/")) {
		return { kind: "error", status: 400, message: "ralph: repo is a full path" };
	}
	if (typeof prompt !== "string" || prompt.trim() === "") {
		return { kind: "error", status: 400, message: "ralph: prompt is a non-empty string" };
	}
	const badSession = checkValue(SessionId, session);
	if (typeof session !== "string" || badSession !== undefined) {
		return { kind: "error", status: 400, message: `ralph: session: ${badSession ?? "a non-empty string"}` };
	}
	if (runId !== undefined && (typeof runId !== "string" || !/^[A-Za-z0-9._-]{1,80}$/.test(runId))) {
		return { kind: "error", status: 400, message: "ralph: runId is letters, digits, dot, dash, underscore" };
	}
	const prepared = prepareRun({
		repo,
		prompt,
		session,
		...(runId === undefined ? {} : { runId: runId as string }),
		...(inPlace === true ? { inPlace: true } : {}),
	});
	if (!prepared.ok) return { kind: "json", status: 409, value: { ok: false, error: prepared.error } };
	// Recorded `prepared` before ralph starts, so the run survives its worktree, session and `.ralph`; a failed
	// recording keeps the prepare: the worktree is already made.
	try {
		await (await ctx.get(RunRegistry, {})).upsertMany({ records: [recordFromPrepared(prepared, prompt)] }, ctx);
	} catch {
		// The registry grows on the next read's backfill.
	}
	return {
		kind: "json",
		value: {
			ok: true,
			runId: prepared.runId,
			branch: prepared.branch,
			worktree: prepared.worktree,
			ralphYml: prepared.ralphYml,
			command: ["ralph", "run", "-c", prepared.ralphYml],
		},
	};
}

export default defineFacet((host) => {
	// The factory overlay's state: a folder, and what its `.ralph` files say now. Nothing here writes to ralph's files.
	serveRunRegistry(host);
	serveFactoryRead(host);
	thingServer(host, RalphFactoryKind, {
		values: [FolderValue, ProjectionValue],
		implement: ({ thing, self }) => {
			const folder = FolderValue.at(self, thing);
			const projection = ProjectionValue.at(self, thing);
			return {
				folder: () => folder.value,
				projection: () => projection.value,
				// A read: the folder's `.ralph` files again, into the projection the view draws.
				refresh: (ctx) => projection.update(() => readFactory(folder.value.value), ctx),
			};
		},
		making: async ({ thing, input }, ctx) => {
			await FolderValue.start(thing, input.folder, ctx);
			await ProjectionValue.start(thing, readFactory(input.folder), ctx);
		},
	});
	contribute(host, ralphPlugin.id("turn"), (self) => {
		// The server's host, read at the call: the route places inputs as the server, which alone `SessionControl` admits.
		const runtime = self.registry(ServerRuntime);
		const server: ServerHost = { root: (fn, ctx) => runtime.value.host.root(fn, ctx) };
		self.contribute(Http, {
			routes: {
				[`POST ${TURN_PATH}`]: { public: true as const, handler: (request, ctx) => turn(server, request, ctx) },
				[`POST ${REPORT_PATH}`]: {
					public: true as const,
					handler: (request, ctx) => report(server, request, ctx),
				},
				[`POST ${RUN_PATH}`]: { public: true as const, handler: (request, ctx) => run(request, ctx) },
			},
		});
	});
});
