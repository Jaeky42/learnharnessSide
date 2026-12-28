// FORK (inline auto-artifacts)
import React, { act, useMemo, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { DemoCard } from "../components/artifacts/demo-card";
import { SubagentSteerCard } from "../components/artifacts/steer-card";
import { isInteractionElementVisible } from "../components/interaction-layers";
import { ArtifactDeliveryContext, JobsContext, type ArtifactDeliveryState, type ChatJobRecord, type DeliveredArtifactEntry } from "../components/jobs-context";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "../components/right-panel";
import { SessionModel } from "../components/session-core";
import { useDemoTranscriptRows, useRestoredDemoPanels } from "../components/demo-transcript";
import { rightPanelLayouts } from "../components/right-panel-layout";
import { transcriptEntryIdentity } from "../components/transcript-entry-identity";
import { renderTranscriptFlow } from "../components/transcript-flow";
import { buildSubagentSteer, setSteerUiInverted, type JobRecord, type SubagentArtifactData, type SubagentResultMeta } from "../src/core/contracts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view";
import { mountPluginChrome } from "./helpers/plugin-chrome";

const html = "<!doctype html><body><button>Demo control</button></body>";
const first = buildSubagentSteer({ id: "j1", kind: "demo", toolCallId: "c1" }, { title: "Oscillator", html, tested: true });
const second = buildSubagentSteer({ id: "j2", kind: "demo", toolCallId: "c2" }, { title: "Interference", html, tested: true });
const record = setSteerUiInverted([first, second], second.id, false);
const messages = projectView(record);

function Session({ id = "first", count = 2, model, withPanel = true }: { id?: string; count?: number; model?: SessionModel; withPanel?: boolean }) {
	const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: id, panelView: ["session", id], bodyRef: body, frameRef: frame, panelRef: region });
	const state = model?.getState();
	const canonical = state?.canonicalMessages ?? record.slice(0, count);
	const keys = transcriptEntryIdentity(canonical);
	const { rows, reportDemoOpen } = useDemoTranscriptRows(state?.messages ?? messages.slice(0, count), state?.replayDemoIds ?? [], target);
	const restored = useRestoredDemoPanels(canonical, state?.nativeMessages ?? canonical, !state || state.status === "ready" && state.reconciliation === "ready", target);
	return <div ref={frame} data-page-frame=""><div><RightPanelRevealButton target={target} />
		<div ref={body} data-page-main-body="" data-testid="transcript">
			{renderTranscriptFlow(rows.map(({ message, index }) => {
				const key = keys.group(message, index ?? -1);
				return { key, entries: [{ key, kind: "block", rail: true, node: <SubagentSteerCard message={message} pageTarget={target}
					demoSourcePending={index === undefined} restoreDemo={restored.has(message.id)} onDemoOpen={reportDemoOpen} /> }] };
			}))}
			<SurfaceRegion target={target} />
		</div>
	</div>{withPanel && <RightPanelRegion regionRef={region} />}</div>;
}

const visible = (element: HTMLElement) => Boolean(isInteractionElementVisible(element));
const pin = (title: string) => `[aria-label="Pin ${title} to right panel"]`;
const unpin = (title: string) => `[aria-label="Show ${title} inline"]`;
const open = (title: string) => `[aria-label="Open ${title} in right panel"]`;
const close = (title: string) => `[aria-label="Close ${title}"]`;
const panelIframe = '[data-right-panel] [data-testid="demo-iframe"]';
const inlineIframe = '[data-testid="transcript"] [data-testid="demo-iframe"]';

