/**
 * PHONE BOTTOM LAYOUT RENDER PINS (FORK: phone bottom layout).
 * Mounts the real StatsBar + DictationBar across Lesson/Practice, Home, and
 * New session (idle, errored, recording, and stats-popover open) and verifies
 * that every phone.css bottom-layout selector matches the live DOM while
 * desktop/tablet/Electron markup and accessibility remain intact.
 */

import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StatsBar } from "../components/stats-bar.tsx";
import { DictationBar, type Dictation } from "../components/dictation.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import type { ModelCatalogResponse, TurnUsage } from "../src/core/index.ts";

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
class FakeResizeObserver {
	observe() {}
	unobserve() {}
	disconnect() {}
}
Object.assign(dom.window, { ResizeObserver: FakeResizeObserver });
Object.assign(globalThis, {
	window: dom.window,
	self: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	ResizeObserver: FakeResizeObserver,
});

const CATALOG: ModelCatalogResponse = {
	models: [
		{
			id: "claude-sonnet-4-6",
			provider: "anthropic",
			name: "Claude Sonnet 4.6",
			input: ["text"],
			reasoning: true,
			supportedLevels: ["off", "low", "medium", "high"],
			maxTokens: 16_000,
			contextWindow: 200_000,
			cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		},
	],
	providers: [],
	defaults: null,
	slots: { strong: { model: { provider: "anthropic", id: "claude-sonnet-4-6" }, thinkingLevel: "medium" }, cheap: null, vision: null },
	rolePins: {} as ModelCatalogResponse["rolePins"],
};

const SAMPLE_TURN: TurnUsage = {
	id: "turn-1",
	messageId: "msg-1",
	at: "2026-12-31T00:00:00Z",
	model: "anthropic:claude-sonnet-4-6",
	steps: [{ inputTokens: 12_000, outputTokens: 800, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }],
};

function makeDictation(overrides: Partial<Dictation> = {}): Dictation {
	return {
		phase: "idle",
		destinationId: "primary",
		toggleFor: () => {},
		finishFor: async () => {},
		error: null,
		setupRow: null,
		levelRef: { current: 0.4 },
		active: false,
		toggle: () => {},
		stop: () => {},
		finish: async () => {},
		cancel: () => {},
		clearError: () => {},
		...overrides,
	};
}

const originalFetch = globalThis.fetch;
const mounted: { root: Root; host: HTMLElement }[] = [];

function stubFetch() {
	globalThis.fetch = async (input) => {
		if (input === "/api/models") return Response.json(CATALOG);
		if (input === "/api/settings") {
			return Response.json({
				settings: {
					models: { strong: { model: { provider: "anthropic", id: "claude-sonnet-4-6" }, thinkingLevel: "medium" } },
				},
			});
		}
		if (input === "/api/chats/session-1?only=settings") {
			return Response.json({
				settings: { model: { provider: "anthropic", id: "claude-sonnet-4-6" }, thinkingLevel: "medium" },
			});
		}
		throw new Error(`unexpected fetch ${String(input)}`);
	};
}

async function mount(node: React.ReactElement) {
	stubFetch();
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push({ root, host });
	await act(async () => root.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>));
	return { host, root };
}

