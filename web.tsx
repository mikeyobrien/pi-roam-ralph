// The Ralph factory overlay on the page: the loop's state, its iteration and limits, the hats, the software factory's
// event chain, the gate, the recent iteration summaries and any blockers — everything read from ralph's own files in
// the loop's folder, read-only. Nothing here edits ralph's state; `Read again` only asks the server to read the folder
// once more. The factory thing's view and the session side view (`factory-pane.tsx`) draw the same projection through
// `FactoryProjectionBody`.
import { Marker, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BoltIcon, type ThingViewProps, thingPage, useAction } from "@earendil-works/pi-roam/v1/web";
import {
	type EntryRendererProps,
	entryRenderer,
	SessionParts,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { FactoryView, RalphFactoryKind, RalphIteration, type RalphIterationData } from "./contract.ts";
import { FactorySidePane } from "./contract.web.ts";
import { FactoryProjectionBody } from "./factory-body.tsx";
import { FactoryPane } from "./factory-pane.tsx";
import { factoryRoute } from "./factory-route.ts";
import { messages } from "./messages.ts";

/** One factory's overlay: what ralph wrote in the folder it points at. */
function FactoryScreen({ held }: ThingViewProps<typeof RalphFactoryKind, ["folder", "projection"]>) {
	const { folder, projection } = held.data;
	const watch = held.can.watch;
	const action = useAction(held);
	return (
		<FactoryProjectionBody
			actionError={action.error}
			folder={folder}
			onRefresh={watch?.refresh === undefined ? undefined : () => void action.run((ctx) => watch.refresh!(ctx))}
			projection={projection}
		/>
	);
}

/** One iteration's start, as a marker in the session's transcript: `Iteration N (hat)`. */
function IterationMarker({ entry }: EntryRendererProps<RalphIterationData>) {
	const hat = entry.data.hat;
	return (
		<Marker.Root data-transcript-marker="iteration" placement="center">
			<Marker.Label>
				<Text>{`Iteration ${entry.data.iteration}${hat === undefined ? "" : ` (${hat})`}`}</Text>
			</Marker.Label>
		</Marker.Root>
	);
}

export default defineFacet((_host, self) => {
	// A reset this plugin writes is its own entry kind (`RalphIteration`), so its marker says what the loop did: the
	// iteration it starts, not the transcript's fixed "New context" for a `pi.reset`.
	entryRenderer(self, RalphIteration, IterationMarker);
	thingPage(self, RalphFactoryKind, {
		title: messages.message("kindTitle"),
		icon: BoltIcon,
		// A folder's factory: configuration of a folder, so Settings and "+ New" show it as such.
		configuration: true,
		views: [
			{
				id: FactoryView,
				title: messages.message("view"),
				area: "main",
				component: FactoryScreen,
				read: ["folder", "projection"],
			},
		],
	});
	// The same projection, beside a session's transcript: the loop state of the folder its conversation works in,
	// from the "+" menu of the session's area. Read-only, as the thing's view is.
	// The texts the page resolves from the registry: the side entry's title and the thing's view title read it,
	// where the body reads `messages` through `useMessages`.
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({
			token: FactorySidePane,
			title: messages.message("sideView"),
			icon: BoltIcon,
			component: FactoryPane,
			route: factoryRoute,
			placement: "beside",
		}),
	]);
});
