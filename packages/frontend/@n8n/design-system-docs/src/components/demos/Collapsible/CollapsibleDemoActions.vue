<script setup lang="ts">
import { ref } from 'vue';
import { N8nCollapsiblePanel, N8nDropdownMenu, N8nHeaderAction, N8nText } from '@n8n/design-system';

const isMenuOpen = ref(false);

const addItems = [
	{ id: 'timeout', label: 'Timeout' },
	{ id: 'retries', label: 'Max retries' },
	{ id: 'proxy', label: 'Proxy' },
];

/** Keeps the actions visible while the add menu is open. */
function onMenuToggle(open: boolean) {
	isMenuOpen.value = open;
}
</script>

<template>
	<div :class="$style.stack">
		<N8nCollapsiblePanel title="Options" :show-actions-on-hover="!isMenuOpen">
			<template #actions>
				<N8nDropdownMenu :items="addItems" @update:model-value="onMenuToggle">
					<template #trigger>
						<N8nHeaderAction icon="plus" label="Add option" />
					</template>
				</N8nDropdownMenu>
				<N8nHeaderAction icon="trash-2" label="Delete options" danger />
			</template>
			<div>
				<N8nText size="small" color="text-light"
					>Move the pointer over the header to see the actions.</N8nText
				>
			</div>
		</N8nCollapsiblePanel>
		<N8nCollapsiblePanel title="Headers" :show-actions-on-hover="false">
			<template #actions>
				<N8nHeaderAction icon="trash-2" label="Delete headers" danger />
			</template>
			<div>
				<N8nText size="small" color="text-light">The actions are always visible.</N8nText>
			</div>
		</N8nCollapsiblePanel>
	</div>
</template>

<style module lang="scss">
.stack {
	display: flex;
	flex-direction: column;
	width: 100%;
	max-width: 400px;
}
</style>
