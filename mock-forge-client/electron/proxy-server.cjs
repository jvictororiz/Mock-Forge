#!/usr/bin/env node
'use strict';

const http = require('http');
const net = require('net');
const tls = require('tls');
const { randomUUID } = require('crypto');
const {
  rewriteProxyRequest,
  shouldForwardRequestBody,
  formatUpstreamAuthority,
  stripHopByHopHeaders,
  rewriteUpstreamLocation,
  normalizeProxyRequestUrl,
  joinUpstreamPath,
} = require('./proxyRequestUtils.cjs');
const {
  applyBodyOverride,
  applyHeadersOverride,
  findRequestMockRoute,
  getMockedRequestPathsFromOverride,
  shouldProxyApplyBodyOverride,
  shouldProxyApplyRequestOverride,
} = require('./proxyOverrideUtils.cjs');
const { forwardDirectUpstream, headersToRecord } = require('./proxyUpstream.cjs');
const { normalizeCapturedBody } = require('./proxyBodyUtils.cjs');
const { attachClientDisconnectMonitor } = require('./proxyClientMonitor.cjs');
const { shouldInterceptForMock } = require('./proxyRouteMatch.cjs');
const { TRAFFIC_BODY_CAPTURE_LIMIT } = require('./constants.cjs');
const {
  MOCKFORGE_CLIENT_IP_HEADER,
  MOCKFORGE_CLIENT_UA_HEADER,
  MOCKFORGE_RESPONSE_MARKER_HEADER,
  MOCKFORGE_REQUEST_MARKER_HEADER,
  MOCKFORGE_REQUEST_BODY_PATHS_HEADER,
  MOCKFORGE_REQUEST_HEADER_FIELDS_HEADER,
  MOCKFORGE_FORCED_EXECUTION_HEADER,
  MOCKFORGE_REQUEST_ID_HEADER,
} = require('./mockforgeHeaders.cjs');

// The modules above (except proxyUpstream/proxyClientMonitor) are generated
// from shared/ by scripts/build-proxy.js — edit the TypeScript sources.

// Intercepted requests are buffered whole (override merge + MockServer
// retry), so an unbounded body is an unbounded memory allocation any LAN
// client can trigger. 64 MB is far above API payloads this tool mocks;
// larger uploads belong on the streaming passthrough path.
const MAX_INTERCEPTED_BODY_BYTES = 64 * 1024 * 1024;

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_INTERCEPTED_BODY_BYTES) {
        // Stop buffering but keep draining: destroying the socket here
        // would prevent the client from ever seeing the 413.
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        const err = new Error(
          `Request body exceeds ${MAX_INTERCEPTED_BODY_BYTES} bytes for a mocked route`,
        );
        err.code = 'MOCKFORGE_BODY_TOO_LARGE';
        reject(err);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1'
    || address === '::1'
    || address === '::ffff:127.0.0.1';
}
const SHUTDOWN_GRACE_MS = 5000;
const MOCKSERVER_RETRY_ATTEMPTS = 3;
const MOCKSERVER_RETRY_DELAY_MS = 50;
let adbReverseActive = true;

function applyClientMetadataHeaders(headers, clientIp, userAgent) {
  headers[MOCKFORGE_CLIENT_IP_HEADER] = clientIp;
  if (userAgent) {
    headers[MOCKFORGE_CLIENT_UA_HEADER] = userAgent;
  }
}

const publicPort = Number(process.argv[2]);
const targetPort = Number(process.argv[3]);
const bindHost = process.argv[4] || '0.0.0.0';
const bindHosts = [bindHost];

let upstreamConfig = null;
let interceptRoutes = [];
let requestMockRoutes = [];
let shuttingDown = false;
let activeConnections = 0;

function applyUpstreamConfig(config) {
  upstreamConfig = config || null;
}

function applyInterceptRoutes(routes) {
  interceptRoutes = Array.isArray(routes) ? routes : [];
}

function applyRequestMockRoutes(routes) {
  requestMockRoutes = Array.isArray(routes) ? routes : [];
}

