<script setup lang="ts">
import { N8nBadge, N8nText, N8nTooltip } from '@n8n/design-system';

import { t } from '@/i18n';
import { formatDateTime } from '@/utils/format';

defineProps<{
	status: 'ok' | 'error' | null;
	error?: string | null;
	testedAt?: string | null;
}>();
</script>

<template>
	<div :class="$style.status">
		<N8nTooltip :content="error ?? undefined" :disabled="!error" placement="top">
			<N8nBadge
				v-if="status === 'ok'"
				variant="success"
				leading-icon="circle-check"
				data-test-id="test-status"
			>
				{{ t('test.ok') }}
			</N8nBadge>
			<N8nBadge
				v-else-if="status === 'error'"
				variant="danger"
				leading-icon="triangle-alert"
				data-test-id="test-status"
			>
				{{ t('test.failed') }}
			</N8nBadge>
			<N8nBadge v-else variant="subtle" data-test-id="test-status">
				{{ t('test.notTested') }}
			</N8nBadge>
		</N8nTooltip>
		<N8nText v-if="testedAt" size="xsmall" color="text-light">{{
			formatDateTime(testedAt)
		}}</N8nText>
	</div>
</template>

<style module>
.status {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
}
</style>
