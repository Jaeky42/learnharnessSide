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
	xhigh: null,
	max: null,
} as const;

export const RETIRED_ANTIGRAVITY_MODELS: ReadonlySet<string> = new Set([
	"gemini-4-argon",
	"gemini-3.8-flash",
]);

/**
 * Curated Gemini models and their exact `agy acp` `thought_level` options
 * (verified against `agy` v1.5.29 `session/set_config_option`):
 *   - gemini-4-neon:     low, medium, high, xhigh
 *   - gemini-4-carbon:   low, medium, high
 *   - gemini-4-hydrogen: low, medium, high, xhigh
 *   - gemini-3.1-pro:    low, high
 *   - gemini-3.7-flash:  low, medium, high
 *   - gemini-3.6-flash:  low, medium, high
 *
 * NOTE: `getSupportedThinkingLevels(model)` in `@earendil-works/pi-ai` treats
 * every non-null entry in `thinkingLevelMap` as a selectable UI effort level;
 * unsupported levels MUST be `null` (clamping uses `clampThinkingLevel`).
 */
export const ANTIGRAVITY_MODELS: readonly Model<Api>[] = [
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-4-neon",
		name: "Gemini 4 Neon",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-4-carbon",
		name: "Gemini 4 Carbon",
		maxTokens: 32_768,
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-4-hydrogen",
		name: "Gemini 4 Hydrogen",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-3.1-pro",
		name: "Gemini 3.1 Pro",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-3.7-flash",
		name: "Gemini 3.7 Flash",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
	},
	{
		...SHARED_MODEL_FIELDS,
		id: "gemini-3.6-flash",
		name: "Gemini 3.6 Flash",
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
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
		const existing = map.get(id);
		const displayName = typeof option.name === "string" && option.name.trim() ? option.name.trim() : existing?.name ?? id;
		map.set(id, {
			...SHARED_MODEL_FIELDS,
			...(existing ? { reasoning: existing.reasoning, thinkingLevelMap: existing.thinkingLevelMap } : { thinkingLevelMap: { ...DEFAULT_DISCOVERED_THINKING_MAP } }),
			id,
			name: displayName,
		});
	}
}

/** Sync a dynamically discovered model's `thinkingLevelMap` with the live `thought_level` options returned by `agy acp`. */
export function recordDiscoveredAntigravityThinkingLevels(modelId: string, advertisedValues: readonly string[]): void {
	const map = discoveredMap();
	const existing = map.get(modelId);
	if (!existing) return;
	const set = new Set(advertisedValues.map((v) => v.trim().toLowerCase()).filter(Boolean));
	const nextMap = {
		off: null,
		minimal: set.has("minimal") ? "minimal" : null,
		low: set.has("low") ? "low" : null,
		medium: set.has("medium") ? "medium" : null,
		high: set.has("high") ? "high" : null,
		xhigh: set.has("xhigh") ? "xhigh" : null,
		max: set.has("max") ? "max" : null,
	};
	const hasAdjustable = Object.values(nextMap).some((v) => v !== null);
	map.set(modelId, {
		...existing,
		reasoning: hasAdjustable,
		thinkingLevelMap: nextMap,
	});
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
