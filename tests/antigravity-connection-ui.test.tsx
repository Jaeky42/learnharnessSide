import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type { AntigravityConnectionStatus } from "../src/core/contracts/antigravity.ts";
import type { ModelCatalogEntry } from "../src/core/contracts/models.ts";
import { sessionCost } from "../src/core/prices.ts";
import type { TurnUsage } from "../src/core/contracts.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(dom.document, { oninput: null });
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});
installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const { createRoot } = await import("react-dom/client");
const {
	ANTIGRAVITY_BACKGROUND_HINT,
	ANTIGRAVITY_DESKTOP_NOTICE,
	ANTIGRAVITY_DISCONNECT_DESKTOP_COPY,
	ANTIGRAVITY_DISCONNECT_SERVER_COPY,
	ANTIGRAVITY_SERVER_NOTICE,
	AntigravityBackgroundAccess,
	AntigravityConnection,
	AntigravityUIProvider,
} = await import("../components/settings/antigravity-connection.tsx");
const { ChatGPTUIProvider } = await import("../components/settings/chatgpt-connection.tsx");
const { NativeSubscriptionUIProvider, SubscriptionConnections } = await import("../components/settings/subscription-connections.tsx");
const { SettingsDialogProvider } = await import("../components/settings/settings-dialog.tsx");
const { ModelMenuList, compareModels } = await import("../components/settings/model-menu.tsx");
const { SetupDialog } = await import("../components/setup-dialog.tsx");
const { StatsBar, contextLimitForModel } = await import("../components/stats-bar.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { onSettingsSaved } = await import("../components/settings-signal.ts");

const originalFetch = globalThis.fetch;
const originalSetInterval = globalThis.setInterval;
const originalClearInterval = globalThis.clearInterval;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function baseStatus(overrides: Partial<AntigravityConnectionStatus> = {}): AntigravityConnectionStatus {
	return {
		isServer: false,
		enabled: false,
		allowBackgroundUse: true,
		installation: { state: "not-found", version: null, minimumVersion: "1.5.28" },
		installing: false,
		signedIn: null,
		account: null,
		login: { phase: "idle", attemptId: null, expiresAt: null, openPath: null, error: null },
		...overrides,
	};
}

function makeIntervals() {
	const entries: Array<{ run: () => void; ms: number; cleared: boolean }> = [];
	globalThis.setInterval = ((run: () => void, ms: number) => {
		const entry = { run, ms, cleared: false };
		entries.push(entry);
		return entry as unknown as ReturnType<typeof setInterval>;
	}) as typeof setInterval;
	globalThis.clearInterval = ((id: ReturnType<typeof setInterval>) => {
		const entry = entries.find((item) => item === (id as unknown));
		if (entry) entry.cleared = true;
	}) as typeof clearInterval;
	return {
		active: (ms?: number) => entries.filter((item) => !item.cleared && (ms === undefined || item.ms === ms)),
		async tick(ms: number) {
			for (const entry of entries.filter((item) => !item.cleared && item.ms === ms)) {
				await act(async () => { entry.run(); });
			}
		},
	};
}

async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
	});
}

async function rerender(node: React.ReactNode) {
	await act(async () => {
		root!.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
	});
}

function byTest(id: string): HTMLElement {
	const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	assert.ok(element, `missing [data-testid="${id}"]`);
	return element;
}

function maybeTest(id: string): HTMLElement | null {
	return document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

function button(text: string, scope: ParentNode = document): HTMLButtonElement {
	const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text);
	assert.ok(found, `missing button "${text}"`);
	return found;
}

async function click(element: HTMLElement) {
	await act(async () => { element.click(); });
}

async function type(element: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(element, value);
		element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

async function escape() {
	await act(async () => {
		const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: "Escape" });
		document.dispatchEvent(event);
	});
}

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	host?.remove();
	root = undefined;
	host = undefined;
	globalThis.fetch = originalFetch;
	globalThis.setInterval = originalSetInterval;
	globalThis.clearInterval = originalClearInterval;
});

