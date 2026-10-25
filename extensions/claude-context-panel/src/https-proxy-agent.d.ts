/**
 * Minimal declaration for https-proxy-agent.
 *
 * The package is ESM with an `exports` map, which the extension's classic
 * Node module resolution cannot see. esbuild resolves it at bundle time; this
 * only teaches tsc the one constructor we use.
 */
declare module "https-proxy-agent" {
  import type { Agent } from "http";

  export class HttpsProxyAgent extends Agent {
    constructor(proxy: string | URL, options?: Record<string, unknown>);
  }
}