it("displays demos inline immediately with theme-default inversion and moves one iframe between inline and right-panel tabs", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session count={1} />);
	try {
		const { document, click, render } = fixture;
		const button = (selector: string) => document.querySelector<HTMLElement>(selector)!;
		const panelFrames = () => [...document.querySelectorAll<HTMLIFrameElement>(panelIframe)];
		const inlineFrames = () => [...document.querySelectorAll<HTMLIFrameElement>(inlineIframe)];
		const panel = findCurrentSurfaceBoundary(document)?.rightPanel;
		assert.ok(panel);

		// Auto-inline immediately on mount, dark theme default inverted, panel still closed.
		assert.equal(panel.getSnapshot().visible, false);
		assert.equal(panelFrames().length, 0);
		const [oscillator] = inlineFrames();
		assert.ok(oscillator, "demo mounts inline immediately");
		assert.equal(oscillator.getAttribute("sandbox"), "allow-scripts");
		assert.match(oscillator.getAttribute("srcdoc")!, /demo-resize.*\n[\s\S]*demo-error/);
		assert.equal(oscillator.getAttribute("scrolling"), "no");
		assert.equal(oscillator.style.filter, "invert(1) hue-rotate(180deg)", "dark-theme inversion default applies inline");
		const inlineFooter = oscillator.nextElementSibling;
		assert.ok(inlineFooter && inlineFooter.matches('[data-testid="demo-actions"]'));
		assert.ok(inlineFooter.querySelector('[data-testid="demo-download"]'));
		assert.ok(inlineFooter.querySelector('[data-testid="toggle-invert-demo-brightness"]'));
		assert.equal(document.querySelector(open("Oscillator")), null);

		// Pin to side moves the exact same iframe into the right panel.
		await click(button(pin("Oscillator")));
		assert.deepEqual(panelFrames(), [oscillator]);
		assert.equal(inlineFrames().length, 0);
		assert.equal(oscillator.getAttribute("scrolling"), "auto");
		assert.equal(oscillator.style.filter, "invert(1) hue-rotate(180deg)", "inversion state survives pin");
		assert.ok(visible(button(open("Oscillator"))));

		// Second demo arrives inline immediately without disturbing the pinned tab; savedInverted=false overrides dark default.
		await render(<Session />);
		assert.deepEqual(panelFrames(), [oscillator], "delivery does not disturb pinned tab");
		const [interference] = inlineFrames();
		assert.ok(interference, "second demo auto-inlines immediately");
		assert.ok(!interference.style.filter, "explicit savedInverted=false overrides dark default");

		// Pin second demo: moves exact same iframe to tab 2.
		await click(button(pin("Interference")));
		assert.deepEqual(panelFrames(), [oscillator, interference]);
		assert.equal(inlineFrames().length, 0);
		assert.ok(!visible(oscillator));
		assert.ok(visible(interference));

		// Clicking transcript opener selects/reveals its tab.
		await click(button(open("Oscillator")));
		assert.equal(panelFrames().length, 2);
		assert.ok(visible(oscillator));
		await click(button('[aria-label="Hide right panel"]'));
		assert.ok(!visible(oscillator));
		await click(button(open("Oscillator")));
		assert.ok(visible(oscillator));

		// Show inline returns the exact same iframe to the transcript.
		await click(button(unpin("Oscillator")));
		assert.deepEqual(inlineFrames(), [oscillator]);
		assert.equal(oscillator.getAttribute("scrolling"), "no");
		assert.equal(document.querySelector(open("Oscillator")), null);
		assert.ok(visible(interference), "the other pinned demo stays open");

		// Pin again and Close (×) returns the exact same iframe inline and forgets only its own tab intent.
		await click(button(pin("Oscillator")));
		assert.deepEqual(panelFrames(), [interference, oscillator]);
		assert.equal(oscillator.getAttribute("scrolling"), "auto");
		assert.ok(visible(button(open("Oscillator"))));
		await click(button(close("Oscillator")));
		assert.deepEqual(inlineFrames(), [oscillator], "Close returns the single running demo inline");
		assert.equal(oscillator.getAttribute("scrolling"), "no");
		assert.deepEqual(panelFrames(), [interference]);
		assert.deepEqual(panel.getLayout().entries, [{ id: ["native-demo", second.id] }], "Close forgets only its own tab");

		// Re-pinning reuses the same live iframe.
		await click(button(pin("Oscillator")));
		assert.deepEqual(panelFrames(), [interference, oscillator]);

		// Leaving session tears down panel entries and iframes cleanly (no pinned demo crosses sessions).
		await render(<Session id="other" count={0} />);
		assert.equal(document.querySelectorAll("iframe").length, 0, "no demo crosses the exact session boundary");
		assert.equal(panelFrames().length, 0);
		assert.equal(findCurrentSurfaceBoundary(document)?.rightPanel?.getSnapshot().entries.length, 0);
	} finally { await fixture.close(); }
});

