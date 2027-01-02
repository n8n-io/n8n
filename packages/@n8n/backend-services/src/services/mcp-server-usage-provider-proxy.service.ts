import type { DependencyResourceType, DependencyVersion } from '@n8n/api-types';
import { Service } from '@n8n/di';

/** A custom MCP server that uses a resource, and the server versions that have the tool for it. */
export interface McpServerUsage {
	serverId: string;
	resourceId: string;
	versions: DependencyVersion[];
}

export interface McpServerUsageProvider {
	/** The custom MCP servers whose draft or published version has a tool for one of the resources. */
	findMcpServerUsages(
		resourceType: DependencyResourceType,
		resourceIds: string[],
	): Promise<McpServerUsage[]>;

	/** The name and project of each server that is not deleted. */
	findMcpServerSummaries(
		serverIds: string[],
	): Promise<Array<{ id: string; name: string; projectId: string }>>;
}

/**
 * Lets the workflow dependency index list the custom MCP servers that use a resource, without an
 * import of the mcp-servers module. The module registers the provider on init. Without a
 * provider, no server uses a resource.
 */
@Service()
export class McpServerUsageProviderProxy implements McpServerUsageProvider {
	private provider: McpServerUsageProvider | null = null;

	registerProvider(provider: McpServerUsageProvider): void {
		this.provider = provider;
	}

	async findMcpServerUsages(
		resourceType: DependencyResourceType,
		resourceIds: string[],
	): Promise<McpServerUsage[]> {
		return (await this.provider?.findMcpServerUsages(resourceType, resourceIds)) ?? [];
	}

	async findMcpServerSummaries(
		serverIds: string[],
	): Promise<Array<{ id: string; name: string; projectId: string }>> {
		return (await this.provider?.findMcpServerSummaries(serverIds)) ?? [];
	}
}
