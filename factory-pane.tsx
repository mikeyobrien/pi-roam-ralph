// The Factory pane, a side entry of a session view (`SessionParts`): the loop state of the folder the session's
// conversation works in, read through `FactoryRead` (the same projection the factory thing carries, read by
// `readFactory`). Read-only: `Read again` only asks the server to read the folder once more.
//
// A session with no folder, no `.ralph` or no current loop is not an error: the pane says so in place. A folder with
// no `.ralph` is the projection's own not-ready state; a conversation working nowhere (or a session whose location
// cannot be read) is said here, before any hold of `FactoryRead`.

import { Card, Stack, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ErrorLine, NotAvailable, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { FactoryRunRow } from "./contract.ts";
import { FactoryRead } from "./contract.ts";
import { elapsedText, FactoryProjectionBody, type StatusKey, statusWord } from "./factory-body.tsx";
import { messages } from "./messages.ts";

/** The pane for session `session`'s conversation: the loop state of the folder it works in. */
export function FactoryPane({ session, conversation, route }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const where = useConversationLocation(session, route.value ?? conversation);
	switch (where.kind) {
		case "loading":
			return <Text data-ralph-side-loading>{t("loading")}</Text>;
		case "unavailable":
			return (
				<div data-ralph-side-not-available="">
					<NotAvailable />
					<Text>{t("noAccess")}</Text>
				</div>
			);
		case "failed":
			return <ErrorLine text={where.error} />;
		case "ready":
			if (where.chosen === null) return <Text data-ralph-side-no-folder>{t("noFolder")}</Text>;
			return <FactoryReadView folder={where.chosen.folder} key={where.chosen.folder} session={session} />;
	}
}

/** The projection of one folder for one session, held from `FactoryRead`. */
function FactoryReadView({ session, folder }: { readonly session: SessionId; readonly folder: string }) {
	const { t } = useMessages(messages);
	const hold = useHeld(FactoryRead, { session, folder }, ["projection", "runs"]);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	switch (hold.kind) {
		case "loading":
			return <Text data-ralph-side-loading>{t("loading")}</Text>;
		case "unavailable":
			return (
				<div data-ralph-side-not-available="">
					<NotAvailable />
					<Text>{t("noAccess")}</Text>
				</div>
			);
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "ready": {
			// `FactoryRead` gives no ticks, so its methods are plain (`held.plain`), as `Files`' are.
			const refresh = hold.held.plain.refresh;
			return (
				<Stack gap="large">
					<FactoryProjectionBody
						actionError={action.error}
						folder={folder}
						onRefresh={() => void action.run((ctx) => refresh({}, ctx))}
						projection={hold.held.data.projection}
					/>
					<FactoryRuns runs={hold.held.data.runs} />
				</Stack>
			);
		}
	}
}

/**
 * Every run recorded for the folder (or the repository, for a worktree or a repository root), newest first, under
 * the current-loop details. Read-only, as the details are: a run whose worktree was removed is said so, with its
 * status unknown, rather than given a history it no longer has.
 */
export function FactoryRuns({ runs }: { readonly runs: readonly FactoryRunRow[] }) {
	const { t } = useMessages(messages);
	const runWord = (status: FactoryRunRow["status"]) => statusWord(status, t as (key: StatusKey) => string);
	return (
		<Card data-ralph-runs="">
			<Text data-ralph-runs-title>{t("runs")}</Text>
			{runs.length === 0 ? (
				<Text data-ralph-runs-none>{t("noRuns")}</Text>
			) : (
				<Stack gap="small">
					{runs.map((run) => (
						<Text
							data-ralph-run=""
							data-ralph-run-status={run.status}
							data-ralph-run-current={run.current}
							data-ralph-run-started={run.startedAt}
							key={`${run.worktree} ${run.startedAt}`}
						>
							{run.current ? `${t("currentRun")} — ` : ""}
							{run.loopId ?? run.branch ?? run.worktree}
							{` — ${runWord(run.status)} — ${new Date(run.startedAt).toLocaleString()}`}
							{run.endedAt === undefined ? "" : ` — ${elapsedText(run.durationMs)}`}
							{run.iteration === undefined ? "" : ` — ${run.iteration} ${t("iteration")}`}
							{run.branch === undefined ? "" : ` — ${run.branch}`}
							{run.session === undefined ? "" : ` — ${run.session}`}
							{run.worktreeRemoved ? ` — ${t("worktreeRemoved")}` : ` — ${run.worktree}`}
							{run.prompt === undefined ? "" : ` — ${run.prompt}`}
						</Text>
					))}
				</Stack>
			)}
		</Card>
	);
}
