<script setup lang="ts">
/** The credentials a published run of the agent can use, and the route that gives each one. */
import type { AgentAccessOverview, AgentCredentialAccessSource } from '@n8n/api-types';
import { N8nBadge, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { ref, watch } from 'vue';

import { getAgentAccess } from '@/features/agents/composables/useAgentApi';
import AgentPanel from './AgentPanel.vue';

const props = defineProps<{
	projectId: string;
	agentId: string;
}>();

const i18n = useI18n();
const rootStore = useRootStore();

const access = ref<AgentAccessOverview>({ credentials: [] });
const loadFailed = ref(false);

const SOURCE_LABELS: Record<AgentCredentialAccessSource, BaseTextKey> = {
	homeProject: 'agents.builder.access.source.homeProject',
	sharedWithAgent: 'agents.builder.access.source.sharedWithAgent',
	global: 'agents.builder.access.source.global',
};

watch(
	() => [props.projectId, props.agentId] as const,
	async ([projectId, agentId]) => {
		loadFailed.value = false;
		try {
			const loaded = await getAgentAccess(rootStore.restApiContext, projectId, agentId);
			// The user opened another agent before the request finished.
			if (props.agentId === agentId) access.value = loaded;
		} catch {
			if (props.agentId === agentId) loadFailed.value = true;
		}
	},
	{ immediate: true },
);
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agents.builder.access.title')"
		:description="i18n.baseText('agents.builder.access.description')"
		data-testid="agent-access-panel"
	>
		<N8nText v-if="loadFailed" size="small" color="danger">
			{{ i18n.baseText('agents.builder.access.error') }}
		</N8nText>
		<N8nText v-else-if="access.credentials.length === 0" size="small" color="text-light">
			{{ i18n.baseText('agents.builder.access.credentials.empty') }}
		</N8nText>
		<ul v-else :class="$style.list">
			<li
				v-for="item in access.credentials"
				:key="item.id"
				:class="$style.row"
				data-testid="agent-access-row"
			>
				<N8nText size="small">{{ item.name }}</N8nText>
				<span :class="$style.sources">
					<N8nBadge v-for="source in item.sources" :key="source" theme="tertiary">
						{{ i18n.baseText(SOURCE_LABELS[source]) }}
					</N8nBadge>
				</span>
			</li>
		</ul>
	</AgentPanel>
</template>

<style lang="scss" module>
.list {
	list-style: none;
	margin: 0;
	padding: 0;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.sources {
	display: flex;
	gap: var(--spacing--4xs);
}
</style>
