"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
	ANTIGRAVITY_LABEL,
	ANTIGRAVITY_MINIMUM_VERSION,
	ANTIGRAVITY_PROVIDER,
	type AntigravityConnectionStatus,
} from "@/src/core";
import { Button } from "@/components/ui/button";
import { notifySettingsSaved } from "@/components/settings-signal";
import type { CloseOutcome } from "@/components/interaction-layers";
import { ConnectionDialog, ConnectionFooter, ConnectionRow } from "./connection-controls";
import { Toggle } from "./controls";

const PATH = "/api/antigravity";
const GET_HEADERS = { "x-learnharness-antigravity": "1" };
const POST_HEADERS = { "Content-Type": "application/json", "x-learnharness-antigravity": "1" };
const CONTROL_ERROR = "The Google Antigravity connection could not be changed. Try again.";
const NETWORK_ERROR = "The server couldn't be reached. Check your connection and try again.";

export const ANTIGRAVITY_BACKGROUND_HINT = "Background work counts toward your Google Antigravity plan usage.";
export const ANTIGRAVITY_DESKTOP_NOTICE = "LearnHarness connects to your Google Antigravity account through the local Antigravity CLI on this device. When this connection is used, relevant conversation context, learning material, and tool results are sent directly to Google. Google Antigravity plan limits apply; any additional quota or credits are authorized and managed in Google Antigravity, not LearnHarness.";
export const ANTIGRAVITY_SERVER_NOTICE = "LearnHarness stores your Google Antigravity sign-in in your isolated account container on this LearnHarness server. When this connection is used, relevant conversation context, learning material, and tool results are sent directly to Google. Google Antigravity plan limits apply; any additional quota or credits are authorized and managed in Google Antigravity, not LearnHarness.";
export const ANTIGRAVITY_DISCONNECT_DESKTOP_COPY = "This turns off Google Antigravity in LearnHarness on this device without signing out your local Antigravity app or CLI.";
export const ANTIGRAVITY_DISCONNECT_SERVER_COPY = "This removes the saved Google Antigravity account and signs out Antigravity CLI on this server container.";

const INSTALLATION_STATES = new Set(["not-found", "meets-minimum", "update-required", "version-unchecked"]);
const LOGIN_PHASES = new Set(["idle", "installing", "starting", "waiting", "verifying", "done", "failed"]);

function isAntigravityConnectionStatus(value: unknown): value is AntigravityConnectionStatus {
	if (!value || typeof value !== "object") return false;
	const s = value as AntigravityConnectionStatus;
	if (typeof s.isServer !== "boolean" || typeof s.enabled !== "boolean" || typeof s.allowBackgroundUse !== "boolean" || typeof s.installing !== "boolean") return false;
	if (s.signedIn !== null && typeof s.signedIn !== "boolean") return false;
	if (s.account !== null && typeof s.account !== "string") return false;
	if (!s.installation || typeof s.installation !== "object") return false;
	if (!INSTALLATION_STATES.has(s.installation.state)) return false;
	if (s.installation.version !== null && typeof s.installation.version !== "string") return false;
	if (typeof s.installation.minimumVersion !== "string") return false;
	if (!s.login || typeof s.login !== "object") return false;
	if (!LOGIN_PHASES.has(s.login.phase)) return false;
	if (s.login.attemptId !== null && typeof s.login.attemptId !== "string") return false;
	if (s.login.expiresAt !== null && typeof s.login.expiresAt !== "number") return false;
	if (s.login.openPath !== null && typeof s.login.openPath !== "string") return false;
	if (s.login.error !== null && typeof s.login.error !== "string") return false;
	return true;
}

export function isAntigravityActive(status: AntigravityConnectionStatus | null): boolean {
	if (!status) return false;
	return status.installing
		|| status.login.phase === "installing"
		|| status.login.phase === "starting"
		|| status.login.phase === "waiting"
		|| status.login.phase === "verifying";
}

export function isAntigravityConnected(status: AntigravityConnectionStatus | null): boolean {
	return status !== null && status.enabled && status.installation.state === "meets-minimum";
}