describe("AntigravityUIProvider lazy overhead and row placement", () => {
	it("makes zero /api/antigravity calls at app root until Antigravity UI or antigravity slot helper mounts", async () => {
		const calls: string[] = [];
		globalThis.fetch = (async (input) => {
			calls.push(String(input));
			return Response.json(baseStatus());
		}) as typeof fetch;

		await mount(
			<SettingsDialogProvider>
				<AntigravityBackgroundAccess provider={undefined} />
				<AntigravityBackgroundAccess provider="openai" />
			</SettingsDialogProvider>,
		);
		assert.deepEqual(calls.filter((url) => url.includes("/api/antigravity")), []);
	});

	it("deduplicates lazy fetch across simultaneous AntigravityBackgroundAccess mounts", async () => {
		let gets = 0;
		globalThis.fetch = (async (input, init) => {
			assert.equal(String(input), "/api/antigravity");
			assert.equal(init?.cache, "no-store");
			assert.equal(init?.credentials, "same-origin");
			assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
			gets++;
			return Response.json(baseStatus({
				enabled: true,
				allowBackgroundUse: false,
				installation: { state: "meets-minimum", version: "1.5.29", minimumVersion: "1.5.28" },
				signedIn: true,
				account: "learner@gmail.com",
			}));
		}) as typeof fetch;

		await mount(
			<AntigravityUIProvider>
				<AntigravityBackgroundAccess provider="antigravity" />
				<AntigravityBackgroundAccess provider="antigravity" />
			</AntigravityUIProvider>,
		);
		assert.equal(gets, 1);
		assert.equal([...document.querySelectorAll("button")].filter((b) => b.textContent === "Enable background use").length, 2);
	});

	it("renders inside SubscriptionConnections with Settings vs Setup label typography", () => {
		const settingsHtml = renderToStaticMarkup(
			<ChatGPTUIProvider><AntigravityUIProvider><NativeSubscriptionUIProvider><SubscriptionConnections /></NativeSubscriptionUIProvider></AntigravityUIProvider></ChatGPTUIProvider>,
		);
		const setupHtml = renderToStaticMarkup(
			<ChatGPTUIProvider><AntigravityUIProvider><NativeSubscriptionUIProvider><SubscriptionConnections setup /></NativeSubscriptionUIProvider></AntigravityUIProvider></ChatGPTUIProvider>,
		);
		assert.ok(settingsHtml.includes('data-testid="antigravity-connection"'));
		assert.ok(settingsHtml.includes('<span class="font-prose text-(length:--lh-prose-size) text-foreground">Google Antigravity</span>'));
		assert.ok(setupHtml.includes('<span class="font-ui text-xs text-foreground">Google Antigravity</span>'));
		assert.ok(settingsHtml.indexOf('data-testid="chatgpt-connection"') < settingsHtml.indexOf('data-testid="antigravity-connection"'));
	});
});

