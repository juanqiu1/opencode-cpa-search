# CLIProxyAPI for OpenCode

An OpenCode V2 plugin that combines ports of [pi-cliproxyapi-provider](https://github.com/router-for-me/pi-cliproxyapi-provider) and [pi-cliproxyapi-websearch](https://github.com/hkfires/pi-cliproxyapi-websearch). It does three things:

- It registers a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) provider and fills it with the server's live model catalog.
- It adds a `web_search` tool.
- It registers CLIProxyAPI as one of OpenCode's web search providers.

Searches go through the same gateway as chat, so they need no separate search account or API key.

## Setup

You need OpenCode V2 (tested on **2.4.5**) and CLIProxyAPI **7.3.5 or later**.

1. Run `npm ci` in this checkout.
2. Add the plugin to `plugins` in your OpenCode config, using the absolute path to this checkout:

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": ["/absolute/path/to/opencode-cpa-search"]
   }
   ```

3. Sign in with `opencode auth login` and choose **CLIProxyAPI**. The form asks for the server URL and your CLIProxyAPI API key. The URL can be `host:port` or a URL ending in `/v1`, `/backend-api` or `/backend-api/codex`; it defaults to `http://127.0.0.1:8317`.

OpenCode stores the API key as a credential, and the URL is saved with it. Instead of signing in, you can set `CLIPROXYAPI_API_KEY`, and optionally `CLIPROXYAPI_BASE_URL`.

### Plugin options

Pass options with the `{ "package": "…", "options": { … } }` form of a plugin entry.

| Option | Default | Effect |
| --- | --- | --- |
| `providerID` | `cliproxyapi` | Provider and integration ID, as used in `<providerID>/<model>`. |
| `providerName` | `CLIProxyAPI` | Display name. |
| `baseURL` | URL saved at sign-in | Server URL. Overrides `CLIPROXYAPI_BASE_URL` and the saved URL. |
| `apiKey` | none | Fallback key used when there is no sign-in. Avoid it in shared config files. |
| `searchModel` | automatic | Initial search model override. |

Where the server URL comes from, highest priority first: the `baseURL` option, `CLIPROXYAPI_BASE_URL`, the URL saved at sign-in, then the default.

If your OpenCode config already defines a provider with the same ID, its name, package, settings (including `baseURL`) and extra models take precedence; the catalog models are added to it.

## Models

The plugin fetches `{root}/v1/models?client_version=pi` and sends chat requests through OpenCode's OpenAI Responses client to `{root}/v1/responses`.

| Catalog field | OpenCode model |
| --- | --- |
| `slug` / `id`, `display_name` | ID and name |
| `context_window`, `max_tokens` (or `max_output_tokens`) | `limit.context` (default 128k) and `limit.output` (default 16k) |
| `input_modalities` | Text, plus image when listed |
| `supported_reasoning_levels` | One variant per effort, for example `cliproxyapi/gpt-6.2-sol#high` |
| `supports_reasoning_effort_updates` | `compatibility.supportsEffortUpdates`. OpenCode then changes reasoning effort mid-conversation without invalidating the prompt cache. |
| non-empty `service_tiers` | Two speeds of the model: `-fast` sends `service_tier: "priority"` and `-ultrafast` sends `"ultrafast"` |
| `supports_decisions` | A decision model |
| `visibility: "hide"` | Not listed, unless it is a decision model |

Fast modes are speeds in OpenCode's model picker, not global toggles. They may cost more.

Prices come from the models.dev data OpenCode already loads. A model is matched by exact ID, then by ID without a vendor prefix, then by alphanumerics only. Matches from the model family's first-party provider are preferred, and a few known CLIProxyAPI aliases are mapped to their base models. Unknown or ambiguous models cost zero. Fast speeds use models.dev's fast price when one is listed.

The catalog is cached in OpenCode plugin storage, one cache per server URL:

- At startup, cached models are served immediately and the catalog refreshes in the background.
- Without a cache, startup waits for the first fetch.
- Signing in again refreshes the catalog.
- If a refresh fails, the cached models are kept.
- A model missing from a fresh catalog stays registered for 7 days.

When CLIProxyAPI drops an upstream connection, it reports errors such as `closed network connection`. OpenCode does not treat these as transient on its own, so the plugin retries them with backoff, up to 5 times.

## Web search

**The `web_search` tool** returns the trimmed `query`, a summary `text`, and deduplicated `sources` as `{ url, title? }`. It honors the `websearch` permission and works in code mode:

```js
const result = await tools.web_search({ query: "Where is the official Node.js release schedule?" });
return { summary: result.text, sources: result.sources };
```

**The OpenCode web search provider** is listed as **CLIProxyAPI** next to OpenCode's built-in providers, so select it there to use it for OpenCode's own web search. The summary is returned as the content of the top source.

Both use the same search model. By default that is the session's model when it belongs to the gateway. Otherwise the plugin picks an available model from the upstream project's search model families, or the first chat model. Speeds are not listed as separate search models.

| Command | Effect |
| --- | --- |
| `/websearch-model` | Show the current setting and list available gateway models. |
| `/websearch-model <model-id>` | Save a search model override. |
| `/websearch-model reset` | Return to automatic selection (`auto` and `current` also work). |

## Not ported from pi-cliproxyapi-provider

OpenCode already does these natively:

- `configuration_update` reshaping
- WebSocket transport patching
- Model pricing from models.dev, so no second fetch is needed

These were left out of this version:

- The GPT developer-message rewrite
- Resetting the WebSocket after compaction
- `/pause` and `/continue`
- The TPS and elapsed-time footer

## Development

```sh
npm ci
npm run check
```
