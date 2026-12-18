<script setup lang="ts">
import type { ModelUsageCallItem } from '@n8n/api-types';
import { N8nLink, N8nText } from '@n8n/design-system';
import { AGENT_BUILDER_VIEW, AGENT_SESSION_DETAIL_VIEW } from '@n8n/frontend-constants/agents';
import { ASSISTANT_AGENT_ID, SELF_HEALING_AGENT_ID } from '@n8n/frontend-constants/instance-ai';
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
		| 'agentName'
		| 'projectId'
		| 'threadId'
		| 'nodeName'
		| 'userId'
	>;
}>();

const i18n = useI18n();
const usersStore = useUsersStore();

/**
 * The system agents of the n8n Assistant. Their calls are Assistant calls, also the ones that
 * were recorded as agent calls before the Assistant had its own caller type.
 */
const ASSISTANT_SYSTEM_AGENT_IDS = new Set([ASSISTANT_AGENT_ID, SELF_HEALING_AGENT_ID]);

/**
 * The session of an agent call, else the agent. The parent agent route renders nothing on its
 * own, so the link names a child view.
 */
function agentRoute(projectId: string, agentId: string, threadId: string | null): RouteLocationRaw {
	return threadId
		? { name: AGENT_SESSION_DETAIL_VIEW, params: { projectId, agentId, threadId } }
		: { name: AGENT_BUILDER_VIEW, params: { projectId, agentId } };
}

/** The source of a call, a second line such as its node, and where to open it. */
const source = computed((): { label: string; detail?: string; to?: RouteLocationRaw } => {
	const { call } = props;
	const assistantCall =
		call.callerType === 'instance-ai' ||
		(call.agentId !== null && ASSISTANT_SYSTEM_AGENT_IDS.has(call.agentId));
	if (call.callerType === 'agent' && call.agentId && !assistantCall) {
		// The link opens the agent, when its project is known.
		return {
			label: call.agentName ?? i18n.baseText('modelUsage.source.agent'),
			to: call.projectId ? agentRoute(call.projectId, call.agentId, call.threadId) : undefined,
		};
	}
	if (assistantCall) {
		// Other system agents of the Assistant, such as self-healing, have sessions that the
		// Assistant chat does not open. They show their name instead of a link.
		if (call.agentId && call.agentId !== ASSISTANT_AGENT_ID) {
			return {
				label: i18n.baseText('modelUsage.source.assistant'),
				detail: call.agentName ?? undefined,
			};
		}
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
			detail: call.nodeName ?? undefined,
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
		<N8nText v-if="source.detail" step="xs" color="text-light">{{ source.detail }}</N8nText>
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
