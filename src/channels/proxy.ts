import https from "node:https";
import { HttpsProxyAgent } from "https-proxy-agent";
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";

/**
 * Outbound proxy support for channel adapters (Telegram/Discord are often
 * unreachable without one). Unlike the global env vars — which Node's fetch
 * does not honor — adapters opt in explicitly so LLM/provider traffic keeps
 * its own direct routing behavior.
 *
 * Set CHANNEL_PROXY or fall back to HTTPS_PROXY/https_proxy.
 */
let cached: { key: string; dispatcher: Dispatcher | null } | null = null;

function proxyUrl(): string {
  return (
    process.env.CHANNEL_PROXY ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    ""
  );
}

export function channelProxyDispatcher(): Dispatcher | null {
  const url = proxyUrl();
  if (!url) return null;
  if (cached?.key === url) return cached.dispatcher;
  let dispatcher: Dispatcher | null = null;
  try {
    dispatcher = new ProxyAgent(url);
  } catch {
    dispatcher = null;
  }
  cached = { key: url, dispatcher };
  return dispatcher;
}

/**
 * fetch() wrapper that routes through the channel proxy when configured.
 * Node's global fetch cannot accept a ProxyAgent from the npm undici package
 * (incompatible Dispatcher classes), so proxied calls go through undici's
 * own fetch; direct calls stay on the global one.
 */
export function channelFetch(
  input: Parameters<typeof fetch>[0],
  init: RequestInit = {},
): Promise<Response> {
  const dispatcher = channelProxyDispatcher();
  if (!dispatcher) return fetch(input, init);
  return undiciFetch(input as never, {
    ...init,
    dispatcher,
  } as never) as unknown as Promise<Response>;
}

let httpsPatchedFor: string | null = null;

/**
 * discord.js connects its gateway WebSocket through `ws`, which handshakes
 * via https.request — undici-based injection cannot reach it. Patch the
 * module-level https.request once so those sockets ride the channel proxy.
 * Process-wide by nature; only active when a channel proxy is configured.
 */
export function routeChannelSocketsThroughProxy(): boolean {
  const url = proxyUrl();
  if (!url) return false;
  if (httpsPatchedFor === url) return true;
  httpsPatchedFor = url;
  const agent = new HttpsProxyAgent(url);
  const origRequest = https.request.bind(https);
  const patched: typeof https.request = ((opts: unknown, ...rest: unknown[]) => {
    if (
      opts &&
      typeof opts === "object" &&
      !Array.isArray(opts) &&
      !(opts instanceof URL)
    ) {
      const options = { ...(opts as https.RequestOptions), agent } as https.RequestOptions & {
        createConnection?: unknown;
      };
      delete options.createConnection;
      return origRequest(options, ...(rest as [never]));
    }
    return (origRequest as (...a: unknown[]) => ReturnType<typeof origRequest>)(
      opts,
      ...rest,
    );
  }) as typeof https.request;
  https.request = patched;
  return true;
}
