import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { Environment } from '../../shared/types';
import { prepareEnvironment } from '../../shared/upstreamUtils';

const DEFAULT_DATA_DIR = join(homedir(), '.mockforge');

export function getDataDir(): string {
  return process.env.MOCKFORGE_DATA_DIR?.trim() || DEFAULT_DATA_DIR;
}

function environmentsDir(): string {
  return join(getDataDir(), 'environments');
}

export function listEnvironments(): Environment[] {
  const dir = environmentsDir();
  if (!existsSync(dir)) return [];

  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => {
      const content = readFileSync(join(dir, file), 'utf-8');
      return prepareEnvironment(JSON.parse(content) as Environment);
    });
}

export function getEnvironment(id: string): Environment | null {
  const path = join(environmentsDir(), `${id}.json`);
  if (!existsSync(path)) return null;
  try {
    return prepareEnvironment(JSON.parse(readFileSync(path, 'utf-8')) as Environment);
  } catch {
    return null;
  }
}

export function saveEnvironment(env: Environment): Environment {
  const dir = environmentsDir();
  mkdirSync(dir, { recursive: true });
  const prepared = prepareEnvironment(env);
  writeFileSync(join(dir, `${prepared.id}.json`), `${JSON.stringify(prepared, null, 2)}\n`, 'utf-8');
  return prepared;
}

export function deleteEnvironment(id: string): void {
  const path = join(environmentsDir(), `${id}.json`);
  if (existsSync(path)) unlinkSync(path);
}
