/**
 * Inline auto-loading demos & figures:
 *  - running / unknown jobs show DispatchCard
 *  - completed demo / visual jobs expand inline at the original dispatch slot
 *    immediately (even while delivery is pending behind an open question)
 *  - build-failed results (html: "" / svg: "") render failure cards inline;
 *    model/key refusals and learner aborts keep DispatchCard
 *  - SSR / reload parity: delivered steers render inline on frame 0 with zero
 *    "Dispatched…" flash and preserve savedInverted
 *  - duplicate suppression: SubagentSteerCard skips demo/visual when claimed
 *    by an inline dispatch slot, while preserving research, pdf, plugin,
 *    aborted, and unclaimed demo/visual steers
 *  - full <Chat> SSR renders inline once per artifact with zero flash
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { DemoCard } from "../components/artifacts/demo-card.tsx";
import { VisualCard } from "../components/artifacts/visual-card.tsx";
import { JobCard, PdfJobCard } from "../components/artifacts/job-card.tsx";
import { SubagentSteerCard } from "../components/artifacts/steer-card.tsx";
import {
	ArtifactDeliveryContext,
	JobsContext,
	type ArtifactDeliveryState,
	type DeliveredArtifactEntry,
} from "../components/jobs-context.ts";
import { Chat } from "../components/chat.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import {
	BUILTIN_THEMES,
	DEFAULT_THEME,
	buildAbortSteer,
	buildSubagentSteer,
	modelsNotConfigured,
	projectView,
	providerKeyMissing,
	setSteerUiInverted,
	type DemoResult,
	type JobRecord,
	type LhMessage,
	type PluginBackgroundResult,
	type SubagentArtifactData,
	type VisualResult,
} from "../src/core/index.ts";

const DEMO_HTML = "<!doctype html><html><body><h1>Wave Lab</h1><script>console.log(1);</script></body></html>";
const DEMO_RESULT: DemoResult = { title: "Wave Lab", html: DEMO_HTML, tested: true, notes: "Move slider." };
const DEMO_FAILED: DemoResult = { title: "Wave Lab", html: "", tested: true, notes: "FAILED: syntax error" };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><circle cx="50" cy="50" r="20"/></svg>';
const VISUAL_RESULT: VisualResult = { svg: SVG, notes: "Verified." };
const VISUAL_FAILED: VisualResult = { svg: "", notes: "FAILED: empty svg" };

const DARK = BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!;
const LIGHT = BUILTIN_THEMES.find((t) => t.id === "catppuccin-latte")!;

function partFor(kind: "demo" | "visual" | "research" | "pdf", toolCallId: string, state = "output-available") {
	return {
		type: `tool-${kind}`,
		state,
		toolCallId,
		input: kind === "demo" ? { title: "Wave Lab", brief: "b" } : { brief: "b" },
		output: "Dispatched.",
	};
}

function makeJob(overrides: Partial<JobRecord> & Pick<JobRecord, "id" | "kind" | "toolCallId">): JobRecord {
	return {
		chatId: "chat_test",
		status: "running",
		activity: "working",
		createdAt: "2026-10-10T00:00:00.000Z",
		updatedAt: "2026-10-10T00:00:01.000Z",
		...overrides,
	};
}

function deliveryState(entries: Array<[string, DeliveredArtifactEntry]>, claimed: string[]): ArtifactDeliveryState {
	return {
		deliveredByToolCallId: new Map(entries),
		inlineClaimedToolCallIds: new Set(claimed),
	};
}

function renderWithContexts(
	node: React.ReactNode,
	opts: {
		jobs?: JobRecord[];
		delivery?: ArtifactDeliveryState;
		theme?: typeof DARK;
	} = {},
): string {
	const theme = opts.theme ?? DARK;
	const delivery = opts.delivery ?? deliveryState([], []);
	return renderToStaticMarkup(
		<AppearanceProvider initialAppearance={{ theme: theme.id }} initialTheme={theme}>
			<ArtifactDeliveryContext.Provider value={delivery}>
				<JobsContext.Provider value={opts.jobs ?? []}>{node}</JobsContext.Provider>
			</ArtifactDeliveryContext.Provider>
		</AppearanceProvider>,
	);
}

describe("inline auto-loading demos & figures", () => {
	it("renders running activity or an unavailable status, and nothing before output-available", () => {
		for (const [kind, Card] of [
			["demo", DemoCard],
			["visual", VisualCard],
		] as const) {
			assert.equal(renderWithContexts(<Card part={partFor(kind, "c1", "input-available") as never} />), "");

			const unknownHtml = renderWithContexts(<Card part={partFor(kind, "c1") as never} />);
			assert.match(unknownHtml, /data-testid="dispatch-unavailable"/);
			assert.match(unknownHtml, /Status unavailable/);

			const runningJob = makeJob({ id: `j-${kind}`, kind, toolCallId: "c1", status: "running", activity: "run_step" });
			const runningHtml = renderWithContexts(<Card part={partFor(kind, "c1") as never} />, { jobs: [runningJob] });
			assert.match(runningHtml, /data-testid="dispatch-card"/);
			assert.match(runningHtml, /run_step/);
			assert.ok(!runningHtml.includes("demo-iframe") && !runningHtml.includes('data-testid="visual-card"'));
		}
	});

	it("expands DemoCard and VisualCard inline as soon as the job finishes with pending delivery", () => {
		const demoJob = makeJob({
			id: "jd1",
			kind: "demo",
			toolCallId: "cd1",
			status: "done",
			activity: "finished",
			result: DEMO_RESULT,
			delivery: { kind: "result", status: "pending" },
		});
		const demoHtml = renderWithContexts(<DemoCard part={partFor("demo", "cd1") as never} />, { jobs: [demoJob] });
		assert.match(demoHtml, /data-testid="demo-card"/);
		assert.match(demoHtml, /data-testid="demo-iframe"/);
		assert.match(demoHtml, /sandbox="allow-scripts"/);
		assert.ok(!demoHtml.includes("allow-same-origin"));
		assert.match(demoHtml, /Wave Lab/);
		assert.ok(!demoHtml.includes('data-testid="dispatch-card"'));
		assert.ok(!demoHtml.includes('data-testid="dispatch-settled"'));

		const visualJob = makeJob({
			id: "jv1",
			kind: "visual",
			toolCallId: "cv1",
			status: "done",
			activity: "finished",
			result: VISUAL_RESULT,
			delivery: { kind: "result", status: "pending" },
		});
		const visualHtml = renderWithContexts(<VisualCard part={partFor("visual", "cv1") as never} />, { jobs: [visualJob] });
		assert.match(visualHtml, /data-testid="visual-card"/);
		assert.match(visualHtml, /Figure/);
		assert.ok(visualHtml.includes(encodeURIComponent(SVG)));
		assert.ok(!visualHtml.includes('data-testid="dispatch-card"'));
		assert.ok(!visualHtml.includes('data-testid="dispatch-settled"'));
	});

	it("keeps research and pdf dispatch cards as quiet DispatchCard even when done with a result", () => {
		const researchJob = makeJob({
			id: "jr1",
			kind: "research",
			toolCallId: "cr1",
			status: "done",
			activity: "finished",
			result: { brief: "Long brief", sources: [] },
			delivery: { kind: "result", status: "pending" },
		});
		const researchHtml = renderWithContexts(<JobCard part={partFor("research", "cr1") as never} />, { jobs: [researchJob] });
		assert.match(researchHtml, /data-testid="dispatch-settled"/);
		assert.ok(!researchHtml.includes("research-brief-card"));

		const pdfJob = makeJob({
			id: "jp1",
			kind: "pdf",
			toolCallId: "cp1",
			status: "done",
			activity: "finished",
			result: { path: "/doc.pdf", question: "q", brief: "Summary", pagesRead: [1], pagesConsulted: [1] },
			delivery: { kind: "result", status: "pending" },
		});
		const pdfHtml = renderWithContexts(<PdfJobCard part={partFor("pdf", "cp1") as never} />, { jobs: [pdfJob] });
		assert.match(pdfHtml, /data-testid="dispatch-settled"/);
		assert.ok(!pdfHtml.includes("pdf-brief-card"));
	});

	it("renders inline failure cards for build-failed artifacts, while keeping DispatchCard for refusals and aborts", () => {
		const failedDemoJob = makeJob({
			id: "jd-fail",
			kind: "demo",
			toolCallId: "cd-fail",
			status: "error",
			error: "FAILED: syntax error",
			result: DEMO_FAILED,
			delivery: { kind: "result", status: "pending" },
		});
		const failedDemoHtml = renderWithContexts(<DemoCard part={partFor("demo", "cd-fail") as never} />, { jobs: [failedDemoJob] });
		assert.match(failedDemoHtml, /data-testid="demo-card-failed"/);
		assert.match(failedDemoHtml, /FAILED: syntax error/);

		const failedVisualJob = makeJob({
			id: "jv-fail",
			kind: "visual",
			toolCallId: "cv-fail",
			status: "error",
			error: "FAILED: empty svg",
			result: VISUAL_FAILED,
			delivery: { kind: "result", status: "pending" },
		});
		const failedVisualHtml = renderWithContexts(<VisualCard part={partFor("visual", "cv-fail") as never} />, { jobs: [failedVisualJob] });
		assert.match(failedVisualHtml, /data-testid="visual-card-failed"/);
		assert.match(failedVisualHtml, /FAILED: empty svg/);

		const modelsRefusalJob = makeJob({
			id: "jd-refused",
			kind: "demo",
			toolCallId: "cd-refused",
			status: "error",
			error: modelsNotConfigured(["strong"]).error,
			result: DEMO_RESULT,
		});
		const modelsRefusedHtml = renderWithContexts(<DemoCard part={partFor("demo", "cd-refused") as never} />, { jobs: [modelsRefusalJob] });
		assert.match(modelsRefusedHtml, /data-testid="dispatch-refused"/);
		assert.match(modelsRefusedHtml, /needs model setup/);

		const keyRefusalJob = makeJob({
			id: "jv-key",
			kind: "visual",
			toolCallId: "cv-key",
			status: "error",
			error: providerKeyMissing("openrouter", ["strong"]).error,
			result: VISUAL_RESULT,
		});
		const keyRefusedHtml = renderWithContexts(<VisualCard part={partFor("visual", "cv-key") as never} />, { jobs: [keyRefusalJob] });
		assert.match(keyRefusedHtml, /data-testid="dispatch-refused"/);
		assert.match(keyRefusedHtml, /needs a provider key/);

		const abortedDemoJob = makeJob({
			id: "jd-abort",
			kind: "demo",
			toolCallId: "cd-abort",
			status: "error",
			error: "Aborted by learner",
			result: DEMO_RESULT,
			delivery: { kind: "abort", status: "pending" },
		});
		const abortedDemoHtml = renderWithContexts(<DemoCard part={partFor("demo", "cd-abort") as never} />, { jobs: [abortedDemoJob] });
		assert.match(abortedDemoHtml, /data-testid="dispatch-settled"/);
		assert.ok(!abortedDemoHtml.includes('data-testid="demo-card"'));

		const abortedVisualJob = makeJob({
			id: "jv-abort",
			kind: "visual",
			toolCallId: "cv-abort",
			status: "error",
			error: "Aborted by learner",
			result: VISUAL_RESULT,
			delivery: { kind: "abort", status: "pending" },
		});
		const abortedVisualHtml = renderWithContexts(<VisualCard part={partFor("visual", "cv-abort") as never} />, { jobs: [abortedVisualJob] });
		assert.match(abortedVisualHtml, /data-testid="dispatch-settled"/);
		assert.ok(!abortedVisualHtml.includes('data-testid="visual-card"'));
	});

	it("renders delivered artifacts on SSR frame 0 with empty JobsContext and preserves savedInverted", () => {
		const demoData: SubagentArtifactData = { kind: "demo", result: DEMO_RESULT, ui: { inverted: false } };
		const visualData: SubagentArtifactData = { kind: "visual", result: VISUAL_RESULT, ui: { inverted: true } };
		const delivery = deliveryState(
			[
				["cd-ssr", { messageId: "steer_jd-ssr", data: demoData }],
				["cv-ssr", { messageId: "steer_jv-ssr", data: visualData }],
			],
			["cd-ssr", "cv-ssr"],
		);

		const demoHtml = renderWithContexts(<DemoCard part={partFor("demo", "cd-ssr") as never} />, {
			jobs: [],
			delivery,
			theme: DARK,
		});
		assert.match(demoHtml, /data-testid="demo-iframe"/);
		assert.ok(!demoHtml.includes("Dispatched…"));
		assert.ok(!demoHtml.includes("hue-rotate"), "savedInverted: false keeps demo uninverted on dark theme");

		const visualHtml = renderWithContexts(<VisualCard part={partFor("visual", "cv-ssr") as never} />, {
			jobs: [],
			delivery,
			theme: LIGHT,
		});
		assert.match(visualHtml, /data-testid="visual-card"/);
		assert.ok(!visualHtml.includes("Dispatched…"));
		assert.ok(visualHtml.includes("hue-rotate"), "savedInverted: true keeps figure inverted on light theme");

		// Fallback to job.ui?.inverted when delivered steer has undefined ui
		const fallbackDelivery = deliveryState(
			[["cd-fb", { messageId: "steer_jd-fb", data: { kind: "demo", result: DEMO_RESULT } }]],
			["cd-fb"],
		);
		const fallbackJob = makeJob({
			id: "jd-fb",
			kind: "demo",
			toolCallId: "cd-fb",
			status: "done",
			result: DEMO_RESULT,
			ui: { inverted: false },
		});
		const fallbackHtml = renderWithContexts(<DemoCard part={partFor("demo", "cd-fb") as never} />, {
			jobs: [fallbackJob],
			delivery: fallbackDelivery,
			theme: DARK,
		});
		assert.ok(!fallbackHtml.includes("hue-rotate"), "job.ui.inverted falls back cleanly");
	});

	it("picks up late-arriving job.ui.inverted in live DOM without overriding manual flips", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const globals = {
			window: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Node: dom.window.Node,
			IS_REACT_ACT_ENVIRONMENT: true,
			ResizeObserver: class { observe() {} disconnect() {} },
			fetch: async () => Response.json({ ok: true }),
		};
		const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		for (const [key, value] of Object.entries(globals)) {
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		const { createRoot } = await import("react-dom/client");
		const container = document.getElementById("root")!;
		const root = createRoot(container);
		let live!: ReturnType<typeof useAppearance>;
		function Probe() { live = useAppearance(); return null; }

		const baseJob = makeJob({
			id: "j-live",
			kind: "visual",
			toolCallId: "cv-live",
			status: "done",
			result: VISUAL_RESULT,
		});
		const isInverted = () => {
			const el = container.querySelector('[data-testid="visual-svg"]') as HTMLElement;
			return el.getAttribute("style")?.includes("hue-rotate") ?? false;
		};

		try {
			await act(async () => root.render(
				<AppearanceProvider initialAppearance={{ theme: DARK.id }} initialTheme={DARK}>
					<Probe />
					<JobsContext.Provider value={[baseJob]}>
						<VisualCard part={partFor("visual", "cv-live") as never} />
					</JobsContext.Provider>
				</AppearanceProvider>,
			));
			assert.equal(isInverted(), true, "dark theme defaults to inverted when ui.inverted is undefined");

			// Late arrival of ui.inverted = false from JobsContext hydration updates unflipped card
			await act(async () => root.render(
				<AppearanceProvider initialAppearance={{ theme: DARK.id }} initialTheme={DARK}>
					<Probe />
					<JobsContext.Provider value={[{ ...baseJob, ui: { inverted: false } }]}>
						<VisualCard part={partFor("visual", "cv-live") as never} />
					</JobsContext.Provider>
				</AppearanceProvider>,
			));
			assert.equal(isInverted(), false, "late-arriving savedInverted=false applies cleanly");

			// User manually flips on, then theme switches — manual choice wins
			await act(async () => (container.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLElement).click());
			assert.equal(isInverted(), true);
			await act(async () => live.onAppearanceChange({ theme: LIGHT.id }));
			assert.equal(isInverted(), true);
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete (globalThis as Record<string, unknown>)[key];
			}
		}
	});

	it("suppresses duplicate demo/visual steer cards when inline-claimed, while keeping others and unclaimed steers", () => {
		const demoSteer = projectView([buildSubagentSteer({ id: "jd", kind: "demo", toolCallId: "cd" }, DEMO_RESULT)])[0]!;
		const visualSteer = projectView([buildSubagentSteer({ id: "jv", kind: "visual", toolCallId: "cv" }, VISUAL_RESULT)])[0]!;
		const researchSteer = projectView([
			buildSubagentSteer(
				{ id: "jr", kind: "research", toolCallId: "cr" },
				{ brief: "Research summary", sources: [{ title: "Src", url: "https://example.com" }] },
			),
		])[0]!;
		const pdfSteer = projectView([
			buildSubagentSteer(
				{ id: "jp", kind: "pdf", toolCallId: "cp" },
				{ path: "/x.pdf", question: "q", brief: "PDF summary", pagesRead: [1], pagesConsulted: [1] },
			),
		])[0]!;
		const pluginRes: PluginBackgroundResult = {
			pluginId: "plug",
			toolName: "plug_tool",
			input: { a: 1 },
			text: "Plugin answer",
			outcome: { id: "t1", status: "succeeded", result: { ok: true } },
		};
		const pluginSteer = projectView([buildSubagentSteer({ id: "jpl", kind: "plugin", toolCallId: "cpl" }, pluginRes)])[0]!;
		const abortedDemoSteer = projectView([buildAbortSteer({ id: "jab", kind: "demo", toolCallId: "cd" })])[0]!;

		const claimedDelivery = deliveryState([], ["cd", "cv", "cr", "cp", "cpl"]);

		assert.equal(renderWithContexts(<SubagentSteerCard message={demoSteer} />, { delivery: claimedDelivery }), "");
		assert.equal(renderWithContexts(<SubagentSteerCard message={visualSteer} />, { delivery: claimedDelivery }), "");

		// Unclaimed demo/visual steers (e.g. orphan steer or standalone render) still render
		assert.match(renderWithContexts(<SubagentSteerCard message={demoSteer} />), /data-testid="demo-card"/);
		assert.match(renderWithContexts(<SubagentSteerCard message={visualSteer} />), /data-testid="visual-card"/);

		// Research, pdf, plugin, and abort steers ALWAYS render even when toolCallId is in claimed set
		assert.match(
			renderWithContexts(<SubagentSteerCard message={researchSteer} />, { delivery: claimedDelivery }),
			/data-testid="research-complete-badge"/,
		);
		assert.match(
			renderWithContexts(<SubagentSteerCard message={pdfSteer} />, { delivery: claimedDelivery }),
			/data-testid="pdf-complete-badge"/,
		);
		assert.match(
			renderWithContexts(<SubagentSteerCard message={pluginSteer} />, { delivery: claimedDelivery }),
			/data-testid="plugin-worker-card"/,
		);
		assert.match(
			renderWithContexts(<SubagentSteerCard message={abortedDemoSteer} />, { delivery: claimedDelivery }),
			/data-testid="job-aborted-badge"/,
		);
	});

	it("SSR <Chat> renders delivered demo/visual inline once each on frame 0 with zero Dispatched flash", () => {
		const rawDemoSteer = buildSubagentSteer({ id: "j_demo", kind: "demo", toolCallId: "call_demo" }, DEMO_RESULT);
		const [demoSteerUninverted] = setSteerUiInverted([rawDemoSteer], rawDemoSteer.id, false);
		const visualSteer = buildSubagentSteer({ id: "j_vis", kind: "visual", toolCallId: "call_vis" }, VISUAL_RESULT);
		const researchSteer = buildSubagentSteer(
			{ id: "j_res", kind: "research", toolCallId: "call_res" },
			{ brief: "Brief", sources: [] },
		);
		const abortSteer = buildAbortSteer({ id: "j_ab", kind: "demo", toolCallId: "call_ab" });

		const initialMessages: LhMessage[] = [
			{ id: "u1", role: "user", content: "Teach me waves", timestamp: 1 } as LhMessage,
			{
				id: "a1",
				role: "assistant",
				api: "openai-completions",
				provider: "fixture",
				model: "fixture",
				stopReason: "stop",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				timestamp: 2,
				content: [
					{ type: "text", text: "Here are a demo and a figure:" },
					{ type: "toolCall", id: "call_demo", name: "demo", arguments: { title: "Wave Lab", brief: "b" } },
					{ type: "toolCall", id: "call_vis", name: "visual", arguments: { brief: "b" } },
					{ type: "toolCall", id: "call_res", name: "research", arguments: { question: "q" } },
					{ type: "toolCall", id: "call_ab", name: "demo", arguments: { title: "Aborted", brief: "b" } },
				],
			} as unknown as LhMessage,
			{ id: "tr1", role: "toolResult", toolCallId: "call_demo", toolName: "demo", content: [{ type: "text", text: "Dispatched." }], details: "Dispatched.", isError: false, timestamp: 3 } as LhMessage,
			{ id: "tr2", role: "toolResult", toolCallId: "call_vis", toolName: "visual", content: [{ type: "text", text: "Dispatched." }], details: "Dispatched.", isError: false, timestamp: 4 } as LhMessage,
			{ id: "tr3", role: "toolResult", toolCallId: "call_res", toolName: "research", content: [{ type: "text", text: "Dispatched." }], details: "Dispatched.", isError: false, timestamp: 5 } as LhMessage,
			{ id: "tr4", role: "toolResult", toolCallId: "call_ab", toolName: "demo", content: [{ type: "text", text: "Dispatched." }], details: "Dispatched.", isError: false, timestamp: 6 } as LhMessage,
			demoSteerUninverted!,
			visualSteer,
			researchSteer,
			abortSteer,
		];

		const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
		const html = renderToString(
			<AppRouterContext.Provider value={router}>
				<PathnameContext.Provider value="/chat/chat_inline_ssr">
					<ServerEventsProvider>
						<PluginsProvider>
							<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
								<SidebarProvider>
									<ActivityProvider>
										<InteractionLayersProvider>
											<SettingsDialogProvider>
												<Chat chatId="chat_inline_ssr" title="Inline SSR" kind="teach" initialMessages={initialMessages} initialConfigured={false} />
											</SettingsDialogProvider>
										</InteractionLayersProvider>
									</ActivityProvider>
								</SidebarProvider>
							</AppearanceProvider>
						</PluginsProvider>
					</ServerEventsProvider>
				</PathnameContext.Provider>
			</AppRouterContext.Provider>,
		);

		assert.equal(html.match(/data-testid="demo-card"/g)?.length ?? 0, 1, "demo renders exactly once inline");
		assert.equal(html.match(/data-testid="visual-card"/g)?.length ?? 0, 1, "figure renders exactly once inline");
		assert.match(html, /data-testid="research-complete-badge"/, "research steer still renders");
		assert.match(html, /data-testid="job-aborted-badge"/, "aborted demo steer still renders");
		// Un-delivered aborted dispatch slot has no delivered artifact -> falls back to DispatchCard ("Dispatched…") while JobsContext is empty;
		// the delivered demo & visual slots must NOT show Dispatched… and demo-iframe must not have hue-rotate (savedInverted: false).
		const demoCardIdx = html.indexOf('data-testid="demo-card"');
		const demoIframeEnd = html.indexOf("</iframe>", demoCardIdx);
		const demoSnippet = html.slice(demoCardIdx, demoIframeEnd);
		assert.ok(!demoSnippet.includes("hue-rotate"), "savedInverted: false honored on SSR frame 0");
		const visualCardIdx = html.indexOf('data-testid="visual-card"');
		const visualSnippet = html.slice(visualCardIdx, visualCardIdx + 1200);
		assert.ok(visualSnippet.includes("hue-rotate"), "default dark theme inverts figure on SSR frame 0");
		assert.ok(demoCardIdx < html.indexOf('data-testid="research-complete-badge"'), "demo appears inline in the assistant turn before later steers");
	});
});
