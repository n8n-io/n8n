import type { MCP_SERVER_ACTION_SCOPES } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { ProjectScopeService } from '@n8n/backend-services';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { type Call, type Operation, operation, OperationError } from '../../operation';

type Scope = (typeof MCP_SERVER_ACTION_SCOPES)[keyof typeof MCP_SERVER_ACTION_SCOPES];

export const projectId = z.string().regex(/^[a-zA-Z0-9_-]{1,36}$/);
export const target = { projectId, serverId: z.guid() };
const enabled = () => Container.get(ModuleRegistry).isActive('mcp-servers');

async function builder({ user }: Call, scope: Scope, project: string | undefined) {
	if (!enabled()) throw new OperationError('Custom MCP servers are unavailable.');
	const api = await import('@n8n/backend-module-mcp-servers');
	if (!(await Container.get(api.CustomMcpServersGate).isEnabled())) {
		throw new OperationError(
			'Custom MCP servers are disabled on this instance. Ask an administrator to check the custom MCP server settings.',
		);
	}
	// Only listForUser can resolve access without a project ID.
	const allowed =
		project === undefined
			? scope === 'mcpServer:list'
			: await Container.get(ProjectScopeService).hasScopes(user, project, [scope]);
	if (!allowed) {
		throw new OperationError('Project not available.');
	}
	return {
		user,
		actor: { userId: user.id, source: 'mcp' as const },
		get servers() {
			return Container.get(api.McpServersService);
		},
		get history() {
			return Container.get(api.McpServerHistoryService);
		},
		get tools() {
			return Container.get(api.McpServerToolsService);
		},
	};
}

/** Use the route scope for both catalog access and the live project check. */
export function serverOperation<T extends z.ZodType<{ projectId?: string }>>({
	scope,
	run,
	...definition
}: Pick<Operation, 'name' | 'description' | 'risk'> & {
	scope: Scope;
	input: T;
	run: (services: Awaited<ReturnType<typeof builder>>, input: z.output<T>) => Promise<unknown>;
}) {
	return operation({
		...definition,
		enabled,
		scope: { editor: scope },
		run: async (call, input) => await run(await builder(call, scope, input.projectId), input),
	});
}
