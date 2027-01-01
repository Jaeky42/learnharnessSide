import React, { useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChatFromSeed, initialPromptOwed } from "../components/chat";
import { SessionPlanPopup, type TopicMapPopupConfig } from "../components/plan-block";
import { usePageSurfaceBoundary, SurfaceRegion } from "../components/plugin-surfaces";
import { RightPanelRegion } from "../components/right-panel";
import { SessionModel } from "../components/session-core";
import { parseSessionSeed, serializeSessionSeed } from "../components/session-seed";
import type { DispatchJobStatus, LhMessage, PlanTree } from "../src/core/index";
import { newUserMessage, withoutThinkingSignatures } from "../src/core/index";
import { projectView } from "../src/core/view";
import { mountPluginChrome } from "./helpers/plugin-chrome";

const TREE: PlanTree = {
	nodes: [
		{ id: "n1", title: "Vectors" },
		{ id: "n2", title: "Matrices" },
	],
	edges: [{ from: "n1", to: "n2" }],
	version: 2,
};

const TOPIC_TREE: PlanTree = {
	nodes: [
		{ id: "u1", title: "Unit 1: Linear Maps" },
		{ id: "u2", title: "Unit 2: Eigenvalues" },
	],
	edges: [{ from: "u1", to: "u2" }],
	version: 1,
};

