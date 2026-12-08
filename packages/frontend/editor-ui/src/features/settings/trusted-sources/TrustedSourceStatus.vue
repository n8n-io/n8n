<script lang="ts" setup>
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import { N8nStatusDot, N8nText, N8nTooltip, type StatusDotVariant } from '@n8n/design-system';

import type { TrustedSourceStatus } from './trusted-sources.types';

const props = defineProps<{
	status: TrustedSourceStatus;
	lastError: string | null;
}>();

const i18n = useI18n();

const VARIANTS: Record<TrustedSourceStatus, StatusDotVariant> = {
	healthy: 'success',
	unchecked: 'neutral',
	error: 'danger',
};

const label = computed(() => {
	if (props.status === 'healthy') return i18n.baseText('settings.trustedSources.status.healthy');
	if (props.status === 'error') return i18n.baseText('settings.trustedSources.status.error');
	return i18n.baseText('settings.trustedSources.status.unchecked');
});
</script>

<template>
	<N8nTooltip :disabled="!lastError" :content="lastError ?? ''">
		<span :class="$style.status" data-test-id="trusted-source-status">
			<N8nStatusDot :variant="VARIANTS[status]" />
			<N8nText size="small" color="text-base">{{ label }}</N8nText>
		</span>
	</N8nTooltip>
</template>

<style lang="scss" module>
.status {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
}
</style>
