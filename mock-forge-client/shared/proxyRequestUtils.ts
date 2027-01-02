import { stripAcceptEncoding } from './httpBodyEncoding';
import { stripInternalMockForgeHeaders } from './mockforgeHeaders';

export type ProxyRequestHeaders = Record<string, string | string[] | undefined>;

// HEAD/TRACE bodies have no semantics and must not be forwarded; GET and
// OPTIONS bodies are unusual but real (e.g. Elasticsearch-style search),
// so those are forwarded when the client actually sent one.
const NEVER_BODY_METHODS = new Set(['HEAD', 'TRACE']);
const BODYLESS_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

/**
 * Hop-by-hop headers describe this single connection, not the message.
 * Forwarding them (plus whatever the sender listed in `Connection:`)
 * leaks connection state to the next hop — e.g. an upstream
 * `Connection: x-hop` + `x-hop: secret` pair, or a client's
 * `Proxy-Authorization` credentials meant only for this proxy.
 */
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authorization',
  'proxy-authenticate',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export function stripHopByHopHeaders(headers: ProxyRequestHeaders): void {
  const connectionTokens = new Set<string>();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'connection' && value) {
      const raw = Array.isArray(value) ? value.join(',') : value;
      for (const token of raw.split(',')) {
        const name = token.trim().toLowerCase();
        if (name) connectionTokens.add(name);
      }
    }
  }
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.has(lower)) {
      delete headers[key];
    }
  }
}

function headerValue(headers: ProxyRequestHeaders, name: string): string | undefined {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  const value = entry?.[1];
  return Array.isArray(value) ? value[0] : value;
}

function hasRequestBody(headers: ProxyRequestHeaders): boolean {
  if (headerValue(headers, 'transfer-encoding')) return true;
  const length = Number(headerValue(headers, 'content-length'));
  return Number.isFinite(length) && length > 0;
}

export function sanitizeForwardHeaders(
  method: string,
  headers: ProxyRequestHeaders,
): void {
  stripHopByHopHeaders(headers);
  // The proxy terminates 100-continue itself (Node answers it); forwarding
  // Expect would make the upstream wait for a body we already send.
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'expect') delete headers[key];
  }

  const normalized = (method || 'GET').toUpperCase();
  if (!BODYLESS_METHODS.has(normalized)) return;
  if (!NEVER_BODY_METHODS.has(normalized) && hasRequestBody(headers)) return;

  delete headers['content-length'];
  delete headers['Content-Length'];
  delete headers['transfer-encoding'];
  delete headers['Transfer-Encoding'];
}

/**
 * `host[:port]` for the Host header. Dropping a non-default port makes
 * upstreams generate wrong absolute URLs/redirects and breaks vhost or
 * Host-allowlist checks for the very common `localhost:3000` backend.
 */
export function formatUpstreamAuthority(
  host: string,
  port?: number,
  scheme?: string,
): string {
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const defaultPort = scheme === 'HTTPS' ? 443 : 80;
  return port && port !== defaultPort ? `${bracketed}:${port}` : bracketed;
}

/**
 * Clients configured with an HTTP proxy send absolute-form request targets
 * (`GET http://api.example.com/users HTTP/1.1`). Forwarding that verbatim
 * as the upstream path 404s and route matching never sees `/users`, so
 * normalize to origin-form. Asterisk-form (`OPTIONS *`) is left as-is.
 */
export function normalizeProxyRequestUrl(url: string): string {
  if (!/^https?:\/\//i.test(url)) return url;
  try {
    const parsed = new URL(url);
    return `${parsed.pathname || '/'}${parsed.search}`;
  } catch {
    return url;
  }
}

/**
 * Keep redirect-following clients on the proxy: an absolute Location
 * pointing at the configured upstream would take the client straight to
 * the backend, bypassing mocks and capture for every following request.
 * Rewrite those to a relative reference; foreign locations are untouched.
 */
export function rewriteUpstreamLocation(
  headers: ProxyRequestHeaders,
  upstream: { host: string; port?: number; scheme?: string; basePath?: string } | null,
): void {
  if (!upstream?.host) return;
  const key = Object.keys(headers).find((name) => name.toLowerCase() === 'location');
  if (!key) return;
  const value = headers[key];
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return;
  }

  const scheme = upstream.scheme === 'HTTPS' ? 'https:' : 'http:';
  const upstreamPort = upstream.port || (scheme === 'https:' ? 443 : 80);
  const locationPort = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
  if (
    parsed.protocol !== scheme
    || parsed.hostname.toLowerCase() !== upstream.host.toLowerCase()
    || locationPort !== upstreamPort
  ) {
    return;
  }

  // With a base path, only locations under it round-trip through the
  // proxy's path joining; anything else would land on the wrong path.
  const basePath = upstream.basePath || '';
  if (basePath && parsed.pathname !== basePath && !parsed.pathname.startsWith(`${basePath}/`)) {
    return;
  }

  headers[key] = `${parsed.pathname || '/'}${parsed.search}${parsed.hash}`;
}

export function joinUpstreamPath(basePath: string, requestPath: string): string {
  const queryIndex = requestPath.indexOf('?');
  const pathname = queryIndex >= 0 ? requestPath.slice(0, queryIndex) : requestPath;
  const query = queryIndex >= 0 ? requestPath.slice(queryIndex) : '';

  if (!basePath) {
    return `${pathname}${query}`;
  }

  const baseForComparison = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
  if (
    pathname === baseForComparison
    || pathname === basePath
    || pathname.startsWith(`${baseForComparison}/`)
  ) {
    return `${pathname}${query}`;
  }

  const normalizedBase = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const suffix = pathname.startsWith('/') ? pathname.slice(1) : pathname;
  return `${normalizedBase}${suffix}${query}`;
}

export function rewriteProxyRequest(
  clientReq: { method?: string; url?: string | null; headers: ProxyRequestHeaders },
  upstreamAuthority: string | null,
  upstreamBasePath: string,
): { headers: ProxyRequestHeaders; path: string } {
  const headers = { ...clientReq.headers };

  let path = normalizeProxyRequestUrl(clientReq.url || '/');
  const isControlPath = path.startsWith('/mockserver');

  if (!isControlPath && upstreamAuthority) {
    delete headers.Host;
    headers.host = upstreamAuthority;
    stripAcceptEncoding(headers);
    stripInternalMockForgeHeaders(headers);
    if (upstreamBasePath) {
      path = joinUpstreamPath(upstreamBasePath, path);
    }
  }

  sanitizeForwardHeaders(clientReq.method || 'GET', headers);

  return { headers, path };
}

export function shouldForwardRequestBody(
  method: string,
  headers: ProxyRequestHeaders = {},
): boolean {
  const normalized = (method || 'GET').toUpperCase();
  if (NEVER_BODY_METHODS.has(normalized)) return false;
  if (BODYLESS_METHODS.has(normalized)) return hasRequestBody(headers);
  return true;
}
