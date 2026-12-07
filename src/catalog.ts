import type { Model } from "@opencode/plugin";
import { type CostMatch, ZERO_COST } from "./pricing.ts";

export const DEFAULT_ROOT_URL = "http://127.0.0.1:8317";
/** CLIProxyAPI returns its full Codex-style catalog (reasoning levels, service tiers) for this client version. */
const CLIENT_VERSION = "pi";
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
/** Models missing from a fresh catalog stay registered this long, so a brief upstream outage does not drop them. */
export const STALE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const OPENAI_RESPONSES = "@opencode/ai/providers/openai/responses";
const OPENAI_DECISIONS = "@opencode/ai/providers/openai-compatible/decisions";

export interface CatalogModel {
	slug?: string;
	id?: string;
	display_name?: string;
	name?: string;
	context_window?: number;
	max_context_window?: number;
	max_tokens?: number;
	max_output_tokens?: number;
	max_completion_tokens?: number;
	input_modalities?: unknown[];
	supported_reasoning_levels?: Array<string | { effort?: string }>;
	supports_reasoning_effort_updates?: boolean;
	supports_decisions?: boolean;
	visibility?: string;
	service_tiers?: unknown[];
}

/** A catalog entry as cached, with when it was last seen and, once missing upstream, since when. */
export interface CachedCatalogModel extends CatalogModel {
	lastSeenAt: number;
	staleSince?: number;
}

export interface Endpoints {
	/** The server root, such as `http://127.0.0.1:8317`. */
	root: string;
	/** OpenAI-compatible API base used for inference and web search. */
	apiBaseURL: string;
	modelsURL: string;
}

/** Accepts `host:port`, the root URL, or a URL ending in `/v1`, `/backend-api` or `/backend-api/codex`. */
export function resolveEndpoints(input: string): Endpoints {
	let raw = input.trim();
	if (!raw) throw new Error("CLIProxyAPI baseURL is empty");
	if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
	const url = new URL(raw);
	const path = url.pathname.replace(/\/+$/, "").replace(/\/(?:v1|backend-api(?:\/codex)?)$/, "");
	const root = `${url.origin}${path}`;
	return {
		root,
		apiBaseURL: `${root}/v1`,
		modelsURL: `${root}/v1/models?client_version=${CLIENT_VERSION}`,
	};
}

export class CatalogHttpError extends Error {
	readonly status: number;
	constructor(status: number, body: string) {
		super(`CLIProxyAPI models request failed: HTTP ${status}${body ? ` ${body.slice(0, 200)}` : ""}`);
		this.name = "CatalogHttpError";
		this.status = status;
	}
}

