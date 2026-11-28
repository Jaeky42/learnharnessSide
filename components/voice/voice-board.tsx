"use client";

/**
 * FORK (voice): the board of a voice view. The teacher's formulas, diagrams,
 * tables and code, drawn by the lesson's own Markdown renderer, in one column
 * that scrolls by itself. It carries no words of its own.
 */

import { useEffect, useRef } from "react";
import { MessageResponse } from "@/components/ai-elements/message";
import { mdComponents } from "@/components/md-blocks";
import type { VoiceVisualKind } from "@/src/core";

export interface BoardVisual { id: string; visual: VoiceVisualKind; source: string }

// Read at first use, not at module load: md-blocks sits in a loop of imports
// (plugin renderers, the lesson, the drawers), as in the notes' Read view.
const components = () => mdComponents;

const prefersReducedMotion = () =>
	typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function VoiceBoard({ visuals }: { visuals: BoardVisual[] }) {
	const column = useRef<HTMLDivElement>(null);
	const seen = useRef(0);

	// When a visual is added, bring the newest into view.
	useEffect(() => {
		const grew = visuals.length > seen.current;
		seen.current = visuals.length;
		if (!grew) return;
		const last = column.current?.lastElementChild as (HTMLElement & { scrollIntoView?: (o?: ScrollIntoViewOptions) => void }) | null | undefined;
		last?.scrollIntoView?.({ block: "end", behavior: prefersReducedMotion() ? "auto" : "smooth" });
	}, [visuals.length]);

	return (
		<div
			ref={column}
			data-voice="board"
			className="flex h-full min-h-0 w-full flex-col gap-6 overflow-y-auto overflow-x-hidden bg-background px-4 py-6 text-foreground sm:px-8"
		>
			{visuals.map((v) => (
				<div key={v.id} data-voice-visual={v.visual} className="flex w-full min-w-0 shrink-0 justify-center">
					<div className="max-w-full min-w-0 overflow-x-auto font-prose text-(length:--lh-prose-size)">
						<MessageResponse components={components()}>{v.source}</MessageResponse>
					</div>
				</div>
			))}
		</div>
	);
}
