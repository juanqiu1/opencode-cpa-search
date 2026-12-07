import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchCatalog, mergeCatalog, resolveEndpoints, toModels } from "../src/catalog.ts";

test("normalizes host:port, /v1 and /backend-api URLs to one root", () => {
	for (const input of ["127.0.0.1:8317", "http://127.0.0.1:8317/", "http://127.0.0.1:8317/v1", "http://127.0.0.1:8317/backend-api/", "http://127.0.0.1:8317/backend-api/codex"]) {
		assert.deepEqual(resolveEndpoints(input), {
			root: "http://127.0.0.1:8317",
			apiBaseURL: "http://127.0.0.1:8317/v1",
			modelsURL: "http://127.0.0.1:8317/v1/models?client_version=pi",
		});
	}
	assert.equal(resolveEndpoints("https://proxy.example/cpa/v1").apiBaseURL, "https://proxy.example/cpa/v1");
	assert.throws(() => resolveEndpoints("  "), /empty/);
});

test("fetches every catalog shape and reports HTTP failures", async () => {
	const respond = (body: unknown, status = 200) => async (url: string | URL | Request, init?: RequestInit) => {
		assert.equal(url, "http://cpa/v1/models?client_version=pi");
		assert.equal(new Headers(init?.headers).get("authorization"), "Bearer key");
		return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
	};
	const url = "http://cpa/v1/models?client_version=pi";
	for (const body of [[{ slug: "a" }], { models: [{ slug: "a" }] }, { data: [{ slug: "a" }] }]) {
		assert.deepEqual(await fetchCatalog(url, "key", { fetchFn: respond(body) as typeof fetch }), [{ slug: "a" }]);
	}
	assert.deepEqual(await fetchCatalog(url, "key", { fetchFn: respond("not json") as typeof fetch }), []);
	await assert.rejects(fetchCatalog(url, "key", { fetchFn: respond("denied", 401) as typeof fetch }), /HTTP 401 denied/);
});

test("maps catalog fields to an OpenCode model", () => {
	const [model, ...rest] = toModels("cliproxyapi", {
		slug: " gpt-6.2 ",
		display_name: "GPT-6.2",
		context_window: 400_000,
		max_output_tokens: 128_000,
		input_modalities: ["TEXT", "image", "audio"],
		supported_reasoning_levels: ["none", { effort: "LOW" }, { effort: "high" }, "high"],
		supports_reasoning_effort_updates: true,
	});
	assert.equal(rest.length, 0);
	assert.deepEqual(model, {
		id: "gpt-6.2",
		modelID: "gpt-6.2",
		providerID: "cliproxyapi",
		name: "GPT-6.2",
		type: "chat",
		capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
		variants: [
			{ id: "none", settings: { reasoningEffort: "none" } },
			{ id: "low", settings: { reasoningEffort: "low", reasoningSummary: "auto", include: ["reasoning.encrypted_content"] } },
			{ id: "high", settings: { reasoningEffort: "high", reasoningSummary: "auto", include: ["reasoning.encrypted_content"] } },
		],
		time: { released: 0 },
		cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
		status: "active",
		enabled: true,
		limit: { context: 400_000, output: 128_000 },
		compatibility: { supportsEffortUpdates: true },
	});
});

test("applies defaults, skips hidden models, and keeps hidden decision models", () => {
	const [model] = toModels("p", { id: "plain", max_context_window: 0 });
	assert.deepEqual([model?.name, model?.limit, model?.variants, model?.compatibility], ["plain", { context: 128_000, output: 16_384 }, [], undefined]);
	assert.deepEqual(toModels("p", { slug: "secret", visibility: "HIDE" }), []);
	assert.deepEqual(toModels("p", { display_name: "no id" }), []);
	const [decision, ...speeds] = toModels("p", { slug: "classifier", visibility: "hide", supports_decisions: true, service_tiers: ["priority"] });
	assert.equal(speeds.length, 0);
	assert.deepEqual([decision?.type, decision?.capabilities.tools, decision?.package], ["decision", false, "@opencode/ai/providers/openai-compatible/decisions"]);
	assert.equal(toModels("p", { slug: "x", supported_reasoning_levels: ["none"], supports_reasoning_effort_updates: true })[0]?.compatibility, undefined);
});

test("offers fast and ultrafast speeds for models with service tiers", () => {
	const standard = [{ input: 5, output: 30, cache: { read: 0.5, write: 0 } }];
	const fast = [{ input: 10, output: 60, cache: { read: 1, write: 0 } }];
	const models = toModels("p", { slug: "gpt-5.5", display_name: "GPT-5.5", service_tiers: [{ id: "priority" }] }, (id) => {
		assert.equal(id, "gpt-5.5");
		return { standard, fast } as never;
	});
	assert.deepEqual(models.map((model) => [model.id, model.modelID, model.name, model.settings, model.experimental, model.cost]), [
		["gpt-5.5", "gpt-5.5", "GPT-5.5", undefined, undefined, standard],
		["gpt-5.5-fast", "gpt-5.5", "GPT-5.5 (Fast)", { serviceTier: "priority" }, { speed: { base: "gpt-5.5", id: "fast", faster: true } }, fast],
		["gpt-5.5-ultrafast", "gpt-5.5", "GPT-5.5 (Ultra Fast)", { serviceTier: "ultrafast" }, { speed: { base: "gpt-5.5", id: "ultrafast", faster: true } }, fast],
	]);
	assert.equal(toModels("p", { slug: "x", service_tiers: [] }).length, 1);
	assert.equal(toModels("p", { slug: "x", service_tiers: ["flex"] }, () => ({ standard } as never))[1]?.cost, standard);
});

test("keeps models missing from a fresh catalog until they have been stale for the TTL", () => {
	const day = 24 * 60 * 60 * 1000;
	const previous = [
		{ slug: "kept", lastSeenAt: 0 },
		{ slug: "flaky", lastSeenAt: 0, staleSince: 2 * day },
		{ slug: "expired", lastSeenAt: 0, staleSince: 0 },
	];
	const merged = mergeCatalog(previous, [{ slug: "new" }, { slug: "new" }, { slug: "kept", display_name: "Kept" }, {}], 8 * day);
	assert.deepEqual(merged, [
		{ slug: "new", lastSeenAt: 8 * day },
		{ slug: "kept", display_name: "Kept", lastSeenAt: 8 * day },
		{ slug: "flaky", lastSeenAt: 0, staleSince: 2 * day },
	]);
	assert.deepEqual(mergeCatalog([{ slug: "gone", lastSeenAt: 0 }], [], 5)[0], { slug: "gone", lastSeenAt: 0, staleSince: 5 });
});
