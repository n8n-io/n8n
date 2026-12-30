import { loadMcpServerUsageNotice } from '@n8n/frontend-module-mcp-servers';
import { h, type VNode } from 'vue';

import { useDependencies } from '@/app/composables/useDependencies';
import { customMcpServersEnabled } from '@/experiments/customMcpServers/customMcpServersEnabled';

/**
 * For the dialog before an archive or a delete: a warning that lists the custom MCP servers that
 * use the workflow, agent or skill, from the dependency API. `null` when no server uses it, when
 * custom MCP servers are off, or when the lookup fails, so that a failed lookup never stops the
 * action.
 */
export async function mcpServerUsageNotice(
	resourceType: 'workflow' | 'agent' | 'skill',
	resourceId: string,
): Promise<VNode | null> {
	if (!customMcpServersEnabled()) return null;
	const { fetchDependencies, getDependencies } = useDependencies();
	await fetchDependencies([resourceId], resourceType);
	const result = getDependencies(resourceId, resourceType);
	const servers = (result?.dependencies ?? []).flatMap((dependency) =>
		// A moved server already refuses the resource, so the action cannot break it.
		dependency.type === 'mcpServerUsage' && !dependency.moved && dependency.projectId
			? [{ id: dependency.id, name: dependency.name, projectId: dependency.projectId }]
			: [],
	);
	const hiddenCount = result?.inaccessibleCountByType?.mcpServerUsage ?? 0;
	if (servers.length + hiddenCount === 0) return null;
	try {
		const McpServerUsageNotice = await loadMcpServerUsageNotice();
		return h(McpServerUsageNotice, { kind: resourceType, servers, hiddenCount });
	} catch {
		return null;
	}
}
