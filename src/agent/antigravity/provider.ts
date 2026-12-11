import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";

import { ANTIGRAVITY_API, ANTIGRAVITY_LABEL, ANTIGRAVITY_PROVIDER } from "./constants.ts";

const SHARED_MODEL_FIELDS = {
	api: ANTIGRAVITY_API,
	provider: ANTIGRAVITY_PROVIDER,
	baseUrl: "",
	input: ["text", "image"],
	// Pi-required placeholders, not prices: the CLI's own auth/routing
	// determines charges. Server pricing and the client catalog report unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: true,
	contextWindow: 1_048_576,
	maxTokens: 65_536,
} satisfies Omit<Model<Api>, "id" | "name" | "thinkingLevelMap">;

const DEFAULT_DISCOVERED_THINKING_MAP = {
	off: null,
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "xhigh",
} as const;

export const RETIRED_ANTIGRAVITY_MODELS: ReadonlySet<string> = new Set([
	"gemini-4-argon",
	"gemini-3.8-flash",
]);

export const ANTIGRAVITY_MODELS: readonly Model<Api>[] = [
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-4-neon",
		name: "Gemini 4 Neon",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh" },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-4-carbon",
		name: "Gemini 4 Carbon",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-4-hydrogen",
		name: "Gemini 4 Hydrogen",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh" },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-3.1-pro",
		name: "Gemini 3.1 Pro",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "high", high: "high", xhigh: "high", max: "high" },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-3.7-flash",
		name: "Gemini 3.7 Flash",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-3.6-flash",
		name: "Gemini 3.6 Flash",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" },
	},
];

const CURATED_IDS = new Set(ANTIGRAVITY_MODELS.map((model) => model.id.toLowerCase()));

export const ANTIGRAVITY_DISCOVERED_MODELS_KEY = Symbol.for("lh.antigravity-discovered-models");
type DiscoveredGlobal = typeof globalThis & {
	[ANTIGRAVITY_DISCOVERED_MODELS_KEY]?: Map<string, Model<Api>>;
};

function discoveredMap(): Map<string, Model<Api>> {
	const g = globalThis as DiscoveredGlobal;
	return g[ANTIGRAVITY_DISCOVERED_MODELS_KEY] ??= new Map<string, Model<Api>>();
}

/** Record any newly advertised `gemini-*` models from `agy` `session/new` configOptions. */
export function recordDiscoveredAntigravityModels(options: readonly { value: string; name: string }[]): void {
	const map = discoveredMap();
	for (const option of options) {
		const id = typeof option.value === "string" ? option.value.trim() : "";
		if (!id) continue;
		const lower = id.toLowerCase();
		if (!lower.startsWith("gemini-")) continue;
		if (CURATED_IDS.has(lower) || RETIRED_ANTIGRAVITY_MODELS.has(lower)) continue;
		const displayName = typeof option.name === "string" && option.name.trim() ? option.name.trim() : id;
		map.set(id, {
			...SHARED_MODEL_FIELDS,
			id,
			name: displayName,
			thinkingLevelMap: { ...DEFAULT_DISCOVERED_THINKING_MAP },
		});
	}
}

export function getAntigravityModels(): readonly Model<Api>[] {
	const extra = [...discoveredMap().values()];
	return extra.length > 0 ? [...ANTIGRAVITY_MODELS, ...extra] : ANTIGRAVITY_MODELS;
}

export function createAntigravityProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	const base = createProvider({
		id: ANTIGRAVITY_PROVIDER,
		name: ANTIGRAVITY_LABEL,
		auth: { apiKey: { name: "Google Antigravity CLI", resolve: async () => ({ auth: {}, source: "agy CLI" }) } },
		models: ANTIGRAVITY_MODELS,
		api: { stream: streamSimple, streamSimple },
	});
	return {
		...base,
		getModels: () => getAntigravityModels(),
		getAllModels: () => getAntigravityModels(),
	};
}