describe("session seed + merged session/plan contracts", () => {
	it("serializeSessionSeed/parseSessionSeed round-trips stripped messages, jobs, and modelDisplay", () => {
		const rawMessages = [
			newUserMessage("Hello"),
			{
				id: "a1",
				role: "assistant",
				api: "openai-completions",
				provider: "fixture",
				model: "fixture",
				timestamp: 2,
				stopReason: "stop",
				usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				content: [
					{ type: "thinking", thinking: "pondering", thinkingSignature: "sig-secret-blob" },
					{ type: "text", text: "Welcome." },
				],
			},
		] as unknown as LhMessage[];
		const jobs: DispatchJobStatus[] = [
			{ id: "j1", kind: "demo", toolCallId: "tc1", status: "running", activity: "building", createdAt: "2026-11-10T10:00:00.000Z" },
		];
		const seedJson = serializeSessionSeed({
			messages: withoutThinkingSignatures(rawMessages),
			jobs,
			modelDisplay: { provider: "openai", model: "gpt-5", label: "GPT-5" } as never,
		});
		assert.ok(!seedJson.includes("sig-secret-blob"), "thinkingSignature stays out of the Flight seed");
		const parsed = parseSessionSeed(seedJson);
		assert.equal(parsed.messages.length, 2);
		assert.deepEqual(parsed.jobs, jobs);
		assert.deepEqual(parsed.modelDisplay, { provider: "openai", model: "gpt-5", label: "GPT-5" });
	});

	it("initialPromptOwed supports image-only openings and ignores synthetic topic-handoff seeds", () => {
		const topicSeed = { role: "assistant", provider: "synthetic", model: "topic-handoff" };
		assert.equal(initialPromptOwed([], undefined, false), false);
		assert.equal(initialPromptOwed([], undefined, true), true, "image-only opening is owed");
		assert.equal(initialPromptOwed([topicSeed], "Start unit 2", false), true, "topic seed does not count as real conversation");
		assert.equal(initialPromptOwed([topicSeed, { role: "user" }], "Start unit 2", false), false);
	});

	it("SessionModel.send calls onPreview only once across a 409 session_held_elsewhere recovery retry", async () => {
		let posts = 0;
		let recovers = 0;
		let previews = 0;
		const model = new SessionModel({
			chatId: "chat_move",
			initialMessages: [],
			moveGate: {
				needed: () => false,
				ensure: async () => "here",
				recover: async () => { recovers++; return "here"; },
			},
			fetch: async (_url, init) => {
				if (init?.method !== "POST") return Response.json({ messages: [] });
				posts++;
				if (posts === 1) {
					return new Response(JSON.stringify({ code: "session_held_elsewhere" }), { status: 409, headers: { "Content-Type": "application/json" } });
				}
				return new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
			},
		});
		let accepted = false;
		const ok = await model.send(
			{ type: "text", text: "Hello after move" },
			() => { accepted = true; },
			undefined,
			undefined,
			() => { previews++; },
		);
		assert.equal(ok, true);
		assert.equal(accepted, true);
		assert.equal(posts, 2);
		assert.equal(recovers, 1);
		assert.equal(previews, 1, "onPreview runs once so recovery retry cannot overwrite cleared text");
	});

	it("SessionPlanPopup combines in-session node jumps, topic tabs via viewRequest, treeOverride, split button, and Pin to side", async () => {
		const followed: { href: string; docked: boolean }[] = [];
		const selectedUnits: string[] = [];
		let splitClicks = 0;
		const topic: TopicMapPopupConfig = {
			title: "Linear Algebra",
			tree: TOPIC_TREE,
			currentUnitId: "u1",
			statusOf: (id) => (id === "u1" ? "current" : "upcoming"),
			unitSessions: { u1: "chat_1" },
			onSelectUnit: (unitId) => selectedUnits.push(unitId),
		};

		// The real plan controller supplies stable callbacks across tab requests.
		const close = () => {};
		const dockChanged = () => {};
		function Harness({ initialView, viewRequest }: { initialView: "session" | "topic"; viewRequest: number }) {
			const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
			const target = usePageSurfaceBoundary({ active: true, viewKey: "plan-1", panelView: ["session", "plan-1"], bodyRef: body, frameRef: frame, panelRef: region });
			return <div ref={frame} data-page-frame="">
				<div ref={body} data-page-main-body="">
					<SurfaceRegion target={target}>
						{target && <SessionPlanPopup
							pageTarget={target}
							messages={projectView([])}
							treeOverride={TREE}
							onClose={close}
							onDockChange={dockChanged}
							nodeLink={(id) => id === "n1" ? { href: "#msg-a1", label: "Go to teaching step" } : undefined}
							onFollowNode={(href, docked) => followed.push({ href, docked })}
							topic={topic}
							initialView={initialView}
							viewRequest={viewRequest}
							onSplitRemaining={() => { splitClicks++; }}
						/>}
					</SurfaceRegion>
				</div>
				<RightPanelRegion regionRef={region} />
			</div>;
		}

		const fixture = await mountPluginChrome({ activate() {} }, <Harness initialView="session" viewRequest={1} />);
		try {
			const { document, click, render } = fixture;
			const clickSvgLink = async (el: Element) => {
				const EventCtor = document.defaultView?.Event ?? globalThis.Event;
				const event = new EventCtor("click", { bubbles: true, cancelable: true });
				Object.assign(event, { button: 0, detail: 1 });
				await React.act(async () => { el.dispatchEvent(event); });
			};
			assert.ok(document.querySelector('[data-testid="plan-popup-tabs"]'), "topic tabs render when topic config is present");
			assert.ok(document.querySelector('[data-testid="plan-split-remaining"]'), "split remaining button renders on session tab");

			// Session node jump works before pinning.
			const jumpLink = document.querySelector('a[href="#msg-a1"]');
			assert.ok(jumpLink, "in-session jump link renders on session tab");
			await clickSvgLink(jumpLink);
			assert.deepEqual(followed, [{ href: "#msg-a1", docked: false }]);

			await click(document.querySelector<HTMLElement>('[data-testid="plan-split-remaining"]')!);
			assert.equal(splitClicks, 1);

			// Pin Plan to right panel, then switch to Full topic tab via viewRequest.
			await click(document.querySelector<HTMLElement>('[aria-label="Pin Plan to right panel"]')!);
			assert.ok(document.querySelector('[data-right-panel] [data-testid="plan-popup"]'), "Plan pins into right panel");
			await clickSvgLink(document.querySelector('[data-right-panel] a[href="#msg-a1"]')!);
			assert.deepEqual(followed, [{ href: "#msg-a1", docked: false }, { href: "#msg-a1", docked: true }]);

			await render(<Harness initialView="topic" viewRequest={2} />);
			assert.equal(document.querySelector('[data-right-panel] [data-testid="plan-split-remaining"]'), null, "split button hides on topic tab");
			assert.equal(document.querySelector('[data-right-panel] a[href="#msg-a1"]'), null, "in-session jump links do not attach to topic nodes");
			const unit2 = document.querySelector('[data-right-panel] [data-testid="plan-node-u2"]');
			assert.ok(unit2, "topic unit node renders");
			await clickSvgLink(unit2);
			assert.deepEqual(selectedUnits, [], "selecting a unit previews it without launching");
			await click(document.querySelector<HTMLElement>('[data-right-panel] [data-testid="topic-preview-action"]')!);
			assert.deepEqual(selectedUnits, ["u2"]);
		} finally {
			await fixture.close();
		}
	});

	it("ChatFromSeed mounts SideTutor (without upstream side-thread ? buttons) and makes zero /api/graph/sources requests for non-topic sessions", async () => {
		const requestedUrls: string[] = [];
		const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
		Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });

		const seedJson = serializeSessionSeed({
			messages: [
				newUserMessage("Teach me derivatives"),
				{
					id: "a1",
					role: "assistant",
					api: "openai-completions",
					provider: "fixture",
					model: "fixture",
					timestamp: 2,
					stopReason: "stop",
					usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					content: [{ type: "text", text: "A derivative is an instantaneous rate of change." }],
				} as unknown as LhMessage,
			],
			jobs: [],
			modelDisplay: null as never,
		});

		let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
		try {
			fixture = await mountPluginChrome(
				{ activate() {} },
				<ChatFromSeed chatId="plain_chat" title="Derivatives" seedJson={seedJson} initialStamp="stamp-1" initialConfigured />,
				{
					pathname: "/chat/plain_chat",
					prepareDom(dom) {
						const prototype = dom.window.HTMLElement.prototype;
						const saved = [
							[dom.window, "location"],
							[dom.window, "localStorage"],
							[prototype, "getAnimations"],
							[prototype, "offsetWidth"],
						].map(([object, key]) => ({
							object: object as object,
							key: key as string,
							descriptor: Object.getOwnPropertyDescriptor(object, key as string),
						}));
						const values = new Map<string, string>();
						Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/plain_chat") });
						Object.defineProperty(dom.window, "localStorage", {
							configurable: true,
							value: {
								getItem: (key: string) => values.get(key) ?? null,
								setItem: (key: string, value: string) => values.set(key, value),
								removeItem: (key: string) => values.delete(key),
							},
						});
						Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
						Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
						return () => {
							for (const { object, key, descriptor } of saved) {
								if (descriptor) Object.defineProperty(object, key, descriptor);
								else Reflect.deleteProperty(object, key);
							}
						};
					},
					fetch: async (input) => {
						const url = String(input);
						requestedUrls.push(url);
						if (url.includes("/api/jobs")) return Response.json({ jobs: [], turnInFlight: false });
						if (url.includes("/side-chats")) return Response.json({ threads: [], answering: {} });
						if (url.includes("/api/chats/")) return Response.json({ turns: [], pricing: undefined });
						if (url.includes("/api/models")) return Response.json({ providers: [], models: [], slots: {} });
						return Response.json({});
					},
				},
			);
			const { document } = fixture;
			assert.ok(document.querySelector('[data-testid="side-tutor-toggle"], [data-testid="side-tutor"]'), "fork SideTutor is mounted");
			assert.equal(document.querySelector('[data-side-segment-id]'), null, "upstream per-step ? markers are suppressed");
			assert.equal(document.querySelector('[data-testid="topic-unit-bar"]'), null, "no topic bar on plain session");
			assert.equal(
				requestedUrls.filter((u) => u.includes("/api/graph/sources")).length,
				0,
				"non-topic session makes zero /api/graph/sources requests",
			);
		} finally {
			await fixture?.close();
			if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
			else delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
		}
	});
});
