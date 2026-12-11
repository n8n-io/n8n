import type { McpServerToolResponse } from '@n8n/api-types';
import { i18n } from '@n8n/i18n';

export function brokenReasonText({
	kind,
	brokenReason,
}: Pick<McpServerToolResponse, 'kind' | 'brokenReason'>): string | null {
	if (!brokenReason) return null;
	if (
		kind === 'agent' &&
		(brokenReason === 'not_published' || brokenReason === 'deleted' || brokenReason === 'moved')
	) {
		return i18n.baseText(`mcpServers.tools.broken.callout.agent.${brokenReason}`);
	}
	return i18n.baseText(`mcpServers.tools.broken.callout.${brokenReason}`);
}
