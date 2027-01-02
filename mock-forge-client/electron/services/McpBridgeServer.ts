import { randomBytes, timingSafeEqual } from 'crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import { chmodSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { MCP_BRIDGE_FILE, MCP_BRIDGE_HOST, type McpBridgeInfo, type McpMutation, type McpMutationSuccess } from '../../shared/mcpBridge';

const MAX_BODY_BYTES = 8 * 1024 * 1024;

let activeServer: Server | null = null;
let activeFile: string | null = null;

class PayloadTooLargeError extends Error {}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Keep draining (discarding) instead of destroying the socket:
        // destroying made the client see a connection reset, which the
        // MCP side reported as "bridge did not accept, restart
        // MockForge" instead of "payload too large". Only give up on
        // a stream far beyond the cap.
        tooLarge = true;
        chunks.length = 0;
        if (size > MAX_BODY_BYTES * 8) {
          reject(new PayloadTooLargeError('Payload too large'));
          req.destroy();
        }
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) reject(new PayloadTooLargeError('Payload too large'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const presented = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

export function stopMcpBridge(): void {
  const server = activeServer;
  const file = activeFile;
  activeServer = null;
  activeFile = null;
  try {
    if (file && existsSync(file)) unlinkSync(file);
  } catch {
    // Read-only data dir: a stale bridge.json is handled by the MCP
    // side's pid check; throwing here would break app quit.
  }
  server?.close();
}

export function startMcpBridge(
  dataDir: string,
  handle: (mutation: McpMutation) => Promise<McpMutationSuccess>,
): Promise<void> {
  stopMcpBridge();
  // Inside the promise executor below this would reject; a sync throw
  // here escaped the caller's .catch and aborted app startup when
  // ~/.mockforge was read-only.
  try {
    mkdirSync(dataDir, { recursive: true });
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }

  const token = randomBytes(24).toString('hex');
  const file = join(dataDir, MCP_BRIDGE_FILE);

  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      void (async () => {
        try {
          if (!tokenMatches(req.headers.authorization, token)) {
            sendJson(res, 401, { ok: false, error: 'Unauthorized' });
            return;
          }

          if (req.method === 'GET' && req.url === '/health') {
            sendJson(res, 200, { ok: true });
            return;
          }

          if (req.method !== 'POST' || req.url !== '/mutate') {
            sendJson(res, 404, { ok: false, error: 'Not found' });
            return;
          }

          const raw = await readBody(req);
          const mutation = JSON.parse(raw) as McpMutation;
          if (!mutation || typeof mutation !== 'object'
            || typeof (mutation as { op?: unknown }).op !== 'string') {
            sendJson(res, 400, { ok: false, error: 'Invalid mutation: expected an object with an op' });
            return;
          }
          const result = await handle(mutation);
          sendJson(res, 200, result);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof PayloadTooLargeError ? 413 : 400;
          if (!res.headersSent && !res.destroyed) {
            try {
              sendJson(res, status, { ok: false, error: message });
            } catch {
              // client already gone
            }
          }
        }
      })();
    });

    server.once('error', (error) => {
      activeServer = null;
      reject(error);
    });

    server.listen(0, MCP_BRIDGE_HOST, () => {
      try {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const info: McpBridgeInfo = { port, token, pid: process.pid };
      writeFileSync(file, `${JSON.stringify(info, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      // mode only applies on creation: a pre-existing bridge.json kept
      // its old (possibly world-readable) permissions with the token
      // inside. Force 0600 every start (best-effort on Windows).
      try {
        chmodSync(file, 0o600);
      } catch {
        // non-POSIX filesystem
      }
      activeServer = server;
      activeFile = file;
      resolve();
      } catch (error) {
        server.close();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}
