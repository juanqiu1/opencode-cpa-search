import assert from "node:assert/strict";
import { test } from "node:test";
import { type PriceSource, ZERO_COST, createPricer } from "../src/pricing.ts";

const cost = (input: number) => [{ input, output: input * 2, cache: { read: 0, write: 0 } }];
const source = (id: string, models: Array<{ id: string; cost: ReturnType<typeof cost>; experimental?: unknown }>) => ({
	provider: { id },
	models: new Map(models.map((model) => [model.id, model])),
}) as unknown as PriceSource;

test("prices from first-party models.dev entries, aliases and fast speeds", () => {
	const price = createPricer([
		source("openrouter", [{ id: "openai/gpt-5.5", cost: cost(9) }, { id: "claude-sonnet-5", cost: cost(8) }]),
		source("openai", [
			{ id: "gpt-5.5", cost: cost(5) },
			{ id: "gpt-5.5-fast", cost: cost(10), experimental: { speed: { base: "gpt-5.5", id: "fast", faster: true } } },
		]),
		source("anthropic", [{ id: "claude-sonnet-5", cost: cost(3) }]),
		source("google", [{ id: "gemini-3.1-pro-preview", cost: cost(2) }]),
		source("cliproxyapi", [{ id: "unique-own", cost: cost(1) }]),
	], "cliproxyapi");
	assert.deepEqual(price("GPT-5.5"), { standard: cost(5), fast: cost(10) });
	assert.deepEqual(price("anthropic/claude-sonnet-5"), { standard: cost(3) });
	assert.deepEqual(price("claude-sonnet-5"), { standard: cost(3) });
	assert.deepEqual(price("gemini-pro-agent"), { standard: cost(2) });
	assert.deepEqual(price("unique-own"), { standard: ZERO_COST });
});

test("matches normalized IDs and refuses ambiguous reseller prices", () => {
	const price = createPricer([
		source("a", [{ id: "kimi-k3", cost: cost(1) }, { id: "same", cost: cost(4) }]),
		source("b", [{ id: "kimi-k3", cost: cost(2) }, { id: "same", cost: cost(4) }, { id: "Some.Model_1", cost: cost(6) }]),
	], "self");
	assert.deepEqual(price("kimi-k3"), { standard: ZERO_COST });
	assert.deepEqual(price("same"), { standard: cost(4) });
	assert.deepEqual(price("some-model-1"), { standard: cost(6) });
});
