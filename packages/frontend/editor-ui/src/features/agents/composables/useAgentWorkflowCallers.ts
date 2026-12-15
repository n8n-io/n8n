import type { AgentCallerWorkflow } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { VIEWS } from '@n8n/frontend-constants/views';
import { onBeforeUnmount, onMounted, ref, watch, type MaybeRefOrGetter, toValue } from 'vue';
import { useRouter } from 'vue-router';
import { useDocumentVisibility } from '@/app/composables/useDocumentVisibility';
import { getAgentWorkflowCallers } from './useAgentApi';

export interface UseAgentWorkflowCallersOptions {
	projectId: MaybeRefOrGetter<string>;
	agentId: MaybeRefOrGetter<string>;
	reloadKey?: MaybeRefOrGetter<number | undefined>;
	/** No agent row exists yet, so an unsaved agent has no callers to load. */
	agentUnsaved?: MaybeRefOrGetter<boolean | undefined>;
}

/**
 * Loads the workflows that call an agent through a Message an Agent node.
 * The list is read-only and holds only the workflows the user can read.
 */
export function useAgentWorkflowCallers(options: UseAgentWorkflowCallersOptions) {
	const i18n = useI18n();
	const rootStore = useRootStore();
	const router = useRouter();
	const { onDocumentVisible } = useDocumentVisibility();

	const workflowCallers = ref<AgentCallerWorkflow[]>([]);
	/** Callers the user cannot read. Only the count is known. */
	const inaccessibleWorkflowCallersCount = ref(0);
	const workflowCallersErrorMessage = ref('');
	let active = true;
	let loadedProjectId: string | undefined;
	let loadedAgentId: string | undefined;

	onBeforeUnmount(() => {
		active = false;
	});

	/** Each load gets a number. Only the newest load can change the state. **/
	let latestRequestId = 0;

	function isLatestRequest(requestId: number) {
		return active && requestId === latestRequestId;
	}

	async function reloadWorkflowCallers() {
		const requestId = ++latestRequestId;
		const projectId = toValue(options.projectId);
		const agentId = toValue(options.agentId);
		workflowCallersErrorMessage.value = '';
		/** Rows of another agent must not stay if this request fails. A refresh of the same agent keeps them. **/
		if (loadedProjectId !== projectId || loadedAgentId !== agentId) {
			workflowCallers.value = [];
			inaccessibleWorkflowCallersCount.value = 0;
			loadedProjectId = projectId;
			loadedAgentId = agentId;
		}
		if (toValue(options.agentUnsaved)) {
			workflowCallers.value = [];
			inaccessibleWorkflowCallersCount.value = 0;
			return;
		}

		try {
			const response = await getAgentWorkflowCallers(rootStore.restApiContext, projectId, agentId);
			if (!isLatestRequest(requestId)) return;
			workflowCallers.value = response.workflows;
			inaccessibleWorkflowCallersCount.value = response.inaccessibleCount;
		} catch (error) {
			if (!isLatestRequest(requestId)) return;
			workflowCallersErrorMessage.value =
				error instanceof Error && error.message
					? error.message
					: i18n.baseText('agents.builder.triggers.workflow.loadError');
		}
	}

	/** The rows open the workflow in a new tab, so the builder keeps its state. */
	function workflowCallerHref(caller: AgentCallerWorkflow) {
		return router.resolve({
			name: VIEWS.WORKFLOW,
			params: { workflowId: caller.workflowId },
		}).href;
	}

	onMounted(reloadWorkflowCallers);
	/** The user can change a calling workflow in another tab, so load again on return. **/
	onDocumentVisible(reloadWorkflowCallers);

	watch(
		[
			() => toValue(options.reloadKey),
			() => toValue(options.projectId),
			() => toValue(options.agentId),
			() => toValue(options.agentUnsaved),
		],
		reloadWorkflowCallers,
	);

	return {
		workflowCallers,
		inaccessibleWorkflowCallersCount,
		workflowCallersErrorMessage,
		reloadWorkflowCallers,
		workflowCallerHref,
	};
}
