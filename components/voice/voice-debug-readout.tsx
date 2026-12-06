"use client";
/**
 * FORK (voice debug): temporary, to be removed once voice works on the owner's server.
 * The hidden readout's block (components/voice/voice-debug.ts): the call's
 * state on the first line, then the kept events, the newest at the bottom.
 * Mounted only while the readout is on, so a hidden one costs the view nothing.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";
import { formatVoiceTrace, VoiceTraceLog } from "./voice-debug";

export function VoiceDebugReadout({ log, header }: { log: VoiceTraceLog; header: string }) {
	const events = useSyncExternalStore(log.subscribe, log.snapshot, log.snapshot);
	const box = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		const el = box.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [events]);
	return (
		<div data-voice="debug" data-testid="voice-debug" aria-hidden="true" className="mx-4 shrink-0 rounded-md bg-black/85 px-2 py-1 font-mono text-[11px] leading-[1.3] text-[#7dffa0]">
			<p data-voice="debug-header" className="truncate">{header}</p>
			<div ref={box} className="max-h-[9.4em] overflow-y-auto">
				{events.map((event, i) => <p key={i} className="[overflow-wrap:anywhere]">{formatVoiceTrace(event)}</p>)}
			</div>
		</div>
	);
}
