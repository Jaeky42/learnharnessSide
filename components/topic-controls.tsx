// FORK (multi-session topics): resolve both actions from today's curriculum.
// A saved completion card is a record of the wrap-up, not a navigation target.
import { ChevronLeftIcon, ChevronRightIcon, WaypointsIcon } from "lucide-react";
import type { topicNavigation } from "@/src/core";

type Navigation = ReturnType<typeof topicNavigation>;
type Controls = {
	navigation: Navigation;
	disabled: boolean;
	onAdvance: (unitId: string) => void;
	onBrowse: (unitId?: string) => void;
};

export function TopicBar({ navigation, title, disabled, onAdvance, onBrowse, isSeed }: Controls & {
	title: string;
	isSeed: boolean;
}) {
	const { active, choices, recommended, reason } = navigation;
	const label = isSeed && recommended === active ? "Start lesson" : "Continue";
	if (!active) return null;
	const browse = (next: boolean) => {
		const unit = choices[next ? active.order : active.order - 2];
		const label = next ? "Browse next unit" : "Browse previous unit";
		const Icon = next ? ChevronRightIcon : ChevronLeftIcon;
		return (
			<button type="button" data-testid={next ? "topic-unit-next" : "topic-unit-prev"}
				className="inline-flex size-7 cursor-pointer items-center justify-center rounded hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-35"
				aria-label={unit ? label + " · " + unit.title : label}
				title={unit ? label + " · " + unit.title : label}
				disabled={!unit} onClick={() => unit && onBrowse(unit.unitId)}>
				<Icon className="size-4" aria-hidden="true" />
			</button>
		);
	};
	return (
		<nav data-testid="topic-unit-bar" data-phone="topic-strip" aria-label="Topic lessons"
			className="flex min-w-0 items-center gap-2 border-b border-border/60 bg-card/40 px-3 py-1 text-xs text-muted-foreground">
			<button type="button" data-testid="topic-unit-bar-map" onClick={() => onBrowse()}
				aria-label={`Full topic · ${title} · Unit ${active.order} of ${choices.length}`}
				className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-left hover:bg-accent hover:text-foreground">
				<WaypointsIcon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
				<span className="min-w-0 truncate">{title}</span>
				<span className="shrink-0 tabular-nums">Unit {active.order} of {choices.length}</span>
			</button>
			<div className="ml-auto flex shrink-0 items-center">
				{browse(false)}
				{browse(true)}
			</div>
			{recommended && (
				<button type="button" data-testid="topic-continue" disabled={disabled}
					aria-label={`${label} · ${recommended.title} · ${reason}`} title={`${recommended.title} · ${reason}`}
					onClick={() => onAdvance(recommended.unitId)}
					className="cursor-pointer rounded-md bg-accent px-2.5 py-1.5 font-ui font-medium text-foreground transition-opacity hover:opacity-80 disabled:opacity-50">
					{label}
				</button>
			)}
		</nav>
	);
}

export function TopicNextAction({ navigation, disabled, onAdvance, onBrowse }: Controls) {
	const { recommended, reason, alternatives, complete } = navigation;
	return (
		<div data-phone="topic-next-actions" className="mt-3 flex flex-col items-start gap-2 font-ui text-xs">
			{complete ? <span className="font-medium text-primary">Topic complete!</span> : recommended ? (
				<>
					<button type="button" data-testid={`topic-continue-${recommended.unitId}`} disabled={disabled}
						onClick={() => onAdvance(recommended.unitId)}
						className="max-w-full cursor-pointer rounded-lg bg-primary px-3 py-2 text-left font-medium text-primary-foreground hover:opacity-90 disabled:cursor-default disabled:opacity-40">
						Continue · {recommended.title} →
					</button>
					<span className="text-muted-foreground">{reason}</span>
				</>
			) : <span>Next lessons are currently unavailable.</span>}
			{alternatives.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="text-muted-foreground">Also ready</span>
					{alternatives.map(unit => (
						<button type="button" key={unit.unitId} onClick={() => onBrowse(unit.unitId)}
							className="cursor-pointer rounded-md bg-accent px-2 py-1.5 text-left hover:underline">{unit.title}</button>
					))}
				</div>
			)}
			<button type="button" data-testid="topic-complete-open-map" onClick={() => onBrowse()}
				className="cursor-pointer rounded-md py-1 text-muted-foreground underline-offset-4 hover:underline">Open full topic map</button>
		</div>
	);
}
