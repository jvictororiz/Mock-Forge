import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { searchRoutes } from '../mcp/src/queries';

function setupDataDir(): string {
  const dataDir = mkdtempSync(join(tmpdir(), 'mockforge-mcp-queries-'));
  const envId = 'env-1';
  mkdirSync(join(dataDir, 'environments'), { recursive: true });

  writeFileSync(
    join(dataDir, 'environments', `${envId}.json`),
    JSON.stringify({
      id: envId,
      name: 'staging',
      port: 1080,
      routes: [
        {
          id: 'route-1',
          name: 'Checkout mock',
          method: 'POST',
          path: '/api/checkout',
          action: 'mock',
          enabled: true,
          responses: [{ id: 'resp-1', name: 'OK', statusCode: 200, headers: {}, body: '{}' }],
          defaultResponseId: 'resp-1',
        },
        {
          id: 'route-2',
          name: 'Disabled cart',
          method: 'GET',
          path: '/api/cart',
          action: 'mock',
          enabled: false,
          responses: [{ id: 'resp-2', name: 'OK', statusCode: 200, headers: {}, body: '{}' }],
          defaultResponseId: 'resp-2',
        },
      ],
    }),
    'utf-8',
  );

  return dataDir;
}

describe('mcp queries', () => {
  it('searches routes across environments', () => {
    const dataDir = setupDataDir();
    const previous = process.env.MOCKFORGE_DATA_DIR;
    process.env.MOCKFORGE_DATA_DIR = dataDir;

    try {
      const all = searchRoutes({ path: '/api/checkout', method: 'POST' });
      expect(all).toHaveLength(1);
      expect(all[0]?.route.enabled).toBe(true);

      const enabledOnly = searchRoutes({ path: '/api/cart', enabledOnly: true });
      expect(enabledOnly).toHaveLength(0);
    } finally {
      process.env.MOCKFORGE_DATA_DIR = previous;
    }
  });

});
