import { Plugin } from "@opencode/plugin";
import { searchCandidates, selectSearchModel } from "./model-selector.ts";
import { setupProvider } from "./provider.ts";
import { executeWebSearch } from "./search.ts";

const nonEmptyString = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;

export default Plugin.define({
	id: "cliproxyapi",
	async setup(ctx) {
		const providerID = nonEmptyString(ctx.options.providerID) ?? "cliproxyapi";
		const defaultModel = nonEmptyString(ctx.options.searchModel);
		const location = { directory: ctx.location.directory };
		const storageKey = `searchModel/${providerID}`;
		const getSearchModel = async () => {
			const saved = await ctx.storage.get(storageKey);
			return saved === null ? undefined : nonEmptyString(saved) ?? defaultModel;
		};

		const cleanup = await setupProvider(ctx, {
			providerID,
			name: nonEmptyString(ctx.options.providerName) ?? "CLIProxyAPI",
			baseURL: nonEmptyString(ctx.options.baseURL) ?? nonEmptyString(process.env.CLIPROXYAPI_BASE_URL),
			apiKey: nonEmptyString(ctx.options.apiKey),
		});

		const search = async (
			query: string,
			signal: AbortSignal,
			current?: { providerID: string; id: string },
			onProgress?: (status: string) => Promise<void>,
		) => {
			const [{ data: models }, configured] = await Promise.all([
				ctx.model.list({ location, types: ["chat"] }),
				getSearchModel(),
			]);
			const model = selectSearchModel(models, providerID, current, configured);
			const { data: provider } = await ctx.provider.get({ providerID, location });
			const baseURL = nonEmptyString(model.settings?.baseURL) ?? nonEmptyString(provider.settings?.baseURL);
			if (!baseURL) throw new Error(`Set providers.${providerID}.settings.baseURL to your CLIProxyAPI endpoint`);

			const headers = new Headers(provider.headers);
			for (const [name, value] of Object.entries(model.headers ?? {})) headers.set(name, value);
			let apiKey = nonEmptyString(model.settings?.apiKey) ?? nonEmptyString(provider.settings?.apiKey);
			if (!headers.has("authorization") && !apiKey && provider.integrationID) {
				const connection = await ctx.integration.connection.active(provider.integrationID);
				const credential = connection && await ctx.integration.connection.resolve(connection);
				if (credential?.type === "key") apiKey = credential.key;
				if (credential?.type === "oauth") apiKey = credential.access;
			}

			const output = await executeWebSearch({
				query,
				modelID: model.modelID,
				baseURL,
				apiKey,
				headers: Object.fromEntries(headers),
				signal,
				onProgress,
			});
			return { model, output };
		};

		await ctx.websearch.transform((editor) => {
			editor.add({
				id: providerID,
				name: "CLIProxyAPI",
				async execute({ query }, { signal }) {
					const { output } = await search(query.trim(), signal);
					const [first, ...rest] = output.sources;
					// The summary rides on the top source, the way OpenCode's built-in summarizing providers report it.
					return [
						{ url: first?.url ?? "", title: first?.title ?? "CLIProxyAPI search summary", content: output.text, time: {} },
						...rest.map(({ url, title }) => ({ url, title, time: {} })),
					];
				},
			});
		});

		await ctx.tool.transform((editor) => {
			editor.add({
				name: "web_search",
				description: "Search the web through CLIProxyAPI for current information, documentation, and public sources. Returns a summary and source links.",
				input: {
					type: "object",
					properties: { query: { type: "string", minLength: 1 } },
					required: ["query"],
					additionalProperties: false,
				},
				output: {
					type: "object",
					properties: {
						query: { type: "string" },
						text: { type: "string" },
						sources: {
							type: "array",
							items: {
								type: "object",
								properties: { url: { type: "string" }, title: { type: "string" } },
								required: ["url"],
							},
						},
					},
					required: ["query", "text", "sources"],
				},
				options: { permission: "websearch", codemode: true },
				async execute(input, tool) {
					const query = (input as { query: string }).query.trim();
					if (!query) throw new Error("web_search requires a non-empty query");
					const started = Date.now();
					const session = await ctx.session.get({ sessionID: tool.sessionID });
					const { model, output } = await search(query, tool.signal, session.model, (status) => tool.progress({ status }));
					return {
						content: output.text,
						output,
						metadata: { model: model.id, provider: providerID, sourcesCount: output.sources.length, durationMs: Date.now() - started },
					};
				},
			});
		});

		await ctx.command.transform((editor) => {
			editor.add({
				name: "websearch-model",
				description: "List or set the CLIProxyAPI search model: /websearch-model [model-id|reset]",
				async execute({ sessionID, prompt, delivery }) {
					const argument = prompt.text.trim();
					const { data: models } = await ctx.model.list({ location, types: ["chat"] });
					const candidates = searchCandidates(models, providerID);
					const model = candidates.find((candidate) => candidate.id.toLowerCase() === argument.toLowerCase());
					let text: string;
					if (["reset", "current", "auto", "clear"].includes(argument.toLowerCase())) {
						await ctx.storage.set(storageKey, null);
						text = "Web search model set to automatic selection.";
					} else if (model) {
						await ctx.storage.set(storageKey, model.id);
						text = `Web search model set to ${providerID}/${model.id}.`;
					} else {
						const configured = await getSearchModel();
						const status = argument ? `Unknown search model: ${argument}.` : `Web search model: ${configured ?? "automatic"}.`;
						const ids = candidates.map(({ id }) => id).sort().join(", ");
						text = `${status}\nAvailable ${providerID} models: ${ids || "none"}`;
					}
					await ctx.session.synthetic({ sessionID, text, delivery, resume: false, description: "Web search model" });
				},
			});
		});

		return cleanup;
	},
});
