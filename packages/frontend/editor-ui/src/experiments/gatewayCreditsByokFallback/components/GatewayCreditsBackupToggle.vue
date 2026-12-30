<script setup lang="ts">
import type { GatewayCreditsBackupUnavailableReason } from '@n8n/api-types';
import { N8nIcon, N8nSwitch, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

defineProps<{
	disabled?: boolean;
	unavailableReason?: GatewayCreditsBackupUnavailableReason | null;
}>();

const enabled = defineModel<boolean>({ required: true });

const i18n = useI18n();

const REASON_TEXTS: Record<GatewayCreditsBackupUnavailableReason, BaseTextKey> = {
	unsupportedType: 'experiments.gatewayCreditsByokFallback.toggle.unavailable.unsupportedType',
	customUrl: 'experiments.gatewayCreditsByokFallback.toggle.unavailable.customUrl',
	customHeader: 'experiments.gatewayCreditsByokFallback.toggle.unavailable.customHeader',
	region: 'experiments.gatewayCreditsByokFallback.toggle.unavailable.region',
};
</script>

<template>
	<div :class="$style.backup" data-test-id="gateway-credits-backup-toggle">
		<N8nSwitch
			:model-value="enabled && !unavailableReason"
			:disabled="disabled || !!unavailableReason"
			:label="i18n.baseText('experiments.gatewayCreditsByokFallback.toggle.label')"
			data-attr="gateway-credits-backup-toggle"
			@update:model-value="enabled = $event"
		/>
		<N8nTooltip
			placement="top"
			:content="i18n.baseText('experiments.gatewayCreditsByokFallback.toggle.tooltip')"
		>
			<N8nIcon icon="info" size="small" :class="$style.info" />
		</N8nTooltip>
	</div>
	<N8nText
		v-if="unavailableReason"
		tag="p"
		size="small"
		color="text-light"
		data-test-id="gateway-credits-backup-unavailable"
	>
		{{ i18n.baseText(REASON_TEXTS[unavailableReason]) }}
	</N8nText>
</template>

<style lang="scss" module>
.backup {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	margin-top: var(--spacing--2xs);
}

.info {
	color: var(--color--text--tint-1);
}
</style>
