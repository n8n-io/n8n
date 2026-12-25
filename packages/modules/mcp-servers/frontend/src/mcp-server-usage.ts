import type { McpServerUsageKind } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { h, type VNode } from 'vue';

import { getMcpServerUsage } from './mcp-servers.api';
import { isCustomMcpServersEnabled } from './mcp-servers.permissions';

/**
 * For the confirm dialog of an archive or a delete: a list of the custom MCP servers that use the
 * workflow, agent, or skill. `null` when no server uses it, when custom MCP servers are off, or
 * when the lookup fails, so that a failed lookup never stops the archive or the delete.
 */
export async function mcpServerUsageNotice(
	kind: McpServerUsageKind,
	targetId: string,
): Promise<VNode | null> {
	if (!useSettingsStore().isModuleActive('mcp-servers') || !isCustomMcpServersEnabled()) {
		return null;
	}
	try {
		const usage = await getMcpServerUsage(useRootStore().restApiContext, kind, targetId);
		if (usage.servers.length === 0 && usage.hiddenCount === 0) return null;
		const Notice = (await import('./components/McpServerUsageNotice.vue')).default;
		return h(Notice, { kind, usage });
	} catch {
		return null;
	}
}
