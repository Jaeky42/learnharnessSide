"use client";

import { createContext } from "react";
import type { JobRecord, SubagentArtifactData } from "@/src/core"; // FORK (inline auto-artifacts)

/**
 * Background-job observability channel (contracts.ts "THE ASYNC PROTOCOL" §4).
 *
 * ONE central fetch (in Chat) reads GET /api/jobs?chatId=… and publishes
 * the list here — on mount, per jobs-changed announcement (the store emits
 * post-write), and on channel resync (push-architecture S4, 2026-10-02);
 * every job surface consumes it — the transcript dispatch cards (the ack
 * box with live status) and the sub-agents sidebar panel. Cards used to
 * each run their own poller on input-available parts; under the
 * ack-protocol the tool part resolves immediately, so the fetch moved
 * to the composition root and the cards became pure renderers of this data.
 */
export const JobsContext = createContext<JobRecord[]>([]);

// FORK (inline auto-artifacts): transcript-derived delivery state so demo/visual
// dispatch slots render inline on SSR frame 0 and steer messages suppress duplicates.
export interface DeliveredArtifactEntry {
	messageId: string;
	data: SubagentArtifactData;
}

export interface ArtifactDeliveryState {
	/** Delivered demo/visual steers already in transcript messages, indexed by dispatch toolCallId (SSR frame-0 safe). */
	deliveredByToolCallId: ReadonlyMap<string, DeliveredArtifactEntry>;
	/** Dispatch toolCallIds present in transcript messages as tool-demo / tool-visual parts that own inline rendering. */
	inlineClaimedToolCallIds: ReadonlySet<string>;
}

const EMPTY_ARTIFACT_DELIVERY: ArtifactDeliveryState = {
	deliveredByToolCallId: new Map(),
	inlineClaimedToolCallIds: new Set(),
};

export const ArtifactDeliveryContext = createContext<ArtifactDeliveryState>(EMPTY_ARTIFACT_DELIVERY);
