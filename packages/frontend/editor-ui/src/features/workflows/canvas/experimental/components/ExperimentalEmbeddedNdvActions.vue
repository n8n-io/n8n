<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { N8nIconButton } from '@n8n/design-system';

defineProps<{ isExpanded: boolean }>();

const emit = defineEmits<{ openNdv: []; toggleExpand: [] }>();

const i18n = useI18n();
</script>

<template>
	<div :class="$style.actions">
		<N8nIconButton
			variant="ghost"
			icon="expand"
			size="xsmall"
			icon-size="small"
			:aria-label="i18n.baseText('ndv.embeddedActions.openNdv')"
			@click.stop="emit('openNdv')"
		/>
		<N8nIconButton
			variant="ghost"
			:icon="isExpanded ? 'chevron-down' : 'chevron-up'"
			size="xsmall"
			icon-size="medium"
			:aria-label="i18n.baseText('ndv.embeddedActions.toggleExpand')"
			@click.stop="emit('toggleExpand')"
		/>
	</div>
</template>

<style lang="scss" module>
.actions {
	display: flex;
	align-items: center;
	color: var(--color--text);

	& > button {
		color: var(--color--text--tint-1);
	}
}
</style>
