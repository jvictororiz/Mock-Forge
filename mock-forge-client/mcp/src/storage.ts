import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { Environment } from '../../shared/types';
import { prepareEnvironment } from '../../shared/upstreamUtils';
import { writeFileAtomicSync } from '../../shared/atomicWrite';
import { DEFAULT_PORT } from '../../shared/constants';

const DEFAULT_DATA_DIR = join(homedir(), '.mockforge');

export function getDataDir(): string {
  return process.env.MOCKFORGE_DATA_DIR?.trim() || DEFAULT_DATA_DIR;
}

function environmentsDir(): string {
  return join(getDataDir(), 'environments');
}

/**
 * Environment ids are file names. Reject anything that could escape
 * the environments directory: get_environment with id "../secret"
 * used to read (and delete_environment could delete) arbitrary .json
 * files outside it.
 */
function environmentPath(id: string): string | null {
  if (!id || id.includes('/') || id.includes('\\') || id.includes('..') || id.includes('\0')) {
    return null;
  }
  return join(environmentsDir(), `${id}.json`);
}

function readEnvironmentFile(path: string): Environment | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Partial<Environment>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.id !== 'string' || !parsed.id) return null;
    if (typeof parsed.name !== 'string' || !parsed.name) return null;
    return prepareEnvironment({
      ...parsed,
      id: parsed.id,
      name: parsed.name,
      port: typeof parsed.port === 'number' && parsed.port > 0 ? parsed.port : DEFAULT_PORT,
      routes: Array.isArray(parsed.routes)
        ? parsed.routes.filter((route) => (
          !!route && typeof route === 'object'
          && typeof route.method === 'string'
          && typeof route.path === 'string'
        ))
        : [],
    } as Environment);
  } catch {
    return null;
  }
}

export function listEnvironments(): Environment[] {
  const dir = environmentsDir();
  if (!existsSync(dir)) return [];

  // Skip corrupt/hand-edited files like the app does: one bad .json
  // used to throw here and brick every MCP tool, read and write alike.
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => readEnvironmentFile(join(dir, file)))
    .filter((env): env is Environment => env !== null);
}

export function getEnvironment(id: string): Environment | null {
  const path = environmentPath(id);
  if (!path || !existsSync(path)) return null;
  return readEnvironmentFile(path);
}

export function saveEnvironment(env: Environment): Environment {
  const dir = environmentsDir();
  mkdirSync(dir, { recursive: true });
  const prepared = prepareEnvironment(env);
  const path = environmentPath(prepared.id);
  if (!path) throw new Error(`Invalid environment id: ${prepared.id}`);
  writeFileAtomicSync(path, `${JSON.stringify(prepared, null, 2)}\n`);
  return prepared;
}

export function deleteEnvironment(id: string): void {
  const path = environmentPath(id);
  if (path && existsSync(path)) unlinkSync(path);
}
