<script setup lang="ts">
import { computed } from 'vue';
import type { KnowledgeCollectionAgentUsageDto } from '@n8n/api-types';
import { N8nCallout, N8nText } from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { formatMbOrGb, formatStorageSize } from '@n8n/utils/number/bytes';

import {
	formatAgentNames,
	getKnowledgeStorageState,
	type KnowledgeStorageState,
} from '@/features/shared/knowledge/knowledgeStorage';

const props = defineProps<{
	collectionBytes: number;
	limitBytes: number;
	/** The agents that use the collection, with their usage. */
	agents: KnowledgeCollectionAgentUsageDto[];
}>();

const i18n = useI18n();

const limit = computed(() => formatMbOrGb(props.limitBytes));
const collectionState = computed(() =>
	getKnowledgeStorageState(props.collectionBytes, props.limitBytes),
);
const agentsIn = (state: KnowledgeStorageState) =>
	props.agents.filter(
		({ usedBytes }) => getKnowledgeStorageState(usedBytes, props.limitBytes) === state,
	);

function agentsLine(key: BaseTextKey, agents: KnowledgeCollectionAgentUsageDto[]) {
	return i18n.baseText(key, {
		adjustToNumber: agents.length,
		interpolate: {
			limit: limit.value,
			names: formatAgentNames(
				agents.map(({ name }) => name),
				i18n,
			),
		},
	});
}

const usage = computed(() =>
	i18n.baseText('settings.context.collections.storage.usage', {
		interpolate: { used: formatStorageSize(props.collectionBytes), limit: limit.value },
	}),
);

// The worst state wins: an error lists what went over, a warning lists what is near.
const notice = computed((): { state: KnowledgeStorageState; lines: string[] } => {
	const interpolate = { used: formatStorageSize(props.collectionBytes), limit: limit.value };
	const overAgents = agentsIn('over');
	if (collectionState.value === 'over' || overAgents.length > 0) {
		const lines: string[] = [];
		if (collectionState.value === 'over') {
			lines.push(
				i18n.baseText('settings.context.collections.storage.collectionOver', { interpolate }),
			);
		}
		if (overAgents.length > 0) {
			lines.push(agentsLine('settings.context.collections.storage.agentsOver', overAgents));
		}
		return { state: 'over', lines };
	}

	const nearAgents = agentsIn('near');
	if (collectionState.value === 'near' || nearAgents.length > 0) {
		const lines: string[] = [];
		if (collectionState.value === 'near') {
			lines.push(
				i18n.baseText('settings.context.collections.storage.collectionNear', { interpolate }),
			);
		}
		// Near includes exactly at the limit, where nothing more fits.
		const atLimit = nearAgents.filter(({ usedBytes }) => usedBytes >= props.limitBytes);
		const close = nearAgents.filter(({ usedBytes }) => usedBytes < props.limitBytes);
		if (atLimit.length > 0) {
			lines.push(agentsLine('settings.context.collections.storage.agentsAtLimit', atLimit));
		}
		if (close.length > 0) {
			lines.push(agentsLine('settings.context.collections.storage.agentsNear', close));
		}
		return { state: 'near', lines };
	}

	return { state: 'ok', lines: [] };
});
</script>

<template>
	<N8nText size="small" color="text-light" data-test-id="collection-storage-usage">
		{{ usage }}
	</N8nText>
	<N8nCallout
		v-if="notice.state !== 'ok'"
		:theme="notice.state === 'over' ? 'danger' : 'warning'"
		slim
		:data-test-id="`collection-storage-${notice.state}`"
	>
		<p v-for="line in notice.lines" :key="line">{{ line }}</p>
	</N8nCallout>
</template>
