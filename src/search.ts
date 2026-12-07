import { resolveResponsesEndpoint } from "./endpoint.ts";
import { consumeSseStream } from "./sse.ts";

export interface WebSearchOutput {
	query: string;
	text: string;
	sources: Array<{ url: string; title?: string }>;
}

const SEARCH_INSTRUCTIONS = "You are a web search assistant. Search the web to find accurate, up-to-date information for the user's query. Provide a comprehensive summary with all relevant details, numbers, dates, and sources.";

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(payload: unknown, fallback: string): string {
	if (!isRecord(payload)) return fallback;
	const response = isRecord(payload.response) ? payload.response : payload;
	const error = isRecord(response.error) ? response.error : response;
	return typeof error.message === "string" && error.message.trim() ? error.message.trim() : fallback;
}

export async function executeWebSearch(options: {
	query: string;
	modelID: string;
	baseURL: string;
	apiKey?: string;
	headers?: Record<string, string>;
	signal: AbortSignal;
	onProgress?: (status: string) => Promise<void>;
	fetchFn?: typeof fetch;
}): Promise<WebSearchOutput> {
	const { modelID, baseURL, apiKey, signal, onProgress, fetchFn = fetch } = options;
	const query = options.query.trim();
	if (!query) throw new Error("web_search requires a non-empty query");

	const headers = new Headers(options.headers);
	headers.set("content-type", "application/json");
	headers.set("accept", "text/event-stream");
	if (apiKey && !headers.has("authorization")) headers.set("authorization", `Bearer ${apiKey}`);

	await onProgress?.(`Searching the web via ${modelID}…`);
	const date = new Date().toISOString().slice(0, 10);
	const response = await fetchFn(resolveResponsesEndpoint(baseURL), {
		method: "POST",
		headers,
		signal,
		redirect: "error",
		body: JSON.stringify({
			model: modelID,
			input: [{ role: "user", content: [{ type: "input_text", text: query }] }],
			instructions: `${SEARCH_INSTRUCTIONS}\nCurrent reference date: ${date}. Use this date to ground relative time expressions.`,
			tools: [{ type: "web_search" }],
			stream: true,
			store: false,
		}),
	});
	if (!response.ok) {
		const payload: unknown = await response.json().catch(() => undefined);
		signal.throwIfAborted();
		throw new Error(`Web search failed: ${errorMessage(payload, `HTTP ${response.status}`)}`);
	}
	if (!response.body) throw new Error("Web search streaming response has no body");

	const sources = new Map<string, WebSearchOutput["sources"][number]>();
	const messages: string[] = [];
	let deltas = "";
	let completedText = "";
	const addSources = (entries: unknown) => {
		if (!Array.isArray(entries)) return;
		for (const entry of entries) {
			if (!isRecord(entry) || typeof entry.url !== "string") continue;
			const url = entry.url.trim();
			if (!/^https?:\/\//i.test(url)) continue;
			const title = typeof entry.title === "string" ? entry.title.trim() : "";
			if (!sources.get(url)?.title) sources.set(url, title ? { url, title } : { url });
		}
	};
	const readPart = (part: unknown) => {
		if (!isRecord(part)) return "";
		addSources(part.annotations);
		return typeof part.text === "string" ? part.text : "";
	};
	const readItem = (item: unknown) => {
		if (!isRecord(item)) return "";
		if (item.type === "web_search_call" && isRecord(item.action)) addSources(item.action.sources);
		return item.type === "message" && Array.isArray(item.content) ? item.content.map(readPart).join("") : "";
	};
	await consumeSseStream(response.body, ({ event, data }) => {
		const type = isRecord(data) && typeof data.type === "string" ? data.type : event;
		if (type === "error" || type === "response.failed" || type === "response.incomplete") {
			throw new Error(errorMessage(data, `Web search did not complete (${type})`));
		}
		if (!isRecord(data)) return;
		switch (type) {
			case "response.output_text.delta":
				if (typeof data.delta === "string") deltas += data.delta;
				break;
			case "response.output_text.done":
				completedText += readPart(data);
				break;
			case "response.output_text.annotation.added":
				addSources([data.annotation]);
				break;
			case "response.content_part.done":
				readPart(data.part);
				break;
			case "response.output_item.done":
				messages.push(readItem(data.item));
				break;
			case "response.completed": {
				const result = isRecord(data.response) ? data.response : data;
				if (Array.isArray(result.output)) {
					const text = result.output.map(readItem).filter(Boolean).join("\n\n");
					if (text.trim()) completedText = text;
				}
				break;
			}
		}
	}, signal);

	let text = completedText.trim() || messages.join("").trim() || deltas.trim();
	if (!text) throw new Error("Web search completed without any search result text");
	if (sources.size && !/https?:\/\//i.test(text)) {
		const links = [...sources.values()].slice(0, 8).map(({ url, title }, index) => `${index + 1}. [${title || url}](${url})`);
		text += `\n\n## Sources\n${links.join("\n")}`;
	}
	return { query, text, sources: [...sources.values()] };
}
