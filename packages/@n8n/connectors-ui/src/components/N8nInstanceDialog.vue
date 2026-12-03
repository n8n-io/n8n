<script setup lang="ts">
import type { N8nInstanceDto } from '@n8n/connectors-manifest';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
} from '@n8n/design-system';
import { ref, watch } from 'vue';

import { instancesApi } from '@/api';
import FormField from '@/components/FormField.vue';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';

const emit = defineEmits<{ created: [instance: N8nInstanceDto] }>();
const open = defineModel<boolean>('open', { required: true });

const { showSuccess } = useToast();

const name = ref('');
const url = ref('');
const apiKey = ref('');
const saving = ref(false);
const error = ref<string | null>(null);

watch(open, (value) => {
	if (!value) return;
	name.value = '';
	url.value = '';
	apiKey.value = '';
	error.value = null;
});

async function save() {
	if (!name.value.trim() || !url.value.trim() || !apiKey.value.trim()) {
		error.value = t('generic.error.required');
		return;
	}
	saving.value = true;
	error.value = null;
	try {
		const created = await instancesApi.create({
			name: name.value.trim(),
			url: url.value.trim(),
			apiKey: apiKey.value.trim(),
		});
		emit('created', created);
		showSuccess(t('instances.created'));
		open.value = false;
	} catch (e) {
		error.value = e instanceof Error ? e.message : String(e);
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<N8nDialog
		v-model:open="open"
		:header="t('instances.dialog.title')"
		data-test-id="instance-dialog"
	>
		<form :class="$style.form" @submit.prevent="save">
			<N8nDialogBody :class="$style.body">
				<FormField :label="t('instances.field.name')" input-name="instance-name" required>
					<N8nInput
						id="instance-name"
						v-model="name"
						:placeholder="t('instances.field.namePlaceholder')"
						data-test-id="instance-name"
					/>
				</FormField>
				<FormField
					:label="t('instances.field.url')"
					input-name="instance-url"
					required
					:hint="t('instances.field.urlHint')"
				>
					<N8nInput
						id="instance-url"
						v-model="url"
						type="url"
						placeholder="https://n8n.example.com"
						data-test-id="instance-url"
					/>
				</FormField>
				<FormField :label="t('instances.field.apiKey')" input-name="instance-api-key" required>
					<N8nInput
						id="instance-api-key"
						v-model="apiKey"
						type="password"
						autocomplete="new-password"
						data-test-id="instance-api-key"
					/>
				</FormField>
				<N8nCallout theme="info">{{ t('instances.field.apiKeyScopes') }}</N8nCallout>
				<N8nCallout v-if="error" theme="danger">{{ error }}</N8nCallout>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton variant="ghost" @click="open = false">{{ t('generic.cancel') }}</N8nButton>
				<N8nButton type="submit" :loading="saving" data-test-id="instance-save">
					{{ t('generic.save') }}
				</N8nButton>
			</N8nDialogFooter>
		</form>
	</N8nDialog>
</template>

<style module>
.form {
	display: contents;
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