export async function fetchCatalog(
	modelsURL: string,
	apiKey: string | undefined,
	options: { signal?: AbortSignal; timeoutMs?: number; fetchFn?: typeof fetch } = {},
): Promise<CatalogModel[]> {
	const { fetchFn = fetch, timeoutMs = 60_000 } = options;
	const timeout = AbortSignal.timeout(timeoutMs);
	const response = await fetchFn(modelsURL, {
		headers: { accept: "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
		signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
	});
	if (!response.ok) throw new CatalogHttpError(response.status, await response.text().catch(() => ""));
	const payload: unknown = await response.json().catch(() => undefined);
	if (Array.isArray(payload)) return payload;
	if (payload && typeof payload === "object") {
		const { models, data } = payload as { models?: unknown; data?: unknown };
		if (Array.isArray(models)) return models;
		if (Array.isArray(data)) return data;
	}
	return [];
}

export function catalogModelID(model: CatalogModel): string {
	return (model.slug ?? model.id ?? "").trim();
}

/**
 * Keeps models a fresh catalog no longer lists, marked stale, until `ttlMs` after they went missing, so a transient
 * upstream error that hides some models does not drop them from OpenCode.
 */
export function mergeCatalog(
	previous: readonly CachedCatalogModel[],
	fresh: readonly CatalogModel[],
	now: number,
	ttlMs = STALE_TTL_MS,
): CachedCatalogModel[] {
	const seen = new Set<string>();
	const merged: CachedCatalogModel[] = [];
	for (const model of fresh) {
		const id = catalogModelID(model);
		if (!id || seen.has(id)) continue;
		seen.add(id);
		merged.push({ ...model, lastSeenAt: now });
	}
	for (const model of previous) {
		const id = catalogModelID(model);
		if (!id || seen.has(id)) continue;
		const staleSince = model.staleSince ?? now;
		if (now - staleSince >= ttlMs) continue;
		seen.add(id);
		merged.push({ ...model, staleSince });
	}
	return merged;
}

export function reasoningEfforts(model: CatalogModel): string[] {
	const efforts: string[] = [];
	for (const entry of model.supported_reasoning_levels ?? []) {
		const effort = (typeof entry === "string" ? entry : entry?.effort ?? "").trim().toLowerCase();
		if (effort && !efforts.includes(effort)) efforts.push(effort);
	}
	return efforts;
}

export function inputModalities(model: CatalogModel): string[] {
	const input = ["text"];
	for (const modality of model.input_modalities ?? []) {
		const value = String(modality).trim().toLowerCase();
		if (value === "image" && !input.includes(value)) input.push(value);
	}
	return input;
}

const positive = (...values: unknown[]) =>
	values.find((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);

/** OpenCode speeds offered for a model whose catalog entry lists any service tier. */
const SPEEDS = [
	{ id: "fast", serviceTier: "priority" },
	{ id: "ultrafast", serviceTier: "ultrafast" },
] as const;

/**
 * Maps one catalog entry to OpenCode models: the model itself plus, when it lists service tiers, a "fast" and an
 * "ultrafast" speed of it that send `service_tier`. Returns none for hidden or unnamed entries.
 */
export function toModels(
	providerID: string,
	model: CatalogModel,
	cost: (modelID: string) => CostMatch = () => ({ standard: ZERO_COST }),
): Model.Info[] {
	const id = catalogModelID(model);
	const decision = model.supports_decisions === true;
	if (!id || (!decision && String(model.visibility ?? "").toLowerCase() === "hide")) return [];

	const efforts = reasoningEfforts(model);
	const prices = cost(id);
	const base = {
		id,
		modelID: id,
		providerID,
		name: (model.display_name ?? model.name ?? id).trim() || id,
		type: decision ? "decision" : "chat",
		capabilities: { tools: !decision, input: inputModalities(model), output: ["text"] },
		variants: efforts.map((effort) => ({
			id: effort,
			settings: effort === "none"
				? { reasoningEffort: effort }
				: { reasoningEffort: effort, reasoningSummary: "auto", include: ["reasoning.encrypted_content"] },
		})),
		time: { released: 0 },
		cost: prices.standard,
		status: "active",
		enabled: true,
		limit: {
			context: positive(model.context_window, model.max_context_window) ?? DEFAULT_CONTEXT_WINDOW,
			output: positive(model.max_tokens, model.max_output_tokens, model.max_completion_tokens) ?? DEFAULT_MAX_TOKENS,
		},
		...(decision ? { package: OPENAI_DECISIONS } : {}),
		...(model.supports_reasoning_effort_updates === true && efforts.some((effort) => effort !== "none")
			? { compatibility: { supportsEffortUpdates: true } }
			: {}),
	} as unknown as Model.Info;

	if (decision || !Array.isArray(model.service_tiers) || model.service_tiers.length === 0) return [base];
	return [
		base,
		...SPEEDS.map((speed) => ({
			...base,
			id: `${id}-${speed.id}`,
			name: `${base.name} (${speed.id === "fast" ? "Fast" : "Ultra Fast"})`,
			cost: prices.fast ?? prices.standard,
			settings: { serviceTier: speed.serviceTier },
			experimental: { speed: { base: id, id: speed.id, faster: true } },
		}) as unknown as Model.Info),
	];
}

export const PROVIDER_PACKAGE = OPENAI_RESPONSES;
