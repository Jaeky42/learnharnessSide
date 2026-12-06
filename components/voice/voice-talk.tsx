"use client";
/**
 * FORK (voice, Phase 1 of docs/fork/plans/voice-session-plan.md): the talk
 * control in a teaching lesson's top bar, beside Notes (rule 1): an icon, no
 * word, its label in the tooltip. On the server's site in a teaching session
 * only (rule 2); the desktop app never has it. The server-mode read lives
 * here, not in the lesson screen: outside server mode this leaf renders
 * nothing and the lesson screen renders no more often than before.
 */

import { AudioLinesIcon } from "lucide-react";
import { VOICE_TALK_LABEL } from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { useServerMode } from "@/components/settings/server-mode";

export function VoiceTalkControl({ kind, onOpen }: { kind: "teach" | "practice"; onOpen: () => void }) {
	const server = useServerMode();
	if (server !== true || kind === "practice") return null;
	return (
		<Hint label={VOICE_TALK_LABEL} side="bottom">
			<button
				type="button"
				data-testid="voice-talk"
				aria-label={VOICE_TALK_LABEL}
				onClick={(e) => {
					blurAfterPointerClick(e);
					onOpen();
				}}
				className="lh-no-drag flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/80 text-muted-foreground transition-colors hover:border-border hover:text-foreground max-sm:size-9"
			>
				<AudioLinesIcon className="size-3.5 text-primary max-sm:size-4" aria-hidden />
			</button>
		</Hint>
	);
}
