import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, copyFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { DEFAULT_PORT } from '../../shared/constants';
import type { Environment } from '../../shared/types';
import { prepareEnvironment } from '../../shared/upstreamUtils';

const MOCKFORGE_DIR = join(homedir(), '.mockforge');
const ENVIRONMENTS_DIR = join(MOCKFORGE_DIR, 'environments');
const STATE_PATH = join(MOCKFORGE_DIR, 'state.json');

export class EnvironmentStorage {
  constructor() {
    this.ensureDirs();
  }

  private ensureDirs(): void {
    if (!existsSync(MOCKFORGE_DIR)) mkdirSync(MOCKFORGE_DIR, { recursive: true });
    if (!existsSync(ENVIRONMENTS_DIR)) mkdirSync(ENVIRONMENTS_DIR, { recursive: true });
  }

  private envPath(id: string): string {
    return join(ENVIRONMENTS_DIR, `${id}.json`);
  }

  /**
   * Parse + validate one environment file. A corrupted or hand-edited
   * file (invalid JSON, routes not an array, missing id/name) must not
   * take the whole app down at startup — skip it and keep the rest.
   */
  private readEnvironment(path: string): Environment | null {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Partial<Environment>;
      if (!parsed || typeof parsed !== 'object') return null;
      if (typeof parsed.id !== 'string' || !parsed.id) return null;
      if (typeof parsed.name !== 'string' || !parsed.name) return null;
      const env: Environment = {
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
      };
      return prepareEnvironment(env);
    } catch {
      return null;
    }
  }

  list(): Environment[] {
    this.ensureDirs();
    const files = readdirSync(ENVIRONMENTS_DIR).filter((f) => f.endsWith('.json'));
    return files
      .map((f) => this.readEnvironment(join(ENVIRONMENTS_DIR, f)))
      .filter((env): env is Environment => env !== null);
  }

  get(id: string): Environment | null {
    const path = this.envPath(id);
    if (!existsSync(path)) return null;
    return this.readEnvironment(path);
  }

  save(env: Environment): void {
    this.ensureDirs();
    const prepared = prepareEnvironment(env);
    writeFileSync(this.envPath(prepared.id), JSON.stringify(prepared, null, 2), 'utf-8');
  }

  delete(id: string): void {
    const path = this.envPath(id);
    if (existsSync(path)) unlinkSync(path);
  }

  duplicate(id: string, newName?: string): Environment | null {
    const env = this.get(id);
    if (!env) return null;

    const copy: Environment = {
      ...JSON.parse(JSON.stringify(env)),
      id: randomUUID(),
      name: newName || `${env.name} (copy)`,
      revision: 1,
    };
    this.save(copy);
    return copy;
  }

  create(name: string, port = DEFAULT_PORT): Environment {
    const env: Environment = {
      id: randomUUID(),
      name,
      port,
      routes: [],
      revision: 1,
    };
    this.save(env);
    return env;
  }

  exportEnv(id: string, destPath: string): boolean {
    const env = this.get(id);
    if (!env) return false;
    copyFileSync(this.envPath(id), destPath);
    return true;
  }

  importEnv(sourcePath: string): Environment | null {
    try {
      const content = readFileSync(sourcePath, 'utf-8');
      const parsed = JSON.parse(content) as Partial<Environment>;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.name !== 'string') return null;
      const env: Environment = {
        ...parsed,
        id: randomUUID(),
        name: parsed.name,
        port: typeof parsed.port === 'number' && parsed.port > 0 ? parsed.port : DEFAULT_PORT,
        routes: Array.isArray(parsed.routes) ? parsed.routes : [],
      };
      this.save(env);
      return env;
    } catch {
      return null;
    }
  }

  /** Remember the active environment across restarts. */
  setCurrentId(id: string): void {
    try {
      this.ensureDirs();
      writeFileSync(STATE_PATH, JSON.stringify({ currentEnvironmentId: id }), 'utf-8');
    } catch {
      // best-effort: falling back to the first environment is acceptable
    }
  }

  private getCurrentId(): string | null {
    try {
      const parsed = JSON.parse(readFileSync(STATE_PATH, 'utf-8')) as { currentEnvironmentId?: unknown };
      return typeof parsed.currentEnvironmentId === 'string' ? parsed.currentEnvironmentId : null;
    } catch {
      return null;
    }
  }

  getDefaultEnvironment(): Environment {
    const envs = this.list();
    const currentId = this.getCurrentId();
    const current = currentId ? envs.find((env) => env.id === currentId) : undefined;
    if (current) return current;
    if (envs.length > 0) return envs[0];

    return this.create('Default', DEFAULT_PORT);
  }
}
