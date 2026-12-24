<script setup lang="ts">
import { N8nBadge, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const i18n = useI18n();
</script>

<template>
	<N8nTooltip
		:content="i18n.baseText('executionLimits.instancePolicy.badge.tooltip')"
		placement="top"
		as-child
	>
		<N8nBadge
			variant="subtle"
			size="xxsmall"
			tabindex="0"
			:class="$style.badge"
			data-test-id="instance-policy-badge"
		>
			{{ i18n.baseText('executionLimits.instancePolicy.badge') }}
		</N8nBadge>
	</N8nTooltip>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';

.badge {
	flex-shrink: 0;
	@include focus.focus-visible-ring-offset;
}
</style>
