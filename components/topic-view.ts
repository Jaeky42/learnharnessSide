"use client";

// FORK (multi-session topics): a lesson needs one map and its progress,
// independent of the graph's source library and its provenance ledger.
import { useCallback, useEffect, useRef, useState } from "react";
import type { TopicView } from "@/src/core";
import { useServerEvent, useServerResync } from "./server-events";
import { sameJsonValue } from "./session-core";

export function useTopicView(chatId: string, enabled: boolean) {
	const [view, setView] = useState<TopicView | null>(null);
	const pending = useRef<AbortController | null>(null);
	const read = useCallback(async () => {
		if (!enabled) return;
		pending.current?.abort();
		const controller = new AbortController();
		pending.current = controller;
		try {
			const result = await fetch("/api/chats/" + encodeURIComponent(chatId) + "/topic", {
				cache: "no-store", signal: controller.signal,
			});
			if (!result.ok) return;
			const next: TopicView | null = await result.json();
			if (!controller.signal.aborted) setView(prev => sameJsonValue(prev, next) ? prev : next);
		} catch {
			// A transient error doesn't erase the current map.
		}
	}, [chatId, enabled]);
	useEffect(() => {
		void read();
		return () => pending.current?.abort();
	}, [read]);
	useServerEvent("sources-changed", read);
	useServerEvent("chats-changed", read);
	useServerEvent("turn-settled", event => {
		if (event.chatId === chatId || view?.linkedChatIds?.includes(event.chatId)) void read();
	});
	useServerResync(read);
	return enabled ? view : null;
}
