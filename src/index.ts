import { Plugin } from "@opencode/plugin";
import { searchCandidates, selectSearchModel } from "./model-selector.ts";
import { executeWebSearch } from "./search.ts";

const nonEmptyString = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;

export default Plugin.define({
	id: "cliproxyapi-websearch",
	async setup(ctx) {
		const providerID = nonEmptyString(ctx.options.providerID) ?? "cliproxyapi";
		const defaultModel = nonEmptyString(ctx.options.searchModel);
		const location = { directory: ctx.location.directory };
		const storageKey = `searchModel/${providerID}`;
		const getSearchModel = async () => {
			const saved = await ctx.storage.get(storageKey);
			return saved === null ? undefined : nonEmptyString(saved) ?? defaultModel;
		};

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
					const [{ data: models }, session, configured] = await Promise.all([
						ctx.model.list({ location, types: ["chat"] }),
						ctx.session.get({ sessionID: tool.sessionID }),
						getSearchModel(),
					]);
					const model = selectSearchModel(models, providerID, session.model, configured);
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
						signal: tool.signal,
						onProgress: (status) => tool.progress({ status }),
					});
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
	},
});
