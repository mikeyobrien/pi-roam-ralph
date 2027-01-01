// The factory projection's drawing, shared by the factory thing's view and the session side view: the loop's status,
// its iteration and limits, the hats, the software factory's event chain, the gate, the recent iteration summaries
// and any blockers. Read-only: `onRefresh` only asks the caller to read the folder once more.

import { Button, Card, Stack, Text } from "@earendil-works/elanor-react";
import { ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { FactoryProjection, GateState, RunStatus } from "./contract.ts";
import { messages } from "./messages.ts";

/** How long a span of milliseconds reads: `1m 3s`, `12s`, `0s`. */
export function elapsedText(ms: number | undefined): string {
	if (ms === undefined) return "—";
	const total = Math.max(0, Math.round(ms / 1000));
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return minutes === 0 ? `${seconds}s` : `${minutes}m ${seconds}s`;
}

/** The status keys the page shows. */
export type StatusKey =
	| "statusIdle"
	| "statusRunning"
	| "statusCompleted"
	| "statusCancelled"
	| "statusFailed"
	| "statusUnknown"
	| "statusPrepared";

/** A status as the words the page shows. */
export function statusWord(status: RunStatus, t: (key: StatusKey) => string): string {
	switch (status) {
		case "running":
			return t("statusRunning");
		case "completed":
			return t("statusCompleted");
		case "cancelled":
			return t("statusCancelled");
		case "failed":
			return t("statusFailed");
		case "unknown":
			return t("statusUnknown");
		case "prepared":
			return t("statusPrepared");
		default:
			return t("statusIdle");
	}
}

/** The gate keys the page shows. */
type GateKey = "gatePending" | "gatePassed" | "gateBlocked";

/** The gate as the words the page shows. */
function gateWord(gate: GateState, t: (key: GateKey) => string): string {
	if (gate === "passed") return t("gatePassed");
	if (gate === "blocked") return t("gateBlocked");
	return t("gatePending");
}

/** One factory projection as the page draws it: status, limits, hats, chain, gate, summaries and blockers. */
export function FactoryProjectionBody({
	folder,
	projection,
	actionError,
	onRefresh,
}: {
	readonly folder: string;
	readonly projection: FactoryProjection;
	/** The last refresh's failure, as the page shows it. */
	readonly actionError?: string;
	/** Reads the folder once more; left out, no `Read again` button is drawn. */
	readonly onRefresh?: () => void;
}) {
	const { t } = useMessages(messages);
	const read = projection.error !== undefined && !projection.ready ? projection.error : undefined;

	return (
		<Stack gap="large" data-ralph-factory="">
			<Text data-ralph-folder>{`${t("folder")}: ${folder}`}</Text>
			<ErrorLine text={actionError} />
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
			{onRefresh !== undefined && (
				<Button data-ralph-refresh="" onClick={onRefresh}>
					{t("refresh")}
				</Button>
			)}
		</Stack>
	);
}
