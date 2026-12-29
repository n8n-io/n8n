import type { McpServerUsage, McpServerUsageProvider } from '@n8n/backend-services';
import type { DependencyResourceType } from '@n8n/api-types';
import { Service } from '@n8n/di';

import { CustomMcpServersGate } from './custom-mcp-servers-gate';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';

/**
 * The custom MCP servers that use a workflow as a tool, for the workflow dependency index. While
 * custom MCP servers are off, no server uses a workflow.
 */
@Service()
export class McpServerUsageProviderService implements McpServerUsageProvider {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly gate: CustomMcpServersGate,
	) {}

	async findMcpServerUsages(
		resourceType: DependencyResourceType,
		resourceIds: string[],
	): Promise<McpServerUsage[]> {
		// A server tool can run a workflow, but no tool uses a credential or a data table directly.
		if (resourceType !== 'workflow' || resourceIds.length === 0) return [];
		if (!(await this.gate.isEnabled())) return [];
		const usages = await this.servers.findUsages('workflow', resourceIds);
		return usages.map(({ serverId, targetId, versions }) => ({
			serverId,
			resourceId: targetId,
			versions,
		}));
	}

	async findMcpServerSummaries(
		serverIds: string[],
	): Promise<Array<{ id: string; name: string; projectId: string }>> {
		return await this.servers.findSummaries(serverIds);
	}
}
