import { mcpServerUsageNotice } from '@n8n/frontend-module-mcp-servers';
import { useI18n } from '@n8n/i18n';
import { h } from 'vue';

import { useMessage } from '@/app/composables/useMessage';
import { MODAL_CONFIRM } from '@/app/constants';

/**
 * Asks before the archive of a workflow. The archive unpublishes a published workflow, and it
 * takes the workflow out of the custom MCP servers that use it, so AI clients lose the tool. So
 * the dialog opens for a published workflow and for a workflow that a server uses, and it lists
 * those servers. Returns `true` when the archive can start.
 */
export function useWorkflowArchiveConfirm() {
	const message = useMessage();
	const locale = useI18n();

	return async function confirmWorkflowArchive(workflow: {
		id: string;
		name: string;
		active: boolean;
	}): Promise<boolean> {
		const usageNotice = await mcpServerUsageNotice('workflow', workflow.id);
		if (!workflow.active && !usageNotice) return true;

		const text = locale.baseText('mainSidebar.confirmMessage.workflowArchive.message', {
			interpolate: { workflowName: workflow.name },
		});
		const confirmed = await message.confirm(
			usageNotice ? h('div', [h('p', { class: 'mb-s' }, text), usageNotice]) : text,
			locale.baseText('mainSidebar.confirmMessage.workflowArchive.headline'),
			{
				type: 'warning',
				confirmButtonText: locale.baseText(
					'mainSidebar.confirmMessage.workflowArchive.confirmButtonText',
				),
				cancelButtonText: locale.baseText(
					'mainSidebar.confirmMessage.workflowArchive.cancelButtonText',
				),
			},
		);
		return confirmed === MODAL_CONFIRM;
	};
}
