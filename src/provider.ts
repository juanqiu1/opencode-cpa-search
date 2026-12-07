import type { Plugin } from "@opencode/plugin";
import {
	type CachedCatalogModel,
	DEFAULT_ROOT_URL,
	type Endpoints,
	PROVIDER_PACKAGE,
	fetchCatalog,
	mergeCatalog,
	resolveEndpoints,
	toModels,
} from "./catalog.ts";
import { createPricer } from "./pricing.ts";
import { transientRetryDelay } from "./retry.ts";

type Context = Plugin.Context;
type Connection = NonNullable<Awaited<ReturnType<Context["integration"]["connection"]["active"]>>>;

export interface ProviderConfig {
	providerID: string;
	name: string;
	/** Plugin option or `CLIPROXYAPI_BASE_URL`; overrides the URL saved at sign-in. */
	baseURL?: string;
	/** Plugin option fallback when no OpenCode connection exists. Prefer signing in. */
	apiKey?: string;
}

interface CacheFile {
	root: string;
	models: CachedCatalogModel[];
}

const isCacheFile = (value: unknown): value is CacheFile =>
	!!value && typeof value === "object" && typeof (value as CacheFile).root === "string" && Array.isArray((value as CacheFile).models);

/**
 * Registers CLIProxyAPI as an OpenCode provider: a sign-in form for the server URL and API key, the server's live model
 * catalog (cached, refreshed at startup and on sign-in), and a retry rule for its transient disconnects.
 */
export async function setupProvider(ctx: Context, config: ProviderConfig): Promise<() => void> {
	const { providerID, name } = config;
	const integrationID = providerID;
	const cacheKey = `catalog/${providerID}`;
	const state: { endpoints: Endpoints; models: CachedCatalogModel[]; connection?: Connection } = {
		endpoints: resolveEndpoints(config.baseURL ?? DEFAULT_ROOT_URL),
		models: [],
	};

	await ctx.integration.transform((editor) => {
		editor.update(integrationID, (integration) => {
			integration.name = name;
		});
		editor.method.update({
			integrationID,
			method: {
				type: "key",
				label: "CLIProxyAPI API key",
				form: [{
					type: "string",
					key: "baseURL",
					title: "CLIProxyAPI URL",
					description: "Server root, such as http://127.0.0.1:8317",
					placeholder: DEFAULT_ROOT_URL,
					default: DEFAULT_ROOT_URL,
				}] as never,
			},
		});
		editor.method.update({ integrationID, method: { type: "env", names: ["CLIPROXYAPI_API_KEY"] } });
	});

	const connect = async () => {
		const connection = await ctx.integration.connection.active(integrationID);
		const credential = connection ? await ctx.integration.connection.resolve(connection).catch(() => undefined) : undefined;
		const saved = credential?.type === "key" && typeof credential.metadata?.baseURL === "string" ? credential.metadata.baseURL.trim() : "";
		const apiKey = credential?.type === "key" ? credential.key : credential?.type === "oauth" ? credential.access : config.apiKey;
		return { connection, apiKey, endpoints: resolveEndpoints(config.baseURL ?? (saved || DEFAULT_ROOT_URL)) };
	};

	const cached = await ctx.storage.get(cacheKey).catch(() => undefined);
	if (isCacheFile(cached) && cached.root === state.endpoints.root) state.models = cached.models;

	let refreshing: AbortController | undefined;
	const refresh = async () => {
		refreshing?.abort();
		const controller = (refreshing = new AbortController());
		const { connection, apiKey, endpoints } = await connect();
		const previous = endpoints.root === state.endpoints.root ? state.models : [];
		try {
			const fresh = await fetchCatalog(endpoints.modelsURL, apiKey, { signal: controller.signal });
			if (controller.signal.aborted) return;
			Object.assign(state, { connection, endpoints, models: mergeCatalog(previous, fresh, Date.now()) });
			await ctx.storage.set(cacheKey, { root: endpoints.root, models: state.models } as never);
		} catch (error) {
			if (controller.signal.aborted) return;
			// Keep serving the cached catalog; a new sign-in or restart retries.
			console.warn(`[cliproxyapi] Could not refresh models from ${endpoints.modelsURL}: ${error instanceof Error ? error.message : error}`);
			if (endpoints.root === state.endpoints.root) return;
			Object.assign(state, { connection, endpoints, models: [] });
		}
		await ctx.provider.reload();
	};

	await ctx.provider.transform((editor) => {
		const existing = editor.get(providerID);
		const price = createPricer(editor.list(), providerID);
		const models = state.models.flatMap((model) => toModels(providerID, model, price));
		const ids = new Set(models.map(({ id }) => id));
		const settings = existing?.provider.settings;
		editor.add({
			info: {
				...existing?.provider,
				id: providerID,
				name: existing?.provider.name ?? name,
				package: existing?.provider.package ?? PROVIDER_PACKAGE,
				activation: existing?.provider.activation ?? (config.apiKey ? "enabled" : "auto"),
				integrationID: existing?.provider.integrationID ?? integrationID,
				settings: {
					...settings,
					baseURL: typeof settings?.baseURL === "string" ? settings.baseURL : state.endpoints.apiBaseURL,
					...(config.apiKey && !state.connection && !settings?.apiKey ? { apiKey: config.apiKey } : {}),
				},
			} as never,
			// Models defined in OpenCode config under the same provider are kept alongside the catalog.
			models: [...models, ...[...(existing?.models.values() ?? [])].filter(({ id }) => !ids.has(id))],
			sourceConnection: state.connection,
		});
	});

	await ctx.session.hook("retry", (input) => {
		if (input.decision.retry) return;
		const delay = transientRetryDelay(input.error, input.attempt);
		if (delay !== undefined) input.decision = { retry: true, delay };
	}, { providerID });

	const events = new AbortController();
	void (async () => {
		for await (const event of ctx.event.subscribe({ types: ["credential.switched", "credential.updated"], signal: events.signal })) {
			if (String((event.data as { integrationID?: unknown }).integrationID) === integrationID) await refresh().catch(() => {});
		}
	})().catch(() => {});

	// Without a cache, wait for the first catalog so models are there when OpenCode starts; otherwise refresh behind it.
	const first = refresh().catch(() => {});
	if (!state.models.length) await first;

	return () => {
		events.abort();
		refreshing?.abort();
	};
}
