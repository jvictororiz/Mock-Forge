import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildWriteMutation } from '../mcp/src/writeTools';
import { handleToolCall } from '../mcp/src/tools';
import { deleteEnvironment, getEnvironment, listEnvironments, saveEnvironment } from '../mcp/src/storage';
import { applyEnvironmentMutation } from '../shared/environmentMutations';
import type { Environment } from '../shared/types';

function withDataDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'mockforge-mcp-hardening-'));
  const previous = process.env.MOCKFORGE_DATA_DIR;
  process.env.MOCKFORGE_DATA_DIR = dir;
  try {
    return fn(dir);
  } finally {
    if (previous === undefined) delete process.env.MOCKFORGE_DATA_DIR;
    else process.env.MOCKFORGE_DATA_DIR = previous;
  }
}

describe('mcp argument validation', () => {
  it('rejects wrong-typed arguments instead of silently dropping them', () => {
    expect(() => buildWriteMutation('update_route', {
      environmentId: 'e1', routeId: 'r1', statusCode: '404',
    })).toThrow(/statusCode must be a number/);
    expect(() => buildWriteMutation('set_route_mocks', {
      environmentId: 'e1', routeId: 'r1', enabled: 'false',
    })).toThrow(/enabled must be a boolean/);
    expect(() => buildWriteMutation('create_environment', { name: 'x', port: '9999' }))
      .toThrow(/port must be a number/);
    expect(() => buildWriteMutation('create_route', { environmentId: 'e1' }))
      .toThrow(/path is required/);
    expect(() => buildWriteMutation('create_route', {
      environmentId: 'e1', path: '/x', action: 'explode',
    })).toThrow(/action must be/);
    expect(() => buildWriteMutation('create_route', {
      environmentId: 'e1', path: '/x', rules: [{ type: 'nope', key: 'a', value: 'b' }],
    })).toThrow(/rules items/);
    expect(() => buildWriteMutation('update_route', { environmentId: 'e1', routeId: 'r1' }))
      .toThrow(/at least one field/);
    expect(() => buildWriteMutation('update_environment', { environmentId: 'e1' }))
      .toThrow(/at least one of/);
  });

  it('rejects wrong-typed search filters', async () => {
    await expect(handleToolCall('search_routes', { path: 123 as unknown as string }))
      .rejects.toThrow(/path must be a string/);
    await expect(handleToolCall('search_routes', { enabledOnly: 'yes' as unknown as boolean }))
      .rejects.toThrow(/enabledOnly must be a boolean/);
  });

  it('validates statusCode/delayMs/index/upstreamUrl at mutation time', () => {
    const env: Environment = { id: 'e1', name: 'E', port: 1080, routes: [], revision: 0 };
    expect(() => applyEnvironmentMutation([env], {
      op: 'create_route', environmentId: 'e1',
      route: { path: '/x', statusCode: 99999 },
    }, null)).toThrow(/statusCode/);
    expect(() => applyEnvironmentMutation([env], {
      op: 'create_route', environmentId: 'e1',
      route: { path: '/x', delayMs: -5000 },
    }, null)).toThrow(/delayMs/);
    expect(() => applyEnvironmentMutation([env], {
      op: 'create_environment', name: 'X', upstreamUrl: 'ht!tp://[bad',
    }, null)).toThrow(/upstreamUrl/);
  });
});

describe('mcp storage hardening', () => {
  it('skips corrupt environment files instead of bricking every tool', () => {
    withDataDir((dir) => {
      mkdirSync(join(dir, 'environments'), { recursive: true });
      writeFileSync(join(dir, 'environments', 'good.json'),
        JSON.stringify({ id: 'good', name: 'Good', port: 1080, routes: [] }));
      writeFileSync(join(dir, 'environments', 'bad.json'), '{corrupt');
      writeFileSync(join(dir, 'environments', 'shapeless.json'),
        JSON.stringify({ hello: 'world' }));
      expect(listEnvironments().map((env) => env.id)).toEqual(['good']);
    });
  });

  it('cannot read or delete files outside the environments directory', () => {
    withDataDir((dir) => {
      mkdirSync(join(dir, 'environments'), { recursive: true });
      writeFileSync(join(dir, 'secret.json'),
        JSON.stringify({ id: 'secret', name: 'Secret', port: 1, routes: [] }));
      expect(getEnvironment('../secret')).toBeNull();
      deleteEnvironment('../secret');
      expect(existsSync(join(dir, 'secret.json'))).toBe(true);
    });
  });

  it('saves atomically and leaves no temp files behind', () => {
    withDataDir((dir) => {
      const env: Environment = { id: 'e1', name: 'E', port: 1080, routes: [], revision: 1 };
      saveEnvironment(env);
      saveEnvironment({ ...env, name: 'E2', revision: 2 });
      const files = readdirSync(join(dir, 'environments'));
      expect(files).toEqual(['e1.json']);
      expect(JSON.parse(readFileSync(join(dir, 'environments', 'e1.json'), 'utf-8')).name)
        .toBe('E2');
    });
  });
});
