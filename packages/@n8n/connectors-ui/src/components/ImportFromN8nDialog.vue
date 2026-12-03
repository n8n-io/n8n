<script setup lang="ts">
import type { ImportResultDto, N8nCredentialDto, N8nInstanceDto } from '@n8n/connectors-manifest';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nLink,
	N8nLoading,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { computed, ref, watch } from 'vue';

import { instancesApi } from '@/api';
import FormField from '@/components/FormField.vue';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';
import { asString } from '@/utils/select';

const emit = defineEmits<{ imported: [] }>();
const open = defineModel<boolean>('open', { required: true });

const { showSuccess } = useToast();

type Step = 'instance' | 'credentials' | 'results';

const step = ref<Step>('instance');
const instances = ref<N8nInstanceDto[]>([]);
const instanceId = ref<string | undefined>();
const credentials = ref<N8nCredentialDto[]>([]);
const selected = ref<Set<string>>(new Set());
const result = ref<ImportResultDto | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);

const instanceItems = computed(() =>
	instances.value.map((instance) => ({ value: instance.id, label: instance.name })),
);
const instanceName = computed(
	() => instances.value.find((instance) => instance.id === instanceId.value)?.name ?? '',
);

function toMessage(e: unknown) {
	return e instanceof Error ? e.message : String(e);
}

watch(open, async (value) => {
	if (!value) return;
	step.value = 'instance';
	instanceId.value = undefined;
	credentials.value = [];
	selected.value = new Set();
	result.value = null;
	error.value = null;
	loading.value = true;
	try {
		instances.value = await instancesApi.list();
		if (instances.value.length === 1) instanceId.value = instances.value[0].id;
	} catch (e) {
		error.value = toMessage(e);
	} finally {
		loading.value = false;
	}
});

async function loadCredentials() {
	if (!instanceId.value) return;
	loading.value = true;
	error.value = null;
	try {
		credentials.value = await instancesApi.credentials(instanceId.value);
		selected.value = new Set(
			credentials.value.filter((item) => !item.importedConnectionId).map((item) => item.id),
		);
		step.value = 'credentials';
	} catch (e) {
		error.value = toMessage(e);
	} finally {
		loading.value = false;
	}
}

function toggle(credentialId: string, checked: boolean) {
	const next = new Set(selected.value);
	if (checked) next.add(credentialId);
	else next.delete(credentialId);
	selected.value = next;
}

async function runImport() {
	if (!instanceId.value || selected.value.size === 0) return;
	loading.value = true;
	error.value = null;
	try {
		result.value = await instancesApi.importCredentials(instanceId.value, [...selected.value]);
		step.value = 'results';
		if (result.value.imported.length) {
			showSuccess(t('import.done', { count: result.value.imported.length }));
			emit('imported');
		}
	} catch (e) {
		error.value = toMessage(e);
	} finally {
		loading.value = false;
	}
}

function credentialName(credentialId: string) {
	return credentials.value.find((item) => item.id === credentialId)?.name ?? credentialId;
}
</script>

<template>
	<N8nDialog
		v-model:open="open"
		size="large"
		:header="t('import.title')"
		data-test-id="import-dialog"
	>
		<N8nDialogBody :class="$style.body">
			<N8nText size="small" color="text-light">{{ t('import.description') }}</N8nText>

			<template v-if="step === 'instance'">
				<N8nLoading v-if="loading && instances.length === 0" :rows="2" />
				<N8nCallout v-else-if="instances.length === 0" theme="info">
					{{ t('import.noInstances') }}
					<template #actions>
						<N8nLink :to="{ name: 'n8n-instances' }" size="small" @click="open = false">
							{{ t('import.addInstance') }}
						</N8nLink>
					</template>
				</N8nCallout>
				<FormField v-else :label="t('import.instance')" input-name="import-instance" required>
					<N8nSelect2
						id="import-instance"
						:model-value="instanceId"
						:items="instanceItems"
						:placeholder="t('import.instancePlaceholder')"
						size="medium"
						data-test-id="import-instance"
						@update:model-value="instanceId = asString($event)"
					/>
				</FormField>
			</template>

			<template v-else-if="step === 'credentials'">
				<N8nText bold>{{ t('import.credentialsFrom', { instance: instanceName }) }}</N8nText>
				<N8nCallout v-if="credentials.length === 0" theme="info">
					{{ t('import.noCredentials') }}
				</N8nCallout>
				<div v-else :class="$style.list">
					<div
						v-for="credential in credentials"
						:key="credential.id"
						:class="[$style.item, credential.importedConnectionId && $style.disabled]"
						data-test-id="import-credential"
					>
						<N8nCheckbox
							:model-value="selected.has(credential.id)"
							:disabled="!!credential.importedConnectionId"
							:label="credential.name"
							@update:model-value="toggle(credential.id, $event === true)"
						/>
						<div :class="$style.meta">
							<code>{{ credential.type }}</code>
							<N8nBadge variant="subtle" size="xsmall">
								{{ `${credential.integrationSlug} · ${credential.authMethodId}` }}
							</N8nBadge>
							<N8nBadge v-if="credential.importedConnectionId" variant="info" size="xsmall">
								{{ t('import.alreadyImported') }}
							</N8nBadge>
						</div>
					</div>
				</div>
			</template>

			<template v-else-if="step === 'results' && result">
				<div :class="$style.list" data-test-id="import-results">
					<div
						v-for="item in result.imported"
						:key="item.connection.id"
						:class="$style.item"
						data-test-id="import-result"
					>
						<N8nText bold>{{ item.connection.name }}</N8nText>
						<div :class="$style.meta">
							<N8nBadge
								:variant="item.test.ok ? 'success' : 'danger'"
								:leading-icon="item.test.ok ? 'circle-check' : 'triangle-alert'"
							>
								{{ item.test.ok ? t('import.result.testOk') : t('import.result.testFailed') }}
							</N8nBadge>
							<N8nText v-if="item.test.message" size="small" color="text-light">
								{{ item.test.message }}
							</N8nText>
						</div>
					</div>
					<N8nCallout v-for="failure in result.errors" :key="failure.credentialId" theme="danger">
						{{
							t('import.result.error', {
								name: credentialName(failure.credentialId),
								message: failure.message,
							})
						}}
					</N8nCallout>
					<N8nText v-if="!result.imported.length && !result.errors.length" color="text-light">
						{{ t('import.result.nothing') }}
					</N8nText>
				</div>
			</template>

			<N8nCallout v-if="error" theme="danger" data-test-id="import-error">{{ error }}</N8nCallout>
		</N8nDialogBody>
		<N8nDialogFooter>
			<template v-if="step === 'instance'">
				<N8nButton variant="ghost" @click="open = false">{{ t('generic.cancel') }}</N8nButton>
				<N8nButton
					:disabled="!instanceId"
					:loading="loading"
					data-test-id="import-next"
					@click="loadCredentials"
				>
					{{ t('import.next') }}
				</N8nButton>
			</template>
			<template v-else-if="step === 'credentials'">
				<N8nButton variant="ghost" @click="step = 'instance'">{{ t('generic.back') }}</N8nButton>
				<N8nButton
					:disabled="selected.size === 0"
					:loading="loading"
					data-test-id="import-submit"
					@click="runImport"
				>
					{{ t('import.submit', { count: selected.size }) }}
				</N8nButton>
			</template>
			<N8nButton v-else data-test-id="import-close" @click="open = false">
				{{ t('generic.done') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.item {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius);
}

.disabled {
	opacity: 0.6;
}

.meta {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
