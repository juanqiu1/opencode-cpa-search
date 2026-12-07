import type { Plugin } from "@opencode/plugin";

type CatalogModel = Awaited<ReturnType<Plugin.Context["model"]["list"]>>["data"][number];
type SearchCandidate = Pick<CatalogModel, "id" | "providerID" | "modelID" | "type" | "enabled">;

const SEARCH_MODELS = /^(?:gemini-3\.8-flash-high|gpt-5\.5|gpt-5\.6-.+|gpt-6(?:\.\d+)?-.+|grok-.+)$/i;

export function searchCandidates<T extends SearchCandidate>(models: readonly T[], providerID: string): T[] {
	return models.filter((model) => model.providerID === providerID && model.enabled && (!model.type || model.type === "chat"));
}

export function selectSearchModel<T extends SearchCandidate>(
	models: readonly T[],
	providerID: string,
	current?: { providerID: string; id: string },
	configured?: string,
): T {
	const candidates = searchCandidates(models, providerID);
	const selected = candidates.find((model) => model.id.toLowerCase() === configured?.toLowerCase())
		?? candidates.find((model) => current?.providerID === providerID && model.id === current.id)
		?? candidates.find((model) => SEARCH_MODELS.test(model.modelID))
		?? candidates[0];
	if (!selected) throw new Error(`No available search model for OpenCode provider "${providerID}"`);
	return selected;
}
