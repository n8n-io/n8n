import { mcpServerUsageNotice } from '@/app/utils/mcpServerUsageNotice';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import type { VNode } from 'vue';
import { MODAL_CONFIRM } from '@/app/constants';
import { archiveAgent, unarchiveAgent } from './useAgentApi';
import { useAgentConfirmationModal } from './useAgentConfirmationModal';
import {
	removeProjectAgentFromListCache,
	upsertProjectAgentsListCache,
} from './useProjectAgentsList';
import type { AgentResource } from '../types';

// Every component instance shares this set, so a second click cannot send a second request.
const agentIdsInFlight = new Set<string>();

/**
 * Shared archive/unarchive flow used by the builder header menu and the list card.
 * Owns the confirmation modal, toasts, error handling, and the project list cache.
 */
export function useAgentArchive() {
	const rootStore = useRootStore();
	const locale = useI18n();
	const { showMessage, showError } = useToast();
	const { openAgentConfirmationModal } = useAgentConfirmationModal();

	/** The card passes a list row; the builder header passes the full agent. */
	type ArchiveTarget = Pick<AgentResource, 'id' | 'name' | 'projectId' | 'activeVersionId'>;

	async function confirmArchive(agent: ArchiveTarget, usageNotice: VNode | null): Promise<boolean> {
		const confirmed = await openAgentConfirmationModal({
			title: locale.baseText('agents.archive.modal.title', { interpolate: { name: agent.name } }),
			description: locale.baseText(
				agent.activeVersionId !== null
					? 'agents.archive.modal.description'
					: 'agents.archive.modal.descriptionNotPublished',
			),
			details: usageNotice,
			confirmButtonText: locale.baseText('menuActions.archive'),
			cancelButtonText: locale.baseText('generic.cancel'),
		});
		return confirmed === MODAL_CONFIRM;
	}

	async function archive(agent: ArchiveTarget): Promise<AgentResource | null> {
		if (agentIdsInFlight.has(agent.id)) return null;
		// Archive unpublishes the agent and takes it out of the custom MCP servers that use it. So a
		// published agent, or an agent that a server uses, needs a confirmation.
		const usageNotice = await mcpServerUsageNotice('agent', agent.id);
		const mustConfirm = agent.activeVersionId !== null || usageNotice !== null;
		if (mustConfirm && !(await confirmArchive(agent, usageNotice))) return null;
		if (agentIdsInFlight.has(agent.id)) return null;

		agentIdsInFlight.add(agent.id);
		try {
			const updated = await archiveAgent(rootStore.restApiContext, agent.projectId, agent.id);
			// The project list cache holds only agents that are not archived.
			removeProjectAgentFromListCache(agent.projectId, agent.id);
			showMessage({ title: locale.baseText('agents.archive.toast.archived'), type: 'success' });
			return updated;
		} catch (error) {
			showError(error, locale.baseText('agents.archive.error.archive'));
			return null;
		} finally {
			agentIdsInFlight.delete(agent.id);
		}
	}

	async function unarchive(agent: ArchiveTarget): Promise<AgentResource | null> {
		if (agentIdsInFlight.has(agent.id)) return null;

		agentIdsInFlight.add(agent.id);
		try {
			const updated = await unarchiveAgent(rootStore.restApiContext, agent.projectId, agent.id);
			upsertProjectAgentsListCache(agent.projectId, updated);
			showMessage({ title: locale.baseText('agents.archive.toast.unarchived'), type: 'success' });
			return updated;
		} catch (error) {
			showError(error, locale.baseText('agents.archive.error.unarchive'));
			return null;
		} finally {
			agentIdsInFlight.delete(agent.id);
		}
	}

	return { archive, unarchive };
}