try {
  const rawConfig = process.argv[5];
  if (rawConfig) {
    applyUpstreamConfig(JSON.parse(rawConfig));
  }
} catch {
  // ignore invalid startup config
}

let requestCount = 0;
const servers = [];

function sendTrafficRecord(record) {
  if (process.send) {
    process.send({ type: 'traffic', record });
  }
}

function sendInstabilityLog(entry) {
  if (process.send) {
    process.send({
      type: 'instability-log',
      entry: {
        timestamp: new Date().toISOString(),
        ...entry,
      },
    });
  }
  console.warn(`[MockForge proxy][instability] ${JSON.stringify(entry)}`);
}

function sendFailedTrafficRecord(meta, reason, instabilityKind = 'connection_failed') {
  sendInstabilityLog({
    category: 'request',
    kind: instabilityKind,
    message: reason,
    correlationId: meta.requestId,
    details: {
      method: meta.method,
      path: meta.path,
      clientIp: meta.clientIp,
      userAgent: meta.userAgent,
    },
  });
  sendTrafficRecord({
    id: meta.requestId,
    timestamp: meta.timestamp || new Date().toISOString(),
    method: meta.method,
    path: meta.path,
    headers: meta.requestHeaders || {},
    body: meta.requestBody || '',
    clientIp: meta.clientIp,
    userAgent: meta.userAgent,
    durationMs: Date.now() - (meta.startedAt || Date.now()),
    recordType: 'request',
    pending: false,
    connectionFailed: true,
    instabilityKind,
    instabilityMessage: reason,
  });
}

function getClientInstabilityFields(monitor) {
  const snapshot = monitor?.getDisconnectSnapshot?.();
  if (!snapshot?.clientDisconnected) {
    return {};
  }

  const message = snapshot.disconnectReason
    ? `Client disconnected: ${snapshot.disconnectReason}`
    : 'Client disconnected during response';

  return {
    clientInstability: true,
    instabilityKind: 'client_disconnect',
    instabilityMessage: snapshot.bytesNotDelivered > 0
      ? `${message} (${snapshot.bytesNotDelivered} bytes not delivered)`
      : message,
  };
}

function headerValue(headers, name) {
  if (!headers || !name) return undefined;
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry?.[1];
}

function isValidUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isForcedExecution(headers) {
  return headerValue(headers, MOCKFORGE_FORCED_EXECUTION_HEADER) === '1';
}

function inferTrafficMockStatus(responseHeaders) {
  return {
    mockedRequest: headerValue(responseHeaders, MOCKFORGE_REQUEST_MARKER_HEADER) === '1',
    mockedResponse: headerValue(responseHeaders, MOCKFORGE_RESPONSE_MARKER_HEADER) === '1',
  };
}

function parseStringArrayHeader(value) {
  if (!value?.trim()) return undefined;
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return undefined;
    const items = parsed.filter((item) => typeof item === 'string' && item.length > 0);
    return items.length > 0 ? items : undefined;
  } catch {
    return undefined;
  }
}

function inferTrafficMockPaths(responseHeaders) {
  return {
    mockedRequestBodyPaths: parseStringArrayHeader(
      headerValue(responseHeaders, MOCKFORGE_REQUEST_BODY_PATHS_HEADER),
    ),
    mockedRequestHeaderFields: parseStringArrayHeader(
      headerValue(responseHeaders, MOCKFORGE_REQUEST_HEADER_FIELDS_HEADER),
    ),
  };
}

function mergeMockedRequestPaths(primary, secondary) {
  const mockedRequestBodyPaths = [
    ...(primary?.mockedRequestBodyPaths ?? []),
    ...(secondary?.mockedRequestBodyPaths ?? []),
  ];
  const mockedRequestHeaderFields = [
    ...(primary?.mockedRequestHeaderFields ?? []),
    ...(secondary?.mockedRequestHeaderFields ?? []),
  ];

  return {
    mockedRequestBodyPaths: mockedRequestBodyPaths.length > 0
      ? [...new Set(mockedRequestBodyPaths)]
      : undefined,
    mockedRequestHeaderFields: mockedRequestHeaderFields.length > 0
      ? [...new Set(mockedRequestHeaderFields)]
      : undefined,
  };
}

