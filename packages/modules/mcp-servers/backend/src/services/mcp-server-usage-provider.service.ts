import type { McpServerUsage, McpServerUsageProvider } from '@n8n/backend-services';
import type { DependencyResourceType } from '@n8n/api-types';
import { Service } from '@n8n/di';

import { CustomMcpServersGate } from './custom-mcp-servers-gate';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';

/**
 * The custom MCP servers that use a workflow or an agent as a tool, or serve a skill, for the
 * workflow dependency index. While custom MCP servers are off, no server uses anything.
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
		// This provider only indexes workflow, agent and skill tools.
		if (resourceType === 'credential' || resourceType === 'dataTable') return [];
		if (resourceIds.length === 0 || !(await this.gate.isEnabled())) return [];
		const usages = await this.servers.findUsages(resourceType, resourceIds);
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
