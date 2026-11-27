<script setup lang="ts">
import { ref } from 'vue';
import { N8nCollapsiblePanel, N8nHeaderAction, N8nInput, N8nText } from '@n8n/design-system';

const headers = ref([
	{ id: 'h1', name: 'Content-Type', value: 'application/json', open: true },
	{ id: 'h2', name: 'Authorization', value: 'Bearer {{ $json.token }}', open: false },
]);

/** Removes one header from the list. */
function removeHeader(id: string) {
	headers.value = headers.value.filter((header) => header.id !== id);
}
</script>

<template>
	<div :class="$style.list">
		<N8nCollapsiblePanel
			v-for="header in headers"
			:key="header.id"
			v-model="header.open"
			:title="header.name"
		>
			<template #actions>
				<N8nHeaderAction
					icon="trash-2"
					:label="`Delete ${header.name}`"
					danger
					@click="removeHeader(header.id)"
				/>
			</template>
			<div :class="$style.fields">
				<N8nText size="small" bold>Name</N8nText>
				<N8nInput v-model="header.name" size="small" />
				<N8nText size="small" bold>Value</N8nText>
				<N8nInput v-model="header.value" size="small" />
			</div>
		</N8nCollapsiblePanel>
	</div>
</template>

<style module lang="scss">
.list {
	display: flex;
	flex-direction: column;
	width: 100%;
	max-width: 400px;
}

.fields {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}
</style>
