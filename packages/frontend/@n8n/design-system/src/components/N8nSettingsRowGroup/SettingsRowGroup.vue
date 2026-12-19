<script setup lang="ts">
import { N8nItemGroup } from '../N8nItem';

defineOptions({ name: 'N8nSettingsRowGroup' });
</script>

<template>
	<N8nItemGroup data-test-id="settings-row-group">
		<slot />
	</N8nItemGroup>
</template>
