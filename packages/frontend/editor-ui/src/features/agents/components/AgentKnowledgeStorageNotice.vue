<script setup lang="ts">
import { computed } from 'vue';
import { N8nCallout, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { formatMbOrGb, formatStorageSize } from '@n8n/utils/number/bytes';

import type { KnowledgeStorageSummary } from '@/features/shared/knowledge/knowledgeStorage';

const props = defineProps<
	KnowledgeStorageSummary & {
		/** Collections are off, so only the files count. */
		filesOnly?: boolean;
	}
>();

const i18n = useI18n();

const sizes = computed(() => ({
	used: formatStorageSize(props.usedBytes),
	limit: formatMbOrGb(props.limitBytes),
	files: formatStorageSize(props.ownBytes),
	collections: formatStorageSize(props.collectionsBytes),
}));

const usage = computed(() =>
	i18n.baseText(
		props.filesOnly ? 'agents.builder.storage.usageFilesOnly' : 'agents.builder.storage.usage',
		{ interpolate: sizes.value },
	),
);

const text = computed(() => {
	const interpolate = sizes.value;
	// Near includes exactly at the limit, where nothing more fits.
	if (props.state === 'near' && props.usedBytes >= props.limitBytes) {
		return i18n.baseText(
			props.filesOnly ? 'agents.builder.storage.fullFilesOnly' : 'agents.builder.storage.full',
			{ interpolate },
		);
	}
	if (props.state === 'near') {
		return i18n.baseText('agents.builder.storage.near', { interpolate });
	}
	return i18n.baseText(
		props.filesOnly ? 'agents.builder.storage.overFilesOnly' : 'agents.builder.storage.over',
		{ interpolate },
	);
});
</script>

<template>
	<N8nText size="small" color="text-light" data-test-id="agent-storage-usage">
		{{ usage }}
	</N8nText>
	<N8nCallout
		v-if="props.state !== 'ok'"
		:theme="props.state === 'over' ? 'danger' : 'warning'"
		slim
		:data-test-id="`agent-storage-${props.state}`"
	>
		{{ text }}
	</N8nCallout>
</template>