it("restores ordered pinned tabs and selection on return, while demos left inline start inline on return", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session />);
	try {
		const { document, click, render } = fixture;
		const button = (selector: string) => document.querySelector<HTMLElement>(selector)!;
		await click(button(pin("Oscillator")));
		const firstInstance = document.querySelector(panelIframe)!;
		await click(button(pin("Interference")));
		await click(button(open("Oscillator")));
		await click(button('[aria-label="Hide right panel"]'));
		await render(<Session id="other" />);
		assert.equal(document.querySelector(panelIframe), null);
		assert.equal(firstInstance.isConnected, false);

		await render(<Session />);
		const panel = findCurrentSurfaceBoundary(document)?.rightPanel;
		assert.ok(panel);
		assert.equal(panel.getSnapshot().visible, false, "the restored panel remains hidden");
		const entries = panel.getSnapshot().entries;
		assert.deepEqual(entries.map(entry => entry.title), ["Oscillator", "Interference"]);
		assert.equal(panel.getSnapshot().active, entries[0]!.id);
		assert.equal(document.querySelectorAll(inlineIframe).length, 0, "pinned demos do not duplicate inline on restore");
		assert.equal(document.querySelectorAll(panelIframe).length, 2);
		assert.ok(document.querySelector(panelIframe) !== firstInstance);
		await click(button('[aria-label="Show right panel"]'));
		assert.equal(panel.getSnapshot().visible, true);

		// Deleted demo intent is removed on return.
		await render(<Session id="other" />);
		await render(<Session count={1} />);
		assert.equal(document.querySelectorAll(panelIframe).length, 1);
		assert.deepEqual(rightPanelLayouts(document).get(["session", "first"]).entries, [{ id: ["native-demo", first.id] }], "definitively deleted demo intent is removed");

		// Unpinning returns it inline; returning to the session starts it inline, not docked.
		await click(button(unpin("Oscillator")));
		assert.equal(document.querySelectorAll(inlineIframe).length, 1);
		await render(<Session id="other" />);
		await render(<Session count={1} />);
		assert.equal(document.querySelectorAll(panelIframe).length, 0, "a demo left inline stays inline on return");
		assert.equal(document.querySelectorAll(inlineIframe).length, 1, "demo auto-inlines on return");
		assert.equal(document.querySelector(open("Oscillator")), null);
	} finally { await fixture.close(); }
});

it("auto-inlines immediately while a question is pending and keeps one pinned iframe across steer delivery without duplicates", async () => {
	const dispatchMsg = {
		id: "a1",
		role: "assistant",
		content: [{ type: "toolCall", id: "c1", name: "demo", arguments: { prompt: "Oscillator" } }],
		timestamp: 1,
	} as unknown as LhMessage;
	const ackMsg = {
		id: "tr1",
		role: "toolResult",
		toolCallId: "c1",
		toolName: "demo",
		content: [{ type: "text", text: "Dispatched demo job j1" }],
		isError: false,
		timestamp: 2,
	} as unknown as LhMessage;
	const finishedJob: JobRecord = {
		id: "j1",
		kind: "demo",
		chatId: "pending-chat",
		activity: "Finished",
		toolCallId: "c1",
		status: "done",
		result: { title: "Oscillator", html, tested: true },
		createdAt: "2026-11-10T10:00:00.000Z",
		updatedAt: "2026-11-10T10:00:05.000Z",
	};

	function DispatchSession({ delivered }: { delivered: boolean }) {
		const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
		const target = usePageSurfaceBoundary({ active: true, viewKey: "pending-chat", panelView: ["session", "pending-chat"], bodyRef: body, frameRef: frame, panelRef: region });
		const nativeHistory = useMemo(() => (delivered ? [dispatchMsg, ackMsg, first] : [dispatchMsg, ackMsg]), [delivered]);
		const viewMessages = useMemo(() => projectView(nativeHistory), [nativeHistory]);
		const jobs: ChatJobRecord[] = [finishedJob];
		const pendingDemoIds = useMemo(() => new Set([`steer_${finishedJob.id}`]), []);
		const restored = useRestoredDemoPanels(nativeHistory, nativeHistory, true, target, pendingDemoIds);
		const delivery = useMemo<ArtifactDeliveryState>(() => {
			const deliveredByToolCallId = new Map<string, DeliveredArtifactEntry>();
			const inlineClaimedToolCallIds = new Set<string>(["c1"]);
			if (delivered) {
				const steerView = viewMessages.find(m => m.id === first.id)!;
				const artifactPart = steerView.parts.find(p => p.type === "data-subagent-artifact")!;
				deliveredByToolCallId.set("c1", { messageId: steerView.id, data: artifactPart.data as SubagentArtifactData });
			}
			return { deliveredByToolCallId, inlineClaimedToolCallIds, pageTarget: target, restoredDemoIds: restored };
		}, [delivered, viewMessages, target, restored]);
		const dispatchPart = viewMessages[0]!.parts.find(p => p.type === "tool-demo")!;
		const steerView = delivered ? viewMessages.find(m => m.id === first.id) : undefined;
		const steerMeta = (steerView?.metadata as { subagentResult?: SubagentResultMeta } | undefined)?.subagentResult;
		return <ArtifactDeliveryContext.Provider value={delivery}>
			<JobsContext.Provider value={jobs}>
				<div ref={frame} data-page-frame=""><div><RightPanelRevealButton target={target} />
					<div ref={body} data-page-main-body="" data-testid="transcript">
						<DemoCard part={dispatchPart as never} />
						{steerView && (!steerMeta?.toolCallId || !delivery.inlineClaimedToolCallIds.has(steerMeta.toolCallId)) && (
							<SubagentSteerCard message={steerView} pageTarget={target} restoreDemo={restored.has(steerView.id)} />
						)}
						<SurfaceRegion target={target} />
					</div>
				</div><RightPanelRegion regionRef={region} /></div>
			</JobsContext.Provider>
		</ArtifactDeliveryContext.Provider>;
	}

	const fixture = await mountPluginChrome({ activate() {} }, <DispatchSession delivered={false} />);
	try {
		const { document, click, render } = fixture;
		const inline = document.querySelector<HTMLIFrameElement>(inlineIframe);
		assert.ok(inline, "completed demo renders inline immediately even before steer delivery");
		assert.equal(document.querySelectorAll("iframe").length, 1);

		await click(document.querySelector<HTMLElement>(pin("Oscillator"))!);
		assert.equal(document.querySelector(panelIframe), inline, "Pin moves the same pre-delivery iframe to the panel");
		assert.equal(document.querySelectorAll("iframe").length, 1);
		assert.deepEqual(rightPanelLayouts(document).get(["session", "pending-chat"]).entries, [{ id: ["native-demo", "steer_j1"] }], "pending demo intent is not pruned");

		await render(<DispatchSession delivered={true} />);
		assert.equal(document.querySelector(panelIframe), inline, "steer delivery preserves the exact same pinned iframe");
		assert.equal(document.querySelectorAll("iframe").length, 1, "no duplicate iframe after steer delivery");
	} finally { await fixture.close(); }
});

