import assert from "node:assert/strict";
import { test } from "node:test";
import { executeWebSearch } from "../src/search.ts";

const options = {
	query: "  Node.js releases  ",
	modelID: "gpt-6.2-sol",
	baseURL: "https://gateway.example/v1",
	apiKey: "test-key",
	signal: new AbortController().signal,
};

test("sends an isolated request and reads a summary and deduplicated citations from SSE", async () => {
	const url = "https://nodejs.org/en/about/previous-releases";
	const result = await executeWebSearch({
		...options,
		fetchFn: async (endpoint, request) => {
			assert.equal(endpoint, "https://gateway.example/v1/responses");
			assert.equal(new Headers(request?.headers).get("authorization"), "Bearer test-key");
			assert.equal(request?.signal, options.signal);
			const body = JSON.parse(String(request?.body));
			assert.equal(body.model, options.modelID);
			assert.deepEqual(body.input, [{ role: "user", content: [{ type: "input_text", text: "Node.js releases" }] }]);
			assert.deepEqual(body.tools, [{ type: "web_search" }]);
			assert.equal(body.store, false);
			return new Response(`data: ${JSON.stringify({
				type: "response.completed",
				response: { output: [
					{ type: "web_search_call", action: { sources: [{ url }] } },
					{ type: "message", content: [{ type: "output_text", text: "The release schedule.", annotations: [{ url, title: "Node.js" }] }] },
				] },
			})}\n\n`);
		},
	});
	assert.equal(result.query, "Node.js releases");
	assert.equal(result.text, `The release schedule.\n\n## Sources\n1. [Node.js](${url})`);
	assert.deepEqual(result.sources, [{ url, title: "Node.js" }]);
});

test("surfaces upstream errors and rejects blank queries", async () => {
	await assert.rejects(executeWebSearch({ ...options, query: "  " }), /non-empty query/);
	await assert.rejects(executeWebSearch({
		...options,
		fetchFn: async () => new Response('data: {"type":"response.failed","response":{"error":{"message":"model unavailable"}}}\n\n'),
	}), /model unavailable/);
});

test("aborts an idle stream promptly", async () => {
	const controller = new AbortController();
	const pending = executeWebSearch({
		...options,
		signal: controller.signal,
		fetchFn: async () => new Response(new ReadableStream({ start: () => queueMicrotask(() => controller.abort()) })),
	});
	await assert.rejects(pending, { name: "AbortError" });
});
