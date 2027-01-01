// The Factory pane, a side entry of a session view (`SessionParts`): the loop state of the folder the session's
// conversation works in, read through `FactoryRead` (the same projection the factory thing carries, read by
// `readFactory`). Read-only: `Read again` only asks the server to read the folder once more.
//
// A session with no folder, no `.ralph` or no current loop is not an error: the pane says so in place. A folder with
// no `.ralph` is the projection's own not-ready state; a conversation working nowhere (or a session whose location
// cannot be read) is said here, before any hold of `FactoryRead`.

import { Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ErrorLine, NotAvailable, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { FactoryRead } from "./contract.ts";
import { FactoryProjectionBody } from "./factory-body.tsx";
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
	const hold = useHeld(FactoryRead, { session, folder }, ["projection"]);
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
				<FactoryProjectionBody
					actionError={action.error}
					folder={folder}
					onRefresh={() => void action.run((ctx) => refresh({}, ctx))}
					projection={hold.held.data.projection}
				/>
			);
		}
	}
}
