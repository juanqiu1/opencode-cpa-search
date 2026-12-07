import assert from "node:assert/strict";
import { test } from "node:test";
import { setupProvider } from "../src/provider.ts";

function fakeContext(options: { credential?: unknown; cache?: unknown } = {}) {
	const storage = new Map<string, unknown>(options.cache ? [["catalog/cpa", options.cache]] : []);
	const integration = { name: "", methods: [] as unknown[] };
	let providerTransform: ((editor: unknown) => void) | undefined;
	let retryHook: ((input: { decision: unknown; error: { message: string }; attempt: number }) => void) | undefined;
	let reloads = 0;
	const events: Array<(event: unknown) => void> = [];
	const ctx = {
		storage: { get: async (key: string) => storage.get(key), set: async (key: string, value: unknown) => void storage.set(key, value) },
		integration: {
			transform: async (callback: (editor: unknown) => void) => callback({
				update: (_id: string, update: (value: typeof integration) => void) => update(integration),
				method: { update: (input: unknown) => integration.methods.push(input) },
			}),
			connection: {
				active: async () => (options.credential ? { type: "credential" } : undefined),
				resolve: async () => options.credential,
			},
		},
		provider: {
			transform: async (callback: (editor: unknown) => void) => void (providerTransform = callback),
			reload: async () => void reloads++,
		},
		session: { hook: async (_name: string, callback: typeof retryHook) => void (retryHook = callback) },
		event: {
			subscribe: ({ signal }: { signal: AbortSignal }) => ({
				async *[Symbol.asyncIterator]() {
					while (!signal.aborted) yield await new Promise((resolve) => events.push(resolve));
				},
			}),
		},
	};
	const run = (existing?: unknown) => {
		const added: unknown[] = [];
		const sources = [{ provider: { id: "openai" }, models: new Map([["gpt-5.5", { id: "gpt-5.5", cost: [{ input: 5, output: 30, cache: { read: 0, write: 0 } }] }]]) }];
		providerTransform?.({ get: () => existing, list: () => sources, add: (input: unknown) => added.push(input) });
		return added[0] as { info: Record<string, any>; models: Array<Record<string, any>>; sourceConnection: unknown };
	};
	return { ctx: ctx as never, storage, integration, run, retry: () => retryHook!, reloads: () => reloads, emit: (event: unknown) => events.shift()?.(event) };
}

const catalogFetch = (expectURL: string, expectKey: string | undefined, slugs: string[]) => {
	const calls: string[] = [];
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		calls.push(String(url));
		assert.equal(url, expectURL);
		assert.equal(new Headers(init?.headers).get("authorization"), expectKey ? `Bearer ${expectKey}` : null);
		return Response.json({ models: slugs.map((slug) => ({ slug, service_tiers: slug.startsWith("gpt") ? ["priority"] : [] })) });
	}) as typeof fetch;
	return calls;
};

