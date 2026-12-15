# Pricing

How cost is calculated and where prices come from.

## Third-party models and cost

A router can answer a request for a Claude alias with a different backend model.
The transcript keeps both ids (`requestedModel` and `message.model`); the panel
**bills the served model**, because charging Claude rates for a DeepSeek turn is
a wrong number rather than a conservative one. The context-window figure still
uses the requested alias, which is what the client negotiated.

Prices come from, in order:

1. **`~/.claude/context-panel-pricing.json`** — you own it, in USD per million
   tokens:
   ```json
   { "deepseek-v4.1-flash": { "input": 0.3, "output": 1.2, "cacheRead": 0.006, "cacheWrite": 0.3 } }
   ```
2. **A cached fetch** of a public model list, when
   `claudeContextPanel.pricingFetch` is on. The default endpoint is OpenRouter's
   public models API (per-token prices, converted to per-million). Official
   provider pricing pages have no stable machine-readable endpoint, so this is
   the practical automatic source; the file above is the exact-official-price
   escape hatch. The list is cached under the extension's global storage and
   refreshed every `pricingRefreshHours`.
3. **The built-in Anthropic table.**

It sends one public HTTPS GET per refresh period (no session data). Setting
`pricingFetch: false` stops this automatic pull (and nothing else — the remote
marketplace catalogues and the npm version checks are separate, on-demand
requests). Unpriced models are left as `?` rather than estimated; the Cost
tooltip names them and where to add a rate.

