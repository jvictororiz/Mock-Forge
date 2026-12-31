import type { Environment, HttpMethod, Route } from '../../shared/types';
import { getEnvironment, listEnvironments } from './storage';

export interface SearchRoutesOptions {
  path?: string;
  method?: string;
  environmentId?: string;
  enabledOnly?: boolean;
}

export interface RouteSearchResult {
  environmentId: string;
  environmentName: string;
  route: Route;
}

function normalizeText(value: string): string {
  return value.toLowerCase();
}

function routeMatchesPath(route: Route, path: string): boolean {
  return normalizeText(route.path).includes(normalizeText(path));
}

function routeMatchesMethod(route: Route, method: string): boolean {
  return route.method.toLowerCase() === method.toLowerCase();
}

export function searchRoutes(options: SearchRoutesOptions = {}): RouteSearchResult[] {
  const environments = options.environmentId
    ? [getEnvironment(options.environmentId)].filter((env): env is Environment => env !== null)
    : listEnvironments();

  const results: RouteSearchResult[] = [];

  for (const environment of environments) {
    for (const route of environment.routes) {
      if (options.enabledOnly && route.enabled === false) continue;
      if (options.path && !routeMatchesPath(route, options.path)) continue;
      if (options.method && !routeMatchesMethod(route, options.method)) continue;

      results.push({
        environmentId: environment.id,
        environmentName: environment.name,
        route,
      });
    }
  }

  return results;
}

export function parseHttpMethod(method?: string): HttpMethod | undefined {
  if (!method) return undefined;
  const normalized = method.toUpperCase();
  const allowed: HttpMethod[] = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];
  return allowed.find((value) => value === normalized);
}