function captureBodyChunk(chunks, sizeRef, limit, chunk) {
  if (sizeRef.value >= limit) {
    return true;
  }

  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  const remaining = limit - sizeRef.value;

  if (buffer.length > remaining) {
    chunks.push(buffer.subarray(0, remaining));
    sizeRef.value = limit;
    return true;
  }

  chunks.push(buffer);
  sizeRef.value += buffer.length;
  return false;
}

function releaseConnection() {
  activeConnections = Math.max(0, activeConnections - 1);
  if (process.send) {
    process.send({ type: 'active-connections', count: activeConnections });
  }
}

function handleMockServerProxyResponse(proxyRes, clientRes, meta, monitor, releaseOnce) {
  const responseBodyChunks = [];
  const responseBodySize = { value: 0 };
  let responseBodyTruncated = false;
  let responseEnded = false;
  const forwardedHeaders = { ...proxyRes.headers };
  stripHopByHopHeaders(forwardedHeaders);
  rewriteUpstreamLocation(forwardedHeaders, upstreamConfig);
  const responseHeaders = headersToRecord(forwardedHeaders);

  monitor.markHeadersSent(proxyRes.statusCode ?? 502);
  clientRes.writeHead(proxyRes.statusCode ?? 502, forwardedHeaders);

  proxyRes.on('data', (chunk) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    monitor.markUpstreamChunk(buffer.length);
    if (monitor.writeToClient(buffer) === false && !clientRes.destroyed) {
      proxyRes.pause();
      clientRes.once('drain', () => {
        if (!responseEnded) proxyRes.resume();
      });
    }
    if (captureBodyChunk(
      responseBodyChunks,
      responseBodySize,
      TRAFFIC_BODY_CAPTURE_LIMIT,
      chunk,
    )) {
      responseBodyTruncated = true;
    }
  });

  const finalizeResponse = () => {
    releaseOnce();
    const durationMs = Date.now() - meta.startedAt;
    const rawBody = Buffer.concat(responseBodyChunks);
    const normalized = normalizeCapturedBody(rawBody, responseHeaders);
    const mockStatus = inferTrafficMockStatus(normalized.headers);
    const mockPaths = mergeMockedRequestPaths(
      meta.mockPaths,
      inferTrafficMockPaths(normalized.headers),
    );
    const instabilityFields = getClientInstabilityFields(monitor);

    if (process.send) {
      process.send({
        type: 'timing',
        id: meta.requestId,
        durationMs,
      });
    }

    sendTrafficRecord({
      id: meta.requestId,
      timestamp: meta.timestamp,
      method: meta.method,
      path: meta.path,
      headers: meta.requestHeaders,
      body: meta.requestBody || '',
      clientIp: meta.clientIp,
      userAgent: meta.userAgent,
      responseStatus: proxyRes.statusCode,
      responseHeaders: normalized.headers,
      responseBody: normalized.body,
      responseBodyTruncated,
      responseReason: proxyRes.statusMessage,
      durationMs,
      mockedRequest: mockStatus.mockedRequest || !!meta.requestMockApplied,
      mockedResponse: mockStatus.mockedResponse,
      mockedRequestBodyPaths: mockPaths.mockedRequestBodyPaths,
      mockedRequestHeaderFields: mockPaths.mockedRequestHeaderFields,
      forcedExecution: isForcedExecution(meta.requestHeaders),
      pending: false,
      ...instabilityFields,
    });

    if (instabilityFields.clientInstability) {
      sendInstabilityLog({
        category: 'proxy',
        kind: 'client_disconnect',
        message: instabilityFields.instabilityMessage || 'Client disconnected during response stream',
        correlationId: meta.requestId,
        details: monitor.getFullSnapshot?.() || monitor.getDisconnectSnapshot(),
      });
    }
  };

  proxyRes.on('end', () => {
    responseEnded = true;
    monitor.markUpstreamComplete(proxyRes.statusCode ?? 502);
    monitor.finishWhenDrained(() => {
      if (!clientRes.writableEnded && !clientRes.destroyed) {
        clientRes.end();
      }
      finalizeResponse();
    });
  });

  proxyRes.on('error', (err) => {
    if (responseEnded) return;
    responseEnded = true;
    monitor.markUpstreamComplete(proxyRes.statusCode ?? 502);
    releaseOnce();
    if (!clientRes.headersSent && !clientRes.destroyed) {
      clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
      clientRes.end('MockForge proxy could not read MockServer response');
    } else if (!clientRes.destroyed) {
      // Destroy, don't end(): a gracefully ended partial chunked body
      // looks like a complete response to the client.
      clientRes.destroy();
    }
    sendFailedTrafficRecord(
      meta,
      err?.message || 'MockServer response stream closed unexpectedly',
      'mockserver_unreachable',
    );
  });

  proxyRes.on('aborted', () => {
    proxyRes.emit('error', new Error('MockServer aborted the response'));
  });
}

