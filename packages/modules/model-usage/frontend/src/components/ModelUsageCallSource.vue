<script setup lang="ts">
import type { ModelUsageCallItem } from '@n8n/api-types';
import { N8nLink, N8nText } from '@n8n/design-system';
import { AGENT_BUILDER_VIEW, AGENT_SESSION_DETAIL_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

/** What made a call: its workflow, its agent, or the n8n Assistant. */
const props = defineProps<{
	call: Pick<
		ModelUsageCallItem,
		| 'callerType'
		| 'workflowId'
		| 'workflowName'
		| 'agentId'
		| 'projectId'
		| 'threadId'
		| 'nodeName'
		| 'userId'
	>;
}>();

const i18n = useI18n();
const usersStore = useUsersStore();

/**
 * The session of an agent call, else the agent. The parent agent route renders nothing on its
 * own, so the link names a child view.
 */
function agentRoute(projectId: string, agentId: string, threadId: string | null): RouteLocationRaw {
	return threadId
		? { name: AGENT_SESSION_DETAIL_VIEW, params: { projectId, agentId, threadId } }
		: { name: AGENT_BUILDER_VIEW, params: { projectId, agentId } };
}

const source = computed((): { label: string; to?: RouteLocationRaw } => {
	const { call } = props;
	if (call.callerType === 'agent' && call.agentId) {
		// Agents have no names in the API yet. The link opens the agent, when its project is known.
		return {
			label: i18n.baseText('modelUsage.source.agent'),
			to: call.projectId ? agentRoute(call.projectId, call.agentId, call.threadId) : undefined,
		};
	}
	if (call.callerType === 'instance-ai') {
		// Only its owner can open an Assistant session. The route name is not shared with modules,
		// so the link uses the path.
		const ownSession = call.threadId && call.userId && call.userId === usersStore.currentUserId;
		return {
			label: i18n.baseText('modelUsage.source.assistant'),
			to: ownSession ? { path: `/assistant/${call.threadId}` } : undefined,
		};
	}
	if (call.workflowId) {
		return {
			label: call.workflowName ?? i18n.baseText('modelUsage.source.deletedWorkflow'),
			to: call.workflowName
				? { name: VIEWS.WORKFLOW, params: { workflowId: call.workflowId } }
				: undefined,
		};
	}
	return { label: i18n.baseText('modelUsage.source.unknown') };
});
</script>

<template>
	<div :class="$style.source">
		<N8nLink v-if="source.to" :to="source.to" size="medium" data-test-id="model-usage-call-source">
			{{ source.label }}
		</N8nLink>
		<N8nText v-else step="sm" data-test-id="model-usage-call-source">{{ source.label }}</N8nText>
		<N8nText v-if="call.nodeName" step="xs" color="text-light">{{ call.nodeName }}</N8nText>
	</div>
</template>

<style lang="scss" module>
.source {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}
</style>
