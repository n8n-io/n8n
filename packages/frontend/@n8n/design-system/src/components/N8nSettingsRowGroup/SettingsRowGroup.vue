<script setup lang="ts">
import { N8nItemGroup } from '../N8nItem';

export interface SettingsRowGroupProps {
	/** Element/component to render as the group container. */
	tag?: string;
}

defineOptions({ name: 'N8nSettingsRowGroup' });

withDefaults(defineProps<SettingsRowGroupProps>(), {
	tag: 'div',
});
</script>

<template>
	<N8nItemGroup :as="tag === 'ul' ? 'ul' : 'div'" data-test-id="settings-row-group">
		<slot />
	</N8nItemGroup>
</template>
