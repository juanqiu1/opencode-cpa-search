# CLIProxyAPI web search for OpenCode

An OpenCode V2 port of [pi-cliproxyapi-websearch](https://github.com/hkfires/pi-cliproxyapi-websearch). It adds `web_search`, which sends an isolated streaming request to CLIProxyAPI's Responses endpoint with only the native `web_search` tool. Searches reuse the gateway already configured in OpenCode; they require no separate search account or search API key.

## Setup

Use OpenCode V2 (tested on **2.4.5**) and CLIProxyAPI **7.3.5 or later**. In this checkout, `opencode.jsonc` loads the plugin for the existing `cpa` provider. Run `npm ci` here, then start OpenCode in this directory and ask it to use `web_search`.

To load it from another project or your global OpenCode config, add this entry to `plugins` with the absolute path to this checkout:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-cpa-search",
      "options": { "providerID": "cpa" }
    }
  ]
}
```

Set `providerID` to the ID of your gateway under `providers`; if omitted, it defaults to `cliproxyapi`. The provider should already have a `settings.baseURL` (for example, `http://127.0.0.1:8317/v1`), its usual API credential, and at least one enabled chat model. The plugin reuses the configured API key or authorization header, or resolves the provider's active OpenCode connection. It honors the `websearch` permission action.

## Search model

By default, search follows the session model if it belongs to the configured gateway. In other sessions it prefers an available model matching the upstream project's search model families, then falls back to the first available chat model on that gateway. The configured upstream `modelID` is used in the request, so OpenCode model aliases work.

| Command | Effect |
| --- | --- |
| `/websearch-model` | Show the current setting and list available gateway models. |
| `/websearch-model <model-id>` | Save a search model override. |
| `/websearch-model reset` | Return to automatic selection (`auto` and `current` also work). |

You can also set `searchModel` in the plugin's `options` to provide an initial override.

## Code Mode

```js
const result = await tools.web_search({ query: "Where is the official Node.js release schedule?" });
return { summary: result.text, sources: result.sources };
```

The result contains the trimmed `query`, summary `text`, and deduplicated `sources` as `{ url, title? }`. The plugin reports progress and records the selected model and elapsed time in OpenCode tool metadata.

## Development

```sh
npm ci
npm run check
```