describe("Antigravity desktop install check and immediate already-signed-in connect", () => {
	it("matches ChatGPT Connect dialog layout, shows desktop install help only when missing, updates via Check again, and shows email chip when connected", async () => {
		let current = baseStatus();
		const requests: Array<{ method: string; body?: unknown }> = [];
		const savedSections: string[] = [];
		const off = onSettingsSaved((s) => savedSections.push(s));
		let gets = 0;
		globalThis.fetch = (async (input, init) => {
			assert.equal(String(input), "/api/antigravity");
			assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
			const method = init?.method ?? "GET";
			if (method === "GET") {
				gets++;
				if (gets >= 2 && current.installation.state === "not-found") {
					current = baseStatus({
						installation: { state: "meets-minimum", version: "1.5.29", minimumVersion: "1.5.28" },
						signedIn: true,
						account: "learner@gmail.com",
					});
				}
				requests.push({ method });
				return Response.json(current);
			}
			const body = JSON.parse(String(init?.body));
			requests.push({ method, body });
			if (body.op === "connect") {
				current = { ...current, enabled: true, allowBackgroundUse: body.allowBackgroundUse, signedIn: true, account: "learner@gmail.com" };
			}
			return Response.json(current);
		}) as typeof fetch;

		try {
			await mount(<AntigravityUIProvider><AntigravityConnection /></AntigravityUIProvider>);
			assert.equal(byTest("antigravity-connect-action").textContent, "Connect");
			assert.equal(maybeTest("antigravity-account-chip"), null);
			await click(byTest("antigravity-connect-action"));

			const dialog = byTest("antigravity-connection-dialog");
			assert.equal(dialog.querySelector("h2")?.textContent, "Google Antigravity");
			assert.equal(byTest("antigravity-notice").textContent, ANTIGRAVITY_DESKTOP_NOTICE);
			assert.equal(maybeTest("antigravity-cli-status"), null, "no CLI version diagnostic box");
			assert.match(byTest("antigravity-background-toggle").textContent ?? "", new RegExp(ANTIGRAVITY_BACKGROUND_HINT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
			assert.equal(dialog.querySelector('a[href="https://policies.google.com/privacy"]')?.textContent, "Google privacy");
			assert.equal(dialog.querySelector('a[href="https://antigravity.google/"]')?.textContent, "Antigravity");

			assert.match(byTest("antigravity-desktop-install-help").textContent ?? "", /irm https:\/\/antigravity\.google\/cli\/install\.ps1 \| iex/);
			assert.ok(byTest("antigravity-desktop-install-help").querySelector('a[href="https://antigravity.google/docs/getting-started"]'));

			const submitBtn = byTest("antigravity-connect-submit") as HTMLButtonElement;
			assert.equal(submitBtn.textContent, "Continue with Google Antigravity");
			assert.ok(submitBtn.querySelector('svg[width="16"][height="16"]'), "branded Google G SVG icon");
			assert.equal(submitBtn.disabled, true);

			await click(byTest("antigravity-check-again"));
			assert.equal(maybeTest("antigravity-desktop-install-help"), null, "install help disappears once agy meets minimum");
			assert.equal(maybeTest("antigravity-cli-status"), null, "still no CLI diagnostic box when agy meets minimum");
			assert.equal((byTest("antigravity-connect-submit") as HTMLButtonElement).disabled, false);

			const toggle = byTest("antigravity-background-toggle").querySelector<HTMLElement>('[role="switch"]')!;
			assert.equal(toggle.getAttribute("aria-checked"), "true");
			await click(toggle);
			assert.equal(toggle.getAttribute("aria-checked"), "false");

			await click(byTest("antigravity-connect-submit"));
			assert.deepEqual(requests.at(-1), { method: "POST", body: { op: "connect", allowBackgroundUse: false } });
			assert.deepEqual(savedSections, ["keys"]);
			assert.equal(maybeTest("antigravity-connection-dialog"), null);
			assert.equal(byTest("antigravity-account-chip").textContent, "learner@gmail.com");
			assert.equal(byTest("antigravity-connect-action").textContent, "Manage…");
		} finally {
			off();
		}
	});
});

describe("Antigravity server on-demand install, no-browser sign-in, polling, and cancellation", () => {
	it("shows zero technical install clutter on Server not-found and walks installing -> starting -> waiting -> verifying -> done", async () => {
		const timers = makeIntervals();
		const expiresAt = Date.now() + 125_000;
		let step = 0;
		let current = baseStatus({ isServer: true });
		const posts: unknown[] = [];
		const savedSections: string[] = [];
		const off = onSettingsSaved((s) => savedSections.push(s));

		globalThis.fetch = (async (input, init) => {
			assert.equal(String(input), "/api/antigravity");
			const method = init?.method ?? "GET";
			if (method === "GET") {
				if (current.installing || current.login.phase === "installing") {
					step++;
					if (step === 1) {
						current = baseStatus({
							isServer: true,
							installation: { state: "meets-minimum", version: "1.5.29", minimumVersion: "1.5.28" },
							installing: false,
							signedIn: false,
							login: { phase: "starting", attemptId: "att_1", expiresAt: null, openPath: null, error: null },
						});
					}
				} else if (current.login.phase === "starting") {
					current = {
						...current,
						login: { phase: "waiting", attemptId: "att_1", expiresAt, openPath: "/api/antigravity/open?id=1", error: null },
					};
				} else if (current.login.phase === "verifying") {
					current = {
						...current,
						enabled: true,
						signedIn: true,
						account: "learner@gmail.com",
						login: { phase: "done", attemptId: "att_1", expiresAt: null, openPath: null, error: null },
					};
				}
				return Response.json(current);
			}
			const body = JSON.parse(String(init?.body));
			posts.push(body);
			if (body.op === "connect") {
				current = baseStatus({
					isServer: true,
					allowBackgroundUse: body.allowBackgroundUse,
					installing: true,
					login: { phase: "installing", attemptId: null, expiresAt: null, openPath: null, error: null },
				});
			} else if (body.op === "code") {
				current = {
					...current,
					login: { phase: "verifying", attemptId: "att_1", expiresAt, openPath: null, error: null },
				};
			}
			return Response.json(current);
		}) as typeof fetch;

		try {
			await mount(<AntigravityUIProvider><AntigravityConnection /></AntigravityUIProvider>);
			await click(byTest("antigravity-connect-action"));
			assert.equal(byTest("antigravity-notice").textContent, ANTIGRAVITY_SERVER_NOTICE);
			assert.equal(maybeTest("antigravity-cli-status"), null);
			assert.equal(maybeTest("antigravity-desktop-install-help"), null);
			assert.equal(maybeTest("antigravity-server-install-help"), null);
			assert.equal(byTest("antigravity-connect-submit").textContent, "Continue with Google Antigravity");

			await click(byTest("antigravity-connect-submit"));
			assert.deepEqual(posts[0], { op: "connect", allowBackgroundUse: true });
			assert.equal(byTest("antigravity-installing-status").textContent, "Preparing Google Antigravity…");
			assert.equal(timers.active(1500).length, 1);

			await timers.tick(1500);
			assert.match(byTest("antigravity-starting-status").textContent ?? "", /Starting Antigravity sign-in…/);

			await timers.tick(1500);
			assert.ok([...byTest("antigravity-connection-dialog").querySelectorAll('[role="status"]')].some((el) => el.textContent === "Waiting for browser sign-in…"));
			const link = byTest("antigravity-open-link") as HTMLAnchorElement;
			assert.equal(link.getAttribute("href"), "/api/antigravity/open?id=1");
			assert.equal(timers.active(1000).length, 1);
			assert.match(document.querySelector('[role="timer"]')?.textContent ?? "", /\d+:\d{2} left/);
			await click(link);
			assert.match(byTest("antigravity-code-step").textContent ?? "", /Sign-in page opened/);

			const finish = byTest("antigravity-finish") as HTMLButtonElement;
			assert.equal(finish.textContent, "Finish sign-in");
			assert.equal(finish.disabled, true);
			await type(byTest("antigravity-code-input") as HTMLInputElement, "auth-code-123");
			assert.equal(finish.disabled, false);

			await act(async () => {
				byTest("antigravity-code-step").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
			});
			assert.deepEqual(posts[1], { op: "code", attemptId: "att_1", code: "auth-code-123" });
			assert.equal(document.querySelector('[role="timer"]')?.textContent, "Finishing sign-in…");

			await timers.tick(1500);
			assert.deepEqual(savedSections, ["keys"]);
			assert.equal(maybeTest("antigravity-connection-dialog"), null);
			assert.equal(byTest("antigravity-account-chip").textContent, "learner@gmail.com");
			assert.equal(byTest("antigravity-connect-action").textContent, "Manage…");
		} finally {
			off();
		}
	});

	it("cancelling while waiting posts op:cancel and closes without saving", async () => {
		makeIntervals();
		const posts: unknown[] = [];
		let current = baseStatus({
			installation: { state: "meets-minimum", version: "1.5.29", minimumVersion: "1.5.28" },
			signedIn: false,
		});
		globalThis.fetch = (async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(current);
			const body = JSON.parse(String(init?.body));
			posts.push(body);
			if (body.op === "connect") {
				current = { ...current, login: { phase: "waiting", attemptId: "att_2", expiresAt: Date.now() + 60_000, openPath: "/api/antigravity/open?id=2", error: null } };
			} else if (body.op === "cancel") {
				current = { ...current, login: { phase: "idle", attemptId: null, expiresAt: null, openPath: null, error: null } };
			}
			return Response.json(current);
		}) as typeof fetch;

		await mount(<AntigravityUIProvider><AntigravityConnection /></AntigravityUIProvider>);
		await click(byTest("antigravity-connect-action"));
		await click(byTest("antigravity-connect-submit"));
		assert.ok(byTest("antigravity-code-step"));
		await escape();
		assert.deepEqual(posts, [{ op: "connect", allowBackgroundUse: true }, { op: "cancel" }]);
		assert.equal(maybeTest("antigravity-connection-dialog"), null);
	});
});

describe("Antigravity Manage view, background consent, signed-out warning, and Desktop vs Server disconnect", () => {
	for (const isServer of [false, true]) {
		it(`Manage view, account chip/strip, Enable background use helper, and ${isServer ? "server (fallback identity)" : "desktop (email identity)"} disconnect copy`, async () => {
			const accountEmail = isServer ? null : "learner@gmail.com";
			const expectedIdentity = accountEmail ?? "Google Antigravity account";
			let current = baseStatus({
				isServer,
				enabled: true,
				allowBackgroundUse: false,
				installation: { state: "meets-minimum", version: "1.5.29", minimumVersion: "1.5.28" },
				signedIn: true,
				account: accountEmail,
			});
			const posts: unknown[] = [];
			const saved: string[] = [];
			const off = onSettingsSaved((s) => saved.push(s));

			globalThis.fetch = (async (_input, init) => {
				if ((init?.method ?? "GET") === "GET") return Response.json(current);
				const body = JSON.parse(String(init?.body));
				posts.push(body);
				if (body.op === "consent") {
					current = { ...current, allowBackgroundUse: body.allowBackgroundUse };
				} else if (body.op === "disconnect") {
					current = { ...current, enabled: false, signedIn: isServer ? false : true, account: isServer ? null : accountEmail };
				}
				return Response.json(current);
			}) as typeof fetch;

			try {
				await mount(
					<AntigravityUIProvider>
						<AntigravityConnection />
						<AntigravityBackgroundAccess provider="antigravity" />
					</AntigravityUIProvider>,
				);
				assert.equal(byTest("antigravity-account-chip").textContent, expectedIdentity);
				assert.equal(byTest("antigravity-connect-action").textContent, "Manage…");
				const enableBtn = button("Enable background use");
				await click(enableBtn);

				assert.equal(maybeTest("antigravity-cli-status"), null);
				assert.equal(maybeTest("antigravity-connected-status"), null);
				assert.equal(byTest("antigravity-account-strip").textContent, expectedIdentity);
				assert.equal(byTest("antigravity-managed-identity").textContent, expectedIdentity);

				const footer = byTest("antigravity-connection-footer");
				assert.equal(footer.firstElementChild, byTest("antigravity-disconnect"));
				assert.match(byTest("antigravity-disconnect").className, /text-error/);

				const toggle = byTest("antigravity-background-toggle").querySelector<HTMLElement>('[role="switch"]')!;
				assert.equal(toggle.getAttribute("aria-checked"), "false");
				await click(toggle);
				assert.deepEqual(posts[0], { op: "consent", allowBackgroundUse: true });
				assert.deepEqual(saved, ["keys"]);
				assert.equal([...document.querySelectorAll("button")].filter((b) => b.textContent === "Enable background use").length, 0);

				await click(byTest("antigravity-disconnect"));
				const confirmBox = byTest("antigravity-disconnect-confirm");
				assert.ok(confirmBox.textContent?.includes("Disconnect account?"));
				assert.equal(byTest("antigravity-disconnect-identity").textContent, expectedIdentity);
				assert.ok(confirmBox.textContent?.includes(isServer ? ANTIGRAVITY_DISCONNECT_SERVER_COPY : ANTIGRAVITY_DISCONNECT_DESKTOP_COPY));
				assert.equal(byTest("antigravity-confirm-disconnect").textContent, "Disconnect account");

				await escape();
				assert.equal(maybeTest("antigravity-disconnect-confirm"), null);
				assert.ok(byTest("antigravity-connection-dialog"));

				await click(byTest("antigravity-disconnect"));
				await click(byTest("antigravity-confirm-disconnect"));
				assert.deepEqual(posts[1], { op: "disconnect" });
				assert.deepEqual(saved, ["keys", "keys"]);
				assert.equal(maybeTest("antigravity-connection-dialog"), null);
				assert.equal(maybeTest("antigravity-account-chip"), null);
				assert.equal(byTest("antigravity-connect-action").textContent, "Connect");
			} finally {
				off();
			}
		});
	}

	it("shows Sign in again warning in Manage footer when enabled and signedIn === false", async () => {
		const current = baseStatus({
			enabled: true,
			installation: { state: "meets-minimum", version: "1.5.29", minimumVersion: "1.5.28" },
			signedIn: false,
			account: null,
		});
		const posts: unknown[] = [];
		globalThis.fetch = (async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(current);
			const body = JSON.parse(String(init?.body));
			posts.push(body);
			return Response.json({
				...current,
				login: { phase: "waiting", attemptId: "att_reauth", expiresAt: Date.now() + 60_000, openPath: "/api/antigravity/open?id=re", error: null },
			});
		}) as typeof fetch;

		await mount(<AntigravityUIProvider><AntigravityConnection /></AntigravityUIProvider>);
		await click(byTest("antigravity-connect-action"));
		assert.ok(byTest("antigravity-signed-out-warning"));
		assert.ok(byTest("antigravity-connection-footer").contains(byTest("antigravity-sign-in-again")));
		await click(byTest("antigravity-sign-in-again"));
		assert.deepEqual(posts, [{ op: "connect", allowBackgroundUse: true }]);
		assert.ok(byTest("antigravity-code-step"));
	});

	it("keeps dialog open and shows error if Server agy logout fails during disconnect", async () => {
		let current = baseStatus({
			isServer: true,
			enabled: true,
			installation: { state: "meets-minimum", version: "1.5.29", minimumVersion: "1.5.28" },
			signedIn: true,
			account: "learner@gmail.com",
		});
		globalThis.fetch = (async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(current);
			current = {
				...current,
				enabled: false,
				login: {
					phase: "failed",
					attemptId: null,
					expiresAt: null,
					openPath: null,
					error: "Google Antigravity was turned off in LearnHarness, but signing out Antigravity CLI on this server failed. Try again or run agy logout in the container.",
				},
			};
			return Response.json(current);
		}) as typeof fetch;

		await mount(<AntigravityUIProvider><AntigravityConnection /></AntigravityUIProvider>);
		await click(byTest("antigravity-connect-action"));
		await click(byTest("antigravity-disconnect"));
		await click(byTest("antigravity-confirm-disconnect"));
		assert.equal(maybeTest("antigravity-disconnect-confirm"), null);
		assert.ok(byTest("antigravity-connection-dialog"), "dialog remains open to show logout failure");
		assert.match(byTest("antigravity-error").textContent ?? "", /signing out Antigravity CLI on this server failed/);
	});
});

