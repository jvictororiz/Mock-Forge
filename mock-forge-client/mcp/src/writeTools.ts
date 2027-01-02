import type { McpMutation, RouteWriteInput } from '../../shared/mcpBridge';

const WRITE_TOOL_NAMES = new Set([
  'create_environment',
  'update_environment',
  'delete_environment',
  'duplicate_environment',
  'create_route',
  'update_route',
  'delete_route',
  'duplicate_route',
  'set_route_mocks',
]);

function argsOf(args: Record<string, unknown> | undefined): Record<string, unknown> {
  return args ?? {};
}

/**
 * Present-but-wrong-typed arguments are errors, not silently dropped:
 * an AI caller passing statusCode: "404" or enabled: "false" used to
 * get a success response for a no-op (or a default port), then report
 * to the user that the change was made.
 */
function typeName(value: unknown): string {
  return Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${label} must be a string, got ${typeName(value)}`);
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required`);
  return value;
}

function optionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} must be a number, got ${typeName(value)}`);
  }
  return value;
}

function optionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean, got ${typeName(value)}`);
  return value;
}

function optionalStringRecord(value: unknown, label: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object, got ${typeName(value)}`);
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === undefined || entry === null) continue;
    result[key] = typeof entry === 'string' ? entry : JSON.stringify(entry);
  }
  return result;
}

const MAX_BODY_CHARS = 8 * 1024 * 1024;

function optionalBody(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  const body = typeof value === 'string'
    ? value
    : value === null
      ? 'null'
      : typeof value === 'object'
        ? JSON.stringify(value, null, 2)
        : String(value);
  // The live bridge already caps payloads at 8MB; the disk path had no
  // cap, so a huge body wrote a multi-MB environment file the app then
  // had to load and sync.
  if (body.length > MAX_BODY_CHARS) {
    throw new Error(`${label} is too large (max ${MAX_BODY_CHARS} characters)`);
  }
  return body;
}

function optionalStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${label} must be an array of strings`);
  }
  return value as string[];
}

function optionalRules(value: unknown, label: string): RouteWriteInput['rules'] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  const rules: NonNullable<RouteWriteInput['rules']> = [];
  for (const item of value) {
    const rule = item as Record<string, unknown> | null;
    if (
      !rule || typeof rule !== 'object'
      || (rule.type !== 'header_equals'
        && rule.type !== 'body_field_equals'
        && rule.type !== 'query_param_equals')
      || typeof rule.key !== 'string' || typeof rule.value !== 'string'
    ) {
      throw new Error(
        `${label} items must be {type: header_equals|body_field_equals|query_param_equals, key, value}`,
      );
    }
    rules.push({ type: rule.type, key: rule.key, value: rule.value });
  }
  return rules;
}

function optionalAction(value: unknown): RouteWriteInput['action'] {
  if (value === undefined) return undefined;
  if (value === 'mock' || value === 'forward' || value === 'forward_with_override') return value;
  throw new Error('action must be mock, forward, or forward_with_override');
}

function optionalMode(value: unknown, label: string): 'replace' | 'merge' | undefined {
  if (value === undefined) return undefined;
  if (value === 'replace' || value === 'merge') return value;
  throw new Error(`${label} must be replace or merge`);
}

function routeInput(source: Record<string, unknown>): RouteWriteInput {
  return {
    name: optionalString(source.name, 'name'),
    method: optionalString(source.method, 'method'),
    path: optionalString(source.path, 'path'),
    action: optionalAction(source.action),
    statusCode: optionalNumber(source.statusCode, 'statusCode'),
    headers: optionalStringRecord(source.headers, 'headers'),
    body: optionalBody(source.body, 'body'),
    delayMs: optionalNumber(source.delayMs, 'delayMs'),
    rules: optionalRules(source.rules, 'rules'),
    enabled: optionalBoolean(source.enabled, 'enabled'),
    mockResponseEnabled: optionalBoolean(source.mockResponseEnabled, 'mockResponseEnabled'),
    mockRequestEnabled: optionalBoolean(source.mockRequestEnabled, 'mockRequestEnabled'),
    priority: optionalNumber(source.priority, 'priority'),
    requestHeaders: optionalStringRecord(source.requestHeaders, 'requestHeaders'),
    requestBody: optionalBody(source.requestBody, 'requestBody'),
    requestHeadersMode: optionalMode(source.requestHeadersMode, 'requestHeadersMode'),
    requestBodyMode: optionalMode(source.requestBodyMode, 'requestBodyMode'),
    requestMergeFields: optionalStringArray(source.requestMergeFields, 'requestMergeFields'),
    requestMergeHeaderFields: optionalStringArray(source.requestMergeHeaderFields, 'requestMergeHeaderFields'),
    requestRules: optionalRules(source.requestRules, 'requestRules'),
    index: optionalNumber(source.index, 'index'),
  };
}

