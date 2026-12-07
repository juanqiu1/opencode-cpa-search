import type { Model } from "@opencode/plugin";

type Cost = Model.Info["cost"];

export const ZERO_COST = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] as unknown as Cost;

export interface CostMatch {
	standard: Cost;
	fast?: Cost;
}

/** The parts of OpenCode's provider records (models.dev templates included) that pricing reads. */
export interface PriceSource {
	readonly provider: { readonly id: string };
	readonly models: ReadonlyMap<string, Pick<Model.Info, "id" | "cost" | "experimental">>;
}

interface Entry extends CostMatch {
	providerID: string;
	modelID: string;
}

const NAMESPACE = /^(openai|anthropic|google(?:-vertex)?|xai|deepseek|mistral|cohere|zhipuai|moonshotai|minimax|meta)[/:.]/i;

const PROVIDER_PREFERENCES: Array<{ pattern: RegExp; providers: string[] }> = [
	{ pattern: /^(?:gpt-|o[134](?:-|$)|chatgpt-|codex-)/, providers: ["openai", "openai-codex", "opencode"] },
	{ pattern: /^claude-/, providers: ["anthropic"] },
	{ pattern: /^(?:gemini-|gemma-)/, providers: ["google", "google-vertex"] },
	{ pattern: /^grok-/, providers: ["xai"] },
	{ pattern: /^deepseek-/, providers: ["deepseek"] },
	{ pattern: /^mistral-/, providers: ["mistral"] },
	{ pattern: /^command-/, providers: ["cohere"] },
	{ pattern: /^glm-/, providers: ["zhipuai"] },
	{ pattern: /^(?:kimi-|moonshot-)/, providers: ["moonshotai"] },
	{ pattern: /^minimax-/, providers: ["minimax"] },
	{ pattern: /^llama-/, providers: ["meta"] },
];

/** CLIProxyAPI model IDs whose billable base model is known. */
const ALIASES: Record<string, string[]> = {
	"gemini-pro-agent": ["gemini-3.1-pro-preview"],
	"gemini-3.1-pro-low": ["gemini-3.1-pro-preview"],
	"gemini-3.6-flash-high": ["gemini-3.6-flash"],
	"gemini-3-flash-agent": ["gemini-3.5-flash"],
	"grok-composer-2.5-fast": ["grok-4.3"],
	"grok-3-mini": ["xai/grok-3-mini"],
};

const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
const strip = (id: string) => id.trim().toLowerCase().replace(NAMESPACE, "");
const normalize = (id: string) => strip(id).replace(/[^a-z0-9]/g, "");

function push(index: Map<string, Entry[]>, key: string, entry: Entry) {
	const entries = index.get(key) ?? [];
	if (!entries.some((other) => other.providerID === entry.providerID && other.modelID === entry.modelID)) entries.push(entry);
	index.set(key, entries);
}

function select(entries: readonly Entry[], modelID: string): Entry | undefined {
	if (entries.length === 0) return undefined;
	const namespace = modelID.trim().toLowerCase().match(NAMESPACE)?.[1] ?? "";
	const family = PROVIDER_PREFERENCES.find(({ pattern }) => pattern.test(strip(modelID)))?.providers ?? [];
	for (const providerID of unique([namespace, ...family])) {
		const match = entries.find((entry) => entry.providerID === providerID);
		if (match) return match;
	}
	const prices = new Set(entries.map(({ standard, fast }) => JSON.stringify({ standard, fast })));
	// An ambiguous reseller price is never picked arbitrarily.
	return entries.length === 1 || prices.size === 1
		? [...entries].sort((a, b) => a.providerID.localeCompare(b.providerID))[0]
		: undefined;
}

/**
 * Prices CLIProxyAPI models from the models.dev data OpenCode already loaded: exact ID first, then without a vendor
 * namespace, then alphanumerics only, preferring the model family's first-party provider. Unknown or ambiguous models
 * cost zero.
 */
export function createPricer(sources: Iterable<PriceSource>, ownProviderID: string): (modelID: string) => CostMatch {
	const exact = new Map<string, Entry[]>();
	const normalized = new Map<string, Entry[]>();
	for (const { provider, models } of sources) {
		if (provider.id === ownProviderID) continue;
		const fast = new Map<string, Cost>();
		for (const model of models.values()) {
			const speed = model.experimental?.speed;
			if (speed?.faster && speed.id === "fast" && model.cost.length) fast.set(speed.base, model.cost);
		}
		for (const model of models.values()) {
			if (model.experimental?.speed || model.cost.length === 0) continue;
			const entry: Entry = { providerID: provider.id, modelID: model.id, standard: model.cost, fast: fast.get(model.id) };
			const raw = model.id.trim().toLowerCase();
			for (const key of unique([raw, strip(raw)])) push(exact, key, entry);
			push(normalized, normalize(raw), entry);
		}
	}
	const find = (modelID: string) => {
		const raw = modelID.trim().toLowerCase();
		for (const key of unique([raw, strip(raw)])) {
			const match = select(exact.get(key) ?? [], modelID);
			if (match) return match;
		}
		return select(normalized.get(normalize(raw)) ?? [], modelID);
	};
	return (modelID) => {
		const raw = modelID.trim().toLowerCase();
		for (const candidate of unique([raw, ...(ALIASES[raw] ?? [])])) {
			const match = find(candidate);
			if (match) return { standard: match.standard, ...(match.fast ? { fast: match.fast } : {}) };
		}
		return { standard: ZERO_COST };
	};
}