it("does not restore a saved tab from a provisional demo", async () => {
	const model = new SessionModel({ chatId: "first", initialMessages: [] });
	const fixture = await mountPluginChrome({ activate() {} }, <Session id="other" />);
	try {
		const { document, render } = fixture;
		const intent = { id: ["native-demo", first.id] } as const;
		rightPanelLayouts(document).update(["session", "first"], old => ({ ...old, entries: [intent], recent: [intent.id], active: intent.id, visible: true }));
		model.applyWireEvent({ type: "message_start", message: first });
		await render(<Session model={model} />);
		assert.ok(document.querySelector(inlineIframe), "provisional demo renders inline");
		assert.equal(document.querySelector(panelIframe), null, "provisional demo does not auto-restore into the panel");
	} finally { await fixture.close(); }
});

it("handles narrow desktop windows: disables Pin inline and expands docked tabs without mounting a second iframe", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session />);
	try {
		const { document, click } = fixture;
		const panel = findCurrentSurfaceBoundary(document)?.rightPanel;
		assert.ok(panel);
		await click(document.querySelector<HTMLElement>(pin("Oscillator"))!);
		const iframe = document.querySelector(panelIframe);
		assert.ok(iframe);

		let expands = 0;
		await act(async () => panel.setNarrow(true, () => { expands++; }));
		assert.equal(panel.getSnapshot().visible, false);
		assert.equal(document.querySelector<HTMLButtonElement>(pin("Interference"))?.getAttribute("aria-disabled"), "true", "Pin is unavailable when narrow");
		assert.match(document.querySelector('[data-testid="transcript"] [role="status"]')?.textContent ?? "", /Widen the window/);

		await click(document.querySelector<HTMLButtonElement>(open("Oscillator"))!);
		assert.equal(expands, 1);
		assert.equal(document.querySelector(panelIframe), iframe, "no second iframe is mounted");

		await act(async () => panel.setNarrow(false));
		assert.equal(panel.getSnapshot().visible, true);
		assert.equal(document.querySelector(panelIframe), iframe);
		assert.equal(document.querySelector('[data-testid="transcript"] [role="status"]'), null);
	} finally { await fixture.close(); }
});

it("a live page with no right panel renders demos inline with no Pin button", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <Session withPanel={false} />);
	try {
		assert.ok(findCurrentSurfaceBoundary(fixture.document));
		assert.equal(fixture.document.querySelectorAll(inlineIframe).length, 2);
		assert.equal(fixture.document.querySelector("[data-page-widget-pin]"), null);
	} finally { await fixture.close(); }
});

