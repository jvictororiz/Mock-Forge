import { gzipSync } from 'zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyMergeFields, getValueAtPath, setValueAtPath } from '../shared/jsonMergeUtils';
import { isSafeRouteRegex, matchesRoutePath, toMockServerPathPattern } from '../shared/routePathMatch';
import {
  formatUpstreamAuthority,
  normalizeProxyRequestUrl,
  rewriteProxyRequest,
  rewriteUpstreamLocation,
  shouldForwardRequestBody,
  stripHopByHopHeaders,
} from '../shared/proxyRequestUtils';
import { applyHeadersOverride, mergeValues } from '../shared/requestOverrideApply';
import { decodeHttpBody } from '../shared/httpBodyEncoding';
import {
  MockServerAdapter,
  environmentToExpectations,
} from '../electron/services/MockServerAdapter';
import type { Environment, Route } from '../shared/types';

describe('prototype pollution via merge paths', () => {
  it('does not pollute Object.prototype through __proto__ merge fields', () => {
    const merged = applyMergeFields(
      { a: 1 },
      JSON.parse('{"__proto__":{"polluted":"yes"}}'),
      ['__proto__.polluted'],
    ) as Record<string, unknown>;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(merged.a).toBe(1);
  });

  it('does not pollute through constructor.prototype merge fields', () => {
    applyMergeFields(
      { a: 1 },
      JSON.parse('{"constructor":{"prototype":{"polluted":"yes"}}}'),
      ['constructor.prototype.polluted'],
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('still merges a legit own "constructor" field as data', () => {
    const updated = setValueAtPath({ constructor: { name: 'a' } }, 'constructor.name', 'b');
    expect(getValueAtPath(updated, 'constructor.name')).toBe('b');
  });

  it('getValueAtPath only reads own properties', () => {
    expect(getValueAtPath({}, 'constructor')).toBeUndefined();
    expect(getValueAtPath({}, '__proto__')).toBeUndefined();
  });

  it('mergeValues shadows __proto__ instead of traversing it', () => {
    const merged = mergeValues({}, JSON.parse('{"__proto__":{"polluted":"yes"}}'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(JSON.stringify(merged)).toContain('polluted');
  });
});

describe('route regex safety', () => {
  it('rejects catastrophic-backtracking shapes', () => {
    for (const pattern of [
      '^/(a+)+$',
      '^/(.*)*$',
      '^/([a-z]+)*$',
      '^/(a|aa)+$',
      '^/.*.*$',
      '^/(\\w+\\s?)*$',
    ]) {
      expect(isSafeRouteRegex(pattern), pattern).toBe(false);
      // Falls back to literal matching instead of hanging the proxy.
      expect(matchesRoutePath(pattern, `/${'a'.repeat(40)}b`)).toBe(false);
      expect(toMockServerPathPattern(pattern)).not.toBe(pattern);
    }
  });

  it('keeps legitimate path patterns working', () => {
    for (const pattern of [
      '/teste/[^/]+/algumacoisa',
      '^/users/(\\d+)$',
      '^/(en|pt)/.*',
      '/home-bff/.*',
      '^/files/(.+)$',
      '^/(ab)+$',
      '^/(foo|bar)+$',
    ]) {
      expect(isSafeRouteRegex(pattern), pattern).toBe(true);
    }
    expect(matchesRoutePath('/teste/[^/]+/x', '/teste/1/x')).toBe(true);
  });

  it('supports Java-style leading inline flags MockServer accepts', () => {
    expect(matchesRoutePath('(?i)^/api/x$', '/API/X')).toBe(true);
    expect(matchesRoutePath('(?i)^/api/x$', '/api/y')).toBe(false);
  });
});

describe('proxy request rewriting', () => {
  it('keeps a non-default upstream port in the Host authority', () => {
    expect(formatUpstreamAuthority('localhost', 3000, 'HTTP')).toBe('localhost:3000');
    expect(formatUpstreamAuthority('api.example.com', 443, 'HTTPS')).toBe('api.example.com');
    expect(formatUpstreamAuthority('::1', 8080, 'HTTP')).toBe('[::1]:8080');
  });

  it('normalizes absolute-form request targets', () => {
    expect(normalizeProxyRequestUrl('http://api.example.com/users?page=1')).toBe('/users?page=1');
    expect(normalizeProxyRequestUrl('/users')).toBe('/users');
    expect(normalizeProxyRequestUrl('*')).toBe('*');
  });

  it('strips hop-by-hop headers and Connection-listed tokens', () => {
    const headers: Record<string, string> = {
      connection: 'keep-alive, x-hop',
      'x-hop': 'secret',
      'keep-alive': 'timeout=5',
      'proxy-authorization': 'Basic abc',
      'transfer-encoding': 'chunked',
      'x-keep': '1',
    };
    stripHopByHopHeaders(headers);
    expect(headers).toEqual({ 'x-keep': '1' });
  });

  it('forwards GET/OPTIONS bodies only when one was actually sent', () => {
    expect(shouldForwardRequestBody('GET', { 'content-length': '12' })).toBe(true);
    expect(shouldForwardRequestBody('GET', {})).toBe(false);
    expect(shouldForwardRequestBody('OPTIONS', { 'transfer-encoding': 'chunked' })).toBe(true);
    expect(shouldForwardRequestBody('HEAD', { 'content-length': '12' })).toBe(false);
    expect(shouldForwardRequestBody('POST', {})).toBe(true);
  });

  it('keeps content-length for a GET with a body', () => {
    const { headers } = rewriteProxyRequest(
      { method: 'GET', url: '/search', headers: { host: 'x', 'content-length': '12' } },
      'localhost:9200',
      '',
    );
    expect(headers['content-length']).toBe('12');
    expect(headers.host).toBe('localhost:9200');
  });

  it('rewrites upstream redirect Locations to relative references', () => {
    const headers: Record<string, string> = {
      location: 'http://localhost:3000/login?next=/home',
    };
    rewriteUpstreamLocation(headers, { host: 'localhost', port: 3000, scheme: 'HTTP' });
    expect(headers.location).toBe('/login?next=/home');

    const foreign: Record<string, string> = { location: 'https://other.example.com/x' };
    rewriteUpstreamLocation(foreign, { host: 'localhost', port: 3000, scheme: 'HTTP' });
    expect(foreign.location).toBe('https://other.example.com/x');
  });
});

describe('override header sanitization', () => {
  it('drops CRLF/invalid override headers instead of crashing the proxy', () => {
    const next = applyHeadersOverride(
      { host: 'localhost:1080' },
      {
        headers: { 'x-a': 'b\r\nInjected: 1', 'bad name': 'v', 'x-good': '1' },
        headersMode: 'merge',
        mergeHeaderFields: ['x-a', 'bad name', 'x-good'],
        bodyMode: 'replace',
        body: '{}',
      },
    );
    expect(next['x-a']).toBeUndefined();
    expect(next['bad name']).toBeUndefined();
    expect(next['x-good']).toBe('1');
  });
});

describe('captured body decoding', () => {
  it('caps gzip-bomb expansion', () => {
    const bomb = gzipSync(Buffer.alloc(32 * 1024 * 1024, 'a'));
    const decoded = decodeHttpBody(bomb, 'gzip');
    expect(decoded.length).toBeLessThan(1024 * 1024);
  });
});

describe('MockServer expectation sync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    MockServerAdapter.resetSyncState();
  });

  it('PUTs the new set before clearing only stale ids', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
      if (String(url).includes('retrieve')) {
        calls.push('retrieve');
        return {
          ok: true,
          json: async () => [{ id: 'keep-response' }, { id: 'stale-response' }],
          text: async () => '',
        };
      }
      const body = init?.body ? JSON.parse(init.body) : {};
      calls.push(`${String(url).split('/').pop()}:${body.id ?? ''}`);
      return { ok: true, json: async () => [], text: async () => '' };
    }));

    const adapter = new MockServerAdapter('http://127.0.0.1:11080');
    await adapter.syncExpectations([
      { id: 'keep-response', httpRequest: { method: 'GET', path: '^/a$' }, httpResponse: { statusCode: 200 } },
    ] as never);

    expect(calls).toEqual(['retrieve', 'expectation:keep-response', 'clear:stale-response']);
  });

  it('does not clear anything when an expectation is rejected', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
      if (String(url).includes('retrieve')) {
        return {
          ok: true,
          json: async () => [{ id: 'old-response' }],
          text: async () => '',
        };
      }
      const body = init?.body ? JSON.parse(init.body) : {};
      calls.push(`${String(url).split('/').pop()}:${body.id ?? ''}`);
      return { ok: false, json: async () => [], text: async () => 'rejected' };
    }));

    const adapter = new MockServerAdapter('http://127.0.0.1:11080');
    await expect(adapter.syncExpectations([
      { id: 'new-response', httpRequest: { method: 'GET', path: '^/a$' }, httpResponse: { statusCode: 200 } },
    ] as never)).rejects.toThrow('Failed to sync expectation');

    expect(calls).toEqual(['expectation:new-response']);
  });

  it('suffixes duplicate expectation ids from duplicate route ids', () => {
    const route = (path: string): Route => ({
      id: 'same-id',
      name: path,
      method: 'GET',
      path,
      action: 'mock',
      enabled: true,
      mockResponseEnabled: true,
      responses: [{ id: 'r1', name: 'Default', statusCode: 200, headers: {}, body: '{}' }],
      defaultResponseId: 'r1',
    });
    const env: Environment = {
      id: 'env-1',
      name: 'Test',
      port: 1080,
      routes: [route('/a'), route('/b')],
    };
    const ids = environmentToExpectations(env).map((exp) => exp.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('same-id-response');
    expect(ids).toContain('same-id-response-dup2');
  });
});
