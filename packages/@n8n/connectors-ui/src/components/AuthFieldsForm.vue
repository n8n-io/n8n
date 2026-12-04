<script setup lang="ts">
import type { ApiKeyAuthMethod } from '@n8n/connectors-manifest';
import { N8nInput } from '@n8n/design-system';

import FormField from '@/components/FormField.vue';
import { t } from '@/i18n';

const props = defineProps<{
	method: ApiKeyAuthMethod;
	/** In edit mode, an empty secret field keeps the stored value. */
	editing?: boolean;
	/** Secret fields that have a stored value. */
	secretFieldsSet?: string[];
}>();

const values = defineModel<Record<string, string>>({ required: true });

function hintFor(field: ApiKeyAuthMethod['fields'][number]) {
	const parts: string[] = [];
	if (field.description) parts.push(field.description);
	if (props.editing && field.secret && props.secretFieldsSet?.includes(field.name)) {
		parts.push(t('connections.form.secretKeep'));
	}
	return parts.join(' ') || undefined;
}

function update(name: string, value: string) {
	values.value = { ...values.value, [name]: value };
}
</script>

<template>
	<div :class="$style.fields">
		<FormField
			v-for="field in method.fields"
			:key="field.name"
			:label="field.title"
			:input-name="`auth-field-${field.name}`"
			:required="field.required && !(editing && field.secret)"
			:hint="hintFor(field)"
		>
			<N8nInput
				:id="`auth-field-${field.name}`"
				:model-value="values[field.name] ?? ''"
				:type="field.secret ? 'password' : 'text'"
				:placeholder="field.default ?? ''"
				:autocomplete="field.secret ? 'new-password' : 'off'"
				:data-test-id="`auth-field-${field.name}`"
				@update:model-value="update(field.name, $event)"
			/>
		</FormField>
	</div>
</template>

<style module>
.fields {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
