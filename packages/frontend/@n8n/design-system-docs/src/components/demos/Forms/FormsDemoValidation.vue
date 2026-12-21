<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import { N8nButton, N8nFormField, N8nInput } from '@n8n/design-system';

const name = ref('');
const url = ref('');
const submitted = ref(false);
const nameInput = useTemplateRef<InstanceType<typeof N8nInput>>('nameInput');
const urlInput = useTemplateRef<InstanceType<typeof N8nInput>>('urlInput');

const nameError = computed(() => (submitted.value && !name.value.trim() ? 'Enter a name' : ''));
const urlError = computed(() =>
	submitted.value && !url.value.startsWith('https://')
		? 'Enter a URL that starts with https://'
		: '',
);

/** Shows errors and moves the focus to the first field that has an error. */
function onSubmit() {
	submitted.value = true;
	if (nameError.value) {
		nameInput.value?.focus();
		return;
	}
	if (urlError.value) {
		urlInput.value?.focus();
		return;
	}
	submitted.value = false;
	name.value = '';
	url.value = '';
}
</script>

<template>
	<form :class="$style.form" novalidate @submit.prevent="onSubmit">
		<N8nFormField v-slot="{ controlProps }" label="Name" required :error="nameError || undefined">
			<N8nInput ref="nameInput" v-model="name" v-bind="controlProps" required />
		</N8nFormField>
		<N8nFormField
			v-slot="{ controlProps }"
			label="Webhook URL"
			hint="n8n sends events to this URL."
			required
			:error="urlError || undefined"
		>
			<N8nInput ref="urlInput" v-model="url" v-bind="controlProps" type="url" required />
		</N8nFormField>
		<div>
			<N8nButton type="submit" label="Save webhook" />
		</div>
	</form>
</template>

<style module lang="scss">
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
	max-width: 28rem;
}
</style>
