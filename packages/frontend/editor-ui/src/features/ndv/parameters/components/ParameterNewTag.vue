<script setup lang="ts">
import { inject } from 'vue';
import { N8nBadge } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { NodeVersionNewParameterKey } from '@/app/constants';

defineProps<{ path: string }>();

const i18n = useI18n();
const isNewParameter = inject(NodeVersionNewParameterKey, undefined);
</script>

<template>
	<N8nBadge
		v-if="isNewParameter?.(path)"
		variant="subtle"
		size="xxsmall"
		:class="$style.tag"
		data-test-id="parameter-new-tag"
		>{{ i18n.baseText('generic.new') }}</N8nBadge
	>
</template>

<style lang="scss" module>
// One step below the smallest badge size, so the tag sits inside the label line.
// The doubled class wins over the badge size class, which sets the same variables.
.tag.tag {
	--n8n-badge--height: var(--height--3xs);
	--n8n-badge--padding-inline-start: var(--spacing--4xs);
	--n8n-badge--padding-inline-end: var(--spacing--4xs);
}
</style>