function getClientIp(clientReq) {
  const addr = clientReq.socket?.remoteAddress;
  if (!addr) return 'unknown';
  if (addr.startsWith('::ffff:')) return addr.slice(7);
  if (addr === '::1') return '127.0.0.1';
  return addr;
}

function forwardToMockServer(clientReq, clientRes, requestId, startedAt, clientIp, userAgent, releaseOnce) {
  const upstreamAuthority = upstreamConfig?.host
    ? formatUpstreamAuthority(upstreamConfig.host, upstreamConfig.port, upstreamConfig.scheme)
    : null;
  const upstreamBasePath = upstreamConfig?.basePath || '';
  const method = clientReq.method || 'GET';
  const url = normalizeProxyRequestUrl(clientReq.url || '/');
  const requestPath = url.split('?')[0] || '/';
  const monitor = attachClientDisconnectMonitor(clientReq, clientRes, {
    requestId,
    method,
    path: requestPath,
    clientIp,
    userAgent,
    route: 'mockserver',
  });
  const incomingHeaders = headersToRecord(clientReq.headers);

  const buildTrafficMeta = (
    requestBody = '',
    capturedHeaders = incomingHeaders,
    mockPaths = {},
    requestMockApplied = false,
  ) => ({
    requestId,
    startedAt,
    timestamp: new Date().toISOString(),
    method,
    path: requestPath,
    requestHeaders: {
      ...capturedHeaders,
      'x-mockforge-request-id': requestId,
    },
    requestBody,
    clientIp,
    userAgent,
    mockPaths,
    requestMockApplied,
  });

  const startForward = (bodyBuffer) => {
    // Select the override variant only now: rule variants match against
    // the pristine headers/query/body before any mutation.
    const mockRoute = findRequestMockRoute(method, url, requestMockRoutes, {
      headers: incomingHeaders,
      body: bodyBuffer ? bodyBuffer.toString('utf8') : '',
    });
    const requestOverride = mockRoute?.requestOverride;
    const { headers, path } = rewriteProxyRequest(
      { method, url, headers: clientReq.headers },
      upstreamAuthority,
      upstreamBasePath,
    );

    let finalHeaders = headers;
    let finalBody = bodyBuffer ?? Buffer.alloc(0);

    if (requestOverride) {
      if (shouldProxyApplyBodyOverride(requestOverride)) {
        if (requestOverride.bodyMode === 'merge') {
          // Merge is a JSON-text operation. Running a binary/non-JSON body
          // through a lossy utf8 round-trip would corrupt it even though
          // the merge then decides to change nothing — keep the original
          // bytes unless the body really is JSON.
          const text = finalBody.toString('utf8');
          let isJson = false;
          try {
            JSON.parse(text);
            isJson = true;
          } catch {
            isJson = false;
          }
          if (isJson) {
            finalBody = Buffer.from(applyBodyOverride(text, requestOverride), 'utf8');
          }
        } else {
          finalBody = Buffer.from(
            applyBodyOverride(finalBody.toString('utf8'), requestOverride),
            'utf8',
          );
        }
      }
      finalHeaders = applyHeadersOverride(finalHeaders, requestOverride, upstreamAuthority);
    }

    finalHeaders['x-mockforge-request-id'] = requestId;
    applyClientMetadataHeaders(finalHeaders, clientIp, userAgent);

    // Always reconcile Content-Length with the bytes actually sent: a
    // stale length (body dropped/replaced) makes MockServer wait for
    // bytes that never arrive, hanging the request.
    if (
      finalBody.length > 0
      || headerValue(finalHeaders, 'content-length') !== undefined
    ) {
      delete finalHeaders['Content-Length'];
      finalHeaders['content-length'] = String(finalBody.length);
      delete finalHeaders['transfer-encoding'];
      delete finalHeaders['Transfer-Encoding'];
    }

    const mockPaths = requestOverride
      ? getMockedRequestPathsFromOverride(requestOverride)
      : {};
    const requestMockApplied = !!requestOverride
      && shouldProxyApplyRequestOverride(requestOverride);

    const trafficMeta = buildTrafficMeta(
      finalBody.length > 0 ? finalBody.toString('utf8') : '',
      headersToRecord(finalHeaders),
      mockPaths,
      requestMockApplied,
    );

    const requestOptions = {
      hostname: '127.0.0.1',
      port: targetPort,
      path,
      method,
      headers: finalHeaders,
    };

    let attempt = 0;

    let clientGone = false;
    let activeProxyReq = null;

    const handleProxyError = (err) => {
      releaseOnce();
      if (clientGone) {
        sendFailedTrafficRecord(
          trafficMeta,
          'Client disconnected before MockServer responded',
          'client_disconnect',
        );
        return;
      }
      if (!clientRes.headersSent && !clientRes.destroyed) {
        clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
        clientRes.end('MockForge proxy could not reach MockServer');
      } else if (!clientRes.destroyed) {
        clientRes.destroy();
      }
      sendFailedTrafficRecord(
        trafficMeta,
        err?.message || 'Could not reach MockServer',
        'mockserver_unreachable',
      );
    };

    const dispatch = () => {
      attempt += 1;
      let proxyReq;
      try {
        proxyReq = http.request(
          requestOptions,
          (proxyRes) => {
            handleMockServerProxyResponse(proxyRes, clientRes, trafficMeta, monitor, releaseOnce);
          },
        );
      } catch (err) {
        // e.g. an invalid header that slipped past sanitization: fail
        // this request, never crash the proxy process for everyone.
        handleProxyError(err);
        return;
      }
      activeProxyReq = proxyReq;

      proxyReq.on('error', (err) => {
        if (!clientGone && !clientRes.headersSent && attempt < MOCKSERVER_RETRY_ATTEMPTS) {
          setTimeout(dispatch, MOCKSERVER_RETRY_DELAY_MS);
          return;
        }
        handleProxyError(err);
      });

      if (finalBody.length > 0) {
        proxyReq.end(finalBody);
      } else {
        proxyReq.end();
      }
    };

    // Client disconnect while MockServer/upstream is still thinking
    // (delayed mock, hung forward): abort instead of leaking the socket
    // and a forever-pending traffic record.
    clientRes.on('close', () => {
      if (clientRes.writableEnded) return;
      clientGone = true;
      activeProxyReq?.destroy(new Error('Client disconnected'));
    });

    dispatch();
  };

  if (shouldForwardRequestBody(method, clientReq.headers)) {
    readRequestBody(clientReq)
      .then((bodyBuffer) => {
        startForward(bodyBuffer);
      })
      .catch((err) => {
        releaseOnce();
        const trafficMeta = buildTrafficMeta();
        const tooLarge = err?.code === 'MOCKFORGE_BODY_TOO_LARGE';
        if (!clientRes.headersSent && !clientRes.destroyed) {
          clientRes.writeHead(tooLarge ? 413 : 400, { 'Content-Type': 'text/plain' });
          clientRes.end(tooLarge
            ? 'MockForge proxy: request body too large for a mocked route'
            : 'MockForge proxy could not read request body');
        } else if (!clientRes.destroyed) {
          clientRes.destroy();
        }
        sendFailedTrafficRecord(
          trafficMeta,
          err?.message || 'Could not read request body',
        );
      });
    return;
  }

  // Drain a body we are not forwarding (HEAD/TRACE) for keep-alive reuse.
  clientReq.resume();
  startForward(Buffer.alloc(0));
}

