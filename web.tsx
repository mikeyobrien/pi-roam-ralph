// The Ralph factory overlay on the page: the loop's state, its iteration and limits, the hats, the software factory's
// event chain, the gate, the recent iteration summaries and any blockers — everything read from ralph's own files in
// the loop's folder, read-only. Nothing here edits ralph's state; `Read again` only asks the server to read the folder
// once more.
import { Button, Card, Marker, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
	BoltIcon,
	ErrorLine,
	type ThingViewProps,
	thingPage,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type FactoryStatus,
	FactoryView,
	type GateState,
	RalphFactoryKind,
	RalphIteration,
	type RalphIterationData,
} from "./contract.ts";
import { messages } from "./messages.ts";

/** How long a span of milliseconds reads: `1m 3s`, `12s`, `0s`. */
export function elapsedText(ms: number | undefined): string {
	if (ms === undefined) return "—";
	const total = Math.max(0, Math.round(ms / 1000));
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return minutes === 0 ? `${seconds}s` : `${minutes}m ${seconds}s`;
}

/** A status as the words the page shows. */
function statusWord(status: FactoryStatus, t: (key: string) => string): string {
	switch (status) {
		case "running":
			return t("statusRunning");
		case "completed":
			return t("statusCompleted");
		case "cancelled":
			return t("statusCancelled");
		case "failed":
			return t("statusFailed");
		default:
			return t("statusIdle");
	}
}

/** The gate as the words the page shows. */
function gateWord(gate: GateState, t: (key: string) => string): string {
	if (gate === "passed") return t("gatePassed");
	if (gate === "blocked") return t("gateBlocked");
	return t("gatePending");
}

/** One factory's overlay: what ralph wrote in the folder it points at. */
function FactoryScreen({ held }: ThingViewProps<typeof RalphFactoryKind, ["folder", "projection"]>) {
	const { folder, projection } = held.data;
	const watch = held.can.watch;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const read = projection.error !== undefined && !projection.ready ? projection.error : undefined;

	return (
		<Stack gap="large" data-ralph-factory="">
			<Text data-ralph-folder>{`${t("folder")}: ${folder}`}</Text>
			<ErrorLine text={action.error} />
			{projection.ready ? (
				<>
					<Card>
						<Text data-ralph-status data-ralph-status-value={projection.status}>
							{`${t("status")}: ${statusWord(projection.status, t)}`}
						</Text>
						<Text data-ralph-iteration>
							{`${t("iteration")}: ${projection.iteration}${
								projection.maxIterations === undefined ? "" : ` ${t("of")} ${projection.maxIterations}`
							}`}
						</Text>
						<Text data-ralph-elapsed>{`${t("elapsed")}: ${elapsedText(projection.elapsedMs)}`}</Text>
						<Text data-ralph-limits>
							{projection.maxIterations === undefined && projection.maxRuntimeSeconds === undefined
								? `${t("limits")}: ${t("noLimits")}`
								: `${t("limits")}: ${projection.maxIterations ?? "—"} ${t("iteration")}, ${
										projection.maxRuntimeSeconds ?? "—"
									}s`}
						</Text>
					</Card>
					<Card>
						<Text data-ralph-hats>
							{projection.hats.length === 0
								? `${t("hats")}: ${t("noHats")}`
								: `${t("hats")}: ${projection.hats
										.map((hat) => (hat.active ? `${hat.name} (${t("activeHat")})` : hat.name))
										.join(", ")}`}
						</Text>
					</Card>
					<Card>
						<Text data-ralph-chain>
							{`${t("chain")}: ${projection.chain
								.map((link) => `${link.topic}${link.seen ? ` ✓` : ""}`)
								.join(" → ")}`}
						</Text>
						<Text data-ralph-gate data-ralph-gate-value={projection.gate}>
							{`${t("gate")}: ${gateWord(projection.gate, t)}`}
						</Text>
					</Card>
					<Card>
						<Text data-ralph-summaries>
							{projection.summaries.length === 0
								? `${t("summaries")}: ${t("noSummaries")}`
								: `${t("summaries")}: ${projection.summaries
										.map(
											(row) =>
												`#${row.iteration} ${row.backend} ${elapsedText(row.durationMs)} ${row.inputTokens}/${row.outputTokens}`,
										)
										.join(" · ")}`}
						</Text>
						<Text data-ralph-blockers>
							{projection.blockers.length === 0
								? `${t("blockers")}: ${t("noBlockers")}`
								: `${t("blockers")}: ${projection.blockers.join(" · ")}`}
						</Text>
						<Text data-ralph-events>
							{projection.events.length === 0
								? `${t("events")}: ${t("noEvents")}`
								: `${t("events")}: ${projection.events
										.slice(-5)
										.map((event) => `${event.topic}`)
										.join(" · ")}`}
						</Text>
					</Card>
				</>
			) : (
				<Text data-ralph-not-ready>{`${t("notReady")}: ${read ?? projection.error ?? ""}`}</Text>
			)}
			{watch?.refresh !== undefined && (
				<Button data-ralph-refresh="" onClick={() => void action.run((ctx) => watch.refresh!(ctx))}>
					{t("refresh")}
				</Button>
			)}
		</Stack>
	);
}

/** One iteration's start, as a marker in the session's transcript: `Iteration N`. */
function IterationMarker({ entry }: EntryRendererProps<RalphIterationData>) {
	return (
		<Marker.Root data-transcript-marker="iteration" placement="center">
			<Marker.Label>
				<Text>{`Iteration ${entry.data.iteration}`}</Text>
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
});
