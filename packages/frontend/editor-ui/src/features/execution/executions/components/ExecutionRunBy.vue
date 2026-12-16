<script lang="ts" setup>
import type { ExecutionAgentRun } from '@n8n/api-types';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { I18nT } from 'vue-i18n';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';

defineProps<{
	agentRun: ExecutionAgentRun;
}>();

const locale = useI18n();
</script>

<template>
	<N8nText :class="$style.runBy" color="text-base" size="medium">
		<span :class="$style.avatar" aria-hidden="true">
			<N8nIcon icon="bot" :size="12" />
		</span>
		<template v-if="agentRun.status === 'deleted' && !agentRun.requestedBy">
			{{ locale.baseText('executionDetails.agentRun.deleted') }}
		</template>
		<I18nT
			v-else-if="agentRun.status === 'deleted'"
			keypath="executionDetails.agentRun.deletedFor"
			scope="global"
		>
			<template #personName>
				<span :class="$style.name">{{ agentRun.requestedBy?.name }}</span>
			</template>
		</I18nT>
		<I18nT
			v-else
			:keypath="
				agentRun.requestedBy ? 'executionDetails.agentRun.for' : 'executionDetails.agentRun'
			"
			scope="global"
		>
			<template v-if="agentRun.requestedBy" #personName>
				<span :class="$style.name">{{ agentRun.requestedBy.name }}</span>
			</template>
			<template #agentName>
				<RouterLink
					v-if="agentRun.canOpen && agentRun.projectId"
					:class="[$style.name, $style.link]"
					data-test-id="execution-run-by-agent-link"
					:to="{
						name: AGENT_BUILDER_VIEW,
						params: { projectId: agentRun.projectId, agentId: agentRun.agentId },
					}"
				>
					{{ agentRun.name }}
				</RouterLink>
				<span v-else :class="$style.name">{{ agentRun.name }}</span>
			</template>
		</I18nT>
	</N8nText>
</template>

<style module lang="scss">
.runBy {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	white-space: nowrap;
}

.avatar {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--md);
	height: var(--spacing--md);
	flex-shrink: 0;
	color: var(--text-color--subtle);
	background-color: var(--background--subtle);
	border: var(--border);
	border-radius: var(--radius--xs);
}

.name {
	color: var(--text-color);
}

.link {
	text-decoration: none;

	&:hover {
		text-decoration: underline;
	}
}
</style>