test("signs in through a key form, loads the catalog from the saved URL, and registers the provider", async () => {
	const original = globalThis.fetch;
	try {
		const fake = fakeContext({ credential: { type: "key", key: "secret", metadata: { baseURL: "cpa.lan:8317/v1" } } });
		const calls = catalogFetch("http://cpa.lan:8317/v1/models?client_version=pi", "secret", ["gpt-5.5", "claude-x"]);
		const cleanup = await setupProvider(fake.ctx, { providerID: "cpa", name: "CLIProxyAPI" });

		assert.equal(fake.integration.name, "CLIProxyAPI");
		assert.deepEqual(fake.integration.methods.map((m: any) => [m.integrationID, m.method.type, m.method.form?.[0]?.key ?? m.method.names]), [
			["cpa", "key", "baseURL"],
			["cpa", "env", ["CLIPROXYAPI_API_KEY"]],
		]);
		assert.equal(calls.length, 1);
		assert.equal(fake.reloads(), 1);
		assert.deepEqual((fake.storage.get("catalog/cpa") as any).root, "http://cpa.lan:8317");

		const { info, models, sourceConnection } = fake.run();
		assert.deepEqual(
			[info.id, info.name, info.package, info.activation, info.integrationID, info.settings],
			["cpa", "CLIProxyAPI", "@opencode/ai/providers/openai/responses", "auto", "cpa", { baseURL: "http://cpa.lan:8317/v1" }],
		);
		assert.deepEqual(sourceConnection, { type: "credential" });
		assert.deepEqual(models.map((m) => [m.id, m.cost[0].input]), [["gpt-5.5", 5], ["gpt-5.5-fast", 5], ["gpt-5.5-ultrafast", 5], ["claude-x", 0]]);

		const kept = { id: "custom", name: "Custom" };
		const merged = fake.run({ provider: { id: "cpa", name: "Mine", package: "pkg", activation: "enabled", settings: { baseURL: "http://override/v1", timeout: 5 } }, models: new Map<string, unknown>([["custom", kept], ["claude-x", { id: "claude-x" }]]) });
		assert.deepEqual([merged.info.name, merged.info.package, merged.info.activation, merged.info.settings], ["Mine", "pkg", "enabled", { baseURL: "http://override/v1", timeout: 5 }]);
		assert.deepEqual(merged.models.map((m) => m.id), ["gpt-5.5", "gpt-5.5-fast", "gpt-5.5-ultrafast", "claude-x", "custom"]);

		cleanup();
	} finally {
		globalThis.fetch = original;
	}
});

test("serves a matching cache first, keeps it when refresh fails, and refreshes on sign-in", async () => {
	const original = globalThis.fetch;
	const warn = console.warn;
	console.warn = () => {};
	try {
		const cache = { root: "http://127.0.0.1:8317", models: [{ slug: "cached", lastSeenAt: 1 }] };
		const fake = fakeContext({ cache });
		globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
		const cleanup = await setupProvider(fake.ctx, { providerID: "cpa", name: "CLIProxyAPI", apiKey: "opt-key" });
		await new Promise((resolve) => setImmediate(resolve));
		let added = fake.run();
		assert.deepEqual(added.models.map((m) => m.id), ["cached"]);
		assert.deepEqual([added.info.activation, added.info.settings.apiKey], ["enabled", "opt-key"]);
		assert.equal(fake.reloads(), 0);

		catalogFetch("http://127.0.0.1:8317/v1/models?client_version=pi", "opt-key", ["fresh"]);
		fake.emit({ type: "credential.updated", data: { integrationID: "other" } });
		await new Promise((resolve) => setImmediate(resolve));
		fake.emit({ type: "credential.updated", data: { integrationID: "cpa" } });
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(fake.reloads(), 1);
		added = fake.run();
		assert.deepEqual(added.models.map((m) => m.id), ["fresh", "cached"]);
		assert.deepEqual((fake.storage.get("catalog/cpa") as any).models.map((m: any) => [m.slug, typeof m.staleSince]), [["fresh", "undefined"], ["cached", "number"]]);
		cleanup();
	} finally {
		globalThis.fetch = original;
		console.warn = warn;
	}
});

test("turns CLIProxyAPI disconnects into retries without overriding OpenCode's own decision", async () => {
	const original = globalThis.fetch;
	try {
		const fake = fakeContext();
		catalogFetch("http://127.0.0.1:8317/v1/models?client_version=pi", undefined, []);
		const cleanup = await setupProvider(fake.ctx, { providerID: "cpa", name: "CLIProxyAPI" });
		const input = { decision: { retry: false } as unknown, error: { message: "use of closed network connection" }, attempt: 1 };
		fake.retry()(input);
		assert.deepEqual(input.decision, { retry: true, delay: 1000 });
		const own = { decision: { retry: true, delay: 7 }, error: input.error, attempt: 1 };
		fake.retry()(own);
		assert.deepEqual(own.decision, { retry: true, delay: 7 });
		cleanup();
	} finally {
		globalThis.fetch = original;
	}
});
