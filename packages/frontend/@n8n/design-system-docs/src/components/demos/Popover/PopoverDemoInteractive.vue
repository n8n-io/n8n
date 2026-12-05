<script setup lang="ts">
import { ref, watch } from 'vue';
import { N8nButton, N8nInput, N8nInputLabel, N8nPopover } from '@n8n/design-system';

const open = ref(false);
const name = ref('My workflow');
const draft = ref(name.value);

watch(open, (isOpen) => {
	if (isOpen) draft.value = name.value;
});

/** Saves the new name, then closes the popover. */
function save(close: () => void) {
	name.value = draft.value;
	close();
}
</script>

<template>
	<N8nPopover v-model:open="open" width="260px" :enable-scrolling="false">
		<template #trigger>
			<N8nButton variant="outline" :label="`Rename: ${name}`" />
		</template>
		<template #content="{ close }">
			<form :class="$style.form" @submit.prevent="save(close)">
				<N8nInputLabel input-name="popover-rename" label="Workflow name">
					<N8nInput id="popover-rename" v-model="draft" name="name" />
				</N8nInputLabel>
				<div :class="$style.actions">
					<N8nButton variant="ghost" size="small" label="Cancel" @click="close" />
					<N8nButton size="small" type="submit" label="Save" />
				</div>
			</form>
		</template>
	</N8nPopover>
</template>

<style module>
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm);
}

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}
</style>
