<script setup lang="ts">
import type { RegistryEndpointDto } from '@n8n/connectors-manifest';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputNumber,
} from '@n8n/design-system';
import { computed, ref, watch } from 'vue';

import { registriesApi } from '@/api';
import FormField from '@/components/FormField.vue';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';

const props = defineProps<{ registry: RegistryEndpointDto | null }>();
const emit = defineEmits<{ saved: [registry: RegistryEndpointDto] }>();
const open = defineModel<boolean>('open', { required: true });

const { showSuccess } = useToast();

const name = ref('');
const url = ref('');
const priority = ref<number | null>(10);
const saving = ref(false);
const error = ref<string | null>(null);

const isEdit = computed(() => props.registry !== null);

watch(open, (value) => {
	if (!value) return;
	name.value = props.registry?.name ?? '';
	url.value = props.registry?.url ?? '';
	priority.value = props.registry?.priority ?? 10;
	error.value = null;
});

async function save() {
	if (!name.value.trim() || !url.value.trim() || priority.value === null) {
		error.value = t('generic.error.required');
		return;
	}
	saving.value = true;
	error.value = null;
	try {
		const body = { name: name.value.trim(), url: url.value.trim(), priority: priority.value };
		const saved = props.registry
			? await registriesApi.update(props.registry.id, body)
			: await registriesApi.create(body);
		emit('saved', saved);
		showSuccess(isEdit.value ? t('registries.saved') : t('registries.created'));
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
		:header="isEdit ? t('registries.dialog.editTitle') : t('registries.dialog.addTitle')"
		data-test-id="registry-dialog"
	>
		<form :class="$style.form" @submit.prevent="save">
			<N8nDialogBody :class="$style.body">
				<FormField :label="t('registries.field.name')" input-name="registry-name" required>
					<N8nInput id="registry-name" v-model="name" data-test-id="registry-name" />
				</FormField>
				<FormField
					:label="t('registries.field.url')"
					input-name="registry-url"
					required
					:hint="t('registries.field.urlHint')"
				>
					<N8nInput
						id="registry-url"
						v-model="url"
						type="url"
						placeholder="https://registry.example.com"
						data-test-id="registry-url"
					/>
				</FormField>
				<FormField
					:label="t('registries.field.priority')"
					input-name="registry-priority"
					required
					:hint="t('registries.field.priorityHint')"
				>
					<N8nInputNumber
						id="registry-priority"
						v-model="priority"
						:precision="0"
						data-test-id="registry-priority"
					/>
				</FormField>
				<N8nCallout v-if="error" theme="danger">{{ error }}</N8nCallout>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton variant="ghost" @click="open = false">{{ t('generic.cancel') }}</N8nButton>
				<N8nButton type="submit" :loading="saving" data-test-id="registry-save">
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
