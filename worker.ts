// The bridge on a session's worker: `RalphReset`, one context reset, so a ralph iteration starts from an empty model
// context in the same session. Ralph stays the orchestrator and Pi Roam stays the agent loop; this adds the one call
// the sessions plugin's own remote leaves out (its `AgentConversation` exposes `compact`, never `reset`).
//
// The remote takes the server only, as `SessionControl` does: the route that calls it is the trust boundary, and it
// already checked the session, the text and the timeout.

import {
	type Admission,
	type Admit,
	allow,
	type Context,
	constant,
	defineFacet,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { Conversation } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { RalphIteration, RalphReset } from "./contract.ts";

/** Serves `RalphReset` on a session's worker `host`. */
export function serveRalphReset(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		RalphReset,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);
			// A worker this call just started may still be opening its harness: wait for it, as a submit does.
			const open = async (ctx: Context): Promise<OpenHarness> => {
				const opened = (await until(harness, (value) => value !== undefined, ctx))!;
				if (opened.closing) throw new Error("ralph: the session's work ended");
				return opened;
			};
			/** Conversation `asked`, else the main one the settings name once known. */
			const keyOf = async (asked: ConversationKey | undefined, ctx: Context): Promise<ConversationKey> => {
				if (asked !== undefined) return asked;
				const known = await until(settings, (value) => value !== undefined, ctx);
				if (known === null || known === undefined) throw new Error("ralph: no session's settings here");
				if (!known.known || known.ended) throw new Error("ralph: the session's work ended");
				return known.main;
			};
			/** Conversation `key` of the session as the harness has it; refused for a key of none. */
			const conversationOf = async (
				opened: OpenHarness,
				key: ConversationKey,
				ctx: Context,
			): Promise<Conversation> => {
				const found = await opened.durable.conversation(conversationId(key), ctx);
				if (found === undefined) throw new Error(`ralph: no conversation ${key} here`);
				return found;
			};
			return {
				reset: async ({ conversation, iteration, hat }, ctx) => {
					const opened = await open(ctx);
					const key = await keyOf(conversation, ctx);
					const found = await conversationOf(opened, key, ctx);
					// The iteration this starts: the caller's number, else this session's next, counted off its own markers.
					const counted = iteration ?? (await iterations(found, ctx)) + 1;
					// The plugin's own entry kind with `head: "self"`: the conversation's new head, so the model's context
					// begins here, and the transcript draws it as "Iteration N (hat)" (this plugin's renderer).
					await found.submit(
						{
							type: "write",
							entry: {
								kind: RalphIteration.kind,
								data: hat === undefined ? { iteration: counted } : { iteration: counted, hat },
								head: "self",
							},
						},
						ctx,
					);
					return null;
				},
			};
		},
		{ admit: serverOnly },
	);
}

/** How many iteration markers `found` already has: how many iterations the session has run so far. */
async function iterations(found: Conversation, ctx: Context): Promise<number> {
	let count = 0;
	let cursor: Parameters<Conversation["entries"]>[0]["minEntryId"];
	for (;;) {
		const page = await found.entries(
			{ order: "ascending", ...(cursor === undefined ? {} : { minEntryId: cursor }) },
			100,
			undefined,
			ctx,
		);
		for (const entry of page.items) if (RalphIteration.is(entry)) count += 1;
		const last = page.items.at(-1)?.id;
		if (last === undefined || page.items.length < 100 || last === cursor) break;
		cursor = (last + 1) as typeof cursor;
	}
	return count;
}

const SERVER: Admission<Record<string, never>> = allow({});

const NOT_SERVER: Admission<never> = deny("ralph: a session's reset takes the server only");

/** `RalphReset`'s admission: the server, which already checked the call; never a person or a worker. */
const serverOnly: Admit<typeof RalphReset, PiRoamPrincipal> = (_params, principal) =>
	constant(principal.kind === "server" ? SERVER : NOT_SERVER);

export default defineFacet((host) => {
	serveRalphReset(host);
});