describe("SetupDialog, ModelMenuList, and StatsBar integration", () => {
	it("connecting Google Antigravity inside SetupDialog transitions from Stage 1 to Stage 2 pickers", async () => {
		let antigravityConnected = false;
		const agyModel: ModelCatalogEntry = {
			id: "gemini-3.1-pro",
			name: "Gemini 3.1 Pro",
			provider: "antigravity",
			reasoning: true,
			input: ["text", "image"],
			supportedLevels: ["low", "high"],
			cost: null,
			contextWindow: 1_048_576,
			maxTokens: 65_536,
		};

		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url === "/api/keys") return Response.json({ providers: [], keys: [] });
			if (url === "/api/models") {
				return Response.json({
					providers: antigravityConnected ? [{ id: "antigravity", keyPresent: true }] : [],
					models: antigravityConnected ? [agyModel] : [],
					slots: { strong: null, cheap: null, vision: null },
				});
			}
			if (url === "/api/antigravity") {
				if (init?.method === "POST") {
					antigravityConnected = true;
				}
				return Response.json(baseStatus({
					enabled: antigravityConnected,
					allowBackgroundUse: false,
					installation: { state: "meets-minimum", version: "1.5.29", minimumVersion: "1.5.28" },
					signedIn: true,
					account: "learner@gmail.com",
				}));
			}
			throw new Error(`Unexpected request: ${url}`);
		}) as typeof fetch;

		await mount(
			<ChatGPTUIProvider>
				<AntigravityUIProvider>
					<NativeSubscriptionUIProvider>
						<SetupDialog open onClose={() => {}} onDone={() => {}} />
					</NativeSubscriptionUIProvider>
				</AntigravityUIProvider>
			</ChatGPTUIProvider>,
		);

		assert.ok(byTest("setup-stage-keys"));
		assert.ok(byTest("antigravity-connection"));
		await click(byTest("antigravity-connect-action"));
		await click(byTest("antigravity-connect-submit"));
		assert.ok(byTest("setup-stage-pickers"));
		assert.equal(maybeTest("setup-stage-keys"), null);
	});

	it("keeps Antigravity models sorted alphabetically in the main list and renders Google Antigravity subscription badge, subtitle, and 1M context window", () => {
		const models: ModelCatalogEntry[] = [
			{ id: "sonnet", name: "Claude Sonnet", provider: "claude-code", reasoning: true, input: ["text"], supportedLevels: ["low", "high"], cost: null, contextWindow: null, maxTokens: null },
			{ id: "zeta-model", name: "Zeta", provider: "openai", reasoning: false, input: ["text"], supportedLevels: ["off"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 4096 },
			{ id: "gemini-3.1-pro", name: "Gemini 3.1 Pro", provider: "antigravity", reasoning: true, input: ["text", "image"], supportedLevels: ["low", "high"], cost: null, contextWindow: 1_048_576, maxTokens: 65_536 },
			{ id: "alpha-model", name: "Alpha", provider: "openai", reasoning: false, input: ["text"], supportedLevels: ["off"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 4096 },
		];
		assert.deepEqual(
			[...models].sort(compareModels).map((m) => `${m.provider}:${m.id}`),
			["openai:alpha-model", "antigravity:gemini-3.1-pro", "openai:zeta-model", "claude-code:sonnet"],
		);

		const html = renderToStaticMarkup(
			<ModelMenuList models={models} effectiveId={undefined} effectiveProvider={undefined} onPick={() => {}} />,
		);
		assert.ok(!html.includes("CLI billing") || (html.match(/>CLI billing<\/span>/g) ?? []).length === 1, "only claude-code renders CLI billing");
		const doc = parseHTML(html).document;
		const agyOption = [...doc.querySelectorAll("button")].find((b) => b.textContent?.includes("Gemini 3.1 Pro"));
		assert.ok(agyOption, "Antigravity option should render");
		const spans = [...agyOption!.querySelectorAll("span")];
		const badge = spans.find((s) => s.textContent === "Google Antigravity");
		assert.ok(badge, "Antigravity option should display Google Antigravity subscription badge");
		assert.equal(badge!.getAttribute("title"), "Subscription connection");
		assert.ok(spans.some((s) => s.textContent === "Google Antigravity (subscription) · gemini-3.1-pro"), "Antigravity option should display subscription subtitle");
		assert.ok(spans.some((s) => s.textContent === "1M"), "Antigravity option should display 1M context window");
	});

	it("StatsBar renders Google Antigravity subscription usage (no CLI or Unpriced turns) and 1M catalog window with live cliContextWindow override", async () => {
		const agyId = "antigravity:gemini-3.1-pro";
		const limits = new Map([[agyId, 1_048_576]]);
		assert.equal(contextLimitForModel(agyId, limits, null), 1_048_576);
		assert.equal(contextLimitForModel(agyId, limits, { model: agyId, tokens: 500_000 }), 500_000);
		assert.equal(contextLimitForModel("claude-code:sonnet", limits, null), null);

		const agyModel: ModelCatalogEntry = {
			id: "gemini-3.1-pro",
			name: "Gemini 3.1 Pro",
			provider: "antigravity",
			reasoning: true,
			input: ["text", "image"],
			supportedLevels: ["low", "high"],
			cost: null,
			contextWindow: 1_048_576,
			maxTokens: 65_536,
		};
		const turn: TurnUsage = {
			id: "agy-turn-1",
			messageId: "msg-1",
			at: "2026-12-11T00:00:00Z",
			model: agyId,
			steps: [{ inputTokens: 1200, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }],
		};
		const pricing = sessionCost({ turns: [turn] }, () => null);
		assert.equal(pricing.unpriced, 0);
		assert.equal(pricing.subscription, 1);
		assert.deepEqual(pricing.subscriptionProviders, ["Google Antigravity"]);

		globalThis.fetch = (async (input) => {
			const url = String(input);
			if (url === "/api/models") {
				return Response.json({
					models: [agyModel],
					defaults: { model: { provider: "antigravity", id: "gemini-3.1-pro" } },
					rolePins: {},
					slots: { strong: { model: { provider: "antigravity", id: "gemini-3.1-pro" } }, cheap: null, vision: null },
					providers: [{ id: "antigravity", envVar: "", keyPresent: true }],
				});
			}
			if (url === "/api/settings") {
				return Response.json({
					settings: { models: { strong: { model: { provider: "antigravity", id: "gemini-3.1-pro" } } } },
				});
			}
			throw new Error(`Unexpected request: ${url}`);
		}) as typeof fetch;

		await mount(<StatsBar turns={[turn]} contextTokens={42_000} pricing={pricing} />);
		assert.equal(byTest("stats-cost").textContent, "Google Antigravity");
		assert.equal(byTest("stats-context").textContent, "42k / 1M");

		await click(byTest("stats-summary"));
		const detail = byTest("stats-detail");
		assert.ok(detail.textContent?.includes("Usage"));
		assert.ok(detail.textContent?.includes("Google Antigravity"));
		assert.ok(!detail.textContent?.includes("Unpriced turns"));
		assert.ok(!detail.textContent?.includes("CLI"));

		await rerender(
			<StatsBar
				turns={[turn]}
				contextTokens={42_000}
				cliContextWindow={{ model: agyId, tokens: 500_000 }}
				pricing={pricing}
			/>,
		);
		assert.equal(byTest("stats-context").textContent, "42k / 500k");
		assert.ok(byTest("stats-detail").textContent?.includes("Window reported by Antigravity."));
	});
});