function formatTimeLeft(ms: number): string {
	const s = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type AntigravityMutation =
	| { op: "connect"; allowBackgroundUse: boolean }
	| { op: "code"; attemptId: string; code: string }
	| { op: "cancel" }
	| { op: "consent"; allowBackgroundUse: boolean }
	| { op: "disconnect" };

interface AntigravityContextValue {
	status: AntigravityConnectionStatus | null;
	isConnected: boolean;
	busy: boolean;
	inlineError: string | null;
	ensureLoaded: (force?: boolean) => Promise<AntigravityConnectionStatus | null>;
	openDialog: () => void;
}

const Context = createContext<AntigravityContextValue | null>(null);

export function AntigravityUIProvider({ children }: { children: React.ReactNode }) {
	const [status, setStatus] = useState<AntigravityConnectionStatus | null>(null);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [confirm, setConfirm] = useState(false);
	const [draftBackground, setDraftBackground] = useState(true);
	const [code, setCode] = useState("");
	const [opened, setOpened] = useState(false);
	const [checking, setChecking] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [now, setNow] = useState(() => Date.now());

	const mounted = useRef(true);
	const statusRef = useRef<AntigravityConnectionStatus | null>(null);
	const inflightLoad = useRef<Promise<AntigravityConnectionStatus | null> | null>(null);
	const sequence = useRef(0);
	const dialogOpenRef = useRef(false);
	const wasActiveRef = useRef(false);
	const busyRef = useRef(false);

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			sequence.current++;
		};
	}, []);

	const closeDialogImmediately = useCallback(() => {
		dialogOpenRef.current = false;
		wasActiveRef.current = false;
		setDialogOpen(false);
		setConfirm(false);
		setError(null);
		setCode("");
		setOpened(false);
	}, []);

	const applyStatus = useCallback((next: AntigravityConnectionStatus, options?: { fromMutation?: boolean }) => {
		const prev = statusRef.current;
		statusRef.current = next;
		setStatus(next);
		if (prev === null) {
			setDraftBackground(next.allowBackgroundUse);
		}
		if (isAntigravityActive(next)) {
			if (dialogOpenRef.current) wasActiveRef.current = true;
		}
		const completedActiveLogin = dialogOpenRef.current && wasActiveRef.current && next.enabled && next.login.phase === "done";
		const changedAvailability = prev !== null && (prev.enabled !== next.enabled || prev.allowBackgroundUse !== next.allowBackgroundUse);
		if (changedAvailability || completedActiveLogin || (options?.fromMutation && prev === null && next.enabled)) {
			notifySettingsSaved("keys");
		}
		if (completedActiveLogin) {
			closeDialogImmediately();
		} else if (next.login.phase === "failed") {
			wasActiveRef.current = false;
		}
	}, [closeDialogImmediately]);

	const loadStatus = useCallback(async (force = false, silent = false): Promise<AntigravityConnectionStatus | null> => {
		if (!force && statusRef.current) return statusRef.current;
		if (inflightLoad.current) return inflightLoad.current;
		const ticket = ++sequence.current;
		let settled = false;
		let task: Promise<AntigravityConnectionStatus | null> | null = null;
		task = (async () => {
			try {
				const res = await fetch(PATH, {
					method: "GET",
					cache: "no-store",
					credentials: "same-origin",
					headers: GET_HEADERS,
				});
				if (!res.ok) throw new Error(String(res.status));
				const body: unknown = await res.json();
				if (!isAntigravityConnectionStatus(body)) throw new Error("invalid status");
				if (!mounted.current || ticket !== sequence.current) return statusRef.current;
				applyStatus(body);
				if (!silent) setError(null);
				return body;
			} catch {
				if (mounted.current && ticket === sequence.current && !silent) {
					setError((prev) => prev ?? "Could not check Google Antigravity status.");
				}
				return null;
			} finally {
				settled = true;
				if (task && inflightLoad.current === task) inflightLoad.current = null;
			}
		})();
		if (!settled) inflightLoad.current = task;
		return task;
	}, [applyStatus]);

	const checkAgain = useCallback(async () => {
		if (checking || busyRef.current) return;
		setChecking(true);
		setError(null);
		try {
			await loadStatus(true, false);
		} finally {
			if (mounted.current) setChecking(false);
		}
	}, [checking, loadStatus]);

	const mutate = useCallback(async (payload: AntigravityMutation) => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setError(null);
		const ticket = ++sequence.current;
		try {
			const res = await fetch(PATH, {
				method: "POST",
				cache: "no-store",
				credentials: "same-origin",
				headers: POST_HEADERS,
				body: JSON.stringify(payload),
			});
			const reply = await res.json().catch(() => null) as Record<string, unknown> | null;
			if (!mounted.current || ticket !== sequence.current) return;
			if (!res.ok) {
				setError(typeof reply?.error === "string" ? reply.error : CONTROL_ERROR);
				return;
			}
			const candidate = reply && typeof reply === "object" && "status" in reply ? reply.status : reply;
			let next: AntigravityConnectionStatus | null = null;
			if (isAntigravityConnectionStatus(candidate)) {
				next = candidate;
				applyStatus(next, { fromMutation: true });
			} else {
				next = await loadStatus(true, false);
			}
			if (!mounted.current || ticket !== sequence.current || !next) return;
			if (payload.op === "connect") {
				if (isAntigravityActive(next)) {
					wasActiveRef.current = true;
				} else if (next.enabled && next.installation.state === "meets-minimum" && next.signedIn !== false) {
					closeDialogImmediately();
				} else if (next.login.phase === "failed" && next.login.error) {
					setError(next.login.error);
				}
			} else if (payload.op === "code") {
				if (next.enabled && next.login.phase === "done") {
					closeDialogImmediately();
				} else if (next.login.phase === "failed" && next.login.error) {
					setError(next.login.error);
				}
			} else if (payload.op === "cancel") {
				closeDialogImmediately();
			} else if (payload.op === "disconnect") {
				if (next.login.phase === "failed" && next.login.error) {
					setConfirm(false);
					setError(next.login.error);
				} else {
					closeDialogImmediately();
				}
			}
		} catch {
			if (mounted.current && ticket === sequence.current) setError(NETWORK_ERROR);
		} finally {
			busyRef.current = false;
			if (mounted.current) setBusy(false);
		}
	}, [applyStatus, closeDialogImmediately, loadStatus]);

	const openDialog = useCallback(() => {
		if (busyRef.current) return;
		const current = statusRef.current;
		setError(null);
		setConfirm(false);
		setCode("");
		setOpened(false);
		setDraftBackground(current?.allowBackgroundUse ?? true);
		wasActiveRef.current = isAntigravityActive(current);
		dialogOpenRef.current = true;
		setDialogOpen(true);
		void loadStatus(false, false);
	}, [loadStatus]);

	const active = isAntigravityActive(status);
	const phase = status?.login.phase ?? "idle";
	const attemptId = status?.login.attemptId ?? null;
	const connected = isAntigravityConnected(status);

	// Poll status every 1500ms while installing or authenticating inside the open dialog.
	useEffect(() => {
		if (!dialogOpen || !active) return;
		const poll = setInterval(() => {
			void loadStatus(true, true);
		}, 1500);
		return () => clearInterval(poll);
	}, [dialogOpen, active, loadStatus]);

	// Tick 1s countdown timer while waiting on user authorization.
	useEffect(() => {
		if (!dialogOpen || phase !== "waiting") return;
		setNow(Date.now());
		const tick = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(tick);
	}, [dialogOpen, phase]);

	// Reset pasted code / opened link state when starting a new attempt.
	useEffect(() => {
		setCode("");
		setOpened(false);
	}, [attemptId]);

	function close(): CloseOutcome {
		if (busyRef.current || phase === "verifying") return "blocked";
		if (confirm) {
			setConfirm(false);
			setError(null);
			return "handled-without-close";
		}
		if (phase === "starting" || phase === "waiting") {
			void mutate({ op: "cancel" });
			return "pending";
		}
		closeDialogImmediately();
		return "closed";
	}

	const isInstalling = Boolean(status && (status.installing || phase === "installing"));
	const isWaitingOrVerifying = phase === "waiting" || phase === "verifying";
	const shownError = error ?? (phase === "failed" ? status?.login.error ?? null : null);
	const canConnect = Boolean(
		status
		&& !active
		&& (status.installation.state === "meets-minimum" || (status.isServer && status.installation.state === "not-found")),
	);

	return (
		<Context.Provider
			value={{
				status,
				isConnected: connected,
				busy,
				inlineError: dialogOpen ? null : error,
				ensureLoaded: loadStatus,
				openDialog,
			}}
		>
			{children}
			{dialogOpen && (
				<ConnectionDialog
					key={`${connected ? "manage" : "connect"}:${confirm}`}
					label="Google Antigravity connection"
					testid="antigravity-connection-dialog"
					backdropTestid="antigravity-dialog-backdrop"
					busy={busy || phase === "verifying"}
					onClose={close}
				>
					<h2 className="text-sm font-semibold text-foreground">{ANTIGRAVITY_LABEL}</h2>

					{confirm && status ? (
						<div data-testid="antigravity-disconnect-confirm">
							<p className="mt-3 text-sm font-semibold text-error">Disconnect account?</p>
							<p className="mt-3 text-xs text-foreground" data-testid="antigravity-disconnect-identity">
								{status.account || "Google Antigravity account"}
							</p>
							<p className="mt-3 text-xs text-muted-foreground">
								{status.isServer ? ANTIGRAVITY_DISCONNECT_SERVER_COPY : ANTIGRAVITY_DISCONNECT_DESKTOP_COPY}
							</p>
							{shownError && <p role="alert" className="mt-3 text-xs text-error" data-testid="antigravity-error">{shownError}</p>}
							<div className="mt-4 flex items-center justify-end gap-2">
								<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={close}>
									Cancel
								</Button>
								<Button
									type="button"
									variant="destructive"
									size="sm"
									disabled={busy}
									data-testid="antigravity-confirm-disconnect"
									onClick={() => void mutate({ op: "disconnect" })}
								>
									Disconnect account
								</Button>
							</div>
						</div>
					) : (
						<>
							{!connected && (
								<p className="mt-3 text-xs leading-relaxed text-muted-foreground" data-testid="antigravity-notice">
									{status?.isServer ? ANTIGRAVITY_SERVER_NOTICE : ANTIGRAVITY_DESKTOP_NOTICE}
								</p>
							)}

							<div className="mt-4 flex items-center gap-3 text-xs text-foreground" data-testid="antigravity-background-toggle">
								<Toggle
									label="Allow background use"
									checked={connected && status ? status.allowBackgroundUse : draftBackground}
									disabled={!status || busy || active}
									onChange={(next) => {
										if (connected) {
											void mutate({ op: "consent", allowBackgroundUse: next });
										} else {
											setDraftBackground(next);
										}
									}}
								/>
								<span>
									Allow background use
									<span className="mt-1 block leading-relaxed text-muted-foreground">{ANTIGRAVITY_BACKGROUND_HINT}</span>
								</span>
							</div>

							<div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
								<a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer" className="underline underline-offset-2">
									Google privacy
								</a>
								<a href="https://antigravity.google/" target="_blank" rel="noreferrer" className="underline underline-offset-2">
									Antigravity
								</a>
							</div>

							{status && !active && !status.isServer && status.installation.state === "not-found" && (
								<div className="mt-3 space-y-2 rounded-sm border border-border p-3 text-xs leading-relaxed text-muted-foreground" data-testid="antigravity-desktop-install-help">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<p>Install Antigravity CLI (v{status.installation.minimumVersion || ANTIGRAVITY_MINIMUM_VERSION}+), then check again:</p>
										<Button
											type="button"
											size="xs"
											variant="outline"
											className="cursor-pointer disabled:cursor-not-allowed"
											disabled={checking || busy}
											onClick={() => void checkAgain()}
											data-testid="antigravity-check-again"
										>
											{checking ? "Checking…" : "Check again"}
										</Button>
									</div>
									<code className="block max-w-full overflow-x-auto rounded-sm bg-muted px-2 py-1 font-mono text-[11px] text-foreground select-all">
										irm https://antigravity.google/cli/install.ps1 | iex
									</code>
									<p>
										macOS / Linux: <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground break-all select-all">curl -fsSL https://antigravity.google/cli/install.sh | bash</code>{" "}
										<a href="https://antigravity.google/docs/getting-started" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
											Setup ↗
										</a>
									</p>
								</div>
							)}

							{status && !active && status.installation.state === "update-required" && (
								<div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border p-3 text-xs leading-relaxed text-muted-foreground" data-testid="antigravity-update-help">
									<p>
										Requires <code className="font-mono">agy</code> v{status.installation.minimumVersion}+. Run <code className="font-mono">agy update</code> and check again.{" "}
										<a href="https://antigravity.google/docs/getting-started" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
											Setup ↗
										</a>
									</p>
									<Button
										type="button"
										size="xs"
										variant="outline"
										className="cursor-pointer disabled:cursor-not-allowed"
										disabled={checking || busy}
										onClick={() => void checkAgain()}
										data-testid="antigravity-check-again"
									>
										{checking ? "Checking…" : "Check again"}
									</Button>
								</div>
							)}

							{isInstalling && (
								<p role="status" className="mt-3 text-xs text-muted-foreground" data-testid="antigravity-installing-status">
									Preparing Google Antigravity…
								</p>
							)}

							{!isInstalling && phase === "starting" && (
								<p role="status" className="mt-3 text-xs text-muted-foreground" data-testid="antigravity-starting-status">
									Starting Antigravity sign-in…
								</p>
							)}

							{!isInstalling && isWaitingOrVerifying && status && (
								<>
									<p role="status" className="mt-3 text-xs text-muted-foreground">Waiting for browser sign-in…</p>
									<form
										className="mt-3 flex flex-col gap-2 rounded-sm border border-border p-3"
										data-testid="antigravity-code-step"
										onSubmit={(event) => {
											event.preventDefault();
											if (status.login.attemptId) {
												void mutate({ op: "code", attemptId: status.login.attemptId, code });
											}
										}}
									>
										<p className="text-xs text-foreground">
											1.{" "}
											{status.login.openPath ? (
												<>
													<a
														href={status.login.openPath}
														target="_blank"
														rel="noreferrer"
														onClick={() => setOpened(true)}
														className="underline underline-offset-2"
														data-testid="antigravity-open-link"
													>
														Open Google sign-in ↗
													</a>
													{opened && <span className="ml-2 text-muted-foreground">Sign-in page opened</span>}
												</>
											) : (
												<span className="text-muted-foreground">
													{opened ? "Sign-in page opened." : "Sign-in page already opened."} Closed it by mistake? Cancel and start again.
												</span>
											)}
										</p>
										<label htmlFor="antigravity-code-input" className="text-xs text-foreground">
											2. After you authorize, paste the code Google shows you:
										</label>
										<input
											id="antigravity-code-input"
											type="text"
											data-testid="antigravity-code-input"
											value={code}
											onChange={(event) => setCode(event.target.value)}
											autoComplete="off"
											spellCheck={false}
											disabled={busy || phase === "verifying"}
											className="w-full min-w-0 rounded-sm border border-input bg-background px-2.5 py-1.5 font-ui text-xs text-foreground"
										/>
										<div className="flex flex-wrap items-center gap-3">
											<Button
												type="submit"
												size="sm"
												variant="outline"
												disabled={busy || phase === "verifying" || !code.trim() || !status.login.attemptId}
												data-testid="antigravity-finish"
											>
												Finish sign-in
											</Button>
											<Button
												type="button"
												size="sm"
												variant="ghost"
												disabled={busy || phase === "verifying"}
												onClick={() => void mutate({ op: "cancel" })}
											>
												Cancel
											</Button>
											<span role="timer" className="font-ui text-xs tabular-nums text-muted-foreground">
												{phase === "verifying"
													? "Finishing sign-in…"
													: status.login.expiresAt
														? `${formatTimeLeft(status.login.expiresAt - now)} left`
														: ""}
											</span>
										</div>
									</form>
								</>
							)}

							{shownError && (
								<p role="alert" className="mt-3 text-xs text-error" data-testid="antigravity-error">
									{shownError}
								</p>
							)}

							{status && connected && !active && (
								<>
									{status.signedIn === false && (
										<p role="status" className="mt-3 text-xs text-error" data-testid="antigravity-signed-out-warning">
											Google Antigravity is not signed in. Sign in again to use Gemini models.
										</p>
									)}
									<div className="mt-4 flex flex-wrap items-center justify-between gap-3" data-testid="antigravity-account-strip">
										<div data-testid="antigravity-managed-identity" className="flex min-w-0 items-center gap-2 text-xs text-foreground">
											<span className="break-all">{status.account || "Google Antigravity account"}</span>
										</div>
									</div>
								</>
							)}

							{!isWaitingOrVerifying && (
								<ConnectionFooter
									testid="antigravity-connection-footer"
									leading={!active && Boolean(connected || status?.enabled) && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											className="cursor-pointer text-error hover:bg-error/10 hover:text-error"
											data-testid="antigravity-disconnect"
											disabled={busy}
											onClick={() => { setError(null); setConfirm(true); }}
										>
											Disconnect
										</Button>
									)}
								>
									{connected && !active && status?.signedIn === false && (
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={busy}
											data-testid="antigravity-sign-in-again"
											onClick={() => void mutate({ op: "connect", allowBackgroundUse: status.allowBackgroundUse })}
										>
											Sign in again
										</Button>
									)}
									<Button
										type="button"
										variant={connected && !active ? "outline" : "ghost"}
										size="sm"
										disabled={busy}
										onClick={close}
									>
										{connected && !active ? "Close" : isInstalling ? "Close" : "Cancel"}
									</Button>
									{!connected && !active && (
										<ContinueButton
											disabled={!status || busy || !canConnect}
											onClick={() => void mutate({ op: "connect", allowBackgroundUse: draftBackground })}
										/>
									)}
								</ConnectionFooter>
							)}
						</>
					)}
				</ConnectionDialog>
			)}
		</Context.Provider>
	);
}

function ContinueButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			data-testid="antigravity-connect-submit"
			onClick={onClick}
			disabled={disabled}
			className="cursor-pointer disabled:cursor-not-allowed"
		>
			<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
				<path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
				<path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
				<path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
				<path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
			</svg>
			Continue with Google Antigravity
		</Button>
	);
}

export function AntigravityConnection({ labelClassName }: { setup?: boolean; labelClassName?: string } = {}) {
	const ui = useContext(Context);
	const ensureLoaded = ui?.ensureLoaded;
	useEffect(() => {
		if (ensureLoaded) void ensureLoaded(true);
	}, [ensureLoaded]);
	if (!ui) return null;
	return (
		<div className="flex flex-col gap-2" data-testid="antigravity-connection">
			<ConnectionRow
				label={ANTIGRAVITY_LABEL}
				labelClassName={labelClassName}
				action={ui.isConnected ? "Manage…" : "Connect"}
				actionTestid="antigravity-connect-action"
				disabled={ui.busy}
				onAction={ui.openDialog}
			>
				{ui.isConnected && (
					<span
						data-testid="antigravity-account-chip"
						className="min-w-0 max-w-56 truncate rounded-sm border border-border bg-background px-2 py-1 text-xs text-foreground"
					>
						{ui.status?.account || "Google Antigravity account"}
					</span>
				)}
			</ConnectionRow>
			{ui.inlineError && <p role="alert" className="text-xs text-error">{ui.inlineError}</p>}
		</div>
	);
}

export function AntigravityBackgroundAccess({ provider }: { provider: string | undefined }) {
	const ui = useContext(Context);
	const ensureLoaded = ui?.ensureLoaded;
	useEffect(() => {
		if (provider === ANTIGRAVITY_PROVIDER && ensureLoaded) void ensureLoaded(false);
	}, [provider, ensureLoaded]);
	if (!ui || provider !== ANTIGRAVITY_PROVIDER || !ui.isConnected || ui.status?.allowBackgroundUse !== false) return null;
	return (
		<Button
			type="button"
			size="xs"
			variant="ghost"
			className="cursor-pointer"
			disabled={ui.busy}
			onClick={ui.openDialog}
		>
			Enable background use
		</Button>
	);
}
