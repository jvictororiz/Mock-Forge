'use strict';

const http = require('http');
const https = require('https');
const {
  rewriteProxyRequest,
  shouldForwardRequestBody,
  formatUpstreamAuthority,
  stripHopByHopHeaders,
  rewriteUpstreamLocation,
} = require('./proxyRequestUtils.cjs');
const { normalizeCapturedBody } = require('./proxyBodyUtils.cjs');
const { TRAFFIC_BODY_CAPTURE_LIMIT } = require('./constants.cjs');

function headersToRecord(headers) {
  const result = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (value === undefined) continue;
    // Set-Cookie must never be comma-joined: Expires dates contain commas,
    // so joining makes the captured value unparseable. Newline-join keeps
    // each cookie intact for display.
    result[key] = Array.isArray(value)
      ? value.join(key.toLowerCase() === 'set-cookie' ? '\n' : ', ')
      : String(value);
  }
  return result;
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

function forwardDirectUpstream(clientReq, clientRes, upstreamConfig, onComplete, monitor) {
  const upstreamHost = upstreamConfig.host;
  const upstreamBasePath = upstreamConfig.basePath || '';
  const useHttps = upstreamConfig.scheme === 'HTTPS';
  const port = upstreamConfig.port || (useHttps ? 443 : 80);
  const authority = formatUpstreamAuthority(upstreamHost, port, upstreamConfig.scheme);

  const { headers, path } = rewriteProxyRequest(
    clientReq,
    authority,
    upstreamBasePath,
  );

  const requestModule = useHttps ? https : http;
  const startedAt = Date.now();
  const requestBodyChunks = [];
  let requestBody = '';
  let completed = false;
  let clientGone = false;

  const complete = (result) => {
    if (completed) return;
    completed = true;
    onComplete?.(result);
  };

  let proxyReq;
  try {
    proxyReq = requestModule.request(
      {
        hostname: upstreamHost,
        port,
        path,
        method: clientReq.method,
        headers,
        // Dev-tool parity with the MockServer forward path, which trusts
        // self-signed upstream certificates: the same https://localhost
        // backend must not work for mocked routes and 502 for passthrough.
        // The upstream is explicitly configured by the user.
        ...(useHttps ? { rejectUnauthorized: false } : {}),
      },
      (proxyRes) => {
        const responseBodyChunks = [];
        const responseBodySize = { value: 0 };
        let responseBodyTruncated = false;
        let responseEnded = false;

        const responseHeaders = { ...proxyRes.headers };
        stripHopByHopHeaders(responseHeaders);
        rewriteUpstreamLocation(responseHeaders, upstreamConfig);
        const capturedHeaders = headersToRecord(responseHeaders);

        monitor?.markHeadersSent(proxyRes.statusCode ?? 502);
        clientRes.writeHead(proxyRes.statusCode ?? 502, responseHeaders);

        proxyRes.on('data', (chunk) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          monitor?.markUpstreamChunk(buffer.length);
          const flushed = monitor
            ? monitor.writeToClient(buffer)
            : clientRes.write(buffer);
          // Backpressure: a slow client must pause the upstream instead
          // of buffering an unbounded response in proxy memory.
          if (flushed === false && !clientGone) {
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

        proxyRes.on('end', () => {
          responseEnded = true;
          const finish = () => {
            if (!clientRes.writableEnded && !clientRes.destroyed) {
              clientRes.end();
            }
            const rawBody = Buffer.concat(responseBodyChunks);
            const normalized = normalizeCapturedBody(rawBody, capturedHeaders);
            complete({
              durationMs: Date.now() - startedAt,
              responseStatus: proxyRes.statusCode,
              responseHeaders: normalized.headers,
              responseBody: normalized.body,
              responseBodyTruncated,
              responseReason: proxyRes.statusMessage,
              requestBody,
            });
          };

          monitor?.markUpstreamComplete(proxyRes.statusCode ?? 502);
          if (monitor?.finishWhenDrained) {
            monitor.finishWhenDrained(finish);
          } else {
            finish();
          }
        });

        // A reset mid-body is NOT a successful truncated response: destroy
        // the client socket so it cannot mistake a partial chunked body
        // for a complete one, and record the failure as such.
        const onResponseError = (err) => {
          if (responseEnded) return;
          responseEnded = true;
          // Upstream failed, not the client: don't let the disconnect
          // monitor misreport this as a client disconnect.
          monitor?.markUpstreamComplete(proxyRes.statusCode ?? 502);
          if (!clientRes.destroyed) clientRes.destroy();
          const rawBody = Buffer.concat(responseBodyChunks);
          const normalized = normalizeCapturedBody(rawBody, capturedHeaders);
          complete({
            durationMs: Date.now() - startedAt,
            responseStatus: proxyRes.statusCode,
            responseHeaders: normalized.headers,
            responseBody: normalized.body,
            responseBodyTruncated,
            responseReason: proxyRes.statusMessage,
            requestBody,
            connectionFailed: true,
            clientDisconnected: clientGone,
            errorMessage: clientGone
              ? 'Client disconnected during response'
              : (err?.message || 'Upstream connection lost during response'),
          });
        };
        proxyRes.on('error', onResponseError);
        proxyRes.on('aborted', () => onResponseError(new Error('Upstream aborted the response')));
      },
    );
  } catch (err) {
    if (!clientRes.headersSent && !clientRes.destroyed) {
      clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
      clientRes.end(`MockForge proxy could not reach upstream: ${err.message}`);
    }
    complete({
      durationMs: Date.now() - startedAt,
      responseStatus: 502,
      responseBody: err.message,
      requestBody,
      connectionFailed: true,
      errorMessage: err.message,
    });
    return;
  }

  // Client went away (app killed, timeout, navigation): abort the upstream
  // request instead of leaving a hung socket, a forever-pending traffic
  // record, and an active-connection count that never drains. This is
  // also what bounds a hung upstream — by the client's own timeout.
  const onClientClose = () => {
    if (completed || clientRes.writableEnded) return;
    clientGone = true;
    proxyReq.destroy(new Error('Client disconnected'));
  };
  clientRes.on('close', onClientClose);

  proxyReq.on('error', (err) => {
    if (clientGone) {
      complete({
        durationMs: Date.now() - startedAt,
        responseBody: err.message,
        requestBody,
        connectionFailed: true,
        clientDisconnected: true,
        errorMessage: 'Client disconnected before upstream responded',
      });
      return;
    }
    const headersAlreadySent = clientRes.headersSent;
    if (!headersAlreadySent && !clientRes.destroyed) {
      clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
      clientRes.end(`MockForge proxy could not reach upstream: ${err.message}`);
    } else if (!clientRes.destroyed) {
      clientRes.destroy();
    }
    complete({
      durationMs: Date.now() - startedAt,
      responseStatus: headersAlreadySent ? undefined : 502,
      responseBody: err.message,
      requestBody,
      connectionFailed: true,
      errorMessage: err.message,
    });
  });

  if (shouldForwardRequestBody(clientReq.method, clientReq.headers)) {
    const requestBodySize = { value: 0 };
    clientReq.on('data', (chunk) => {
      captureBodyChunk(
        requestBodyChunks,
        requestBodySize,
        TRAFFIC_BODY_CAPTURE_LIMIT,
        chunk,
      );
      if (!proxyReq.write(chunk)) {
        clientReq.pause();
        proxyReq.once('drain', () => clientReq.resume());
      }
    });
    clientReq.on('end', () => {
      requestBody = Buffer.concat(requestBodyChunks).toString('utf8');
      proxyReq.end();
    });
    clientReq.on('error', (err) => {
      // Do not silently end() a truncated upload as if it were complete.
      proxyReq.destroy(err);
    });
  } else {
    // Drain any body we are not forwarding (HEAD/TRACE) so the keep-alive
    // connection stays parseable for the next request.
    clientReq.resume();
    proxyReq.end();
  }
}

module.exports = {
  forwardDirectUpstream,
  headersToRecord,
};