function forward(clientReq, clientRes) {
  if (shuttingDown) {
    clientRes.writeHead(503, { 'Content-Type': 'text/plain' });
    clientRes.end('MockForge proxy is shutting down');
    return;
  }

  activeConnections += 1;
  if (process.send) {
    process.send({ type: 'active-connections', count: activeConnections });
  }

  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    releaseConnection();
  };

  requestCount += 1;
  const url = normalizeProxyRequestUrl(clientReq.url || '/');
  const method = clientReq.method || 'GET';
  const requestHeaders = headersToRecord(clientReq.headers);
  const clientTraceId = headerValue(requestHeaders, MOCKFORGE_REQUEST_ID_HEADER);
  const requestId = clientTraceId && isValidUuid(clientTraceId) ? clientTraceId : randomUUID();
  const startedAt = Date.now();
  const clientIp = getClientIp(clientReq);
  const userAgent = requestHeaders['user-agent'] || requestHeaders['User-Agent'];
  const requestPath = url.split('?')[0] || '/';
  const trafficMeta = {
    requestId,
    startedAt,
    timestamp: new Date(startedAt).toISOString(),
    method,
    path: requestPath,
    requestHeaders: {
      ...requestHeaders,
      'x-mockforge-request-id': requestId,
    },
    requestBody: '',
    clientIp,
    userAgent,
  };

  if (process.send) {
    process.send({ type: 'request', count: requestCount });
  }

  const isControlPath = url.startsWith('/mockserver');
  if (isControlPath && !isLoopbackAddress(clientReq.socket?.remoteAddress)) {
    // The proxy binds 0.0.0.0 so phones/emulators can reach it, but the
    // MockServer admin API (clear/replace expectations, retrieve recorded
    // requests incl. Authorization headers) must not be reachable from
    // the LAN through it. Local tooling keeps working via loopback.
    releaseOnce();
    clientRes.writeHead(403, { 'Content-Type': 'text/plain' });
    clientRes.end('MockForge: MockServer control API is only available from localhost');
    sendInstabilityLog({
      category: 'proxy',
      kind: 'connection_failed',
      message: `Blocked non-loopback MockServer control request from ${clientIp}`,
      correlationId: requestId,
      details: { method, path: requestPath, clientIp, userAgent },
    });
    return;
  }
  if (!isControlPath) {
    sendTrafficRecord({
      id: requestId,
      timestamp: trafficMeta.timestamp,
      method,
      path: requestPath,
      headers: trafficMeta.requestHeaders,
      body: '',
      clientIp,
      userAgent,
      pending: true,
      durationMs: 0,
      recordType: 'request',
    });
  }

  const shouldUseMockServer = isControlPath || shouldInterceptForMock(method, url, interceptRoutes);
  const canPassthrough = upstreamConfig?.host && upstreamConfig?.scheme;

  if (!shouldUseMockServer && canPassthrough) {
    const monitor = attachClientDisconnectMonitor(clientReq, clientRes, {
      requestId,
      method,
      path: requestPath,
      clientIp,
      userAgent,
      route: 'passthrough',
    });

    forwardDirectUpstream(clientReq, clientRes, upstreamConfig, (result) => {
      releaseOnce();
      const instabilityFields = getClientInstabilityFields(monitor);
      const connectionFailed = result.connectionFailed === true;

      if (process.send) {
        process.send({
          type: 'timing',
          id: requestId,
          durationMs: result.durationMs,
        });
      }

      sendTrafficRecord({
        id: requestId,
        timestamp: trafficMeta.timestamp,
        method,
        path: requestPath,
        headers: trafficMeta.requestHeaders,
        body: result.requestBody,
        clientIp,
        userAgent,
        responseStatus: result.responseStatus,
        responseHeaders: result.responseHeaders,
        responseBody: result.responseBody,
        responseBodyTruncated: result.responseBodyTruncated,
        responseReason: result.responseReason,
        durationMs: result.durationMs,
        mockedRequest: false,
        mockedResponse: false,
        forcedExecution: isForcedExecution(requestHeaders),
        connectionFailed,
        instabilityKind: connectionFailed
          ? (result.clientDisconnected ? 'client_disconnect' : 'upstream_error')
          : instabilityFields.instabilityKind,
        instabilityMessage: connectionFailed
          ? (result.errorMessage || 'Upstream connection failed')
          : instabilityFields.instabilityMessage,
        clientInstability: instabilityFields.clientInstability,
        pending: false,
      });
    }, monitor);
    return;
  }

  forwardToMockServer(clientReq, clientRes, requestId, startedAt, clientIp, userAgent, releaseOnce);
}

