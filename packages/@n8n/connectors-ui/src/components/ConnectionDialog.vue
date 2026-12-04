<script setup lang="ts">
import type {
	AuthMethod,
	ConnectionDto,
	IntegrationDetailDto,
	IntegrationSummaryDto,
} from '@n8n/connectors-manifest';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nLoading,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import { connectionsApi, upstreamOAuthApi } from '@/api';
import AuthFieldsForm from '@/components/AuthFieldsForm.vue';
import FormField from '@/components/FormField.vue';
import { useCatalog } from '@/composables/useCatalog';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';
import { isApiKeyMethod } from '@/utils/auth';
import { asString } from '@/utils/select';

const props = defineProps<{
	connection: ConnectionDto | null;
	/** Selects this integration when the dialog opens to add a connection. */
	presetIntegration?: string;
}>();
const emit = defineEmits<{ saved: [connection: ConnectionDto] }>();
const open = defineModel<boolean>('open', { required: true });

const { getCatalog, getIntegration } = useCatalog();
const { showSuccess } = useToast();
const route = useRoute();

const integrations = ref<IntegrationSummaryDto[]>([]);
const slug = ref<string | undefined>();
const detail = ref<IntegrationDetailDto | null>(null);
const methodId = ref<string | undefined>();
const name = ref('');
const nameTouched = ref(false);
const values = ref<Record<string, string>>({});
const loadingDetail = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);

const isEdit = computed(() => props.connection !== null);
const method = computed<AuthMethod | undefined>(() =>
	detail.value?.auth.find((item) => item.id === methodId.value),
);
const apiKeyMethod = computed(() =>
	method.value && isApiKeyMethod(method.value) ? method.value : undefined,
);
const isOAuth = computed(() => method.value?.type === 'mcpOAuth');

const integrationItems = computed(() =>
	integrations.value.map((item) => ({ value: item.slug, label: item.title })),
);
const methodItems = computed(() =>
	(detail.value?.auth ?? []).map((item) => ({ value: item.id, label: item.title })),
);

function defaultsFor(authMethod: AuthMethod | undefined): Record<string, string> {
	const result: Record<string, string> = {};
	const fields = authMethod && isApiKeyMethod(authMethod) ? authMethod.fields : [];
	for (const field of fields) result[field.name] = field.default ?? '';
	return result;
}

function suggestName() {
	if (nameTouched.value || isEdit.value || !detail.value) return;
	name.value =
		method.value && !isOAuth.value
			? t('connections.form.defaultName', {
					integration: detail.value.title,
					method: method.value.title,
				})
			: detail.value.title;
}

async function loadDetail(integrationSlug: string): Promise<IntegrationDetailDto | null> {
	loadingDetail.value = true;
	error.value = null;
	try {
		detail.value = await getIntegration(integrationSlug);
	} catch (e) {
		detail.value = null;
		error.value = e instanceof Error ? e.message : String(e);
	} finally {
		loadingDetail.value = false;
	}
	return detail.value;
}

watch(open, async (value) => {
	if (!value) return;
	error.value = null;
	nameTouched.value = false;
	detail.value = null;
	const connection = props.connection;
	if (connection) {
		slug.value = connection.integrationSlug;
		methodId.value = connection.authMethodId;
		name.value = connection.name;
		await loadDetail(connection.integrationSlug);
		values.value = { ...defaultsFor(method.value), ...connection.fields };
		for (const field of apiKeyMethod.value?.fields ?? []) {
			if (field.secret) values.value[field.name] = '';
		}
		return;
	}
	slug.value = undefined;
	methodId.value = undefined;
	name.value = '';
	values.value = {};
	try {
		integrations.value = (await getCatalog()).integrations;
		if (props.presetIntegration) await selectIntegration(props.presetIntegration);
		else if (integrations.value.length === 1) await selectIntegration(integrations.value[0].slug);
	} catch (e) {
		error.value = e instanceof Error ? e.message : String(e);
	}
});

async function selectIntegration(value: string | undefined) {
	slug.value = value;
	methodId.value = undefined;
	detail.value = null;
	if (!value) return;
	const loaded = await loadDetail(value);
	if (loaded?.auth.length === 1) selectMethod(loaded.auth[0].id);
}

function selectMethod(value: string | undefined) {
	methodId.value = value;
	values.value = defaultsFor(method.value);
	suggestName();
}

function missingRequired(): string[] {
	const stored = props.connection?.secretFieldsSet ?? [];
	return (apiKeyMethod.value?.fields ?? [])
		.filter((field) => field.required && !values.value[field.name]?.trim())
		.filter((field) => !(isEdit.value && field.secret && stored.includes(field.name)))
		.map((field) => field.title);
}

