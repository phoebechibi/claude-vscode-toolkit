/**
 * Per-million-token pricing for Claude models, in USD.
 *
 * Rates verified against the current Anthropic pricing (see the `claude-api`
 * reference). Prices change and models are added constantly, so this table is
 * matched **most-specific-first**: an entry must not be shadowed by a broader
 * pattern earlier in the list. `claude-opus-5-5` contains "opus-5", so the 5.5
 * entry has to come before the 5 entry.
 *
 * When a model is not recognised we return null so the UI shows "?" rather
 * than inventing a cost. A wrong price is worse than a missing one.
 */

export interface ModelRates {
  input: number;
  output: number;
  /** 5-minute cache read, per MTok. */
  cacheRead: number;
  /** 5-minute cache write, per MTok (1.25x input). */
  cacheWrite: number;
}

/** Kept for readability inside this file. */
type Rates = ModelRates;

/**
 * Ordered most-specific-first. `match` is tested against the model id as it
 * appears in the transcript (`claude-opus-5[1m]`, `claude-opus-5-5`, ...).
 */
const RATES: Array<{ match: RegExp; rates: Rates }> = [
  // --- Fable / Mythos tier ($10/$50) ---
  {
    match: /fable-?5[.-]?1|mythos-?5[.-]?1/i,
    rates: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  },
  {
    // Fable 5 / Mythos 5 share the tier but read cache at 0.1x, not 0.025x.
    match: /fable|mythos/i,
    rates: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  },
  // --- Opus tier ---
  {
    // Opus 5.5: cheaper than Opus 5, and reads cache at 0.05x.
    match: /opus-?5[.-]?5/i,
    rates: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  },
  {
    // Opus 4.8 / 4.7 / 4.6 all moved to Opus 5's price point.
    // These must precede the generic opus-5 rule only if they could be
    // shadowed by it, which they cannot, but they must precede the legacy
    // opus fallback below.
    match: /opus-?4[.-][678]/i,
    rates: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  },
  {
    // Opus 5 / Opus 4.5 and earlier Opus 4.x at the same price point.
    match: /opus/i,
    rates: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  },
  // --- Sonnet tier ---
  {
    // Sonnet 5 / 5.5: $2/$10. (5-5 also matches the generic "5", so the
    // generic sonnet rule below covers it; this rule is just 5.5 explicitly.)
    match: /sonnet-?5[.-]?5/i,
    rates: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  },
  {
    // Sonnet 4.5 AND 4.6 are $3/$15 (4.6 was briefly mis-grouped with the
    // $2 Sonnet 5 line here; the migration docs confirm $3/$15 for both).
    match: /sonnet-?4[.-][56]/i,
    rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  },
  {
    // Sonnet 5 and anything newer/unrecognised at the current $2/$10 rate.
    match: /sonnet/i,
    rates: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  },
  // --- Haiku tier ---
  {
    // Haiku 5.5 has two rate cards; the low one (<=100K prompt) applies to
    // almost every subagent turn, so it is the one we price at.
    match: /haiku-?5[.-]?5/i,
    rates: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  },
  {
    match: /haiku/i,
    rates: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  },
];

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

/**
 * Prices supplied by the user (a local JSON file) or fetched from a public
 * model list, keyed by normalised model id. They win over the built-in table:
 * a router can serve a third-party model behind a Claude alias, and only the
 * served model's price is meaningful.
 */
let overrides: Record<string, Rates> = {};
/** Bumped whenever the effective override map changes, so callers re-price. */
let overridesVersion = 0;

export function setPriceOverrides(next: Record<string, ModelRates>): boolean {
  // Index provider-prefixed ids under both their full form
  // (`deepseek/deepseek-v4.1-flash`) and their bare model id, because a
  // transcript records the bare id while an aggregator lists the prefixed one.
  const indexed: Record<string, ModelRates> = {};
  for (const [rawId, rates] of Object.entries(next)) {
    const id = normalizeModelId(rawId);
    indexed[id] = rates;
    const slash = id.lastIndexOf("/");
    if (slash >= 0) {
      const base = id.slice(slash + 1);
      if (!(base in indexed)) {
        indexed[base] = rates;
      }
    }
  }
  const changed = JSON.stringify(overrides) !== JSON.stringify(indexed);
  overrides = indexed;
  if (changed) {
    overridesVersion++;
  }
  return changed;
}

export function priceOverridesVersion(): number {
  return overridesVersion;
}

/**
 * Canonical form used for override lookup: lower-cased, whitespace trimmed,
 * and a context-window suffix like `[1m]` removed. The suffix is a Claude Code
 * alias marker, not part of the model id.
 */
export function normalizeModelId(model: string): string {
  return String(model ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/\[[^\]]*\]$/, "");
}

/**
 * Override lookup: exact id first, then the part after a provider prefix
 * (`deepseek/deepseek-v4.1-flash` -> `deepseek-v4.1-flash`).
 */
function overrideFor(model: string): Rates | null {
  const id = normalizeModelId(model);
  if (Object.prototype.hasOwnProperty.call(overrides, id)) {
    return overrides[id];
  }
  const slash = id.lastIndexOf("/");
  if (slash >= 0) {
    const base = id.slice(slash + 1);
    if (Object.prototype.hasOwnProperty.call(overrides, base)) {
      return overrides[base];
    }
  }
  const colon = id.indexOf(":");
  if (colon > 0) {
    const base = id.slice(0, colon);
    if (Object.prototype.hasOwnProperty.call(overrides, base)) {
      return overrides[base];
    }
  }
  return null;
}

export function isPriced(model: string): boolean {
  return overrideFor(model) !== null || ratesForModel(model, false) !== null;
}

/**
 * Which model id to bill.
 *
 * A router reports the alias it was asked for in `requestedModel` and the model
 * that actually produced the tokens in `message.model`. When those differ, the
 * served model is the one that costs money — even if we have no price for it,
 * in which case the honest answer is "unpriced" rather than charging Anthropic
 * rates for a DeepSeek turn.
 */
export function billingModel(requested: string, served?: string): string {
  const req = normalizeModelId(requested);
  const srv = normalizeModelId(served ?? "");
  if (!srv || srv === "unknown" || srv === req) {
    return requested;
  }
  return served!;
}

function ratesForModel(model: string, includeOverrides = true): Rates | null {
  if (includeOverrides) {
    const override = overrideFor(model);
    if (override) {
      return override;
    }
  }
  for (const r of RATES) {
    if (r.match.test(model)) {
      return r.rates;
    }
  }
  return null;
}

/**
 * Cost in USD for one model's tokens, or null when the model is unpriced.
 *
 * `cacheCreation` is billed at the 5-minute write rate. Claude Code does not
 * emit a 1-hour TTL in the usage payload, so we cannot detect the pricier
 * write path; the difference is at most 0.75x of the write cost.
 */
export function estimateModelCost(model: string, tokens: TokenCounts): number | null {
  const r = ratesForModel(model);
  if (!r) {
    return null;
  }
  const per = (n: number, rate: number) => (n / 1_000_000) * rate;
  return (
    per(tokens.input, r.input) +
    per(tokens.output, r.output) +
    per(tokens.cacheRead, r.cacheRead) +
    per(tokens.cacheCreation, r.cacheWrite)
  );
}