function listenOn(host) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(forward);

    server.on('connect', (_req, clientSocket) => {
      clientSocket.write(
        'HTTP/1.1 502 HTTPS Not Supported\r\n' +
        'Content-Type: text/plain\r\n' +
        'Connection: close\r\n\r\n' +
        'MockForge only supports HTTP, not HTTPS.',
      );
      clientSocket.destroy();
    });

    // WebSocket (and other Upgrade) requests: without a handler Node
    // leaves the socket hanging until the client times out. Tunnel
    // passthrough upgrades to the upstream; mocked routes cannot be
    // upgraded, so fail those fast and visibly instead.
    server.on('upgrade', (clientReq, clientSocket, head) => {
      const url = normalizeProxyRequestUrl(clientReq.url || '/');
      const method = clientReq.method || 'GET';
      const requestPath = url.split('?')[0] || '/';
      const canPassthrough = upstreamConfig?.host && upstreamConfig?.scheme
        && !url.startsWith('/mockserver')
        && !shouldInterceptForMock(method, url, interceptRoutes);

      if (shuttingDown || !canPassthrough) {
        clientSocket.write(
          'HTTP/1.1 501 Not Implemented\r\n' +
          'Content-Type: text/plain\r\n' +
          'Connection: close\r\n\r\n' +
          'MockForge does not support protocol upgrades for mocked routes or without an upstream.',
        );
        clientSocket.destroy();
        return;
      }

      const useHttps = upstreamConfig.scheme === 'HTTPS';
      const port = upstreamConfig.port || (useHttps ? 443 : 80);
      const authority = formatUpstreamAuthority(upstreamConfig.host, port, upstreamConfig.scheme);
      const path = upstreamConfig.basePath
        ? joinUpstreamPath(upstreamConfig.basePath, url)
        : url;
      const requestId = randomUUID();
      const startedAt = Date.now();
      const clientIp = getClientIp(clientReq);
      const userAgent = clientReq.headers['user-agent'];

      activeConnections += 1;
      if (process.send) {
        process.send({ type: 'active-connections', count: activeConnections });
      }
      let released = false;
      const releaseOnce = () => {
        if (released) return;
        released = true;
        releaseConnection();
        sendTrafficRecord({
          id: requestId,
          timestamp: new Date(startedAt).toISOString(),
          method,
          path: requestPath,
          headers: headersToRecord(clientReq.headers),
          body: '',
          clientIp,
          userAgent,
          durationMs: Date.now() - startedAt,
          recordType: 'request',
          pending: false,
        });
      };
      sendTrafficRecord({
        id: requestId,
        timestamp: new Date(startedAt).toISOString(),
        method,
        path: requestPath,
        headers: headersToRecord(clientReq.headers),
        body: '',
        clientIp,
        userAgent,
        pending: true,
        durationMs: 0,
        recordType: 'request',
      });

      const upstreamSocket = useHttps
        ? tls.connect({ host: upstreamConfig.host, port, servername: upstreamConfig.host, rejectUnauthorized: false })
        : net.connect({ host: upstreamConfig.host, port });

      upstreamSocket.on('error', () => {
        if (!clientSocket.destroyed) {
          clientSocket.write(
            'HTTP/1.1 502 Bad Gateway\r\n' +
            'Content-Type: text/plain\r\n' +
            'Connection: close\r\n\r\n' +
            'MockForge proxy could not reach upstream',
          );
          clientSocket.destroy();
        }
        releaseOnce();
      });
      clientSocket.on('error', () => {
        upstreamSocket.destroy();
        releaseOnce();
      });
      clientSocket.on('close', () => {
        upstreamSocket.destroy();
        releaseOnce();
      });
      upstreamSocket.on('close', () => {
        clientSocket.destroy();
        releaseOnce();
      });

      const connectEvent = useHttps ? 'secureConnect' : 'connect';
      upstreamSocket.on(connectEvent, () => {
        const lines = [`${method} ${path} HTTP/1.1`];
        for (let i = 0; i < clientReq.rawHeaders.length; i += 2) {
          const name = clientReq.rawHeaders[i];
          const lower = name.toLowerCase();
          if (lower === 'host') continue;
          if (lower.startsWith('x-mockforge-')) continue;
          lines.push(`${name}: ${clientReq.rawHeaders[i + 1]}`);
        }
        lines.push(`Host: ${authority}`);
        upstreamSocket.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head?.length) upstreamSocket.write(head);
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });
    });

    server.on('error', reject);
    server.listen(publicPort, host, () => {
      servers.push(server);
      resolve(host);
    });
  });
}

