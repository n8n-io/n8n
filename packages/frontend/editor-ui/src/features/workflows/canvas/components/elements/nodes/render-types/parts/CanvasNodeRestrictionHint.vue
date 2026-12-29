<script setup lang="ts">
import TitledList from '@/app/components/TitledList.vue';
import { useI18n } from '@n8n/i18n';

import { N8nIcon, N8nTooltip } from '@n8n/design-system';

const { items, size = 'large' } = defineProps<{
	items: string[];
	size?: 'small' | 'medium' | 'large';
}>();

const i18n = useI18n();
</script>

<template>
	<N8nTooltip :show-after="500" placement="bottom" :content-class="$style.tooltip">
		<template #content>
			<TitledList :title="i18n.baseText('node.restrictionHint.title')" :items="items" />
		</template>
		<N8nIcon icon="lock" :size="size" :class="$style.hint" data-test-id="node-restriction-hint" />
	</N8nTooltip>
</template>

<style lang="scss" module>
:global(.n8n-tooltip).tooltip {
	max-width: 280px;
}

.hint {
	color: var(--color--foreground--shade-2);
}
</style>
