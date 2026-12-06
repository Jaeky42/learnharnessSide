"use client";
/**
 * FORK (voice, Phase 3 of docs/fork/plans/voice-session-plan.md): the voice
 * and GPT-Live version control in the voice view's top row. An icon button
 * (40 px, finger-sized) that opens the app's own menu shell with two groups:
 * the model and the voice, the current one of each marked. The menu opens
 * above the voice view (a popup on the interaction layers, portaled into the
 * view), closes on a pick, on a press outside it and on Esc, and Esc does
 * nothing else while it is open.
 *
 * The control only reports a pick; the view keeps the choice, saves it
 * (voice-choice-store.ts) and restarts a live call.
 */

import { useEffect, useRef, useState } from "react";
import { AudioLinesIcon, CheckIcon } from "lucide-react";
import { LIVE_MODELS, LIVE_VOICES, VOICE_CHOICE_GROUP, VOICE_CHOICE_LABEL, type LiveModel, type LiveVoice } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import type { VoiceChoice } from "./voice-choice-store";

/** A voice's name as shown: its id with a capital first letter. */
export const voiceName = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);

const rowClass = "flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left font-ui text-sm text-foreground hover:bg-accent focus-visible:bg-accent";

export function VoiceChoiceControl({ choice, onPick }: { choice: VoiceChoice; onPick: (patch: Partial<VoiceChoice>) => void }) {
	const [open, setOpen] = useState(false);
	const buttonRef = useRef<HTMLButtonElement | null>(null);

	// A press outside the menu and its button closes it (the shell leaves that policy to its site).
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (target.closest("[data-lh-menu]") || buttonRef.current?.contains(target)) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open]);

	const pick = (patch: Partial<VoiceChoice>) => {
		setOpen(false);
		onPick(patch);
	};
	const row = (id: string, current: boolean, onClick: () => void, label = id) => (
		<button key={id} type="button" role="menuitemradio" aria-checked={current} data-current={current ? "true" : undefined} className={rowClass} onClick={onClick}>
			<span className="flex size-4 shrink-0 items-center justify-center">{current && <CheckIcon className="size-4" aria-hidden />}</span>
			<span className="min-w-0 flex-1 truncate">{label}</span>
		</button>
	);

	return (
		<>
			<button
				ref={buttonRef}
				type="button"
				title={VOICE_CHOICE_LABEL}
				aria-label={VOICE_CHOICE_LABEL}
				aria-haspopup="menu"
				aria-expanded={open}
				data-testid="voice-choice"
				className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border text-foreground transition-colors hover:bg-accent"
				onClick={() => setOpen((v) => !v)}
			>
				<AudioLinesIcon className="size-4" aria-hidden />
			</button>
			{open && (
				<MenuShell
					anchorRef={buttonRef}
					testid="voice-choice-menu"
					preferredSide="down"
					align="right"
					menuClass="flex w-56 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
					onClose={() => { setOpen(false); return "closed"; }}
				>
					<div role="group" aria-label={VOICE_CHOICE_GROUP.model} data-testid="voice-choice-models">
						<p className="px-2 pb-0.5 pt-1 font-ui text-xs uppercase tracking-wide text-muted-foreground">{VOICE_CHOICE_GROUP.model}</p>
						{LIVE_MODELS.map((id: LiveModel) => row(id, id === choice.model, () => pick({ model: id })))}
					</div>
					<div role="group" aria-label={VOICE_CHOICE_GROUP.voice} data-testid="voice-choice-voices">
						<p className="px-2 pb-0.5 pt-2 font-ui text-xs uppercase tracking-wide text-muted-foreground">{VOICE_CHOICE_GROUP.voice}</p>
						{LIVE_VOICES.map((id: LiveVoice) => row(id, id === choice.voice, () => pick({ voice: id }), voiceName(id)))}
					</div>
				</MenuShell>
			)}
		</>
	);
}
