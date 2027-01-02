import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { startMcpBridge, stopMcpBridge } from '../electron/services/McpBridgeServer';
import { MCP_BRIDGE_FILE } from '../shared/mcpBridge';
import type { McpMutationSuccess } from '../shared/mcpBridge';
import { tryMutateViaBridge } from '../mcp/src/bridgeClient';

describe('mcp editor bridge', () => {
  it('applies a mutation through the running app bridge', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'mockforge-mcp-bridge-'));
    await startMcpBridge(dataDir, async (mutation) => {
      const result: McpMutationSuccess = {
        ok: true,
        appliedLive: true,
        message: 'Updated the running app and opened the Editor tab.',
        environment: {
          id: 'env-1',
          name: mutation.op,
          port: 1080,
          routes: [],
          revision: 1,
        },
        route: null,
        openEditor: true,
        selectedRouteId: null,
        editorTab: null,
      };
      return result;
    });

    try {
      const result = await tryMutateViaBridge(dataDir, {
        op: 'create_environment',
        name: 'Live',
      });
      expect(result?.appliedLive).toBe(true);
      expect(result?.environment?.name).toBe('create_environment');
      expect(result?.openEditor).toBe(true);
    } finally {
      stopMcpBridge();
    }
  });

  it('forces 0600 on bridge.json, answers 413 JSON, rejects non-mutations', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'mockforge-mcp-bridge-hardening-'));
    // Pre-existing world-readable file: writeFileSync mode is ignored
    // on creation-only, so the token used to sit in a 0644 file.
    writeFileSync(join(dataDir, MCP_BRIDGE_FILE), '{}');
    chmodSync(join(dataDir, MCP_BRIDGE_FILE), 0o644);

    await startMcpBridge(dataDir, async () => {
      throw new Error('handler must not run for these requests');
    });
    try {
      const info = JSON.parse(readFileSync(join(dataDir, MCP_BRIDGE_FILE), 'utf-8')) as {
        port: number; token: string;
      };
      if (process.platform !== 'win32') {
        expect(statSync(join(dataDir, MCP_BRIDGE_FILE)).mode & 0o777).toBe(0o600);
      }
      const post = (body: string) => fetch(`http://127.0.0.1:${info.port}/mutate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${info.token}` },
        body,
      });

      const invalid = await post('null');
      expect(invalid.status).toBe(400);
      expect(await invalid.text()).toMatch(/Invalid mutation/);

      // Used to destroy the socket: client saw a reset and reported
      // "bridge did not accept, restart MockForge".
      const huge = await post(JSON.stringify({
        op: 'create_route', environmentId: 'e1',
        route: { path: '/big', body: 'x'.repeat(9_000_000) },
      }));
      expect(huge.status).toBe(413);
      expect(await huge.text()).toMatch(/Payload too large/);
    } finally {
      stopMcpBridge();
    }
  });

  it('writes to disk when the bridge process is gone', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'mockforge-mcp-bridge-dead-'));
    writeFileSync(join(dataDir, MCP_BRIDGE_FILE), JSON.stringify({
      port: 1,
      token: 'stale',
      pid: 2_147_483_646,
    }));

    const result = await tryMutateViaBridge(dataDir, {
      op: 'delete_environment',
      environmentId: 'missing',
    });
    expect(result).toBeNull();
  });
});
