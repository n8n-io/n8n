<script setup lang="ts">
import { N8nIcon, N8nSwitch, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{ disabled?: boolean }>();

const enabled = defineModel<boolean>({ required: true });

const i18n = useI18n();
</script>

<template>
	<div :class="$style.backup" data-test-id="gateway-credits-backup-toggle">
		<N8nSwitch
			v-model="enabled"
			:disabled="disabled"
			:label="i18n.baseText('experiments.gatewayCreditsByokFallback.toggle.label')"
			data-attr="gateway-credits-backup-toggle"
		/>
		<N8nTooltip
			placement="top"
			:content="i18n.baseText('experiments.gatewayCreditsByokFallback.toggle.tooltip')"
		>
			<N8nIcon icon="info" size="small" :class="$style.info" />
		</N8nTooltip>
	</div>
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