function upstreamPatch(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value === 'string') return value;
  throw new Error(`upstreamUrl must be a string, got ${typeName(value)}`);
}

const routeProperties = {
  environmentId: { type: 'string', description: 'Environment ID that owns the route' },
  routeId: { type: 'string', description: 'Route ID. Optional when method and path identify a single route' },
  method: { type: 'string', description: 'HTTP method' },
  path: { type: 'string', description: 'Request path, for example /api/orders' },
};

const responseProperties = {
  name: { type: 'string', description: 'Display name' },
  statusCode: { type: 'number', description: 'Mock response status code' },
  headers: { type: 'object', description: 'Mock response headers' },
  body: { description: 'Mock response body. A string or a JSON value' },
  delayMs: { type: 'number', description: 'Artificial response delay in milliseconds' },
  rules: {
    type: 'array',
    description: 'Match rules for the active response. Items use type header_equals, body_field_equals, or query_param_equals',
  },
  mockResponseEnabled: { type: 'boolean', description: 'Return the configured mock response' },
  mockRequestEnabled: { type: 'boolean', description: 'Override the forwarded request' },
  enabled: { type: 'boolean', description: 'Enable or disable the whole route' },
  priority: { type: 'number', description: 'Match priority. Higher values win' },
  action: { type: 'string', description: 'mock, forward, or forward_with_override' },
  requestHeaders: { type: 'object', description: 'Headers sent on the forwarded request' },
  requestBody: { description: 'Body sent on the forwarded request. A string or a JSON value' },
  requestHeadersMode: { type: 'string', description: 'replace or merge' },
  requestBodyMode: { type: 'string', description: 'replace or merge' },
  requestMergeFields: { type: 'array', description: 'JSON paths included when requestBodyMode is merge' },
  requestMergeHeaderFields: { type: 'array', description: 'Header names included when requestHeadersMode is merge' },
  index: { type: 'number', description: 'Move the route to this position in the editor list' },
};

export const WRITE_TOOL_DEFINITIONS = [
  {
    name: 'create_environment',
    description: 'Create a MockForge environment and show it in the Editor tab when the app is open.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Environment name' },
        port: { type: 'number', description: 'Proxy port between 1024 and 65535. Defaults to 1080' },
        upstreamUrl: { type: 'string', description: 'Real API base URL used when a request is not mocked' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_environment',
    description: 'Rename an environment or change its port and upstream URL.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string', description: 'Environment ID' },
        name: { type: 'string', description: 'New name' },
        port: { type: 'number', description: 'New proxy port. Restarts the server when this is the active environment' },
        upstreamUrl: { type: 'string', description: 'New upstream URL. Pass an empty string to clear it' },
      },
      required: ['environmentId'],
    },
  },
  {
    name: 'delete_environment',
    description: 'Delete an environment and its routes. The last remaining environment cannot be deleted.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string', description: 'Environment ID' },
      },
      required: ['environmentId'],
    },
  },
  {
    name: 'duplicate_environment',
    description: 'Duplicate an environment, including its routes, and show the copy in the Editor.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string', description: 'Environment ID to copy' },
        name: { type: 'string', description: 'Name for the copy' },
      },
      required: ['environmentId'],
    },
  },
  {
    name: 'create_route',
    description: 'Create a mock route in an environment and select it in the Editor tab.',
    inputSchema: {
      type: 'object',
      properties: {
        ...routeProperties,
        ...responseProperties,
      },
      required: ['environmentId', 'path'],
    },
  },
  {
    name: 'update_route',
    description: 'Edit a mock route. Changes show up in the Editor tab and are synced to MockServer when it is running.',
    inputSchema: {
      type: 'object',
      properties: {
        ...routeProperties,
        ...responseProperties,
      },
      required: ['environmentId'],
    },
  },
  {
    name: 'delete_route',
    description: 'Delete a mock route from an environment.',
    inputSchema: {
      type: 'object',
      properties: routeProperties,
      required: ['environmentId'],
    },
  },
  {
    name: 'duplicate_route',
    description: 'Duplicate a mock route and select the copy in the Editor tab.',
    inputSchema: {
      type: 'object',
      properties: {
        ...routeProperties,
        name: { type: 'string', description: 'Name for the copied route' },
      },
      required: ['environmentId'],
    },
  },
  {
    name: 'set_route_mocks',
    description: 'Enable or disable a route, its response mock, or its request mock.',
    inputSchema: {
      type: 'object',
      properties: {
        ...routeProperties,
        enabled: { type: 'boolean', description: 'Enable or disable the whole route' },
        mockResponseEnabled: { type: 'boolean', description: 'Return the mock response' },
        mockRequestEnabled: { type: 'boolean', description: 'Override the forwarded request' },
      },
      required: ['environmentId'],
    },
  },
] as const;