for (const prefetch of ["skipped", "missing steer", "HTTP failure"] as const) {
	it(`a pinned streamed demo survives reattach (${prefetch}) and canonical settlement`, { timeout: 5000 }, async () => {
		const attaching = Promise.withResolvers<void>();
		const replayed = Promise.withResolvers<void>();
		let stream!: ReadableStreamDefaultController<Uint8Array>, settled = false;
		const response = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
		let observeReplay = false;
		const model = new SessionModel({ chatId: "first", initialMessages: [], onChange() {
			if (observeReplay && model.getState().nativeMessages.some(message => message.id === first.id)) replayed.resolve();
		}, fetch: async url => {
			if (String(url).endsWith("/stream")) {
				attaching.resolve();
				return new Response(response);
			}
			if (settled) return Response.json({ messages: [first] });
			return prefetch === "HTTP failure" ? new Response("Offline", { status: 503 }) : Response.json({ messages: [] });
		} });
		const event = { type: "message_start", message: first };
		model.applyWireEvent(event);
		const tree = <Session model={model} />;
		const fixture = await mountPluginChrome({ activate() {} }, tree);
		const refresh = () => fixture.render(React.cloneElement(tree));
		try {
			const { document, click } = fixture;
			await click(document.querySelector<HTMLButtonElement>(pin("Oscillator"))!);
			const iframe = document.querySelector(panelIframe);
			assert.ok(iframe);
			const connection = model.resumeStream(prefetch !== "skipped");
			await attaching.promise;
			assert.equal(model.getState().nativeMessages.length, 0, "the replay starts with clean native state");
			assert.equal(model.getState().messages.length, 0, "the render anchor is not a projected transcript message");
			await refresh();
			assert.ok(document.querySelector(panelIframe) === iframe, "no new stream event has arrived yet");
			assert.equal(document.querySelector<HTMLButtonElement>(open("Oscillator"))?.disabled, true, "no opening without a live source");
			observeReplay = true;
			const encoder = new TextEncoder();
			stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
			await replayed.promise;
			await refresh();
			assert.ok(document.querySelector(panelIframe) === iframe);
			assert.equal(document.querySelectorAll(open("Oscillator")).length, 1, "replay takes over the same card");
			assert.equal(document.querySelector<HTMLButtonElement>(open("Oscillator"))?.disabled, false);
			settled = true;
			stream.enqueue(encoder.encode("data: [DONE]\n\n"));
			stream.close();
			await connection;
			assert.equal(model.getState().canonicalMessages[0]?.id, first.id);
			await refresh();
			assert.ok(document.querySelector(panelIframe) === iframe, "adopting the same steer preserves the tab's live iframe");
			model.setMessages([]);
			await refresh();
			assert.equal(document.querySelector(panelIframe), null, "a definitive removal retires the rendered demo");
		} finally { model.stop(); await fixture.close(); }
	});
}

for (const end of ["stream failure", "stop", "unconfirmed terminal", "close tab"] as const) {
	it(`an unmatched replay demo retires on ${end}`, { timeout: 5000 }, async () => {
		const waiting = Promise.withResolvers<Response>();
		const model = new SessionModel({ chatId: "first", initialMessages: [], fetch: async url => String(url).endsWith("/stream")
			? waiting.promise : new Response("Offline", { status: 503 }) });
		model.applyWireEvent({ type: "message_start", message: first });
		const tree = () => <Session model={model} />;
		const fixture = await mountPluginChrome({ activate() {} }, tree());
		try {
			const { document, click, render } = fixture;
			await click(document.querySelector<HTMLButtonElement>(pin("Oscillator"))!);
			const iframe = document.querySelector(panelIframe);
			assert.ok(iframe);
			const connection = model.resumeStream(false);
			await render(tree());
			assert.ok(document.querySelector(panelIframe) === iframe);
			if (end === "close tab") await click(document.querySelector<HTMLButtonElement>(close("Oscillator"))!);
			else {
				if (end === "stop") model.stop();
				waiting.resolve(end === "unconfirmed terminal" ? new Response("data: [DONE]\n\n") : new Response("Offline", { status: 503 }));
				await connection;
				assert.equal(model.getState().replayDemoIds.length, 0);
			}
			await render(tree());
			assert.equal(document.querySelector(open("Oscillator")), null, "the learner can't reopen a source-less widget");
			assert.equal(iframe.isConnected, false);
		} finally {
			model.stop();
			waiting.resolve(new Response("Offline", { status: 503 }));
			await fixture.close();
		}
	});
}