afterEach(async () => {
	for (const { root, host } of mounted.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
	globalThis.fetch = originalFetch;
});

function SessionFooterFixture({ dictation }: { dictation: Dictation }) {
	const portalRef = useRef<HTMLDivElement>(null);
	return (
		<div ref={portalRef} className="lh-chat-session-layout">
			<div data-phone="dock">
				<div className="lh-chat-dock">
					<StatsBar
						chatId="session-1"
						turns={[SAMPLE_TURN]}
						contextTokens={12_000}
						pricing={{ cost: 0.05, unpriced: 0, turnCosts: { "turn-1": 0.05 } }}
						portalHostRef={portalRef}
						dictationSlot={<DictationBar dictation={dictation} />}
					/>
				</div>
			</div>
		</div>
	);
}

describe("phone bottom footer DOM matches app/phone.css selectors across all screens", () => {
	it("lesson/practice footer matches single-row stats, idle dictation, model/thinking and stats-popover selectors", async () => {
		const { host } = await mount(<SessionFooterFixture dictation={makeDictation()} />);
		assert.ok(host.querySelector('.lh-composer-fit .lh-composer-layout [data-phone="stats"]'), "composer wrapper + stats hook");
		assert.ok(host.querySelector('[data-phone="stats"] > .lh-composer-actions'), "actions wrapper present for display: contents");
		assert.ok(host.querySelector('[data-phone="stats"] .lh-composer-stats'), "stats container present");
		assert.equal(host.querySelector('[data-phone="stats"] .lh-composer-stats-full')?.textContent, "12k / 200k·$0.0500");
		assert.ok(host.querySelector('[data-phone="stats"] .lh-composer-stats-compact'), "compact ellipsis exists for desktop, hidden on phone via CSS");

		const lane = host.querySelector('[data-phone="stats"] .lh-composer-dictation');
		assert.ok(lane, "dictation lane matches phone.css override");
		const idleToggle = host.querySelector('[data-phone="stats"] [data-testid="dictation-toggle"]:not([class*="destructive"])');
		assert.ok(idleToggle, "idle dictation toggle matches icon-only rule");
		assert.equal(idleToggle.parentElement, lane, "idle toggle is direct child of .lh-composer-dictation");
		assert.ok(idleToggle.querySelector(":scope > span"), "label span targeted by phone.css display: none");
		assert.equal(idleToggle.getAttribute("aria-label"), "Dictate", "accessible label preserved when text is hidden");

		const modelControl = host.querySelector('[data-phone="stats"] [data-testid="model-control"]');
		assert.ok(modelControl, "model control hook present");
		assert.equal(modelControl.querySelector("button:first-of-type")?.getAttribute("data-testid"), "stats-model");
		assert.ok(modelControl.querySelector("button:first-of-type > span:first-child"), "model text span for ellipsis");
		assert.equal(modelControl.querySelector("button:last-of-type")?.getAttribute("data-testid"), "stats-thinking");

		// Opening the stats popover portals [data-phone="stats-popover"] into the session container.
		const summary = host.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!;
		await act(async () => summary.click());
		const popover = host.querySelector('[data-testid="stats-detail"][data-phone="stats-popover"]');
		assert.ok(popover, "portaled stats detail carries data-phone=\"stats-popover\"");
		assert.ok(popover.classList.contains("lh-stats-detail"), "desktop/shared popover class preserved");
		assert.equal(popover.parentElement, host.querySelector(".lh-chat-session-layout"), "portaled inside session layout");
	});

	it("errored and recording dictation states match phone.css hooks while keeping accessibility labels", async () => {
		const errored = await mount(<SessionFooterFixture dictation={makeDictation({ error: "Microphone permission denied" })} />);
		const errButton = errored.host.querySelector('[data-phone="stats"] [data-testid="dictation-toggle"][data-dictation-error]');
		assert.ok(errButton, "errored idle button carries data-dictation-error");
		assert.ok(errButton.querySelector(":scope > svg"), "mic SVG targeted by phone.css --lh-error override");
		assert.equal(errButton.getAttribute("aria-label"), "Dictation failed: Microphone permission denied");

		const recording = await mount(<SessionFooterFixture dictation={makeDictation({ phase: "recording", active: true })} />);
		const bar = recording.host.querySelector('[data-phone="stats"] [data-testid="dictation-bar"]');
		assert.ok(bar, "recording bar rendered inside stats row");
		assert.equal(bar.parentElement, recording.host.querySelector('[data-phone="stats"] .lh-composer-dictation'));
		assert.ok(bar.querySelector(":scope > .animate-pulse"), "recording pulse dot targeted by phone.css display: none");
		const stop = bar.querySelector('[data-testid="dictation-toggle"]');
		assert.ok(stop, "stop button rendered");
		assert.equal(stop.getAttribute("aria-label"), "Stop dictation");
		assert.ok(stop.querySelector(".lh-dictation-stop-label"), "stop text label targeted by phone.css display: none");
		assert.ok(stop.querySelector(".lh-dictation-stop-mic"), "red mic icon remains the stop glyph when container queries are off");
		assert.ok(bar.querySelector('[data-testid="dictation-meter"]'), "waveform meter rendered");
	});

	it("Home footer exposes Teach/Practice switch beside dictation and model/thinking with no stats summary (idle and recording)", async () => {
		const modeSwitch = (
			<div data-testid="home-mode-switch" className="flex items-center gap-0.5">
				<button type="button" data-testid="home-mode-teach">Teach</button>
				<button type="button" data-testid="home-mode-practice">
					<svg aria-hidden="true" />
					Practice
				</button>
			</div>
		);
		const { host } = await mount(
			<StatsBar
				turns={[]}
				dictationSlot={<DictationBar dictation={makeDictation()} />}
				leadingSlot={modeSwitch}
			/>,
		);
		assert.equal(host.querySelector('[data-phone="stats"] .lh-composer-stats'), null, "pre-chat Home renders no stats summary");
		assert.ok(host.querySelector('[data-phone="stats"] > .lh-composer-leading'), "leading wrapper present for display: contents");
		assert.ok(host.querySelector('[data-phone="stats"] [data-testid="home-mode-switch"]'), "Teach/Practice switch matched");
		assert.ok(host.querySelector('[data-phone="stats"] [data-testid="home-mode-switch"] svg'), "Practice icon matched for compact/recording reclaim");
		assert.ok(host.querySelector('[data-phone="stats"] > .lh-composer-actions'), "actions wrapper present for display: contents");
		assert.ok(host.querySelector('[data-phone="stats"] .lh-composer-dictation'), "dictation lane present");
		assert.ok(host.querySelector('[data-phone="stats"] [data-testid="model-control"]'), "model/thinking pills present");

		const recording = await mount(
			<StatsBar
				turns={[]}
				dictationSlot={<DictationBar dictation={makeDictation({ phase: "recording", active: true })} />}
				leadingSlot={modeSwitch}
			/>,
		);
		assert.ok(recording.host.querySelector('[data-phone="stats"] [data-testid="home-mode-switch"]'), "Home mode switch stays mounted while recording");
		assert.ok(recording.host.querySelector('[data-phone="stats"] [data-testid="dictation-bar"]'), "recording bar mounted beside Home mode switch");
		assert.ok(recording.host.querySelector('[data-phone="stats"] [data-testid="dictation-meter"]'), "responsive meter mounted on Home");
		assert.ok(recording.host.querySelector('[data-phone="stats"] [data-testid="model-control"]'), "model/thinking pills stay mounted while recording on Home");
	});

	it("New session footer renders only dictation and model/thinking with desktop container queries preserved in markup", async () => {
		const { host } = await mount(
			<StatsBar
				turns={[]}
				dictationSlot={<DictationBar dictation={makeDictation()} />}
			/>,
		);
		assert.equal(host.querySelector('[data-phone="stats"] .lh-composer-stats'), null);
		assert.equal(host.querySelector('[data-phone="stats"] .lh-composer-leading'), null);
		assert.ok(host.querySelector('[data-phone="stats"] > .lh-composer-actions'));
		assert.ok(host.querySelector('[data-phone="stats"] .lh-composer-dictation'));
		assert.ok(host.querySelector('[data-phone="stats"] [data-testid="model-control"]'));
		// Desktop / tablet / Electron narrow-pane container queries remain untouched in the rendered <style>.
		const style = host.querySelector(".lh-composer-fit > style")?.textContent ?? "";
		assert.match(style, /@container lh-composer-fit/);
		assert.match(style, /--lh-composer-layout: stacked/);
	});
});