/** Sends the browser to the service's sign-in page. The server comes back to this page. */
async function signIn(integrationSlug: string, authMethodId: string) {
	saving.value = true;
	error.value = null;
	try {
		const { authorizationUrl } = await upstreamOAuthApi.start({
			integrationSlug,
			authMethodId,
			name: name.value.trim(),
			returnPath: route.path,
		});
		window.location.assign(authorizationUrl);
	} catch (e) {
		error.value = e instanceof Error ? e.message : String(e);
		saving.value = false;
	}
}

async function save() {
	if (!slug.value || !method.value || !name.value.trim()) {
		error.value = t('generic.error.required');
		return;
	}
	if (isOAuth.value && !props.connection) {
		await signIn(slug.value, method.value.id);
		return;
	}
	const missing = missingRequired();
	if (missing.length) {
		error.value = t('connections.form.missing', { fields: missing.join(', ') });
		return;
	}
	saving.value = true;
	error.value = null;
	try {
		const saved = props.connection
			? await connectionsApi.update(props.connection.id, {
					name: name.value.trim(),
					...(isOAuth.value ? {} : { data: values.value }),
				})
			: await connectionsApi.create({
					name: name.value.trim(),
					integrationSlug: slug.value,
					authMethodId: method.value.id,
					data: Object.fromEntries(
						Object.entries(values.value).filter(([, value]) => value !== ''),
					),
				});
		emit('saved', saved);
		showSuccess(isEdit.value ? t('connections.saved') : t('connections.created'));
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
		size="large"
		:header="isEdit ? t('connections.dialog.editTitle') : t('connections.dialog.addTitle')"
		data-test-id="connection-dialog"
	>
		<form :class="$style.form" @submit.prevent="save">
			<N8nDialogBody :class="$style.body">
				<template v-if="!isEdit">
					<FormField
						:label="t('connections.form.integration')"
						input-name="connection-integration"
						required
					>
						<N8nSelect2
							id="connection-integration"
							:model-value="slug"
							:items="integrationItems"
							:placeholder="t('connections.form.integrationPlaceholder')"
							size="medium"
							data-test-id="connection-integration"
							@update:model-value="selectIntegration(asString($event))"
						/>
					</FormField>
					<FormField
						v-if="detail && detail.auth.length > 1"
						:label="t('connections.form.method')"
						input-name="connection-method"
						required
					>
						<N8nSelect2
							id="connection-method"
							:model-value="methodId"
							:items="methodItems"
							:placeholder="t('connections.form.methodPlaceholder')"
							size="medium"
							data-test-id="connection-method"
							@update:model-value="selectMethod(asString($event))"
						/>
					</FormField>
				</template>
				<N8nText v-else size="small" color="text-light">
					{{
						t('connections.form.editingFor', {
							integration: detail?.title ?? connection?.integrationSlug ?? '',
							method: method?.title ?? connection?.authMethodId ?? '',
						})
					}}
				</N8nText>

				<N8nLoading v-if="loadingDetail" :rows="3" />
				<template v-else-if="method">
					<N8nText v-if="method.description" size="small" color="text-light">
						{{ method.description }}
					</N8nText>
					<FormField :label="t('connections.form.name')" input-name="connection-name" required>
						<N8nInput
							id="connection-name"
							v-model="name"
							data-test-id="connection-name"
							@input="nameTouched = true"
						/>
					</FormField>
					<AuthFieldsForm
						v-if="apiKeyMethod"
						v-model="values"
						:method="apiKeyMethod"
						:editing="isEdit"
						:secret-fields-set="connection?.secretFieldsSet"
					/>
					<N8nText
						v-else-if="!isEdit"
						size="small"
						color="text-light"
						data-test-id="connection-oauth-hint"
					>
						{{ t('connectLink.oauth.hint', { integration: detail?.title ?? '' }) }}
					</N8nText>
				</template>

				<N8nCallout v-if="error" theme="danger" data-test-id="connection-error">{{
					error
				}}</N8nCallout>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton variant="ghost" @click="open = false">{{ t('generic.cancel') }}</N8nButton>
				<N8nButton
					type="submit"
					:loading="saving"
					:disabled="!method"
					data-test-id="connection-save"
				>
					{{
						isOAuth && !isEdit
							? t('connectLink.oauth.submit', { integration: detail?.title ?? '' })
							: t('generic.save')
					}}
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