export function buildWriteMutation(
  name: string,
  rawArgs: Record<string, unknown> | undefined,
): McpMutation | null {
  if (!WRITE_TOOL_NAMES.has(name)) return null;
  const args = argsOf(rawArgs);

  switch (name) {
    case 'create_environment':
      return {
        op: 'create_environment',
        name: requireString(args.name, 'name'),
        port: optionalNumber(args.port, 'port'),
        upstreamUrl: optionalString(args.upstreamUrl, 'upstreamUrl'),
      };

    case 'update_environment': {
      const name = optionalString(args.name, 'name');
      const port = optionalNumber(args.port, 'port');
      const upstreamUrl = upstreamPatch(args.upstreamUrl);
      if (name === undefined && port === undefined && upstreamUrl === undefined) {
        throw new Error('update_environment needs at least one of name, port, upstreamUrl');
      }
      return {
        op: 'update_environment',
        environmentId: requireString(args.environmentId, 'environmentId'),
        name,
        port,
        upstreamUrl,
      };
    }

    case 'delete_environment':
      return {
        op: 'delete_environment',
        environmentId: requireString(args.environmentId, 'environmentId'),
      };

    case 'duplicate_environment':
      return {
        op: 'duplicate_environment',
        environmentId: requireString(args.environmentId, 'environmentId'),
        name: optionalString(args.name, 'name'),
      };

    case 'create_route': {
      requireString(args.path, 'path');
      return {
        op: 'create_route',
        environmentId: requireString(args.environmentId, 'environmentId'),
        route: routeInput(args),
      };
    }

    case 'update_route': {
      const patch = routeInput(args);
      // Without routeId, method/path only identify the route; with
      // routeId they are themselves a change (rename the endpoint).
      const { method: _m, path: _p, ...rest } = patch;
      const changes = args.routeId !== undefined ? patch : rest;
      if (Object.values(changes).every((value) => value === undefined)) {
        throw new Error('update_route needs at least one field to change (e.g. statusCode, body, enabled)');
      }
      return {
        op: 'update_route',
        environmentId: requireString(args.environmentId, 'environmentId'),
        routeId: optionalString(args.routeId, 'routeId'),
        method: optionalString(args.method, 'method'),
        path: optionalString(args.path, 'path'),
        patch,
      };
    }

    case 'delete_route':
      return {
        op: 'delete_route',
        environmentId: requireString(args.environmentId, 'environmentId'),
        routeId: optionalString(args.routeId, 'routeId'),
        method: optionalString(args.method, 'method'),
        path: optionalString(args.path, 'path'),
      };

    case 'duplicate_route':
      return {
        op: 'duplicate_route',
        environmentId: requireString(args.environmentId, 'environmentId'),
        routeId: optionalString(args.routeId, 'routeId'),
        method: optionalString(args.method, 'method'),
        path: optionalString(args.path, 'path'),
        name: optionalString(args.name, 'name'),
      };

    case 'set_route_mocks':
      return {
        op: 'set_route_mocks',
        environmentId: requireString(args.environmentId, 'environmentId'),
        routeId: optionalString(args.routeId, 'routeId'),
        method: optionalString(args.method, 'method'),
        path: optionalString(args.path, 'path'),
        enabled: optionalBoolean(args.enabled, 'enabled'),
        mockResponseEnabled: optionalBoolean(args.mockResponseEnabled, 'mockResponseEnabled'),
        mockRequestEnabled: optionalBoolean(args.mockRequestEnabled, 'mockRequestEnabled'),
      };

    default:
      return null;
  }
}