async function main() {
  const bound = [];
  for (const host of bindHosts) {
    try {
      bound.push(await listenOn(host));
    } catch (err) {
      console.error(`[proxy] failed to bind ${host}:${publicPort}:`, err.message);
    }
  }

  if (bound.length === 0) {
    process.exit(1);
  }

  console.log(`[proxy] listening on ${bound.map((h) => `${h}:${publicPort}`).join(', ')} -> 127.0.0.1:${targetPort}`);
  if (upstreamConfig?.host) {
    console.log(
      `[proxy] upstream passthrough: ${upstreamConfig.scheme}://${upstreamConfig.host}:${upstreamConfig.port || ''}${upstreamConfig.basePath || ''}`,
    );
  }
  if (process.send) {
    process.send({ type: 'ready', hosts: bound });
  }
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const server of servers) {
    server.close();
  }

  const exitWhenDrained = () => {
    if (process.send) {
      process.send({ type: 'shutdown-complete', activeConnections });
    }
    process.exit(0);
  };

  if (activeConnections <= 0) {
    exitWhenDrained();
    return;
  }

  setTimeout(exitWhenDrained, SHUTDOWN_GRACE_MS);
}

process.on('message', (msg) => {
  if (msg?.type === 'upstream') {
    applyUpstreamConfig(msg.config ?? null);
    if (process.send) {
      process.send({ type: 'upstream-updated' });
    }
  }
  if (msg?.type === 'intercept-routes') {
    applyInterceptRoutes(msg.routes);
    if (process.send) {
      process.send({ type: 'intercept-routes-updated' });
    }
  }
  if (msg?.type === 'request-mock-routes') {
    applyRequestMockRoutes(msg.routes);
    if (process.send) {
      process.send({ type: 'request-mock-routes-updated' });
    }
  }
  if (msg?.type === 'shutdown') {
    shutdown();
  }
  if (msg?.type === 'adb-status') {
    adbReverseActive = msg.active !== false;
  }
});

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

main().catch((err) => {
  console.error('[proxy] fatal:', err);
  process.exit(1);
});
