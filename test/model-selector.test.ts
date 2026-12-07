import assert from "node:assert/strict";
import { test } from "node:test";
import { searchCandidates, selectSearchModel } from "../src/model-selector.ts";

test("prefers the override, then the gateway session model, then a known search model", () => {
	const chat = { id: "chat", providerID: "cpa", modelID: "other", enabled: true };
	const search = { ...chat, id: "search-alias", modelID: "gpt-6.2-sol" };
	const foreign = { ...search, id: "foreign", providerID: "other" };
	const disabled = { ...search, id: "disabled", enabled: false };
	const catalog = [foreign, disabled, chat, search];
	assert.equal(selectSearchModel(catalog, "cpa", chat, "SEARCH-ALIAS"), search);
	assert.equal(selectSearchModel(catalog, "cpa", chat, "removed"), chat);
	assert.equal(selectSearchModel(catalog, "cpa", foreign), search);
	assert.equal(selectSearchModel([chat], "cpa", foreign), chat);
	assert.throws(() => selectSearchModel([foreign, disabled], "cpa"), /No available search model/);
});

test("leaves speeds out of the list but follows a session that uses one", () => {
	const base = { id: "gpt-5.5", providerID: "cpa", modelID: "gpt-5.5", enabled: true };
	const fast = { ...base, id: "gpt-5.5-fast", experimental: { speed: { base: "gpt-5.5", id: "fast" } } };
	assert.deepEqual(searchCandidates([fast, base], "cpa"), [base]);
	assert.equal(selectSearchModel([fast, base], "cpa", fast), fast);
	assert.equal(selectSearchModel([fast, base], "cpa"), base);
});
