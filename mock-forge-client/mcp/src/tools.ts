import { searchRoutes } from './queries';
import { commitMutation } from './commit';
import { getEnvironment, listEnvironments } from './storage';
import { buildWriteMutation, WRITE_TOOL_DEFINITIONS } from './writeTools';

export async function handleToolCall(
  name: string,
  args: Record<string, unknown> | undefined,
): Promise<unknown> {
  const mutation = buildWriteMutation(name, args);
  if (mutation) return commitMutation(mutation);

  switch (name) {
    case 'list_environments':
      return listEnvironments();

    case 'get_environment': {
      const environmentId = typeof args?.environmentId === 'string' ? args.environmentId : '';
      if (!environmentId) throw new Error('environmentId is required');
      const environment = getEnvironment(environmentId);
      if (!environment) throw new Error(`Environment not found: ${environmentId}`);
      return environment;
    }

    case 'search_routes':
      return searchRoutes({
        path: typeof args?.path === 'string' ? args.path : undefined,
        method: typeof args?.method === 'string' ? args.method : undefined,
        environmentId: typeof args?.environmentId === 'string' ? args.environmentId : undefined,
        enabledOnly: args?.enabledOnly === true,
      });

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export const TOOL_DEFINITIONS = [
  {
    name: 'list_environments',
    description: 'List all MockForge environments with their routes.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_environment',
    description: 'Get a MockForge environment by ID, including all routes.',
    inputSchema: {
      type: 'object',
      properties: {
        environmentId: { type: 'string', description: 'Environment ID' },
      },
      required: ['environmentId'],
    },
  },
  {
    name: 'search_routes',
    description: 'Search mock routes across environments by path and/or HTTP method.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Filter by route path substring' },
        method: { type: 'string', description: 'Filter by HTTP method' },
        environmentId: { type: 'string', description: 'Limit search to one environment' },
        enabledOnly: { type: 'boolean', description: 'Return only enabled routes (default false)' },
      },
    },
  },
  ...WRITE_TOOL_DEFINITIONS,
];
