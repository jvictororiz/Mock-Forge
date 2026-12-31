import type { MatchRule, RequestOverride } from './types';
import { matchesRoutePath } from './routePathMatch';
import { parseJsonBody, applyMergeFields, getValueAtPath } from './jsonMergeUtils';

export interface ProxyRequestMockRoute {
  method: string;
  path: string;
  requestOverride: RequestOverride;
  /** Variant match rules; absent/empty means the variant always applies. */
  rules?: MatchRule[];
  /** The route's default variant, used when no rule variant matches. */
  isDefault?: boolean;
}

const MERGE_HEADER_CANDIDATES = [
  'authorization',
  'token',
  'sessionid',
  'session-id',
  'x-auth-token',
  'x-access-token',
  'x-session-id',
];

export function defaultMergeHeaderFields(headers: Record<string, string>): string[] {
  const byLowerCase = new Map(
    Object.keys(headers).map((key) => [key.toLowerCase(), key]),
  );

  return MERGE_HEADER_CANDIDATES
    .map((candidate) => byLowerCase.get(candidate))
    .filter((key): key is string => !!key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function mergeValues(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return patch;
  }

  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = result[key];
    if (isPlainObject(current) && isPlainObject(value)) {
      result[key] = mergeValues(current, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function applyBodyMerge(
  incomingBody: string,
  requestOverride: RequestOverride,
): string {
  if (requestOverride.bodyMode !== 'merge') {
    return incomingBody;
  }

  const mergeFields = requestOverride.mergeFields ?? [];
  if (mergeFields.length === 0) {
    return incomingBody;
  }

  const incoming = parseJsonBody(incomingBody);
  if (incoming === null || typeof incoming !== 'object') {
    return incomingBody;
  }

  const override = parseJsonBody(requestOverride.body);
  if (override === null || typeof override !== 'object') {
    return incomingBody;
  }

  const merged = applyMergeFields(incoming, override, mergeFields);
  return JSON.stringify(merged);
}

export function applyBodyOverride(
  incomingBody: string,
  requestOverride: RequestOverride,
): string {
  if (!requestOverride.body?.trim()) {
    return incomingBody;
  }

  if (requestOverride.bodyMode === 'merge') {
    return applyBodyMerge(incomingBody, requestOverride);
  }

  return requestOverride.body;
}

export function applyHeadersOverride(
  incomingHeaders: Record<string, string>,
  requestOverride: RequestOverride,
  upstreamHost?: string | null,
): Record<string, string> {
  const source = requestOverride.headers || {};
  if (Object.keys(source).length === 0) {
    return incomingHeaders;
  }

  if (requestOverride.headersMode === 'merge') {
    const fields = requestOverride.mergeHeaderFields ?? [];
    if (fields.length === 0) {
      return incomingHeaders;
    }

    const next = { ...incomingHeaders };
    for (const field of fields) {
      if (source[field] !== undefined) {
        next[field] = source[field];
      }
    }
    return next;
  }

  const next = { ...source };
  if (upstreamHost) {
    next.Host = upstreamHost;
    next.host = upstreamHost;
  }
  return next;
}

export function shouldProxyApplyBodyMerge(requestOverride?: RequestOverride): boolean {
  if (!requestOverride || requestOverride.bodyMode !== 'merge') return false;
  return (requestOverride.mergeFields?.length ?? 0) > 0;
}

export function shouldProxyApplyBodyOverride(requestOverride?: RequestOverride): boolean {
  if (!requestOverride?.body?.trim()) return false;
  if (requestOverride.bodyMode === 'merge') {
    return shouldProxyApplyBodyMerge(requestOverride);
  }
  return true;
}

export function shouldProxyApplyHeadersOverride(requestOverride?: RequestOverride): boolean {
  const source = requestOverride?.headers || {};
  if (Object.keys(source).length === 0) return false;
  if (requestOverride?.headersMode === 'merge') {
    return (requestOverride.mergeHeaderFields?.length ?? 0) > 0;
  }
  return true;
}

export function shouldProxyApplyRequestOverride(requestOverride?: RequestOverride): boolean {
  return shouldProxyApplyBodyOverride(requestOverride)
    || shouldProxyApplyHeadersOverride(requestOverride);
}

/**
 * True when every rule matches the pristine incoming request. Rule values
 * are strings (as entered in the UI); body values compare stringified so a
 * rule on a numeric/boolean field ("149.9", "true") still matches.
 */
export function matchesMatchRules(
  rules: MatchRule[] | undefined,
  request: { headers?: Record<string, string>; query?: string; body?: string },
): boolean {
  if (!rules?.length) return true;
  const headers = request.headers ?? {};
  const headerByLower = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const query = new URLSearchParams(request.query ?? '');
  let parsedBody: unknown;
  let bodyParsed = false;

  return rules.every((rule) => {
    if (rule.type === 'header_equals') {
      return headerByLower.get(rule.key.toLowerCase()) === rule.value;
    }
    if (rule.type === 'query_param_equals') {
      return query.get(rule.key) === rule.value;
    }
    if (rule.type === 'body_field_equals') {
      if (!bodyParsed) {
        parsedBody = parseJsonBody(request.body);
        bodyParsed = true;
      }
      if (parsedBody === null || typeof parsedBody !== 'object') return false;
      const actual = getValueAtPath(parsedBody, rule.key);
      if (actual === undefined || actual === null || typeof actual === 'object') return false;
      return String(actual) === rule.value;
    }
    return false;
  });
}

export function findRequestMockRoute(
  method: string,
  url: string,
  routes: ProxyRequestMockRoute[],
  request: { headers?: Record<string, string>; body?: string } = {},
): ProxyRequestMockRoute | undefined {
  const [requestPath, query = ''] = (url || '/').split('?');
  const normalizedMethod = (method || 'GET').toUpperCase();
  const candidates = routes.filter((route) => (
    (route.method || 'GET').toUpperCase() === normalizedMethod
    && matchesRoutePath(route.path, requestPath || '/')
  ));
  if (candidates.length === 0) return undefined;

  const context = { headers: request.headers, query, body: request.body };
  // Rule variants first (most specific first, definition order breaks
  // ties), then the default variant — gated by its own rules when it has
  // any, so a non-matching default means "forward unmodified".
  const ruleVariants = candidates
    .filter((route) => (route.rules?.length ?? 0) > 0)
    .sort((a, b) => (b.rules?.length ?? 0) - (a.rules?.length ?? 0));
  const matched = ruleVariants.find((route) => matchesMatchRules(route.rules, context));
  if (matched) return matched;

  const fallback = candidates.find((route) => route.isDefault)
    ?? candidates.find((route) => !(route.rules?.length));
  if (fallback && matchesMatchRules(fallback.rules, context)) return fallback;
  return undefined;
}
